import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createHandler } from '../functions/handler.mjs';
import worker from '../functions/worker.mjs';
import { config as netlifyRecordingConfig } from '../netlify/functions/recordings.mjs';

const passphrase = 'family-recording-test-passphrase-2026';
const clipPath = '/functions/v1/app/recordings/2026-12-19/session_test/clip_1.webm';
const auth = { 'X-App-Passphrase': passphrase };

function recordingHandler(storage) {
  return createHandler((name) => ({
    APP_PASSPHRASE: passphrase,
    DEPLOYMENT_MODE: 'netlify',
  }[name]), async () => {
    throw new Error('录音接口不应调用百炼。');
  }, { recordingStorage: storage });
}

function memoryStorage() {
  const files = new Map();
  return {
    files,
    async put(key, bytes) { files.set(key, new Uint8Array(bytes)); },
    async get(key) { return files.get(key) || null; },
    async list(prefix = '') {
      return [...files.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, bytes]) => ({ key, size: bytes.byteLength, modifiedAt: '2026-12-19T00:00:00.000Z' }))
        .sort((a, b) => a.key.localeCompare(b.key));
    },
    async delete(key) { return files.delete(key); },
  };
}

test('recording handler round-trips WebM, lists metadata and deletes all without absolute paths', async () => {
  const storage = memoryStorage();
  const handler = recordingHandler(storage);
  const uploaded = await handler(new Request(`https://example.com${clipPath}`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'audio/webm;codecs=opus' },
    body: new Uint8Array([1, 2, 3, 4]),
  }));
  assert.equal(uploaded.status, 201);
  assert.deepEqual(await uploaded.json(), { key: 'recordings/2026-12-19/session_test/clip_1.webm', size: 4 });

  const catalog = await handler(new Request('https://example.com/functions/v1/app/recordings', { headers: auth }));
  const data = await catalog.json();
  assert.equal(catalog.status, 200);
  assert.equal(data.totalBytes, 4);
  assert.equal(data.limitBytes, 5 * 1024 ** 3);
  assert.equal(data.overLimit, false);
  assert.equal(data.recordings[0].clip, 'clip_1.webm');
  assert.equal(JSON.stringify(data).includes(tmpdir()), false);

  const playback = await handler(new Request(`https://example.com${clipPath}`, { headers: auth }));
  assert.equal(playback.status, 200);
  assert.equal(playback.headers.get('content-type'), 'audio/webm');
  assert.equal(playback.headers.get('cache-control'), 'no-store');
  assert.deepEqual(new Uint8Array(await playback.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));

  const deleted = await handler(new Request('https://example.com/functions/v1/app/recordings', { method: 'DELETE', headers: auth }));
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { deleted: 1 });
  assert.equal(storage.files.size, 0);
  const missing = await handler(new Request(`https://example.com${clipPath}`, { headers: auth }));
  assert.equal(missing.status, 404);
});

test('sprite deletion scope removes only sprite clips and rejects unknown scopes', async () => {
  const storage = memoryStorage();
  const handler = recordingHandler(storage);
  await storage.put('recordings/2026-12-19/sprite_one/cry.webm', new Uint8Array([1]));
  await storage.put('recordings/2026-12-19/session_one/speech.webm', new Uint8Array([2]));
  const invalid = await handler(new Request('https://example.com/functions/v1/app/recordings?scope=unknown', { method: 'DELETE', headers: auth }));
  assert.equal(invalid.status, 400);
  assert.equal(storage.files.size, 2);
  const response = await handler(new Request('https://example.com/functions/v1/app/recordings?scope=sprite', { method: 'DELETE', headers: auth }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { deleted: 1 });
  assert.deepEqual([...storage.files.keys()], ['recordings/2026-12-19/session_one/speech.webm']);
});

test('recording routes fail closed before storage access without a valid passphrase', async () => {
  let accesses = 0;
  const storage = memoryStorage();
  const guardedStorage = new Proxy(storage, {
    get(target, property) {
      if (['get', 'put', 'list', 'delete'].includes(property)) accesses += 1;
      return Reflect.get(target, property);
    },
  });
  const handler = recordingHandler(guardedStorage);
  for (const headers of [{}, { 'X-App-Passphrase': 'incorrect-recording-passphrase' }]) {
    const response = await handler(new Request('https://example.com/functions/v1/app/recordings', { headers }));
    assert.equal(response.status, 401);
  }
  const unconfigured = createHandler(() => undefined, undefined, { recordingStorage: guardedStorage });
  const disabled = await unconfigured(new Request('https://example.com/functions/v1/app/recordings'));
  assert.equal(disabled.status, 503);
  assert.match((await disabled.json()).error, /家庭访问口令/);
  assert.equal(accesses, 0);

  const cloud = recordingHandler(null);
  const unavailable = await cloud(new Request('https://example.com/functions/v1/app/recordings', { headers: auth }));
  assert.equal(unavailable.status, 503);
  assert.match((await unavailable.json()).error, /本机录音存储/);
});

test('recording routes reject traversal, unsupported media, empty and oversized uploads', async () => {
  const storage = memoryStorage();
  const handler = recordingHandler(storage);
  for (const path of [
    '/functions/v1/app/recordings/2026-12-19/%2E%2E/clip.webm',
    '/functions/v1/app/recordings/2026-12-19/session/..%2Fother.webm',
    '/functions/v1/app/recordings/not-a-date/session/clip.webm',
  ]) {
    const response = await handler(new Request(`https://example.com${path}`, { headers: auth }));
    assert.equal(response.status, 400);
  }
  const unsupported = await handler(new Request(`https://example.com${clipPath}`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/mp4' }, body: new Uint8Array([1]),
  }));
  assert.equal(unsupported.status, 415);
  const empty = await handler(new Request(`https://example.com${clipPath}`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/webm' }, body: new Uint8Array(),
  }));
  assert.equal(empty.status, 400);
  const declared = await handler(new Request(`https://example.com${clipPath}`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'audio/webm', 'Content-Length': String(8 * 1024 ** 2 + 1) },
    body: new Uint8Array([1]),
  }));
  assert.equal(declared.status, 413);
  const streamed = await handler(new Request(`https://example.com${clipPath}`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/webm' }, body: new Uint8Array(8 * 1024 ** 2 + 1),
  }));
  assert.equal(streamed.status, 413);
  assert.equal(storage.files.size, 0);
});

