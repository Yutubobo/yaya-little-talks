import test from 'node:test';
import assert from 'node:assert/strict';
import { createLatencyLedger } from '../server/latencyLedger.mjs';
import { createKnowledgeSearchHandler } from '../server/knowledgeProxy.mjs';
import { createTutorV2Handler } from '../server/tutorV2Service.mjs';

test('server latency ledger is bounded, content-free and reports nearest-rank P50/P95 per route', () => {
  let tick = 0;
  const ledger = createLatencyLedger({
    maxSamples: 5,
    now: () => new Date(Date.parse('2026-12-26T10:00:00.000Z') + tick++ * 1000),
  });
  assert.equal(ledger.record({ route: 'plan', status: 200, durationMs: 10 }), false);
  assert.equal(ledger.record({ route: 'knowledge_search', status: 200, durationMs: Number.NaN }), false);
  assert.equal(ledger.record({ route: 'knowledge_search', status: 200, durationMs: -1 }), false);
  assert.equal(ledger.record({ route: 'knowledge_search', status: 99, durationMs: 10 }), false);
  for (const [durationMs, status] of [[10, 200], [20, 200], [30, 200], [40, 503], [50, 200], [60, 200]]) {
    assert.equal(ledger.record({ route: 'knowledge_search', status, durationMs }), true);
  }
  let summary = ledger.summary();
  assert.equal(summary.source, 'server_latency');
  assert.equal(summary.unit, 'ms');
  assert.equal(summary.measured, true);
  assert.equal(summary.totals.samples, 6);
  assert.equal(summary.totals.droppedSamples, 1);
  assert.deepEqual(summary.totals.byRoute.knowledge_search, { samples: 6, errorCount: 1 });
  assert.equal(summary.window.maxSamples, 5);
  assert.equal(summary.window.sampleCount, 5);
  assert.equal(summary.window.droppedSamples, 1);
  assert.equal(summary.window.lastAt, '2026-12-26T10:00:05.000Z');
  assert.deepEqual(summary.window.byRoute.knowledge_search, {
    samples: 5, errorCount: 1, p50Ms: 40, p95Ms: 60, maxMs: 60, meanMs: 40,
  });
  assert.deepEqual(summary.window.byRoute.tutor_v2_turn, {
    samples: 0, errorCount: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null,
  });
  const raw = JSON.stringify(summary);
  for (const forbidden of ['apple', 'utterance', 'transcript', 'apiKey', 'workspaceId']) {
    assert.equal(raw.includes(forbidden), false);
  }

  assert.equal(ledger.record({ route: 'tutor_v2_turn', status: 200, durationMs: 100 }), true);
  summary = ledger.summary();
  assert.equal(summary.totals.samples, 7);
  assert.equal(summary.totals.droppedSamples, 2);
  assert.equal(summary.window.sampleCount, 5);
  assert.deepEqual(summary.totals.byRoute.tutor_v2_turn, { samples: 1, errorCount: 0 });
  assert.deepEqual(summary.window.byRoute.tutor_v2_turn, {
    samples: 1, errorCount: 0, p50Ms: 100, p95Ms: 100, maxMs: 100, meanMs: 100,
  });
  assert.deepEqual(summary.window.byRoute.knowledge_search, {
    samples: 4, errorCount: 1, p50Ms: 40, p95Ms: 60, maxMs: 60, meanMs: 45,
  });
  ledger.clear();
  summary = ledger.summary();
  assert.equal(summary.totals.samples, 0);
  assert.deepEqual(summary.totals.byRoute, {});
  assert.equal(summary.window.sampleCount, 0);
  assert.equal(summary.window.lastAt, null);
});

