import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { V2_FEATURE_FLAGS } from '../shared/featureFlags.mjs';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';
import {
  TUTOR_EVALUATOR_V2_MIN_CONFIDENCE,
  TUTOR_EVALUATOR_V2_POLICY_VERSION,
  TUTOR_EVALUATOR_V2_PROMPT_VERSION,
  buildTutorEvaluatorRequest,
  isTutorEvaluatorEligible,
  mapTutorEvaluatorVerdict,
  parseTutorEvaluatorReply,
} from '../shared/tutorEvaluatorV2.ts';
import { applyTutorEvidenceProposal } from '../src/lib/tutorV2Client.ts';
import { emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { createTutorEvaluatorV2 } from '../server/tutorEvaluatorV2.mjs';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import { createProviderUsageLedger } from '../server/providerUsageLedger.mjs';
import { createTutorSessionStore } from '../server/tutorSessionStore.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

const NOW = new Date('2026-12-27T05:00:00.000Z');
const APPLE = { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } };
const READING = {
  conceptId: 'reading:plants-sunlight',
  title: 'Plants need sunlight and water.',
  kind: 'reading',
  labels: { en: 'Plants need sunlight and water.', zh: '植物需要阳光和水。' },
};
const CONCEPTS = [APPLE, READING];
const answerText = 'they make their own food using light';

function makeRequest(text, options = {}) {
  return {
    learnerId: 'evaluator-learner',
    sessionId: options.sessionId ?? 'evaluator-session',
    ...(options.turnId ? { turnId: options.turnId } : {}),
    input: {
      type: options.type ?? 'text',
      text,
      ...(options.confidence !== undefined ? { confidence: options.confidence } : {}),
    },
    mode: 'interactive',
    context: { concepts: CONCEPTS, ageMonths: 36, ...(options.context ?? {}) },
  };
}

async function coreTurn(request, options = {}) {
  const checked = validateTutorV2Request(request);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  return runTutorV2Turn({
    request: checked.value,
    previous: options.previous ?? null,
    retrieve: async () => ({ status: 200, body: { results: [] } }),
    knowledgeEnabled: false,
    now: NOW,
    ...(options.turn ?? {}),
  });
}

function evaluatorInput(overrides = {}) {
  return {
    request: {
      learnerId: 'evaluator-learner',
      sessionId: 'evaluator-session',
      input: { type: 'text', text: answerText },
      context: { concepts: CONCEPTS, ageMonths: 36 },
    },
    pending: {
      conceptId: READING.conceptId,
      expectedEvidenceType: 'recall',
      action: 'ask',
      attempts: 0,
      acceptedTerms: [READING.title],
    },
    targetConceptId: READING.conceptId,
    targetTitle: READING.title,
    ruleOutcome: 'incorrect',
    ...overrides,
  };
}

function modelCallResult(outcome, extra = {}) {
  return {
    info: {
      policyVersion: TUTOR_EVALUATOR_V2_POLICY_VERSION,
      promptVersion: TUTOR_EVALUATOR_V2_PROMPT_VERSION,
      model: 'fixture-evaluator',
      mode: 'model',
      ruleOutcome: 'incorrect',
      attempted: true,
      generated: true,
      fallbackUsed: false,
      providerCalls: 1,
      applied: true,
      verdict: outcome,
      confidence: 0.92,
      feedbackAction: 'praise',
      ...extra,
    },
    applied: true,
    outcome,
  };
}

