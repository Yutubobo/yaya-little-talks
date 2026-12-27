import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUTOR_TRACE_V2_POLICY_VERSION,
  buildTutorTraceV2,
} from '../shared/tutorTraceV2.ts';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';

const NOW = new Date('2026-12-27T14:00:00.000Z');
const CONCEPTS = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
];

function makeRequest(text, overrides = {}) {
  return {
    learnerId: 'trace-private-learner',
    sessionId: 'trace-session',
    turnId: 'trace-turn-1',
    input: { type: 'text', text },
    mode: 'interactive',
    context: { concepts: CONCEPTS, ageMonths: 36 },
    ...overrides,
  };
}

function responseWith(overrides = {}) {
  return {
    turnId: 'trace-turn-1',
    state: { sessionId: 'trace-session', learnerId: 'trace-private-learner' },
    decision: {
      strategyId: 'teach-graph-word',
      retrieval: { attempted: true, used: true, resultCount: 1, requested: true, reason: 'ok' },
    },
    evidenceProposal: { id: 'trace-turn-1:word:apple:exposure' },
    generationV2: { providerCalls: 1 },
    evaluationV2: { providerCalls: 1 },
    contextBundleV2: { policyVersion: 'yaya-tutor-context-bundle-v2-v1' },
    ...overrides,
  };
}

test('trace builder derives deterministic request→plan→retrieval→model→evaluation→evidence IDs without raw learner ID', () => {
  const built = buildTutorTraceV2(responseWith());
  assert.equal(built.policyVersion, TUTOR_TRACE_V2_POLICY_VERSION);
  assert.equal(built.requestId, 'trace-turn-1');
  assert.equal(built.sessionId, 'trace-session');
  assert.equal(built.turnId, 'trace-turn-1');
  assert.match(built.learnerRef, /^learner:[0-9a-f]{16}$/);
  assert.equal(built.learnerRef.includes('trace-private-learner'), false);
  assert.equal(built.planId, 'trace-turn-1:plan:teach-graph-word');
  assert.equal(built.retrievalId, 'trace-turn-1:retrieval');
  assert.deepEqual(built.modelCallIds, ['trace-turn-1:model:generative', 'trace-turn-1:model:evaluator']);
  assert.equal(built.evaluationId, 'trace-turn-1:evaluation');
  assert.equal(built.evidenceId, 'trace-turn-1:word:apple:exposure');
  assert.equal(built.contextBundlePolicyVersion, 'yaya-tutor-context-bundle-v2-v1');
  assert.equal(built.providerCalls, 2);
  assert.equal(built.containsRawInput, false);
  assert.deepEqual(built, buildTutorTraceV2(responseWith()));
  assert.equal(buildTutorTraceV2(responseWith(), { requestId: 'http-request-42' }).requestId, 'http-request-42');

  const empty = buildTutorTraceV2(responseWith({
    decision: { strategyId: 'chat-small-talk', retrieval: { attempted: false, used: false, resultCount: 0, requested: false, reason: 'not_needed_chat' } },
    evidenceProposal: undefined,
    generationV2: { providerCalls: 0 },
    evaluationV2: undefined,
    contextBundleV2: undefined,
  }));
  assert.equal(empty.retrievalId, null);
  assert.deepEqual(empty.modelCallIds, []);
  assert.equal(empty.evaluationId, null);
  assert.equal(empty.evidenceId, null);
  assert.equal(empty.contextBundlePolicyVersion, null);
  assert.equal(empty.providerCalls, 0);
});

test('Tutor V2 service attaches traceV2 to real turns and keeps all linked IDs consistent with the response', async () => {
  let knowledgeCalls = 0;
  const knowledgeService = {
    async search() {
      knowledgeCalls += 1;
      return { status: 200, body: { results: [], generationId: 'gen-trace', latencyMs: 1 } };
    },
  };
  let generateCalls = 0;
  const generateTutorReply = async ({ response }) => {
    generateCalls += 1;
    return {
      model: 'fixture-trace-model', attempted: true, providerCalls: 1, generated: true,
      responseText: 'Look! This is an apple. Say apple!',
      translation: '看！这是苹果。说 apple！',
    };
  };
  const env = (name) => ({
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_TUTOR_GENERATIVE_V2_ENABLED: '1',
    YAYA_KNOWLEDGE_V2_ENABLED: '1',
  }[name]);
  const service = createTutorV2Service(env, {
    now: () => NOW, knowledgeService, generateTutorReply,
  });
  const result = await service.turn(makeRequest('教我 apple'));
  assert.equal(result.status, 200);
  assert.equal(knowledgeCalls, 1);
  assert.equal(generateCalls, 1);
  assert.equal(result.body.generationV2.providerCalls, 1);
  assert.equal(result.body.decision.retrieval.attempted, true);
  const trace = result.body.traceV2;
  assert.equal(trace.turnId, result.body.turnId);
  assert.equal(trace.sessionId, result.body.state.sessionId);
  assert.equal(trace.planId, `${result.body.turnId}:plan:${result.body.decision.strategyId}`);
  assert.equal(trace.retrievalId, `${result.body.turnId}:retrieval`);
  assert.deepEqual(trace.modelCallIds, [`${result.body.turnId}:model:generative`]);
  assert.equal(trace.evidenceId, result.body.evidenceProposal.id);
  assert.equal(trace.contextBundlePolicyVersion, result.body.contextBundleV2.policyVersion);
  assert.equal(trace.providerCalls, 1);
  assert.equal(trace.containsRawInput, false);
  assert.equal(JSON.stringify(trace).includes('trace-private-learner'), false);
  assert.equal(JSON.stringify(trace).includes('教我 apple'), false);
});