test('knowledge search handler reports measured latency/status without changing its body or swallowing errors', async () => {
  const body = { results: [], generationId: 'gen-latency', latencyMs: 2.5, fallbackMode: 'none' };
  const samples = [];
  let statusCode = 0;
  let sent = null;
  const res = {
    status(code) { statusCode = code; return this; },
    json(value) { sent = value; return this; },
  };
  const handler = createKnowledgeSearchHandler(() => ({}), {
    service: {
      search: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { status: 200, body };
      },
    },
    onResult: (sample) => samples.push(sample),
  });
  await handler({ body: { query: 'apple' } }, res);
  assert.equal(statusCode, 200);
  assert.deepEqual(sent, body);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].status, 200);
  assert.ok(samples[0].durationMs >= 5);

  const throwing = createKnowledgeSearchHandler(() => ({}), {
    service: { search: async () => { throw new Error('boom'); } },
    onResult: (sample) => samples.push(sample),
  });
  await assert.rejects(() => throwing({ body: {} }, res), /boom/);
  assert.equal(samples[1].status, 500);
  assert.ok(samples[1].durationMs >= 0);

  const callbackBreaking = createKnowledgeSearchHandler(() => ({}), {
    service: { search: async () => ({ status: 200, body }) },
    onResult: () => { throw new Error('metrics unavailable'); },
  });
  let healthyStatus = 0;
  await callbackBreaking({ body: {} }, { status(code) { healthyStatus = code; return this; }, json() { return this; } });
  assert.equal(healthyStatus, 200);
});

test('server latency ledger exposes optional real knowledge stage windows without inventing missing stages', () => {
  const ledger = createLatencyLedger();
  assert.equal(ledger.record({
    route: 'knowledge_search', status: 200, durationMs: 10,
    stages: { lexicalMs: 1, embeddingMs: 2, totalMs: 3 },
  }), true);
  assert.equal(ledger.record({
    route: 'knowledge_search', status: 503, durationMs: 20,
    stages: { lexicalMs: 3, rerankMs: -5, embeddingMs: '2', totalMs: 5 },
  }), true);
  assert.equal(ledger.record({ route: 'tutor_v2_turn', status: 200, durationMs: 7, stages: { lexicalMs: 100 } }), true);
  const summary = ledger.summary();
  assert.equal(summary.stages.tutor_v2_turn, undefined);
  assert.deepEqual(summary.stages.knowledge_search.lexical, {
    samples: 2, p50Ms: 1, p95Ms: 3, maxMs: 3, meanMs: 2,
  });
  assert.deepEqual(summary.stages.knowledge_search.embedding, {
    samples: 1, p50Ms: 2, p95Ms: 2, maxMs: 2, meanMs: 2,
  });
  assert.deepEqual(summary.stages.knowledge_search.rerank, {
    samples: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null,
  });
  assert.equal(summary.stages.knowledge_search.total.samples, 2);
  assert.match(summary.note, /never estimated/);
});

test('tutor V2 handler reports measured latency/status without breaking its response path', async () => {
  const samples = [];
  const handler = createTutorV2Handler({ turn: async () => ({ status: 200, body: { ok: true, action: 'clarify' } }) }, {
    onResult: (sample) => samples.push(sample),
  });
  const res = {
    writableEnded: false,
    headersSent: false,
    statusCode: 0,
    body: null,
    on() {},
    off() {},
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await handler({ body: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, action: 'clarify' });
  assert.equal(samples.length, 1);
  assert.equal(samples[0].status, 200);
  assert.ok(samples[0].durationMs >= 0);

  const failing = createTutorV2Handler({ turn: async () => { throw new Error('boom'); } }, {
    onResult: (sample) => samples.push(sample),
  });
  const errorRes = {
    writableEnded: false,
    headersSent: false,
    statusCode: 0,
    body: null,
    on() {},
    off() {},
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await failing({ body: {} }, errorRes);
  assert.equal(errorRes.statusCode, 500);
  assert.equal(samples.length, 2);
  assert.equal(samples[1].status, 500);
  assert.ok(samples[1].durationMs >= 0);
});
