import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUTOR_ACTIONS,
  validateTeachingSessionState,
  validateTutorTurn,
} from '../shared/contracts/tutor.ts';
import {
  validateKnowledgeSearchRequest,
  validateSourceCitation,
} from '../shared/contracts/knowledge.ts';
import { validateMemoryCandidate } from '../shared/contracts/memory.ts';
import {
  V2_FEATURE_FLAGS,
  describeV2FeatureFlags,
  isV2FeatureEnabled,
} from '../shared/featureFlags.mjs';

const citation = {
  sourceId: 'explanation:test',
  sourceTitle: '测试资料',
  sourceType: 'explanation',
  headingPath: ['第一章'],
  chunkId: 'c_abc',
  charStart: 0,
  charEnd: 4,
  excerpt: '测试摘录',
};

const memory = {
  type: 'profile',
  content: '喜欢短时学习',
  confidence: 0.8,
  importance: 0.6,
};

test('V2 feature flags default off and require explicit opt-in', () => {
  assert.deepEqual(Object.keys(V2_FEATURE_FLAGS).sort(), ['activity', 'adminObservability', 'knowledge', 'memory', 'memorySemantic', 'narrative', 'observabilityStore', 'obsidian', 'parentReport', 'readAloudFeedback', 'realtimeUsage', 'realtimeUsageReporting', 'songs', 'strategy', 'strategyExecution', 'tutor', 'tutorEvaluator', 'tutorEvidence', 'tutorGenerative', 'tutorMainline', 'tutorSession', 'tutorSessionBinding']);
  for (const feature of Object.keys(V2_FEATURE_FLAGS)) {
    assert.equal(isV2FeatureEnabled(feature, {}), false);
    assert.equal(isV2FeatureEnabled(feature, { [V2_FEATURE_FLAGS[feature]]: 'true' }), true);
  }
  assert.equal(isV2FeatureEnabled('knowledge', { YAYA_KNOWLEDGE_V2_ENABLED: '1' }), true);
  assert.equal(isV2FeatureEnabled('knowledge', { YAYA_KNOWLEDGE_V2_ENABLED: 'yes' }), false);
  assert.throws(() => isV2FeatureEnabled('unknown', {}), /unknown_v2_feature/);
  assert.equal(describeV2FeatureFlags({}).knowledge.enabled, false);
});

test('TutorTurn supports structured actions and rejects unsafe/unstructured turns', () => {
  assert.deepEqual(TUTOR_ACTIONS.slice(0, 4), ['explain', 'ask', 'demonstrate', 'hint']);
  const turn = {
    responseText: 'This is an apple.',
    action: 'demonstrate',
    targetConceptIds: ['word:apple'],
    difficulty: 'easy',
    expectedEvidence: { evidenceType: 'repeat', expectedConceptId: 'word:apple' },
    nextStep: 'ask',
    sourceRefs: [citation],
    memoryWrites: [memory],
    voice: { mode: 'speech', provider: 'local-tts' },
  };
  assert.deepEqual(validateTutorTurn(turn), { ok: true, errors: [] });
  assert.equal(validateTutorTurn({ ...turn, action: 'freeform_chat' }).ok, false);
  assert.equal(validateTutorTurn({ ...turn, responseText: '' }).ok, false);
  assert.equal(validateTutorTurn({ ...turn, nextStep: 'unknown' }).ok, false);
  assert.equal(validateTutorTurn({ ...turn, memoryWrites: [{ ...memory, type: 'secret_profile' }] }).ok, false);
  assert.equal(validateTutorTurn({ ...turn, targetConceptIds: ['a', 'a'] }).ok, false);
});

test('TeachingSessionState is bounded, serializable and keeps evidence separate', () => {
  const state = {
    sessionId: 's1',
    learnerId: 'local-learner',
    phase: 'retrieve',
    intent: 'teach_word',
    currentConceptIds: ['word:apple'],
    recentEvidenceIds: [],
    retrievedChunkIds: ['c_abc'],
    memoryIds: [],
    remainingTokenBudget: 2400,
  };
  assert.deepEqual(validateTeachingSessionState(state), { ok: true, errors: [] });
  assert.equal(validateTeachingSessionState({ ...state, phase: 'thinking' }).ok, false);
  assert.equal(validateTeachingSessionState({ ...state, remainingTokenBudget: -1 }).ok, false);
  assert.equal(validateTeachingSessionState({ ...state, memoryIds: 'not-array' }).ok, false);
  assert.equal(JSON.parse(JSON.stringify(state)).phase, 'retrieve');
});

test('knowledge request/citation validators enforce the API contract', () => {
  assert.deepEqual(validateKnowledgeSearchRequest({ query: 'apple', topK: 5, rerank: false }), { ok: true, errors: [] });
  assert.equal(validateKnowledgeSearchRequest({ query: '' }).ok, false);
  assert.equal(validateKnowledgeSearchRequest({ query: 'apple', topK: 11 }).ok, false);
  assert.equal(validateKnowledgeSearchRequest({ query: 'apple', collectionIds: 'bad' }).ok, false);
  assert.equal(validateKnowledgeSearchRequest({ query: 'apple', collectionIds: ['food'] }).ok, true);
  assert.equal(validateKnowledgeSearchRequest({ query: 'apple', collectionIds: ['bad id'] }).ok, false);
  assert.equal(validateKnowledgeSearchRequest({ query: 'apple', ageMonths: 23 }).ok, true);
  // "explanation" is the one compatibility extension for existing POC fixtures.
  assert.equal(validateSourceCitation(citation).ok, true);
  assert.equal(validateSourceCitation({ ...citation, sourceType: 'unknown' }).ok, false);
  assert.equal(validateSourceCitation({ ...citation, sourceType: 'markdown', page: 0 }).ok, false);
});

test('memory candidate contract keeps confidence/importance and rejects malformed values', () => {
  assert.deepEqual(validateMemoryCandidate(memory), { ok: true, errors: [] });
  assert.equal(validateMemoryCandidate({ ...memory, confidence: 1.2 }).ok, false);
  assert.equal(validateMemoryCandidate({ ...memory, type: 'freeform' }).ok, false);
  assert.equal(validateMemoryCandidate({ ...memory, content: '' }).ok, false);
});
