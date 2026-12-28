import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createMemoryHandlers, createMemoryService } from '../server/memoryService.mjs';
import { isV2FeatureEnabled, V2_FEATURE_FLAGS } from '../shared/featureFlags.mjs';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'yaya-memory-semantic-'));
  const dbPath = join(root, 'memory.sqlite3');
  const services = [];
  const envFor = (overrides = {}) => (name) => ({
    YAYA_MEMORY_V2_ENABLED: '1',
    YAYA_MEMORY_SEMANTIC_V2_ENABLED: '1',
    YAYA_MEMORY_DB_PATH: dbPath,
    ...overrides,
  }[name]);
  const open = (overrides = {}, serviceOptions = {}) => {
    const service = createMemoryService(envFor(overrides), {
      cwd: root, now: () => new Date('2026-12-27T12:00:00.000Z'), ...serviceOptions,
    });
    services.push(service);
    return service;
  };
  t.after(() => {
    for (const service of services) service.close?.();
    rmSync(root, { recursive: true, force: true });
  });
  return { dbPath, open, envFor };
}

function addConfirmed(service, learnerId, content) {
  const submitted = service.submitCandidates({
    learnerId,
    sessionId: 'semantic-session',
    candidates: [{
      type: 'procedural',
      content,
      confidence: 0.85,
      importance: 0.8,
      sourceEvidenceIds: ['evt-semantic-1'],
    }],
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const id = submitted.body.outcomes[0].memoryId;
  const confirmed = service.update({ id, learnerId, status: 'confirmed' });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return id;
}

test('Memory semantic recall is a separate default-off flag requiring Memory V2', () => {
  assert.equal(V2_FEATURE_FLAGS.memorySemantic, 'YAYA_MEMORY_SEMANTIC_V2_ENABLED');
  assert.equal(isV2FeatureEnabled('memorySemantic', {}), false);
  assert.equal(isV2FeatureEnabled('memory', {}), false);
  assert.equal(isV2FeatureEnabled('memorySemantic', { YAYA_MEMORY_SEMANTIC_V2_ENABLED: '1' }), true);
});

test('semantic recall finds a synonym-like memory, caches embeddings, stays learner-scoped, and removes vectors on delete', async () => {
  const harness = setup(test);
  const query = '视觉和音乐的学习方式';
  const contentA = '喜欢用图片和儿歌学习';
  const contentB = '喜欢在安静的地方阅读故事';
  const contentC = '另一个学习者的图片和儿歌偏好';
  const vectors = new Map([
    [query, [1, 0, 0, 0]],
    [contentA, [0.99, 0.1, 0, 0]],
    [contentB, [0, 1, 0, 0]],
    [contentC, [1, 0, 0, 0]],
    ['阅读故事', [0, 1, 0, 0]],
  ]);
  const calls = [];
  const embedText = async (text) => {
    calls.push(text);
    if (!vectors.has(text)) throw new Error(`unexpected_embed:${text}`);
    return vectors.get(text);
  };
  const options = { embedText, semanticModel: 'test-semantic-v1', semanticMinSimilarity: 0.8 };
  const service = harness.open({}, options);
  const idA = addConfirmed(service, 'learner-a', contentA);
  const idB = addConfirmed(service, 'learner-a', contentB);
  const idC = addConfirmed(service, 'learner-b', contentC);
  assert.equal(calls.length, 0, 'semantic embedding must not happen until recall');

  const first = await service.recallSemantic({ learnerId: 'learner-a', query, limit: 3, sessionId: 'semantic-session' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.reason, 'ok');
  assert.equal(first.body.count, 1);
  assert.equal(first.body.items[0].id, idA);
  assert.equal(first.body.items[0].matchedBy.includes('semantic'), true);
  assert.equal(first.body.semantic.enabled, true);
  assert.equal(first.body.semantic.used, true);
  assert.equal(first.body.semantic.model, 'test-semantic-v1');
  assert.equal(first.body.semantic.candidateCount, 2);
  assert.equal(first.body.semantic.embeddedCount, 2);
  assert.equal(first.body.semantic.matchedCount, 1);
  assert.equal(first.body.providerCalls, 3);
  assert.equal(calls[0], query);
  assert.deepEqual(calls.slice(1).sort(), [contentA, contentB].sort());
  assert.equal(first.body.items.some((item) => item.id === idC), false, 'other learner memory must not leak');
  assert.equal(first.body.items.some((item) => item.id === idB), false, 'below-threshold memory is not injected');

  const second = await service.recallSemantic({ learnerId: 'learner-a', query, limit: 3 });
  assert.equal(second.status, 200);
  assert.equal(second.body.items[0].id, idA);
  assert.equal(second.body.semantic.embeddedCount, 0);
  assert.equal(second.body.providerCalls, 1, 'cached memory vectors must not be re-embedded');
  assert.equal(calls.length, 4);
  assert.equal(calls[3], query);

  // HTTP handler awaits the semantic path and returns the same metadata.
  const app = express();
  app.use(express.json({ limit: '32kb' }));
  app.post('/api/memory/recall', createMemoryHandlers(service).recall);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  try {
    const address = server.address();
    const httpResult = await fetch(`http://127.0.0.1:${address.port}/api/memory/recall`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learnerId: 'learner-a', query, limit: 3 }),
    });
    assert.equal(httpResult.status, 200);
    const httpBody = await httpResult.json();
    assert.equal(httpBody.items[0].id, idA);
    assert.equal(httpBody.semantic.used, true);
    assert.equal(httpBody.providerCalls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const otherLearner = await service.recallSemantic({ learnerId: 'learner-b', query });
  assert.equal(otherLearner.status, 200);
  assert.deepEqual(otherLearner.body.items.map((item) => item.id), [idC]);
  assert.equal(JSON.stringify(otherLearner.body.items).includes(idA), false);

  const removed = service.remove({ id: idA, learnerId: 'learner-a' });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const afterDelete = await service.recallSemantic({ learnerId: 'learner-a', query });
  assert.equal(afterDelete.status, 200);
  assert.equal(afterDelete.body.count, 0);
  assert.equal(afterDelete.body.reason, 'no_match');
  assert.equal(afterDelete.body.semantic.matchedCount, 0);
  const raw = new DatabaseSync(harness.dbPath);
  try {
    const remaining = raw.prepare('SELECT count(*) AS count FROM memory_embeddings WHERE memory_id = ?').get(idA);
    assert.equal(Number(remaining.count), 0, 'deleting a memory must cascade-delete its semantic vector');
    assert.equal(Number(raw.prepare('SELECT count(*) AS count FROM memory_embeddings WHERE memory_id = ?').get(idB).count), 1);
  } finally {
    raw.close();
  }
});

test('semantic recall falls back to lexical results when embeddings fail and is inert when its flag is off', async () => {
  const harness = setup(test);
  const content = '喜欢在安静的地方阅读故事';
  const options = {
    embedText: async () => { throw new Error('embedding_service_down'); },
    semanticModel: 'test-semantic-v1',
    semanticMinSimilarity: 0.8,
  };
  const service = harness.open({}, options);
  addConfirmed(service, 'learner-a', content);
  const lexicalFallback = await service.recallSemantic({ learnerId: 'learner-a', query: '阅读故事' });
  assert.equal(lexicalFallback.status, 200);
  assert.equal(lexicalFallback.body.items.length, 1);
  assert.equal(lexicalFallback.body.items[0].matchedBy.includes('lexical') || lexicalFallback.body.items[0].matchedBy.includes('structured'), true);
  assert.equal(lexicalFallback.body.items[0].matchedBy.includes('semantic'), false);
  assert.equal(lexicalFallback.body.semantic.enabled, true);
  assert.equal(lexicalFallback.body.semantic.used, false);
  assert.equal(lexicalFallback.body.semantic.reason, 'embedding_unavailable');
  assert.equal(lexicalFallback.body.providerCalls, 1);

  let offCalls = 0;
  const offService = harness.open({ YAYA_MEMORY_SEMANTIC_V2_ENABLED: '0' }, {
    embedText: async () => { offCalls += 1; return [1, 0]; },
  });
  const off = await offService.recallSemantic({ learnerId: 'learner-a', query: '阅读故事' });
  assert.equal(off.status, 200);
  assert.equal(off.body.items.length, 1);
  assert.equal(off.body.semantic, undefined);
  assert.equal(off.body.providerCalls, 0);
  assert.equal(offCalls, 0);
});
