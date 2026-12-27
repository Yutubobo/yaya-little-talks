import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runTutorV2Turn,
  validateTutorV2Request,
} from '../shared/tutorV2.ts';
import {
  validateSourceCitation,
} from '../shared/contracts/knowledge.ts';
import {
  validateTeachingSessionState,
  validateTutorTurn,
} from '../shared/contracts/tutor.ts';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';

const concepts = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
  { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
  { conceptId: 'sentence:hello-yaya', title: 'Hello! I am Yaya today.', kind: 'sentence', labels: { en: 'Hello! I am Yaya today.', zh: '你好！我是芽芽。' } },
  { conceptId: 'reading:cat:1', title: 'The cat is on the mat.', kind: 'reading', labels: { en: 'The cat is on the mat.' } },
];

function makeRequest(text, options = {}) {
  const { type = 'text', mode = 'interactive', context = {}, sessionId = 'session-a', learnerId = 'local-learner' } = options;
  return {
    learnerId,
    sessionId,
    input: { type, text },
    mode,
    context: { courseId: 'demo-course', concepts, ...context },
  };
}

function searchResponse(overrides = {}) {
  const citation = {
    sourceId: 'obsidian:vault-demo:apple',
    sourceTitle: 'Approved Apple Note',
    sourceType: 'obsidian',
    headingPath: ['Fruit'],
    chunkId: 'chunk-apple',
    charStart: 0,
    charEnd: 22,
    excerpt: 'An apple is a fruit.',
  };
  return {
    status: 200,
    body: {
      results: [{
        chunkId: 'chunk-apple',
        score: 0.5,
        text: citation.excerpt,
        matchedBy: ['fts', 'vector'],
        citation,
      }],
      generationId: 'gen-demo',
      latencyMs: 2.5,
      fallbackMode: 'none',
      rerankApplied: false,
      ...overrides,
    },
  };
}

function spyRetrieve(result = searchResponse()) {
  const calls = [];
  const retrieve = async (input) => {
    calls.push(input);
    if (result instanceof Error) throw result;
    return typeof result === 'function' ? result(input) : result;
  };
  return { retrieve, calls };
}

async function turn(request, previous = null, options = {}) {
  const checked = validateTutorV2Request(request);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  const retrieve = options.retrieve ?? spyRetrieve().retrieve;
  const now = new Date(Date.UTC(2026, 11, 25, 1, 0, previous?.turnCount ?? 0));
  const result = await runTutorV2Turn({
    request: checked.value,
    previous,
    retrieve,
    knowledgeEnabled: options.knowledgeEnabled ?? true,
    now,
    turnId: `test-turn-${previous?.turnCount ?? 0}`,
  });
  assert.equal(validateTutorTurn(result.response).ok, true, JSON.stringify(validateTutorTurn(result.response).errors));
  assert.equal(validateTeachingSessionState(result.state).ok, true, JSON.stringify(validateTeachingSessionState(result.state).errors));
  for (const ref of result.response.sourceRefs) assert.equal(validateSourceCitation(ref).ok, true);
  return result;
}

test('tutor V2 validates requests and keeps strict context bounds', () => {
  const valid = validateTutorV2Request(makeRequest(' 教我  apple  '));
  assert.equal(valid.ok, true);
  assert.equal(valid.value.input.text, '教我 apple');
  assert.equal(valid.value.mode, 'interactive');
  assert.equal(validateTutorV2Request({}).ok, false);
  assert.equal(validateTutorV2Request({ ...makeRequest('hi'), input: { type: 'audio', text: 'hi' } }).ok, false);
  assert.equal(validateTutorV2Request({ ...makeRequest('hi'), mode: 'freeform' }).ok, false);
  assert.equal(validateTutorV2Request(makeRequest('hi', { context: { ageMonths: 121 } })).ok, false);
  assert.equal(validateTutorV2Request(makeRequest('hi', { context: { knowledgeStates: [{ conceptId: 'word:apple', status: 'mastered', masteryEstimate: 1, evidenceCount: 1 }] } })).ok, false);
  assert.equal(validateTutorV2Request(makeRequest('hi', { context: { concepts: Array.from({ length: 81 }, (_, index) => ({ conceptId: `word:w${index}`, title: `w${index}` })) } })).ok, false);
  assert.equal(validateTutorV2Request(makeRequest('x'.repeat(1001))).ok, false);
});

