import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalDisk, recordingKey, snapshotKey } from '../functions/storage.mjs';

async function temporaryStorage(context) {
  const root = await mkdtemp(join(tmpdir(), 'yaya-storage-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  return { root, storage: new LocalDisk(root) };
}

test('LocalDisk rejects traversal, absolute paths, separators and non-canonical segments', async (context) => {
  const { storage } = await temporaryStorage(context);
  const keys = ['../outside', 'recordings/../../outside', '/absolute', 'recordings//clip.webm', 'recordings/./clip.webm', 'recordings/../clip.webm', 'recordings\\clip.webm', '%2e%2e/clip.webm', 'C:/outside'];
  for (const key of keys) {
    assert.throws(() => storage.pathFor(key), /存储键不合法/, key);
    await assert.rejects(storage.put(key, 'never written'), /存储键不合法/, key);
    await assert.rejects(storage.get(key), /存储键不合法/, key);
  }
  const key = recordingKey('2026-12-19', 'session-1', 'clip-1.webm');
  assert.equal(await storage.get(key), null);
  await storage.put(key, 'audio');
  assert.equal((await storage.get(key)).toString(), 'audio');
  await assert.rejects(storage.get('../outside'), /存储键不合法/);
  assert.equal(snapshotKey('2026-12-19'), 'snapshots/2026-12-19.json');
  assert.throws(() => recordingKey('2026-02-30', 'session', 'clip.webm'), /存储键不合法/);
  assert.throws(() => recordingKey('2026-12-19', '../session', 'clip.webm'), /存储键不合法/);
  assert.throws(() => recordingKey('2026-12-19', 'session', 'clip.mp3'), /存储键不合法/);
});

test('LocalDisk put uses atomic replacement and readers never observe partial content', async (context) => {
  const { storage } = await temporaryStorage(context);
  const key = recordingKey('2026-12-19', 'atomic-session', 'clip.webm');
  const first = Buffer.alloc(128 * 1024, 'a');
  const second = Buffer.alloc(192 * 1024, 'b');
  await storage.put(key, first);
  let writing = true;
  const writer = (async () => {
    for (let index = 0; index < 16; index += 1) await storage.put(key, index % 2 ? first : second);
    writing = false;
  })();
  while (writing) {
    const current = await storage.get(key);
    assert.ok(current?.equals(first) || current?.equals(second), 'reader observed partial or missing content');
  }
  await writer;
  assert.deepEqual((await storage.list('recordings')).map((entry) => entry.key), [key]);
  assert.equal(await storage.sizeOf('recordings'), first.length);
});

test('LocalDisk implements put/get/list/delete/exists/sizeOf with the DATA_DIR default', async (context) => {
  const { root } = await temporaryStorage(context);
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = root;
  context.after(() => {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
  });
  const storage = new LocalDisk();
  const first = recordingKey('2026-12-19', 'session-a', 'one.webm');
  const second = recordingKey('2026-12-18', 'session-b', 'two.webm');
  assert.equal(await storage.exists(first), false);
  assert.equal(await storage.get(first), null);
  assert.equal(await storage.delete(first), false);
  await storage.put(first, 'one');
  await storage.put(second, Buffer.from('three'));
  await storage.put(snapshotKey('2026-12-19'), JSON.stringify({ sessions: 2 }));
  assert.equal(await storage.exists(first), true);
  assert.equal((await storage.get(first)).toString(), 'one');
  assert.equal(await storage.sizeOf(first), 3);
  assert.equal(await storage.sizeOf('recordings'), 8);
  assert.deepEqual((await storage.list('recordings/2026-12-19')).map((entry) => entry.key), [first]);
  assert.equal(await storage.delete(first), true);
  assert.equal(await storage.exists(first), false);
  assert.deepEqual((await storage.list('recordings')).map((entry) => entry.key), [second]);
});