function chatResponse(content, usage = undefined) {
  return Response.json({
    choices: [{ message: { content } }],
    ...(usage ? { usage } : {}),
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function envFor(overrides = {}) {
  const values = {
    YAYA_TUTOR_V2_ENABLED: overrides.tutor === false ? '0' : '1',
    YAYA_TUTOR_EVALUATOR_V2_ENABLED: overrides.evaluator === false ? '0' : '1',
  };
  return (name) => values[name];
}

test('evaluator builder is eligible only for open-ended rule-unmatched answers and validates strict enum JSON', () => {
  const input = evaluatorInput();
  assert.equal(isTutorEvaluatorEligible(input), true);
  assert.equal(isTutorEvaluatorEligible({ ...input, ruleOutcome: 'partial' }), true);
  assert.equal(isTutorEvaluatorEligible({ ...input, ruleOutcome: 'correct' }), false);
  assert.equal(isTutorEvaluatorEligible({ ...input, pending: { ...input.pending, expectedEvidenceType: 'repeat' } }), false);
  assert.equal(isTutorEvaluatorEligible({ ...input, pending: { ...input.pending, expectedEvidenceType: 'choice' } }), false);
  assert.equal(isTutorEvaluatorEligible({
    ...input,
    request: { ...input.request, input: { type: 'voice_transcript', text: answerText, confidence: 0.2 } },
  }), false, 'low-confidence ASR must ask for repetition, not call semantic evaluation');
  assert.equal(isTutorEvaluatorEligible({
    ...input,
    request: { ...input.request, input: { type: 'voice_transcript', text: answerText, confidence: 0.9 } },
  }), true);
  assert.equal(isTutorEvaluatorEligible({ ...input, request: { ...input.request, input: { type: 'text', text: '  ' } } }), false);

  const built = buildTutorEvaluatorRequest({ ...input, model: 'fixture-model' });
  assert.equal(built.model, 'fixture-model');
  assert.equal(built.response_format.type, 'json_object');
  assert.equal(built.messages.length, 2);
  const payload = JSON.parse(built.messages[1].content);
  assert.equal(payload.task, 'evaluate_open_answer');
  assert.equal(payload.learnerAnswer, answerText);
  assert.equal(payload.target.conceptId, READING.conceptId);
  assert.equal(payload.target.title, READING.title);
  assert.equal(payload.target.kind, 'reading');
  assert.equal(payload.expectedEvidenceType, 'recall');
  assert.equal(payload.ruleOutcome, 'incorrect');
  assert.equal(payload.ageMonths, 36);
  assert.equal('history' in payload, false);
  assert.equal('audio' in payload, false);
  assert.equal('transcript' in payload, false);
  assert.match(built.messages[0].content, /correct/);
  assert.match(built.messages[0].content, /partially_correct/);
  const long = buildTutorEvaluatorRequest({
    ...input,
    request: { ...input.request, input: { type: 'text', text: 'x'.repeat(900) } },
    model: 'fixture-model',
  });
  assert.equal(JSON.parse(long.messages[1].content).learnerAnswer.length, 500);

  assert.deepEqual(parseTutorEvaluatorReply(JSON.stringify({
    verdict: 'partially_correct', errorType: 'incomplete', confidence: 0.8, feedbackAction: 'hint',
  })), {
    verdict: 'partially_correct', errorType: 'incomplete', confidence: 0.8, feedbackAction: 'hint',
  });
  assert.deepEqual(parseTutorEvaluatorReply('```json\n' + JSON.stringify({
    verdict: 'correct', confidence: 0.95, feedbackAction: 'praise',
  }) + '\n```'), {
    verdict: 'correct', confidence: 0.95, feedbackAction: 'praise',
  });
  for (const invalid of [
    '',
    '{broken',
    JSON.stringify({ verdict: 'great', confidence: 0.9, feedbackAction: 'praise' }),
    JSON.stringify({ verdict: 'correct', confidence: 'high', feedbackAction: 'praise' }),
    JSON.stringify({ verdict: 'correct', confidence: 1.2, feedbackAction: 'praise' }),
    JSON.stringify({ verdict: 'correct', confidence: 0.9, feedbackAction: 'ignore_rules' }),
    JSON.stringify({ verdict: 'incorrect', errorType: 'made_up', confidence: 0.9, feedbackAction: 'hint' }),
    JSON.stringify({ verdict: 'correct', confidence: 0.9, feedbackAction: 'praise', extra: true }),
    JSON.stringify({ verdict: 'correct', confidence: 0.9, feedbackAction: 'praise', responseText: 'free text' }),
    null,
  ]) assert.equal(parseTutorEvaluatorReply(invalid), null, String(invalid));
  assert.equal(mapTutorEvaluatorVerdict('correct'), 'correct');
  assert.equal(mapTutorEvaluatorVerdict('partially_correct'), 'partial');
  assert.equal(mapTutorEvaluatorVerdict('incorrect'), 'incorrect');
  assert.equal(mapTutorEvaluatorVerdict('uncertain'), 'uncertain');
  assert.equal(TUTOR_EVALUATOR_V2_MIN_CONFIDENCE, 0.7);
});

test('evaluator provider adapter makes one bounded call, records only real usage, and fails closed', async () => {
  const input = evaluatorInput();
  const calls = [];
  const usages = [];
  const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
  const adapter = createTutorEvaluatorV2({
    config: { apiKey: 'sk-test-evaluator', workspaceId: 'llm-test-workspace', region: 'cn-beijing' },
    model: 'fixture-evaluator',
    timeoutMs: 500,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return chatResponse(JSON.stringify({
        verdict: 'correct', confidence: 0.92, feedbackAction: 'praise',
      }), usage);
    },
    onProviderUsage: (value) => usages.push(value),
  });
  const generated = await adapter.evaluate(input);
  assert.equal(generated.generated, true);
  assert.equal(generated.attempted, true);
  assert.equal(generated.providerCalls, 1);
  assert.equal(generated.fallbackUsed, false);
  assert.equal(generated.verdict, 'correct');
  assert.equal(generated.confidence, 0.92);
  assert.equal(generated.feedbackAction, 'praise');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://llm-test-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-evaluator');
  assert.equal(JSON.stringify(JSON.parse(calls[0].init.body)).includes('audio'), false);
  assert.deepEqual(usages, [{
    source: 'provider_usage', promptTokens: 100, completionTokens: 20,
    totalTokens: 120, cachedPromptTokens: 0, reasoningTokens: 0,
  }]);
  const ledger = createProviderUsageLedger({ now: () => NOW });
  assert.equal(ledger.record({ route: 'tutor_v2_evaluator', usage: usages[0] }), true);
  assert.equal(ledger.summary().byRoute.tutor_v2_evaluator.totalTokens, 120);

  let skippedCalls = 0;
  const skipped = createTutorEvaluatorV2({
    config: { apiKey: 'sk-test', workspaceId: 'llm-test', region: 'cn-beijing' },
    fetchImpl: async () => { skippedCalls += 1; return chatResponse('{}'); },
  });
  const notEligible = await skipped.evaluate({
    ...input, pending: { ...input.pending, expectedEvidenceType: 'repeat' },
  });
  assert.equal(notEligible.attempted, false);
  assert.equal(notEligible.providerCalls, 0);
  assert.equal(notEligible.fallbackReason, 'not_applicable');
  assert.equal(skippedCalls, 0);

  const unconfigured = createTutorEvaluatorV2({
    config: { apiKey: '', workspaceId: '', region: 'cn-beijing' },
    fetchImpl: async () => { skippedCalls += 1; return chatResponse('{}'); },
  });
  const notConfigured = await unconfigured.evaluate(input);
  assert.equal(notConfigured.attempted, false);
  assert.equal(notConfigured.fallbackReason, 'not_configured');
  assert.equal(skippedCalls, 0);

  const base = { apiKey: 'sk-test', workspaceId: 'llm-test', region: 'cn-beijing' };
  const invalidUsages = [];
  const invalid = await createTutorEvaluatorV2({
    config: base,
    fetchImpl: async () => chatResponse('{"verdict":"great"}', usage),
    onProviderUsage: (value) => invalidUsages.push(value),
  }).evaluate(input);
  assert.equal(invalid.attempted, true);
  assert.equal(invalid.providerCalls, 1);
  assert.equal(invalid.generated, false);
  assert.equal(invalid.fallbackReason, 'invalid_output');
  assert.equal(invalidUsages.length, 1, 'real provider usage is still recorded for invalid output');

  const upstream = await createTutorEvaluatorV2({
    config: base,
    fetchImpl: async () => new Response('bad gateway', { status: 502 }),
  }).evaluate(input);
  assert.equal(upstream.attempted, true);
  assert.equal(upstream.providerCalls, 1);
  assert.equal(upstream.fallbackReason, 'upstream_error');

  const preAborted = new AbortController();
  preAborted.abort();
  let abortedCalls = 0;
  const preAbortedResult = await createTutorEvaluatorV2({
    config: base,
    fetchImpl: async () => { abortedCalls += 1; return chatResponse('{}'); },
  }).evaluate({ ...input, signal: preAborted.signal });
  assert.equal(preAbortedResult.fallbackReason, 'cancelled');
  assert.equal(preAbortedResult.providerCalls, 0);
  assert.equal(abortedCalls, 0);

  const hanging = await createTutorEvaluatorV2({
    config: base,
    timeoutMs: 20,
    fetchImpl: async () => new Promise(() => {}),
  }).evaluate(input);
  assert.equal(hanging.fallbackReason, 'timeout');
  assert.equal(hanging.providerCalls, 1);
  assert.equal(hanging.attempted, true);

  const controller = new AbortController();
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  const inFlightPromise = createTutorEvaluatorV2({
    config: base,
    timeoutMs: 5000,
    fetchImpl: async (_url, init) => {
      started();
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    },
  }).evaluate({ ...input, signal: controller.signal });
  await startedPromise;
  controller.abort();
  const inFlight = await inFlightPromise;
  assert.equal(inFlight.fallbackReason, 'cancelled');
  assert.equal(inFlight.providerCalls, 1);
});

test('rule-first core only calls the injected evaluator for eligible open recall and never grants independent mastery', async () => {
  const taught = await coreTurn(makeRequest('教我 Plants need sunlight and water.', { turnId: 'core-teach' }), {
    turn: { turnId: 'core-teach' },
  });
  assert.equal(taught.response.action, 'ask');
  assert.equal(taught.state.pending.expectedEvidenceType, 'recall');

  let calls = 0;
  let received;
  const evaluate = async (input) => {
    calls += 1;
    received = input;
    return modelCallResult('correct');
  };
  const corrected = await coreTurn(makeRequest(answerText, { turnId: 'core-answer' }), {
    previous: taught.state,
    turn: { turnId: 'core-answer', evaluateOpenAnswer: evaluate },
  });
  assert.equal(calls, 1);
  assert.equal(received.ruleOutcome, 'incorrect');
  assert.equal(received.pending.expectedEvidenceType, 'recall');
  assert.equal(received.targetTitle, READING.title);
  assert.equal(corrected.response.intent, 'answer');
  assert.equal(corrected.response.action, 'encourage');
  assert.equal(corrected.response.evidenceProposal.outcome, 'correct');
  assert.equal(corrected.response.evidenceProposal.countsAsCorrectEvidence, true);
  assert.equal(corrected.response.evidenceProposal.independent, false, 'model-graded correct is never independent mastery');
  assert.equal(corrected.response.evidenceProposal.supported, true);
  assert.equal(corrected.state.pending, null);
  assert.equal(corrected.response.nextStep, 'review');
  assert.equal(corrected.response.decision.strategyId, 'answer-correct-model-evaluated');
  assert.equal(corrected.response.decision.token.providerCalls, 1);
  assert.equal(corrected.response.evaluationV2.mode, 'model');
  assert.equal(corrected.response.evaluationV2.applied, true);
  assert.equal(corrected.response.evaluationV2.verdict, 'correct');
  assert.match(corrected.response.responseText, /good way to explain/i);
  const applied = applyTutorEvidenceProposal(emptyEvidenceLedger(), corrected.response.evidenceProposal);
  assert.equal(applied.applied, true);
  assert.equal(applied.event.kind, 'selection');
  assert.equal(applied.event.independent, false);
  assert.equal(applied.event.supported, true);
  assert.equal(JSON.stringify(corrected.state).includes(answerText), false);

  let skippedCalls = 0;
  const shouldNotRun = async () => { skippedCalls += 1; return modelCallResult('correct'); };
  const repeatTeach = await coreTurn(makeRequest('教我 apple', { turnId: 'repeat-teach', sessionId: 'repeat-session' }), {
    turn: { turnId: 'repeat-teach' },
  });
  const repeatWrong = await coreTurn(makeRequest('banana', { turnId: 'repeat-answer', sessionId: 'repeat-session' }), {
    previous: repeatTeach.state,
    turn: { turnId: 'repeat-answer', evaluateOpenAnswer: shouldNotRun },
  });
  assert.equal(repeatWrong.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(repeatWrong.response.evaluationV2, undefined);
  assert.equal(skippedCalls, 0, 'word repeat uses the rule Evaluator only');
  assert.equal(repeatWrong.response.decision.token.providerCalls, 0);

  const lowAsr = await coreTurn(makeRequest(answerText, {
    turnId: 'asr-open', type: 'voice_transcript', confidence: 0.2,
  }), {
    previous: taught.state,
    turn: { turnId: 'asr-open', evaluateOpenAnswer: shouldNotRun },
  });
  assert.equal(lowAsr.response.evidenceProposal.outcome, 'uncertain');
  assert.equal(lowAsr.response.decision.strategyId, 'answer-asr-uncertain-confirm');
  assert.equal(lowAsr.response.evaluationV2, undefined);
  assert.equal(skippedCalls, 0, 'low-confidence ASR is never sent to the semantic evaluator');

  const exact = await coreTurn(makeRequest(READING.title, { turnId: 'rule-correct' }), {
    previous: taught.state,
    turn: { turnId: 'rule-correct', evaluateOpenAnswer: shouldNotRun },
  });
  assert.equal(exact.response.evidenceProposal.outcome, 'correct');
  assert.equal(exact.response.evaluationV2, undefined);
  assert.equal(skippedCalls, 0, 'rule match never calls the model');

  let uncertainCalls = 0;
  const uncertain = await coreTurn(makeRequest(answerText, { turnId: 'uncertain-answer' }), {
    previous: taught.state,
    turn: {
      turnId: 'uncertain-answer',
      strategyV2: true,
      evaluateOpenAnswer: async () => {
        uncertainCalls += 1;
        return modelCallResult('uncertain', { verdict: 'uncertain', confidence: 0.8 });
      },
    },
  });
  assert.equal(uncertainCalls, 1);
  assert.equal(uncertain.response.evidenceProposal.outcome, 'uncertain');
  assert.equal(uncertain.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(uncertain.response.action, 'ask');
  assert.equal(uncertain.response.decision.strategyId, 'answer-evaluator-uncertain-confirm');
  assert.equal(uncertain.state.pending.attempts, 0);
  assert.equal(uncertain.state.pending.conceptId, READING.conceptId);
  assert.equal(uncertain.response.strategyV2.errorType, 'uncertain_evaluation');
  assert.equal(uncertain.response.strategyV2.nextStrategy, 'confirm_repeat');

  const thrown = await coreTurn(makeRequest(answerText, { turnId: 'throwing-answer' }), {
    previous: taught.state,
    turn: { turnId: 'throwing-answer', evaluateOpenAnswer: async () => { throw new Error('boom'); } },
  });
  assert.equal(thrown.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(thrown.response.action, 'hint');
  assert.equal(thrown.response.evaluationV2, undefined);
});

test('service evaluator flag is default-off, requires an adapter, falls back safely, and uses existing replay idempotency', async () => {
  const evaluatorInputValue = evaluatorInput();
  let providerCalls = 0;
  const successContent = JSON.stringify({ verdict: 'correct', confidence: 0.92, feedbackAction: 'praise' });
  const adapter = createTutorEvaluatorV2({
    config: { apiKey: 'sk-test-evaluator', workspaceId: 'llm-test-workspace', region: 'cn-beijing' },
    fetchImpl: async () => {
      providerCalls += 1;
      return chatResponse(successContent, { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
    },
  });
  async function answerAfterTeach(service, sessionId, suffix = 'a') {
    const taught = await service.turn(makeRequest('教我 Plants need sunlight and water.', { sessionId, turnId: `${sessionId}-t` }));
    assert.equal(taught.status, 200);
    assert.equal(taught.body.decision.strategyId, 'teach-graph-reading');
    return service.turn(makeRequest(answerText, { sessionId, turnId: `${sessionId}-${suffix}` }));
  }

  const flagOff = createTutorV2Service(envFor({ evaluator: false }), {
    now: () => NOW, evaluateOpenAnswer: adapter.evaluate,
  });
  const offAnswer = await answerAfterTeach(flagOff, 'flag-off');
  assert.equal(providerCalls, 0);
  assert.equal(offAnswer.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(offAnswer.body.evaluationV2, undefined);
  assert.equal(offAnswer.body.decision.token.providerCalls, 0);

  const noAdapter = createTutorV2Service(envFor(), { now: () => NOW });
  const missing = await answerAfterTeach(noAdapter, 'no-adapter');
  assert.equal(missing.body.evaluationV2.mode, 'rule_fallback');
  assert.equal(missing.body.evaluationV2.fallbackReason, 'not_configured');
  assert.equal(missing.body.evaluationV2.applied, false);
  assert.equal(missing.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(missing.body.decision.token.providerCalls, 0);

  const withAdapter = createTutorV2Service(envFor(), {
    now: () => NOW, evaluateOpenAnswer: adapter.evaluate,
  });
  const corrected = await answerAfterTeach(withAdapter, 'with-adapter');
  assert.equal(providerCalls, 1);
  assert.equal(corrected.status, 200);
  assert.equal(corrected.body.evidenceProposal.outcome, 'correct');
  assert.equal(corrected.body.evidenceProposal.independent, false);
  assert.equal(corrected.body.evidenceProposal.supported, true);
  assert.equal(corrected.body.state.pending, null);
  assert.equal(corrected.body.evaluationV2.mode, 'model');
  assert.equal(corrected.body.evaluationV2.applied, true);
  assert.equal(corrected.body.evaluationV2.verdict, 'correct');
  assert.equal(corrected.body.evaluationV2.confidence, 0.92);
  assert.equal(corrected.body.evaluationV2.feedbackAction, 'praise');
  assert.equal(corrected.body.evaluationV2.ruleOutcome, 'incorrect');
  assert.equal(corrected.body.decision.token.providerCalls, 1);
  assert.equal(JSON.stringify(corrected.body.state).includes(answerText), false);

  let invalidCalls = 0;
  const invalidAdapter = createTutorEvaluatorV2({
    config: { apiKey: 'sk-test', workspaceId: 'llm-test', region: 'cn-beijing' },
    fetchImpl: async () => { invalidCalls += 1; return chatResponse('{"verdict":"great"}'); },
  });
  const invalidService = createTutorV2Service(envFor(), { now: () => NOW, evaluateOpenAnswer: invalidAdapter.evaluate });
  const invalid = await answerAfterTeach(invalidService, 'invalid-output');
  assert.equal(invalidCalls, 1);
  assert.equal(invalid.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(invalid.body.evaluationV2.fallbackReason, 'invalid_output');
  assert.equal(invalid.body.evaluationV2.providerCalls, 1);
  assert.equal(invalid.body.decision.token.providerCalls, 1);

  let lowCalls = 0;
  const lowAdapter = createTutorEvaluatorV2({
    config: { apiKey: 'sk-test', workspaceId: 'llm-test', region: 'cn-beijing' },
    fetchImpl: async () => {
      lowCalls += 1;
      return chatResponse(JSON.stringify({ verdict: 'correct', confidence: 0.4, feedbackAction: 'praise' }));
    },
  });
  const lowService = createTutorV2Service(envFor(), { now: () => NOW, evaluateOpenAnswer: lowAdapter.evaluate });
  const low = await answerAfterTeach(lowService, 'low-confidence');
  assert.equal(lowCalls, 1);
  assert.equal(low.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(low.body.evaluationV2.mode, 'rule_fallback');
  assert.equal(low.body.evaluationV2.fallbackReason, 'low_confidence');
  assert.equal(low.body.evaluationV2.applied, false);
  assert.equal(low.body.evaluationV2.confidence, 0.4);
  assert.equal(low.body.decision.token.providerCalls, 1);

  assert.equal(evaluatorInputValue.pending.expectedEvidenceType, 'recall');
  const root = mkdtempSync(join(tmpdir(), 'yaya-evaluator-v2-'));
  let store = null;
  try {
    store = createTutorSessionStore({ dbPath: join(root, 'tutor-sessions.sqlite3') });
    let replayCalls = 0;
    const replayAdapter = createTutorEvaluatorV2({
      config: { apiKey: 'sk-test', workspaceId: 'llm-test', region: 'cn-beijing' },
      fetchImpl: async () => { replayCalls += 1; return chatResponse(successContent); },
    });
    const env = {
      YAYA_TUTOR_V2_ENABLED: '1', YAYA_TUTOR_EVALUATOR_V2_ENABLED: '1', YAYA_TUTOR_SESSION_V2_ENABLED: '1',
    };
    const persistent = createTutorV2Service((name) => env[name], {
      now: () => NOW, sessionStore: store, evaluateOpenAnswer: replayAdapter.evaluate,
    });
    const session = 'idem-evaluator';
    const taught = await persistent.turn(makeRequest('教我 Plants need sunlight and water.', { sessionId: session, turnId: 'idem-t' }));
    assert.equal(taught.status, 200);
    const request = makeRequest(answerText, { sessionId: session, turnId: 'idem-a' });
    const first = await persistent.turn(request);
    const replay = await persistent.turn(request);
    assert.equal(first.status, 200);
    assert.equal(replay.status, 200);
    assert.equal(replayCalls, 1, 'replaying the completed turn must not call the evaluator again');
    assert.deepEqual(replay.body, first.body);
    assert.equal(first.body.evidenceProposal.outcome, 'correct');
  } finally {
    try { store?.close(); } catch { /* best effort */ }
    rmSync(root, { recursive: true, force: true });
  }
});

test('Node teaching turn wires the default-off evaluator flag and degrades to rules without provider config', { timeout: 60_000 }, async (t) => {
  let child = null;
  t.after(async () => {
    if (!child || child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await Promise.race([exited, delay(3000)]);
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await Promise.race([once(child, 'exit'), delay(1000)]);
    }
  });
  const port = await freePort();
  const env = { ...process.env };
  for (const key of Object.values(V2_FEATURE_FLAGS)) env[key] = '0';
  Object.assign(env, {
    PORT: String(port),
    HOST: '127.0.0.1',
    APP_PASSPHRASE: '',
    ADMIN_PASSWORD: '',
    DASHSCOPE_API_KEY: '',
    DASHSCOPE_WORKSPACE_ID: '',
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_TUTOR_EVALUATOR_V2_ENABLED: '1',
  });
  child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  let config = null;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${base}/api/config`);
      if (response.ok) { config = await response.json(); break; }
    } catch { /* not ready yet */ }
    await delay(100);
  }
  assert.ok(config, `test server did not become ready: ${output.slice(-1000)}`);
  assert.equal(config.v2Features.tutor, true);
  assert.equal(config.v2Features.tutorEvaluator, true);
  const post = async (text, sessionId, turnId) => fetch(`${base}/api/teaching/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ ...makeRequest(text, { sessionId, turnId }), learnerId: 'local-learner' }),
  });
  const taught = await post('教我 Plants need sunlight and water.', 'node-evaluator', 'node-eval-teach');
  assert.equal(taught.status, 200, await taught.clone().text());
  const taughtBody = await taught.json();
  assert.equal(taughtBody.action, 'ask');
  assert.equal(taughtBody.state.pending.expectedEvidenceType, 'recall');
  const answered = await post(answerText, 'node-evaluator', 'node-eval-answer');
  assert.equal(answered.status, 200, await answered.clone().text());
  const body = await answered.json();
  assert.equal(body.intent, 'answer');
  assert.equal(body.evidenceProposal.outcome, 'incorrect');
  assert.equal(body.evaluationV2.mode, 'rule_fallback');
  assert.equal(body.evaluationV2.fallbackReason, 'not_configured');
  assert.equal(body.evaluationV2.applied, false);
  assert.equal(body.evaluationV2.providerCalls, 0);
  assert.equal(body.decision.token.providerCalls, 0);
});
