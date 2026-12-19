import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalDisk, recordingKey, snapshotKey } from '../functions/storage.mjs';
import { RECORDING_LIMIT_BYTES, cleanupRecordings, deleteAllRecordings, recordingCatalog, scheduleRecordingCleanup } from '../functions/recordingMaintenance.mjs';

async function storageContext(context) {
  const root = await mkdtemp(join(tmpdir(), 'yaya-recordings-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  return new LocalDisk(root);
}

test('cleanup deletes only recordings older than 30 days and preserves snapshots', async (context) => {
  const storage = await storageContext(context);
  const expired = recordingKey('2026-11-18', 'old-session', 'old.webm');
  const boundary = recordingKey('2026-11-19', 'boundary-session', 'boundary.webm');
  const current = recordingKey('2026-12-19', 'new-session', 'new.webm');
  await storage.put(expired, 'old');
  await storage.put(boundary, 'boundary');
  await storage.put(current, 'new');
  await storage.put(snapshotKey('2026-11-01'), '{}');
  const result = await cleanupRecordings(storage, new Date('2026-12-19T12:00:00.000Z'));
  assert.deepEqual(result, { cutoff: '2026-11-19', deleted: 1, deletedBytes: 3 });
  assert.equal(await storage.exists(expired), false);
  assert.equal(await storage.exists(boundary), true);
  assert.equal(await storage.exists(current), true);
  assert.equal(await storage.exists(snapshotKey('2026-11-01')), true);
});

test('catalog reports the 5 GiB parent warning without allocating large files', async () => {
  const key = recordingKey('2026-12-19', 'large-session', 'large.webm');
  const storage = { list: async () => [{ key, size: RECORDING_LIMIT_BYTES + 1, modifiedAt: '2026-12-19T00:00:00.000Z' }] };
  const catalog = await recordingCatalog(storage);
  assert.equal(catalog.totalBytes, RECORDING_LIMIT_BYTES + 1);
  assert.equal(catalog.overLimit, true);
  assert.equal(catalog.limitBytes, RECORDING_LIMIT_BYTES);
  assert.equal(catalog.recordings[0].sessionId, 'large-session');
  assert.equal(JSON.stringify(catalog).includes(process.cwd()), false);
});

test('deleteAllRecordings removes every clip but not snapshots', async (context) => {
  const storage = await storageContext(context);
  await storage.put(recordingKey('2026-12-19', 'one', 'a.webm'), 'a');
  await storage.put(recordingKey('2026-12-19', 'two', 'b.webm'), 'b');
  await storage.put(snapshotKey('2026-12-19'), '{}');
  assert.equal(await deleteAllRecordings(storage), 2);
  assert.deepEqual((await storage.list('recordings')), []);
  assert.equal(await storage.exists(snapshotKey('2026-12-19')), true);
});

test('sprite scoped deletion preserves tutor clips and snapshots', async (context) => {
  const storage = await storageContext(context);
  const sprite = recordingKey('2026-12-19', 'sprite_one', 'cry.webm');
  const tutor = recordingKey('2026-12-19', 'session_one', 'speech.webm');
  await storage.put(sprite, 'cry');
  await storage.put(tutor, 'speech');
  await storage.put(snapshotKey('2026-12-19'), '{}');
  assert.equal(await deleteAllRecordings(storage, 'sprite_'), 1);
  assert.equal(await storage.exists(sprite), false);
  assert.equal(await storage.exists(tutor), true);
  assert.equal(await storage.exists(snapshotKey('2026-12-19')), true);
});

test('daily cleanup chains one-shot timeouts and can be stopped', async (context) => {
  const storage = await storageContext(context);
  await storage.put(recordingKey('2026-11-18', 'old', 'old.webm'), 'old');
  let now = new Date('2026-12-19T12:00:00.000Z');
  const scheduled = [];
  const errors = [];
  const task = scheduleRecordingCleanup(storage, {
    now: () => now,
    setTimeout: (callback, delay) => {
      scheduled.push({ callback, delay });
      return scheduled.length;
    },
    onError: (error) => errors.push(error),
  });
  await task.ready;
  assert.equal(scheduled.length, 1);
  assert.ok(scheduled[0].delay > 0);
  assert.deepEqual(await storage.list('recordings'), []);

  now = new Date('2026-12-20T03:00:00.000Z');
  await scheduled[0].callback();
  assert.equal(scheduled.length, 2);
  task.stop();
  await scheduled[1].callback();
  assert.equal(scheduled.length, 2);
  assert.deepEqual(errors, []);
});