test('ordinary chat never calls knowledge retrieval and never creates learning evidence', async () => {
  const spy = spyRetrieve();
  const result = await turn(makeRequest('你好呀'), null, { retrieve: spy.retrieve });
  assert.equal(result.response.intent, 'chat');
  assert.equal(result.response.action, 'encourage');
  assert.equal(result.response.decision.retrieval.requested, false);
  assert.equal(result.response.decision.retrieval.attempted, false);
  assert.equal(result.response.decision.retrieval.reason, 'not_needed_chat');
  assert.equal(result.response.evidenceProposal, undefined);
  assert.deepEqual(result.response.targetConceptIds, []);
  assert.equal(result.response.decision.token.providerCalls, 0);
  assert.equal(spy.calls.length, 0);
  const liking = await turn(makeRequest('I like bananas'), result.state, { retrieve: spy.retrieve });
  assert.equal(liking.response.intent, 'chat');
  assert.equal(spy.calls.length, 0);
});

test('teach apple uses retrieval, demonstrates exposure, then evaluates a voice answer as correct evidence without writing mastery', async () => {
  const spy = spyRetrieve();
  const first = await turn(makeRequest('我不认识 apple'), null, { retrieve: spy.retrieve });
  assert.equal(first.response.intent, 'teach');
  assert.equal(first.response.action, 'demonstrate');
  assert.deepEqual(first.response.targetConceptIds, ['word:apple']);
  assert.equal(first.response.nextStep, 'ask');
  assert.equal(first.response.expectedEvidence.evidenceType, 'repeat');
  assert.deepEqual(first.response.phaseTrace, ['observe', 'retrieve', 'plan', 'teach']);
  assert.equal(first.response.sourceRefs.length, 1);
  assert.equal(first.response.decision.retrieval.used, true);
  assert.equal(spy.calls.length, 1);
  assert.equal(first.response.evidenceProposal.kind, 'exposure');
  assert.equal(first.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(first.state.pending.conceptId, 'word:apple');

  const second = await turn(makeRequest('apple', { type: 'voice_transcript' }), first.state, { retrieve: spy.retrieve });
  assert.equal(second.response.intent, 'answer');
  assert.equal(second.response.action, 'encourage');
  assert.equal(second.response.evidenceProposal.kind, 'attempt');
  assert.equal(second.response.evidenceProposal.outcome, 'correct');
  assert.equal(second.response.evidenceProposal.countsAsCorrectEvidence, true);
  assert.equal(second.response.evidenceProposal.independent, true);
  assert.equal(second.response.evidenceProposal.confidence, 0.55);
  assert.equal(second.response.nextStep, 'review');
  assert.equal(second.state.pending, null);
  assert.equal(second.state.turnCount, 2);
  assert.equal(second.state.inputType, undefined);
  assert.equal(second.response.inputType, 'voice_transcript');
  assert.equal(second.state.recentEvidenceIds.includes(second.response.evidenceProposal.id), true);
  assert.equal(spy.calls.length, 1, 'answer evaluation must not retrieve again');
  assert.equal(second.response.masteryBefore, undefined);
});

test('an incorrect first attempt gets a hint; a later correct answer is supported evidence, not independent mastery', async () => {
  const spy = spyRetrieve({ status: 200, body: { results: [], generationId: 'gen-demo', latencyMs: 1 } });
  const first = await turn(makeRequest('教我 apple'), null, { retrieve: spy.retrieve });
  assert.equal(first.response.action, 'demonstrate');
  const second = await turn(makeRequest('banana'), first.state, { retrieve: spy.retrieve });
  assert.equal(second.response.intent, 'answer');
  assert.equal(second.response.action, 'hint');
  assert.equal(second.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(second.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(second.state.pending.attempts, 1);
  assert.equal(second.response.nextStep, 'ask');

  const third = await turn(makeRequest('apple'), second.state, { retrieve: spy.retrieve });
  assert.equal(third.response.action, 'encourage');
  assert.equal(third.response.evidenceProposal.outcome, 'correct');
  assert.equal(third.response.evidenceProposal.supported, true);
  assert.equal(third.response.evidenceProposal.independent, false);
  assert.equal(third.state.pending, null);
  assert.equal(spy.calls.length, 1);
});

test('sentence practice accepts partial speech as an attempt, then evaluates a supported full retry', async () => {
  const first = await turn(makeRequest('教我 Hello! I am Yaya today.'));
  assert.equal(first.response.targetConceptIds[0], 'sentence:hello-yaya');
  assert.equal(first.response.expectedEvidence.evidenceType, 'repeat');
  const partial = await turn(makeRequest('Hello Yaya'), first.state);
  assert.equal(partial.response.evidenceProposal.outcome, 'partial');
  assert.equal(partial.response.action, 'hint');
  assert.equal(partial.response.evidenceProposal.countsAsCorrectEvidence, false);
  const full = await turn(makeRequest('Hello! I am Yaya today.'), partial.state);
  assert.equal(full.response.evidenceProposal.outcome, 'correct');
  assert.equal(full.response.evidenceProposal.supported, true);
  assert.equal(full.response.evidenceProposal.independent, false);
});

test('two unsuccessful retries scaffold a smaller step and only record attempts', async () => {
  const first = await turn(makeRequest('教我 banana'));
  const second = await turn(makeRequest('apple'), first.state);
  const third = await turn(makeRequest('orange'), second.state);
  assert.equal(third.response.action, 'hint');
  assert.equal(third.response.decision.strategyId, 'answer-scaffold-after-retries');
  assert.equal(third.response.nextStep, 'ask');
  assert.equal(third.state.pending.conceptId, 'word:banana');
  assert.equal(third.state.pending.attempts, 2);
  assert.equal(third.state.phase, 'teach');
  assert.equal(third.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(third.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(third.response.evidenceProposal.independent, false);
  assert.equal(third.response.decision.why.join(' ').includes('不把失败算作掌握'), true);
  assert.match(third.response.responseText, /Break "Banana" into parts: ba · na · na/);
  assert.equal(third.state.pending.acceptedTerms.includes('ba'), true);

  const scaffolded = await turn(makeRequest('ba'), third.state);
  assert.equal(scaffolded.response.intent, 'answer');
  assert.equal(scaffolded.response.evidenceProposal.outcome, 'correct');
  assert.equal(scaffolded.response.evidenceProposal.supported, true);
  assert.equal(scaffolded.response.evidenceProposal.independent, false);
  assert.equal(scaffolded.state.pending, null);
});

test('review selects a needs_review concept from LearningEvidence and never retrieves', async () => {
  const spy = spyRetrieve();
  const request = makeRequest('我们复习一下吧', {
    mode: 'review',
    context: {
      knowledgeStates: [
        { conceptId: 'word:banana', status: 'likely_mastered', masteryEstimate: 0.86, evidenceCount: 8 },
        { conceptId: 'word:apple', status: 'needs_review', masteryEstimate: 0.4, evidenceCount: 3 },
      ],
    },
  });
  const first = await turn(request, null, { retrieve: spy.retrieve });
  assert.equal(first.response.intent, 'review');
  assert.equal(first.response.action, 'review');
  assert.deepEqual(first.response.targetConceptIds, ['word:apple']);
  assert.equal(first.response.expectedEvidence.evidenceType, 'recall');
  assert.equal(first.response.decision.retrieval.requested, false);
  assert.equal(spy.calls.length, 0);
  assert.equal(first.state.pending.expectedEvidenceType, 'recall');
  assert.equal(first.response.masteryBefore.status, 'needs_review');

  const answer = await turn(makeRequest('苹果'), first.state, { retrieve: spy.retrieve });
  assert.equal(answer.response.intent, 'answer');
  assert.equal(answer.response.evidenceProposal.outcome, 'correct');
  assert.equal(answer.response.evidenceProposal.confidence, 0.72);
  assert.equal(answer.response.evidenceProposal.independent, true);
  assert.equal(spy.calls.length, 0);
});

test('practice rule selects the weaker concept and reports its rationale', async () => {
  const request = makeRequest('我想练一练', {
    mode: 'practice',
    context: {
      knowledgeStates: [
        { conceptId: 'word:apple', status: 'likely_mastered', masteryEstimate: 0.85, evidenceCount: 8 },
        { conceptId: 'word:banana', status: 'unknown', masteryEstimate: 0, evidenceCount: 0 },
      ],
    },
  });
  const result = await turn(request);
  assert.equal(result.response.intent, 'practice');
  assert.equal(result.response.action, 'ask');
  assert.deepEqual(result.response.targetConceptIds, ['word:banana']);
  assert.equal(result.response.decision.strategyId, 'practice-rule-selected');
  assert.equal(result.response.decision.why.join(' ').includes('needs_review'), true);
  assert.equal(result.response.decision.retrieval.attempted, false);
  assert.equal(result.response.sourceRefs.length, 0);
});

test('a knowledge question outside ConceptGraph uses retrieved approved excerpts and cites them', async () => {
  const spy = spyRetrieve({
    status: 200,
    body: {
      results: [{
        chunkId: 'chunk-plants',
        score: 0.7,
        text: 'Plants use sunlight to make food.',
        matchedBy: ['fts'],
        citation: {
          sourceId: 'obsidian:vault-demo:plants',
          sourceTitle: 'Plants Note',
          sourceType: 'obsidian',
          headingPath: ['Photosynthesis'],
          chunkId: 'chunk-plants',
          charStart: 0,
          charEnd: 34,
          excerpt: 'Plants use sunlight to make food.',
        },
      }],
      generationId: 'gen-demo',
      latencyMs: 3,
      fallbackMode: 'none',
    },
  });
  const result = await turn(makeRequest('What is photosynthesis?'), null, { retrieve: spy.retrieve });
  assert.equal(result.response.intent, 'teach');
  assert.equal(result.response.action, 'explain');
  assert.ok(result.response.targetConceptIds[0].startsWith('knowledge:'));
  assert.equal(result.response.sourceRefs.length, 1);
  assert.equal(result.response.sourceRefs[0].sourceTitle, 'Plants Note');
  assert.equal(result.response.decision.retrieval.used, true);
  assert.equal(result.response.responseText.includes('Plants use sunlight to make food.'), true);
  assert.equal(spy.calls.length, 1);
  assert.equal(spy.calls[0].query.includes('photosynthesis'), true);
  assert.equal(result.state.pending, null);
  assert.equal(result.response.evidenceProposal.kind, 'exposure');
  assert.equal(result.response.evidenceProposal.countsAsCorrectEvidence, false);
});

test('no retrieval evidence yields a clarifying question instead of a fabricated fact', async () => {
  const spy = spyRetrieve({ status: 200, body: { results: [], generationId: 'gen-demo', latencyMs: 1 } });
  const result = await turn(makeRequest('Explain quantum gravity'), null, { retrieve: spy.retrieve });
  assert.equal(result.response.action, 'clarify');
  assert.equal(result.response.intent, 'teach');
  assert.equal(result.response.decision.retrieval.reason, 'no_evidence');
  assert.equal(result.response.decision.retrieval.used, false);
  assert.deepEqual(result.response.sourceRefs, []);
  assert.equal(result.response.evidenceProposal, undefined);
  assert.equal(result.state.pending, null);
  assert.equal(result.response.responseText.includes('approved notes'), true);
});

test('knowledge disabled or unavailable degrades to ConceptGraph teaching without throwing', async () => {
  const spy = spyRetrieve();
  const disabled = await turn(makeRequest('教我 apple'), null, { retrieve: spy.retrieve, knowledgeEnabled: false });
  assert.equal(disabled.response.action, 'demonstrate');
  assert.equal(disabled.response.decision.retrieval.reason, 'knowledge_disabled');
  assert.equal(disabled.response.decision.retrieval.attempted, false);
  assert.equal(spy.calls.length, 0);
  assert.equal(disabled.response.sourceRefs.length, 0);

  const failingSpy = spyRetrieve(new Error('offline'));
  const failed = await turn(makeRequest('教我 apple'), null, { retrieve: failingSpy.retrieve });
  assert.equal(failed.response.action, 'demonstrate');
  assert.equal(failed.response.decision.retrieval.reason, 'upstream_error');
  assert.equal(failed.response.decision.retrieval.attempted, true);
  assert.equal(failed.response.sourceRefs.length, 0);
  assert.equal(failingSpy.calls.length, 1);
});

test('the in-memory service shares one session across voice and text, isolates sessions, and enforces its flag', async () => {
  const spy = spyRetrieve();
  const env = (name) => ({ YAYA_TUTOR_V2_ENABLED: '1', YAYA_KNOWLEDGE_V2_ENABLED: '1' }[name]);
  const service = createTutorV2Service(env, {
    knowledgeService: { search: async (payload) => { spy.calls.push(payload); return searchResponse(); } },
  });
  const first = await service.turn(makeRequest('教我 apple', { type: 'voice_transcript' }));
  assert.equal(first.status, 200);
  assert.equal(first.body.state.pending.conceptId, 'word:apple');
  const second = await service.turn(makeRequest('apple', { type: 'text' }));
  assert.equal(second.status, 200);
  assert.equal(second.body.intent, 'answer');
  assert.equal(second.body.evidenceProposal.outcome, 'correct');
  assert.equal(second.body.state.turnCount, 2);
  assert.equal(service.sessionCount(), 1);

  const isolated = await service.turn(makeRequest('apple', { sessionId: 'session-b' }));
  assert.equal(isolated.body.intent, 'teach');
  assert.equal(isolated.body.action, 'demonstrate');
  assert.equal(service.sessionCount(), 2);

  const invalid = await service.turn({});
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, 'invalid_request');

  const disabled = createTutorV2Service(() => undefined, {});
  const denied = await disabled.turn(makeRequest('你好'));
  assert.equal(denied.status, 503);
  assert.equal(denied.body.error.code, 'tutor_disabled');
  for (const field of ['input', 'text', 'utterance', 'transcript', 'rawText']) {
    assert.equal(field in second.body.state, false, `state must not persist ${field}`);
  }
});

test('retrieval with an explicit disable switch is reported accurately', async () => {
  const spy = spyRetrieve();
  const result = await turn(makeRequest('教我 apple', { context: { retrieval: { enabled: false } } }), null, { retrieve: spy.retrieve });
  assert.equal(result.response.action, 'demonstrate');
  assert.equal(result.response.decision.retrieval.requested, true);
  assert.equal(result.response.decision.retrieval.reason, 'disabled_by_context');
  assert.equal(spy.calls.length, 0);
});
