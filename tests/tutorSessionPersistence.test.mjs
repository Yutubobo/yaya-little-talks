import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { V2_FEATURE_FLAGS, isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { validateTutorV2Request } from '../shared/tutorV2.ts';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import {
  TUTOR_SESSION_TTL_MS,
  createTutorSessionStore,
  hashTutorRequest,
} from '../server/tutorSessionStore.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const now = new Date('2026-12-26T12:00:00.000Z');
const concepts = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
  { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
];

function makeRequest(text, overrides = {}) {
  return {
    learnerId: 'local-learner',
    sessionId: 'session-a',
    input: { type: 'text', text },
    mode: 'interactive',
    context: { courseId: 'demo-course', concepts, ageMonths: 23 },
    ...overrides,
  };
}

function envFor({ tutor = true, session = true, generative = false } = {}) {
  const values = {
    YAYA_TUTOR_V2_ENABLED: tutor ? '1' : '0',
    YAYA_TUTOR_SESSION_V2_ENABLED: session ? '1' : '0',
    YAYA_TUTOR_GENERATIVE_V2_ENABLED: generative ? '1' : '0',
  };
  return (name) => values[name];
}

function tempStore(t) {
  const root = mkdtempSync(join(tmpdir(), 'yaya-tutor-session-'));
  const dbPath = join(root, 'tutor-sessions.sqlite3');
  let store = createTutorSessionStore({ dbPath });
  t.after(() => {
    try { store?.close(); } catch { /* already closed */ }
    rmSync(root, { recursive: true, force: true });
  });
  return {
    dbPath,
    get store() { return store; },
    close() { store?.close(); store = null; },
    reopen() { store = createTutorSessionStore({ dbPath }); return store; },
  };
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

test('tutor session store persists state, completed turns, request hashes and optimistic versions', (t) => {
  assert.equal(isV2FeatureEnabled('tutorSession', {}), false);
  assert.equal(TUTOR_SESSION_TTL_MS, 24 * 60 * 60 * 1000);
  const hash = hashTutorRequest({ b: [2, 3], a: 1, nested: { z: 'x', y: 'y' } });
  assert.equal(hash, hashTutorRequest({ nested: { y: 'y', z: 'x' }, a: 1, b: [2, 3] }));
  assert.notEqual(hash, hashTutorRequest({ b: [2, 3], a: 2, nested: { z: 'x', y: 'y' } }));
  assert.match(hash, /^[a-f0-9]{64}$/);

  const fixture = tempStore(t);
  let store = fixture.store;
  const at = new Date('2026-12-26T01:00:00.000Z');
  const expiresAt = new Date(at.getTime() + TUTOR_SESSION_TTL_MS).toISOString();
  const state = {
    sessionId: 'session-a', learnerId: 'local-learner', schemaVersion: 2, turnCount: 1,
    pending: null, lastAction: 'demonstrate', lastDifficulty: 'easy',
  };
  const response = { turnId: 'turn-1', action: 'demonstrate', responseText: 'This is apple.', state };
  const claim = store.claimTurn({
    learnerId: 'local-learner', sessionId: 'session-a', turnId: 'turn-1', requestHash: hash, now: at,
  });
  assert.equal(claim.status, 'claimed');
  assert.deepEqual(store.completeTurn({
    learnerId: 'local-learner', sessionId: 'session-a', turnId: 'turn-1', requestHash: hash,
    state, response, expectedStateVersion: 0, expiresAt, now: at,
  }), { ok: true, stateVersion: 1 });
  const existing = store.claimTurn({
    learnerId: 'local-learner', sessionId: 'session-a', turnId: 'turn-1', requestHash: hash, now: at,
  });
  assert.equal(existing.status, 'existing');
  assert.equal(existing.record.status, 'completed');
  assert.equal(existing.record.requestHash, hash);
  assert.deepEqual(existing.record.response, response);
  assert.equal(existing.record.sequence, 1);
  assert.equal(store.countSessions(), 1);
  const loaded = store.loadSession('local-learner', 'session-a', new Date(at.getTime() + 1));
  assert.equal(loaded.stateVersion, 1);
  assert.deepEqual(loaded.state, state);
  assert.equal(loaded.expiresAt, expiresAt);
  assert.equal(store.loadSession('other-learner', 'session-a', at), null);
  assert.equal(store.loadSession('local-learner', 'other-session', at), null);

  const conflictHash = hashTutorRequest({ turnId: 'turn-2', input: 'different' });
  assert.equal(store.claimTurn({
    learnerId: 'local-learner', sessionId: 'session-a', turnId: 'turn-2',
    requestHash: conflictHash, now: at,
  }).status, 'claimed');
  const stale = store.completeTurn({
    learnerId: 'local-learner', sessionId: 'session-a', turnId: 'turn-2', requestHash: conflictHash,
    state: { ...state, turnCount: 2 }, response: { ...response, turnId: 'turn-2' },
    expectedStateVersion: 0, expiresAt, now: at,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'session_conflict');
  assert.equal(store.failTurn({
    learnerId: 'local-learner', sessionId: 'session-a', turnId: 'turn-2',
    requestHash: conflictHash, errorCode: 'session_conflict', now: at,
  }), true);
  const failed = store.claimTurn({
    learnerId: 'local-learner', sessionId: 'session-a', turnId: 'turn-2', requestHash: conflictHash, now: at,
  });
  assert.equal(failed.status, 'existing');
  assert.equal(failed.record.status, 'failed');
  assert.equal(failed.record.errorCode, 'session_conflict');
  assert.equal(store.loadSession('local-learner', 'session-a', at).stateVersion, 1, 'failed turns do not change state');
  assert.equal(store.loadSession('local-learner', 'session-a', new Date(Date.parse(expiresAt) + 1)), null, 'expired session is not resumed');

  store.close();
  const db = new DatabaseSync(fixture.dbPath);
  assert.equal(Number(db.prepare('PRAGMA user_version').get()?.user_version), 1);
  db.close();
  store = fixture.reopen();
  const reopened = store.loadSession('local-learner', 'session-a', at);
  assert.equal(reopened.stateVersion, 1);
  assert.deepEqual(reopened.state, state);
  store.close();
});

test('Tutor session flag is default-off, requires Tutor V2, and enabled-without-store fails closed', async (t) => {
  const fixture = tempStore(t);
  const offService = createTutorV2Service(envFor({ tutor: true, session: false }), {
    now: () => now,
    sessionStore: fixture.store,
  });
  const off = await offService.turn(makeRequest('教我 apple'));
  assert.equal(off.status, 200);
  assert.equal(offService.sessionCount(), 1);
  assert.equal(fixture.store.countSessions(), 0, 'flag-off path must not write the SQLite session store');

  const flagAlone = createTutorV2Service(envFor({ tutor: false, session: true }), {
    now: () => now,
    sessionStore: fixture.store,
  });
  const denied = await flagAlone.turn(makeRequest('教我 apple'));
  assert.equal(denied.status, 503);
  assert.equal(denied.body.error.code, 'tutor_disabled');
  assert.equal(fixture.store.countSessions(), 0);

  const missingStore = createTutorV2Service(envFor({ tutor: true, session: true }), { now: () => now });
  const unavailable = await missingStore.turn(makeRequest('教我 apple'));
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.error.code, 'tutor_session_unavailable');

  const valid = validateTutorV2Request(makeRequest('教我 apple', { turnId: 'client-turn-1' }));
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  assert.equal(valid.value.turnId, 'client-turn-1');
  for (const turnId of ['', ' has space', 'x'.repeat(161), 'bad\nid', 'a/b']) {
    assert.equal(validateTutorV2Request(makeRequest('教我 apple', { turnId })).ok, false, JSON.stringify(turnId));
  }
});

test('persisted Tutor V2 session and completed turn replay survive restart without raw request text or duplicate model calls', async (t) => {
  const fixture = tempStore(t);
  const env = envFor({ tutor: true, session: true, generative: true });
  let generatorCalls = 0;
  let sequence = 0;
  const generatedText = 'Look! This is an apple. Say apple!';
  const generatedTranslation = '看！这是苹果。说 apple！';
  const generateTutorReply = async () => {
    generatorCalls += 1;
    sequence += 1;
    await delay(5);
    return {
      attempted: true, providerCalls: 1, generated: true, fallbackUsed: false,
      model: 'fake-session-model', responseText: generatedText, translation: generatedTranslation,
      marker: sequence,
    };
  };
  const privateRequest = makeRequest('教我 apple 私密原话', { turnId: 'turn-1' });
  let service = createTutorV2Service(env, {
    now: () => now,
    sessionStore: fixture.store,
    generateTutorReply,
  });
  const first = await service.turn(privateRequest);
  assert.equal(first.status, 200);
  assert.equal(first.body.turnId, 'turn-1');
  assert.equal(first.body.intent, 'teach');
  assert.equal(first.body.action, 'demonstrate');
  assert.equal(first.body.generationV2.mode, 'model', 'generative flag-on metadata still works with persistence');
  assert.equal(first.body.decision.token.providerCalls, 1);
  assert.equal(generatorCalls, 1);
  assert.equal(fixture.store.loadSession('local-learner', 'session-a', now).stateVersion, 1);

  const replay = await service.turn(privateRequest);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, first.body);
  assert.equal(generatorCalls, 1, 'duplicate completed turnId must not call the model again');
  assert.equal(fixture.store.loadSession('local-learner', 'session-a', now).stateVersion, 1);

  fixture.close();
  fixture.reopen();
  service = createTutorV2Service(env, {
    now: () => now,
    sessionStore: fixture.store,
    generateTutorReply,
  });
  const replayAfterRestart = await service.turn(privateRequest);
  assert.equal(replayAfterRestart.status, 200);
  assert.deepEqual(replayAfterRestart.body, first.body);
  assert.equal(generatorCalls, 1, 'replay after restart must not call the model again');
  const secondRequest = makeRequest('apple', { turnId: 'turn-2' });
  const second = await service.turn(secondRequest);
  assert.equal(second.status, 200);
  assert.equal(second.body.turnId, 'turn-2');
  assert.equal(second.body.intent, 'answer');
  assert.equal(second.body.evidenceProposal.outcome, 'correct');
  assert.equal(second.body.state.turnCount, 2, 'restarted service resumes previous pending state');
  assert.equal(second.body.state.pending, null);
  assert.equal(generatorCalls, 1, 'answer turns are not eligible for generative rewrite');
  assert.equal(fixture.store.loadSession('local-learner', 'session-a', now).stateVersion, 2);

  fixture.close();
  const db = new DatabaseSync(fixture.dbPath);
  const stateRows = db.prepare('SELECT state_json FROM tutor_sessions').all();
  const turnRows = db.prepare('SELECT request_hash, response_json FROM tutor_turns WHERE response_json IS NOT NULL').all();
  const stored = JSON.stringify({ stateRows, turnRows });
  assert.equal(stored.includes('私密原话'), false, 'raw request text must not be stored; only request hashes and bounded responses');
  assert.equal(turnRows.length, 2);
  assert.equal(turnRows.every((row) => /^[a-f0-9]{64}$/.test(String(row.request_hash))), true);
  db.close();
});

test('same-session concurrent turns are serialized; duplicate turnId calls model once and conflicting payload returns 409', async (t) => {
  const fixture = tempStore(t);
  let generatorCalls = 0;
  const service = createTutorV2Service(envFor({ tutor: true, session: true, generative: true }), {
    now: () => now,
    sessionStore: fixture.store,
    generateTutorReply: async () => {
      generatorCalls += 1;
      await delay(25);
      return {
        attempted: true, providerCalls: 1, generated: true, fallbackUsed: false,
        model: 'fake-concurrent-model',
        responseText: 'Look! This is an apple. Say apple!',
        translation: '看！这是苹果。说 apple！',
      };
    },
  });
  const request = makeRequest('教我 apple', { turnId: 'concurrent-turn-1' });
  const [left, right] = await Promise.all([service.turn(request), service.turn(request)]);
  assert.equal(left.status, 200);
  assert.equal(right.status, 200);
  assert.deepEqual(left.body, right.body);
  assert.equal(generatorCalls, 1, 'the second concurrent duplicate must replay, not call the model');
  assert.equal(left.body.state.turnCount, 1);
  assert.equal(fixture.store.loadSession('local-learner', 'session-a', now).stateVersion, 1);

  const conflictRequest = makeRequest('apple', { turnId: 'concurrent-turn-1' });
  const conflict = await service.turn(conflictRequest);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'turn_id_conflict');
  assert.equal(generatorCalls, 1);
  assert.equal(fixture.store.loadSession('local-learner', 'session-a', now).stateVersion, 1);
  assert.equal((await service.turn(request)).status, 200, 'original request still replays after a conflicting attempt');

  const next = await service.turn(makeRequest('apple', { turnId: 'concurrent-turn-2' }));
  assert.equal(next.status, 200);
  assert.equal(next.body.turnId, 'concurrent-turn-2');
  assert.equal(next.body.state.turnCount, 2);
});

