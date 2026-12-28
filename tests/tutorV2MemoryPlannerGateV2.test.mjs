import test from 'node:test';
import assert from 'node:assert/strict';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';

const NOW = new Date('2026-12-28T01:00:00.000Z');
const CONCEPTS = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
  { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
];

function request(text, sessionId, turnId) {
  return {
    learnerId: 'memory-gate-learner',
    sessionId,
    turnId,
    input: { type: 'text', text },
    mode: 'interactive',
    context: { concepts: CONCEPTS, ageMonths: 36 },
  };
}

function createMemorySpy() {
  const item = {
    id: 'mem_gate_1',
    type: 'procedural',
    content: '用一小步和短句提示孩子，不一次给太多信息。',
    matchedBy: ['lexical'],
    score: 0.9,
  };
  const counts = { calls: 0, syncCalls: 0, semanticCalls: 0, submitCalls: 0, lastQuery: null, lastSubmit: null };
  return {
    counts,
    async recallSemantic(input) {
      counts.calls += 1;
      counts.semanticCalls += 1;
      counts.lastQuery = input.query;
      return {
        status: 200,
        body: {
          items: [item],
          reason: 'ok',
          estimatedPromptTokens: 20,
          maxChars: 1200,
          providerCalls: 2,
        },
      };
    },
    recall(input) {
      counts.calls += 1;
      counts.syncCalls += 1;
      counts.lastQuery = input.query;
      return {
        status: 200,
        body: {
          items: [item],
          reason: 'ok',
          estimatedPromptTokens: 20,
          maxChars: 1200,
          providerCalls: 0,
        },
      };
    },
    submitCandidates(payload) {
      counts.submitCalls += 1;
      counts.lastSubmit = payload;
      return {
        status: 200,
        body: {
          outcomes: [{ index: 0, type: 'episodic', outcome: 'created', memoryId: 'mem_candidate_1' }],
          counts: { created: 1, merged: 0, duplicate: 0, conflict: 0, type_disabled: 0, skipped_expired: 0 },
        },
      };
    },
  };
}

function serviceFor(memoryService, flags) {
  return createTutorV2Service((name) => ({
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_MEMORY_V2_ENABLED: '1',
    ...flags,
  }[name]), { memoryService, now: () => NOW });
}

test('without the generative layer, a teach turn skips memory recall entirely while still capturing candidates', async () => {
  const memory = createMemorySpy();
  const service = serviceFor(memory, { YAYA_TUTOR_GENERATIVE_V2_ENABLED: '0' });
  const result = await service.turn(request('教我 apple', 'gate-off', 'gate-off-1'));
  assert.equal(result.status, 200);
  assert.equal(result.body.intent, 'teach');
  assert.equal(result.body.action, 'demonstrate');
  assert.equal(result.body.memoryV2.recall.requested, false);
  assert.equal(result.body.memoryV2.recall.used, false);
  assert.equal(result.body.memoryV2.recall.reason, 'not_needed_turn');
  assert.deepEqual(result.body.memoryV2.recall.items, []);
  assert.equal(result.body.memoryV2.providerCalls, 0);
  assert.deepEqual(result.body.state.memoryIds, []);
  assert.equal(memory.counts.calls, 0, 'no lexical or semantic recall without a consumer');
  assert.equal(memory.counts.semanticCalls, 0);
  assert.equal(memory.counts.syncCalls, 0);
  assert.equal(result.body.contextBundleV2.memory.length, 0);
  assert.equal(result.body.contextBundleV2.counts.memoryCandidates, 0);
  assert.equal(result.body.memoryV2.extraction.attempted, true);
  assert.equal(result.body.memoryV2.extraction.accepted, 1, 'candidate extraction is independent from recall');
  assert.equal(memory.counts.submitCalls, 1);
  assert.equal(result.body.decision.token.providerCalls, 0);
});

test('with the generative layer enabled, only eligible teach/demonstrate|explain turns recall semantic memory', async () => {
  const memory = createMemorySpy();
  const service = serviceFor(memory, { YAYA_TUTOR_GENERATIVE_V2_ENABLED: '1' });
  const taught = await service.turn(request('教我 apple', 'gate-on', 'gate-on-1'));
  assert.equal(taught.status, 200);
  assert.equal(taught.body.action, 'demonstrate');
  assert.equal(taught.body.generationV2.fallbackReason, 'not_configured');
  assert.equal(taught.body.memoryV2.recall.requested, true);
  assert.equal(taught.body.memoryV2.recall.used, true);
  assert.equal(taught.body.memoryV2.recall.reason, 'ok');
  assert.equal(taught.body.memoryV2.recall.resultCount, 1);
  assert.equal(taught.body.memoryV2.recall.items[0].id, 'mem_gate_1');
  assert.equal(taught.body.memoryV2.providerCalls, 2, 'semantic provider calls stay visible only when recall happened');
  assert.deepEqual(taught.body.state.memoryIds, ['mem_gate_1']);
  assert.equal(taught.body.contextBundleV2.memory.length, 1);
  assert.equal(memory.counts.semanticCalls, 1);
  assert.equal(memory.counts.syncCalls, 0);
  assert.match(memory.counts.lastQuery, /教我 apple/);
  assert.equal(taught.body.decision.token.providerCalls, 0);

  const wrong = await service.turn(request('banana', 'gate-on', 'gate-on-2'));
  assert.equal(wrong.status, 200);
  assert.equal(wrong.body.intent, 'answer');
  assert.equal(wrong.body.action, 'hint');
  assert.equal(wrong.body.memoryV2.recall.requested, false);
  assert.equal(wrong.body.memoryV2.recall.reason, 'not_needed_turn');
  assert.deepEqual(wrong.body.memoryV2.recall.items, []);
  assert.deepEqual(wrong.body.state.memoryIds, []);
  assert.equal(wrong.body.memoryV2.providerCalls, 0);
  assert.equal(memory.counts.calls, 1, 'answer turns must not trigger another recall');
  assert.equal(wrong.body.memoryV2.extraction.attempted, true, 'structured answer evidence still yields candidates');
  assert.equal(memory.counts.submitCalls, 2);
  assert.equal(wrong.body.contextBundleV2.memory.length, 0);
  assert.equal(wrong.body.contextBundleV2.counts.memoryCandidates, 0);

  const chat = await service.turn(request('你好', 'gate-chat', 'gate-chat-1'));
  assert.equal(chat.status, 200);
  assert.equal(chat.body.intent, 'chat');
  assert.equal(chat.body.memoryV2.recall.requested, false);
  assert.equal(chat.body.memoryV2.recall.reason, 'not_needed_turn');
  assert.deepEqual(chat.body.memoryV2.recall.items, []);
  assert.equal(chat.body.memoryV2.extraction.attempted, false);
  assert.equal(memory.counts.calls, 1, 'ordinary chat must not trigger memory recall');
});
