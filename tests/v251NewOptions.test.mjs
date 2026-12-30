import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';
import { buildTutorAnswerEvaluationV2 } from '../shared/tutorAnswerEvaluationV2.ts';
import {
  TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_CHARS,
  TUTOR_CONTEXT_BUNDLE_V2_MAX_TOTAL_CHARS,
  buildTutorContextBundleV2,
} from '../shared/tutorContextBundleV2.ts';
import { buildTutorTraceV2 } from '../shared/tutorTraceV2.ts';
import {
  TUTOR_GENERATIVE_V2_POLICY_VERSION,
  TUTOR_GENERATIVE_V2_PROMPT_VERSION,
  buildTutorGenerativeRequest,
  isTutorGenerativeEligible,
  isTutorMemoryRecallEligible,
  parseTutorGenerativeReply,
} from '../shared/tutorGenerativeV2.ts';
import { normalizeEmbeddingProviderUsage, extractEmbeddingProviderUsage } from '../shared/providerUsage.mjs';
import { createBailianEmbedder } from '../shared/guideSearch.mjs';
import { createProviderUsageLedger } from '../server/providerUsageLedger.mjs';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import { createTutorSessionStore } from '../server/tutorSessionStore.mjs';

const NOW = new Date('2026-12-30T13:30:00.000Z');
const CAT = { conceptId: 'word:cat', title: 'Cat', kind: 'word', labels: { en: 'cat', zh: '猫' } };
const K1 = 'tutor-bind-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const K2 = 'tutor-bind-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const K3 = 'tutor-bind-cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function request(text, turnId, options = {}) {
  return {
    learnerId: 'v251-learner',
    sessionId: options.sessionId ?? 'v251-session',
    turnId,
    ...(options.bindingKey ? { sessionBindingKey: options.bindingKey } : {}),
    input: { type: options.type ?? 'text', text, ...(options.confidence !== undefined ? { confidence: options.confidence } : {}) },
    mode: 'interactive',
    context: { concepts: [CAT], ageMonths: 36 },
  };
}

async function runCore(raw, previous = null) {
  const checked = validateTutorV2Request(raw);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  return runTutorV2Turn({
    request: checked.value,
    previous,
    retrieve: async () => ({ status: 503, body: { error: { code: 'knowledge_disabled' } } }),
    knowledgeEnabled: false,
    now: NOW,
  });
}

test('AnswerEvaluation covers ASR uncertain, opt_out and model-fallback metadata without copying ASR confidence', async () => {
  const taught = await runCore(request('教我 cat', 'ae-1'));
  const uncertain = await runCore(request('cat', 'ae-2', { type: 'voice_transcript', confidence: 0.2 }), taught.state);
  assert.equal(uncertain.response.answerEvaluationV2.verdict, 'uncertain');
  assert.equal(uncertain.response.answerEvaluationV2.errorType, 'asr_uncertain');
  assert.equal(uncertain.response.answerEvaluationV2.confidence, null);
  assert.equal(uncertain.response.answerEvaluationV2.source, 'deterministic_rule');
  assert.equal(uncertain.response.answerEvaluationV2.feedbackAction, 'retry');
  assert.equal(uncertain.response.answerEvaluationV2.evidenceEligible, false);
  assert.equal(uncertain.state.pending.attempts, 0);

  const optOut = await runCore(request('换个游戏', 'ae-3'), taught.state);
  assert.equal(optOut.response.answerEvaluationV2.verdict, 'opt_out');
  assert.equal(optOut.response.answerEvaluationV2.feedbackAction, 'pause');
  assert.equal(optOut.response.answerEvaluationV2.evidenceEligible, false);
  assert.equal('evidenceProposal' in optOut.response, false);

  const modelApplied = buildTutorAnswerEvaluationV2({
    intent: 'answer', action: 'hint', strategyId: 'answer-evaluator-simplify',
    evidenceProposal: { kind: 'attempt', outcome: 'incorrect' },
    evaluation: { applied: true, confidence: 0.82, errorType: 'incomplete' },
  });
  assert.deepEqual(modelApplied, {
    policyVersion: 'yaya-tutor-answer-evaluation-v2-v1',
    verdict: 'incorrect',
    errorType: 'incomplete',
    confidence: 0.82,
    source: 'model_fallback',
    feedbackAction: 'simplify',
    evidenceEligible: true,
    reasonCode: 'answer-evaluator-simplify',
  });
  const partial = buildTutorAnswerEvaluationV2({
    intent: 'answer', action: 'hint', strategyId: 'answer-partial-hint',
    evidenceProposal: { kind: 'attempt', outcome: 'partial' },
  });
  assert.equal(partial.verdict, 'partially_correct');
  assert.equal(partial.errorType, 'incomplete');
  assert.equal(partial.confidence, null);
  assert.equal(partial.source, 'deterministic_rule');
});

