import test from 'node:test';
import assert from 'node:assert/strict';
import { RECORDING_QUEUE_LIMIT, RecordingUploadQueue } from '../src/lib/recordingQueue.ts';

function memoryStore() {
  const items = new Map();
  return {
    items,
    async all() { return [...items.values()]; },
    async put(item) { items.set(item.id, structuredClone(item)); },
    async delete(id) { items.delete(id); },
    async clear() { items.clear(); },
  };
}

function input(id, overrides = {}) {
  return {
    id, key: `recordings/2026-12-19/session_test/${id}.webm`, date: '2026-12-19', sessionId: 'session_test', clip: `${id}.webm`,
    consentVersion: 1, acceptedAt: '2026-12-19T00:00:00.000Z', blob: new Blob([new Uint8Array([1])]), createdAt: 0,
    ...overrides,
  };
}

test('recording queue refuses new clips at its count limit without deleting older clips', async () => {
  const store = memoryStore();
  const queue = new RecordingUploadQueue(store, () => 0);
  for (let index = 0; index < RECORDING_QUEUE_LIMIT; index += 1) await queue.enqueue(input(`clip_${index}`));
  await assert.rejects(queue.enqueue(input('overflow')), /队列已满/);
  assert.equal(store.items.size, RECORDING_QUEUE_LIMIT);
  assert.equal(store.items.has('clip_0'), true);
});

test('recording queue retries transient failures with backoff and deletes only after upload succeeds', async () => {
  const store = memoryStore();
  let now = 1_000;
  const queue = new RecordingUploadQueue(store, () => now);
  await queue.enqueue(input('retry'));
  let attempts = 0;
  const first = await queue.flush(async () => { attempts += 1; throw new Error('offline'); });
  assert.equal(first.retrying, 1);
  assert.equal(store.items.get('retry').attempts, 1);
  assert.equal(store.items.get('retry').nextAttemptAt, 2_000);
  const early = await queue.flush(async () => { attempts += 1; });
  assert.equal(early.uploaded, 0);
  assert.equal(attempts, 1);
  now = 2_000;
  const uploaded = await queue.flush(async () => { attempts += 1; });
  assert.equal(uploaded.uploaded, 1);
  assert.equal(store.items.size, 0);
});

test('permanent upload errors remain pending until a manual retry', async () => {
  const store = memoryStore();
  const queue = new RecordingUploadQueue(store, () => 0);
  await queue.enqueue(input('permanent'));
  const permanent = new Error('bad request');
  permanent.retryable = false;
  const failed = await queue.flush(async () => { throw permanent; });
  assert.equal(failed.failed, 1);
  assert.equal(store.items.get('permanent').nextAttemptAt, Number.MAX_SAFE_INTEGER);
  await queue.retryNow();
  assert.equal(store.items.get('permanent').nextAttemptAt, 0);
  assert.equal(store.items.get('permanent').attempts, 0);
});

test('scoped queue deletion removes sprite clips while preserving tutor clips', async () => {
  const store = memoryStore();
  const queue = new RecordingUploadQueue(store, () => 0);
  await queue.enqueue(input('cry', { sessionId: 'sprite_one', key: 'recordings/2026-12-19/sprite_one/cry.webm', clip: 'cry.webm', source: 'sprite' }));
  await queue.enqueue(input('speech'));
  await queue.deleteWhere((item) => item.sessionId.startsWith('sprite_'));
  assert.deepEqual([...store.items.keys()], ['speech']);
});