test('recording deployment wrappers declare an independent limit stricter than talk', async () => {
  assert.deepEqual(netlifyRecordingConfig.path, ['/functions/v1/app/recordings', '/functions/v1/app/recordings/*']);
  assert.deepEqual(netlifyRecordingConfig.rateLimit, { windowLimit: 12, windowSize: 60, aggregateBy: ['ip', 'domain'] });
  const keys = [];
  const env = {
    APP_PASSPHRASE: passphrase,
    YAYA_RECORDING_LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: true }; } },
  };
  const response = await worker.fetch(new Request('https://example.com/functions/v1/app/recordings/2026-12-19/session/clip.webm', {
    headers: { ...auth, 'CF-Connecting-IP': '203.0.113.20' },
  }), env);
  assert.equal(response.status, 503);
  assert.deepEqual(keys, ['203.0.113.20']);
  const missing = await worker.fetch(new Request('https://example.com/functions/v1/app/recordings', { headers: auth }), { APP_PASSPHRASE: passphrase });
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /限流/);
});

test('Express applies the same recording authentication, binary, traversal and rate-limit contract', async (context) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yaya-recording-routes-'));
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  reservation.close();
  await once(reservation, 'close');

  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_PASSPHRASE: passphrase,
      DASHSCOPE_API_KEY: '',
      DASHSCOPE_WORKSPACE_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(dataDir, { recursive: true, force: true });
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      if ((await fetch(`${base}/api/config`)).ok) {
        ready = true;
        break;
      }
    } catch {
      // 等待测试服务器开始监听。
    }
    await delay(100);
  }
  assert.equal(ready, true, output);

  const anonymous = await fetch(`${base}/api/recordings`);
  assert.equal(anonymous.status, 401);
  const uploaded = await fetch(`${base}/api/recordings/2026-12-19/session_test/clip_1.webm`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/webm' }, body: new Uint8Array([5, 6, 7]),
  });
  assert.equal(uploaded.status, 201, await uploaded.text());
  const playback = await fetch(`${base}/api/recordings/2026-12-19/session_test/clip_1.webm`, { headers: auth });
  assert.equal(playback.status, 200);
  assert.equal(playback.headers.get('cache-control'), 'no-store');
  assert.deepEqual(new Uint8Array(await playback.arrayBuffer()), new Uint8Array([5, 6, 7]));
  const traversal = await fetch(`${base}/api/recordings/2026-12-19/%2E%2E/clip.webm`, { headers: auth });
  assert.equal(traversal.status, 400);
  const tooLarge = await fetch(`${base}/api/recordings/2026-12-19/session_test/large.webm`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'audio/webm' }, body: new Uint8Array(8 * 1024 ** 2 + 1),
  });
  assert.equal(tooLarge.status, 413);
  assert.match((await tooLarge.json()).error, /8 MiB/);
  const deleted = await fetch(`${base}/api/recordings`, { method: 'DELETE', headers: auth });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { deleted: 1 });

  for (let index = 0; index < 12; index += 1) {
    await fetch(`${base}/api/recordings`, { headers: auth });
  }
  const limited = await fetch(`${base}/api/recordings`, { headers: auth });
  assert.equal(limited.status, 429);
});