test('Context Bundle availability/budget and trace provenance are deterministic and cite-safe', () => {
  const checked = validateTutorV2Request(request('教我 cat', 'ctx-1'));
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  const refs = Array.from({ length: 3 }, (_, index) => ({
    sourceId: `source-${index + 1}`, sourceTitle: `Source ${index + 1}`, sourceType: 'obsidian',
    headingPath: ['Unit'], chunkId: `chunk-${index + 1}`, charStart: 0, charEnd: 300, excerpt: `K${index + 1}-` + 'x'.repeat(298),
  }));
  const response = {
    targetConceptIds: ['word:cat'],
    sourceRefs: refs,
    decision: {
      strategyId: 'teach-retrieved-explain', why: [],
      retrieval: { requested: true, attempted: true, used: true, reason: 'ok', resultCount: 3, generationId: 'gen-123', serviceLatencyMs: 12.5 },
      graph: { matchedConceptIds: [], selectedConceptId: null },
      token: { providerCalls: 0, estimatedPromptTokens: 20, sourceExcerptChars: 900, remainingBudget: 2380 },
    },
  };
  const memory = { recall: { items: [{ id: 'mem_1', type: 'procedural', content: 'memory text' }] } };
  const defaultBundle = buildTutorContextBundleV2({ request: checked.value, response, memory });
  assert.equal(defaultBundle.budget.maxTotalChars, TUTOR_CONTEXT_BUNDLE_V2_MAX_TOTAL_CHARS);
  assert.equal(defaultBundle.knowledgeUnavailable, false);
  assert.equal(defaultBundle.knowledge.length, 3);
  assert.equal(defaultBundle.memory.length, 1);
  assert.equal(defaultBundle.budget.truncatedByTotalBudget, false);

  const tight = buildTutorContextBundleV2({ request: checked.value, response, memory, maxTotalChars: 300 });
  assert.equal(tight.budget.maxTotalChars, 300);
  assert.equal(tight.budget.totalIncludedChars, 300);
  assert.equal(tight.budget.truncatedByTotalBudget, true);
  assert.equal(tight.knowledge.length, 2);
  assert.equal(tight.knowledge[0].excerpt.length, TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_CHARS);
  assert.equal(tight.knowledge[1].excerpt.length, 300 - TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_CHARS);
  assert.equal(tight.knowledge[1].chunkId, 'chunk-2');
  assert.equal(tight.memory.length, 0);
  assert.deepEqual(buildTutorContextBundleV2({ request: checked.value, response, memory, maxTotalChars: 300 }), tight);

  const unavailableResponse = { ...response, decision: { ...response.decision, retrieval: { ...response.decision.retrieval, used: false, reason: 'upstream_error', resultCount: 0 } } };
  const unavailable = buildTutorContextBundleV2({ request: checked.value, response: unavailableResponse });
  assert.equal(unavailable.knowledgeUnavailable, true);
  const noHit = buildTutorContextBundleV2({ request: checked.value, response: { ...response, decision: { ...response.decision, retrieval: { ...response.decision.retrieval, used: false, reason: 'no_evidence', resultCount: 0 } } } });
  assert.equal(noHit.knowledgeUnavailable, false);

  const trace = buildTutorTraceV2({
    turnId: 'ctx-1', state: { learnerId: 'v251-learner', sessionId: 'v251-session' },
    decision: { strategyId: 'teach-retrieved-explain', retrieval: response.decision.retrieval },
    evidenceProposal: null, generationV2: null, evaluationV2: null, contextBundleV2: tight,
    answerEvaluationV2: { verdict: 'incorrect' },
  });
  assert.equal(trace.retrievalGenerationId, 'gen-123');
  assert.equal(trace.retrievalServiceLatencyMs, 12.5);
  assert.equal(trace.answerEvaluationVerdict, 'incorrect');
  assert.equal(trace.containsRawInput, false);
  assert.equal(trace.knowledgeUnavailable, false);
});