test('Node Tutor V2 session persistence survives restart through the real HTTP handler and temp SQLite path', { timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'yaya-tutor-session-http-'));
  const dbPath = join(root, 'sessions.sqlite3');
  let child = null;
  const stop = async () => {
    if (!child || child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await Promise.race([exited, delay(3000)]);
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await Promise.race([once(child, 'exit'), delay(1000)]);
    }
    child = null;
  };
  t.after(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });
  const start = async () => {
    const port = await freePort();
    const env = { ...process.env };
    for (const key of Object.values(V2_FEATURE_FLAGS)) env[key] = '0';
    Object.assign(env, {
      PORT: String(port), HOST: '127.0.0.1', APP_PASSPHRASE: '', ADMIN_PASSWORD: '',
      DASHSCOPE_API_KEY: '', DASHSCOPE_WORKSPACE_ID: '',
      YAYA_TUTOR_V2_ENABLED: '1', YAYA_TUTOR_SESSION_V2_ENABLED: '1',
      YAYA_TUTOR_SESSION_DB_PATH: dbPath,
    });
    child = spawn(process.execPath, ['server/index.mjs'], {
      cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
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
    assert.equal(config.v2Features.tutorSession, true);
    assert.equal(config.v2Features.tutorGenerative, false);
    return base;
  };
  const turn = async (base, body) => {
    const response = await fetch(`${base}/api/teaching/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };

  let base = await start();
  const request = makeRequest('教我 apple', { turnId: 'http-turn-1' });
  const first = await turn(base, request);
  assert.equal(first.turnId, 'http-turn-1');
  assert.equal(first.state.turnCount, 1);
  assert.equal((await turn(base, request)).state.turnCount, 1, 'HTTP replay returns the original turn state');
  await stop();

  base = await start();
  const replay = await turn(base, request);
  assert.deepEqual(replay, first);
  const second = await turn(base, makeRequest('apple', { turnId: 'http-turn-2' }));
  assert.equal(second.turnId, 'http-turn-2');
  assert.equal(second.state.turnCount, 2);
  assert.equal(second.intent, 'answer');
  assert.equal(existsSync(dbPath), true);
});