test('session binding rotate/revoke is atomic on memory and SQLite paths', async () => {
  const makeTurn = (key, turnId, sessionId) => request('教我 cat', turnId, { bindingKey: key, sessionId });
  const flags = {
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_TUTOR_SESSION_BINDING_V2_ENABLED: '1',
  };
  const memory = createTutorV2Service((name) => flags[name], { now: () => NOW });
  assert.equal((await memory.turn(makeTurn(K1, 'mem-1', 'mem-session'))).status, 200);
  let rotated = await memory.rotateBinding({ learnerId: 'v251-learner', sessionId: 'mem-session', sessionBindingKey: K1, newSessionBindingKey: K2 });
  assert.equal(rotated.status, 200);
  assert.equal(rotated.body.rotated, true);
  assert.equal((await memory.turn(makeTurn(K1, 'mem-2', 'mem-session'))).status, 403);
  assert.equal((await memory.turn(makeTurn(K2, 'mem-3', 'mem-session'))).status, 200);
  assert.equal((await memory.rotateBinding({ learnerId: 'v251-learner', sessionId: 'mem-session', sessionBindingKey: K1, newSessionBindingKey: K3 })).status, 403);
  assert.equal((await memory.revokeBinding({ learnerId: 'v251-learner', sessionId: 'mem-session', sessionBindingKey: K2 })).status, 200);
  const revoked = await memory.turn(makeTurn(K2, 'mem-4', 'mem-session'));
  assert.equal(revoked.status, 403);
  assert.equal(revoked.body.error.code, 'session_binding_revoked');
  const again = await memory.revokeBinding({ learnerId: 'v251-learner', sessionId: 'mem-session', sessionBindingKey: K2 });
  assert.equal(again.status, 200);
  assert.equal(again.body.alreadyRevoked, true);

  const dir = mkdtempSync(join(tmpdir(), 'yaya-v251-binding-'));
  const store = createTutorSessionStore({ dbPath: join(dir, 'sessions.sqlite3') });
  try {
    const persistent = createTutorV2Service((name) => ({
      ...flags, YAYA_TUTOR_SESSION_V2_ENABLED: '1',
    }[name]), { now: () => NOW, sessionStore: store });
    assert.equal((await persistent.turn(makeTurn(K1, 'sqlite-1', 'sqlite-session'))).status, 200);
    const sqliteRotated = await persistent.rotateBinding({ learnerId: 'v251-learner', sessionId: 'sqlite-session', sessionBindingKey: K1, newSessionBindingKey: K2 });
    assert.equal(sqliteRotated.status, 200);
    assert.equal((await persistent.turn(makeTurn(K1, 'sqlite-2', 'sqlite-session'))).status, 403);
    assert.equal((await persistent.turn(makeTurn(K2, 'sqlite-3', 'sqlite-session'))).status, 200);
    assert.equal((await persistent.revokeBinding({ learnerId: 'v251-learner', sessionId: 'sqlite-session', sessionBindingKey: K2 })).status, 200);
    const sqliteRevoked = await persistent.turn(makeTurn(K2, 'sqlite-4', 'sqlite-session'));
    assert.equal(sqliteRevoked.status, 403);
    assert.equal(sqliteRevoked.body.error.code, 'session_binding_revoked');
    assert.equal((await persistent.turn(makeTurn(K1, 'sqlite-5', 'sqlite-session'))).body.error.code, 'session_binding_revoked');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('embedding usage normalization/ledger and Phase 2G eligibility/polarity/payload guards', async () => {
  assert.deepEqual(normalizeEmbeddingProviderUsage({ total_tokens: 27 }), {
    source: 'provider_usage', promptTokens: 27, completionTokens: 0, totalTokens: 27, cachedPromptTokens: 0, reasoningTokens: 0,
  });
  assert.equal(normalizeEmbeddingProviderUsage({ input_tokens: 27, total_tokens: 27 }).promptTokens, 27);
  for (const invalid of [null, {}, { total_tokens: -1 }, { total_tokens: 10, prompt_tokens: 11 }, { total_tokens: '27' }]) {
    assert.equal(normalizeEmbeddingProviderUsage(invalid), null);
  }
  assert.equal(extractEmbeddingProviderUsage({ usage: { total_tokens: 9 } }).totalTokens, 9);
  const seen = [];
  const ledger = createProviderUsageLedger();
  const embed = createBailianEmbedder({
    apiKey: 'test', url: 'http://example.invalid/embed', model: 'test-embed', dimension: 2,
    fetchImpl: async () => new Response(JSON.stringify({ output: { embeddings: [{ embedding: [0.5, 0.5] }] }, usage: { total_tokens: 27 } }), { status: 200, headers: { 'content-type': 'application/json' } }),
    onUsage: (usage) => { seen.push(usage); ledger.record({ route: 'memory_semantic', usage }); },
  });
  assert.deepEqual(await embed('hello', new AbortController().signal), [0.5, 0.5]);
  assert.equal(seen.length, 1);
  assert.equal(ledger.summary().byRoute.memory_semantic.totalTokens, 27);
  const throwingUsageEmbedder = createBailianEmbedder({
    apiKey: 'test', url: 'http://example.invalid/embed', model: 'test-embed', dimension: 2,
    fetchImpl: async () => new Response(JSON.stringify({ output: { embeddings: [{ embedding: [1, 0] }] }, usage: { total_tokens: 5 } }), { status: 200 }),
    onUsage: () => { throw new Error('usage callback must be isolated'); },
  });
  assert.deepEqual(await throwingUsageEmbedder('hello', new AbortController().signal), [1, 0]);

  assert.equal(isTutorGenerativeEligible({ intent: 'teach', action: 'ask' }), true);
  assert.equal(isTutorMemoryRecallEligible({ intent: 'teach', action: 'ask' }), false);
  assert.equal(isTutorGenerativeEligible({ intent: 'answer', action: 'hint', answerEvaluationV2: { verdict: 'incorrect' } }), true);
  assert.equal(isTutorGenerativeEligible({ intent: 'answer', action: 'demonstrate', answerEvaluationV2: { verdict: 'partially_correct' } }), true);
  assert.equal(isTutorGenerativeEligible({ intent: 'answer', action: 'encourage', answerEvaluationV2: { verdict: 'incorrect' } }), false);
  assert.equal(isTutorGenerativeEligible({ intent: 'answer', action: 'hint', answerEvaluationV2: { verdict: 'correct' } }), false);
  assert.equal(isTutorGenerativeEligible({ intent: 'answer', action: 'ask', answerEvaluationV2: { verdict: 'uncertain' } }), false);
  assert.equal(isTutorGenerativeEligible({ intent: 'answer', action: 'hint' }), false);
  const validHint = JSON.stringify({ responseText: 'Let us try one small step.', translation: '我们试一个小步骤。' });
  assert.notEqual(parseTutorGenerativeReply(validHint, { expectedVerdict: 'incorrect' }), null);
  assert.equal(parseTutorGenerativeReply(JSON.stringify({ responseText: "That's right! You got it!", translation: '答对了！' }), { expectedVerdict: 'incorrect' }), null);
  assert.equal(parseTutorGenerativeReply(JSON.stringify({ responseText: 'Great job!', translation: '太棒了。' }), { expectedVerdict: 'partially_correct' }), null);
  assert.notEqual(parseTutorGenerativeReply(JSON.stringify({ responseText: "That's right! You got it!", translation: '答对了！' }), { expectedVerdict: 'correct' }), null);

  const checked = validateTutorV2Request(request('banana', 'gen-payload-1'));
  const base = {
    turnId: 'gen-payload-1', action: 'hint', responseText: 'Let us try again.', translation: '我们再试一次。', difficulty: 'easy',
    targetConceptIds: ['word:cat'], expectedEvidence: { evidenceType: 'repeat', expectedConceptId: 'word:cat' }, nextStep: 'ask',
    sourceRefs: [], rationale: 'fixture', phaseTrace: ['observe'], inputType: 'text', intent: 'answer',
    decision: { strategyId: 'answer-incorrect-hint', why: [], retrieval: { requested: false, attempted: false, used: false, reason: 'not_requested', resultCount: 0 }, graph: { matchedConceptIds: [], selectedConceptId: 'word:cat' }, token: { providerCalls: 0, estimatedPromptTokens: 10, sourceExcerptChars: 0, remainingBudget: 2390 } },
    answerEvaluationV2: { policyVersion: 'yaya-tutor-answer-evaluation-v2-v1', verdict: 'incorrect', confidence: null, source: 'deterministic_rule', feedbackAction: 'hint', evidenceEligible: true, reasonCode: 'answer-incorrect-hint' },
    state: { sessionId: 'v251-session', learnerId: 'v251-learner' }, shadow: true,
  };
  const built = buildTutorGenerativeRequest({ request: checked.value, response: base, model: 'fixture-model' });
  const payload = JSON.parse(built.messages[1].content);
  assert.equal(TUTOR_GENERATIVE_V2_POLICY_VERSION, 'yaya-tutor-generative-v2-v2');
  assert.equal(TUTOR_GENERATIVE_V2_PROMPT_VERSION, 'yaya-tutor-generative-v2-prompt-v2');
  assert.deepEqual(payload.answerEvaluation, { verdict: 'incorrect', feedbackAction: 'hint', evidenceEligible: true, confidence: null });
  assert.match(built.messages[0].content, /feedback|反馈极性|不得说孩子答对|incorrect/);
});
