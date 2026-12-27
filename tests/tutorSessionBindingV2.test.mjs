import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { V2_FEATURE_FLAGS, isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { validateTutorV2Request } from '../shared/tutorV2.ts';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import {
  TUTOR_SESSION_TTL_MS,
  TUTOR_SESSION_SCHEMA_VERSION,
  createTutorSessionStore,
  hashTutorSessionBinding,
} from '../server/tutorSessionStore.mjs';

const NOW = new Date('2026-12-26T12:00:00.000Z');
const KEY_A = 'tutor-bind-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY_B = 'tutor-bind-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const concepts = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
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

function envFor({ tutor = true, session = false, binding = true } = {}) {
  const values = {
    YAYA_TUTOR_V2_ENABLED: tutor ? '1' : '0',
    YAYA_TUTOR_SESSION_V2_ENABLED: session ? '1' : '0',
    YAYA_TUTOR_SESSION_BINDING_V2_ENABLED: binding ? '1' : '0',
  };
  return (name) => values[name];
}

test('sessionBindingKey is an optional validated request field and the binding flag defaults off', () => {
  assert.equal(V2_FEATURE_FLAGS.tutorSessionBinding, 'YAYA_TUTOR_SESSION_BINDING_V2_ENABLED');
  assert.equal(isV2FeatureEnabled('tutorSessionBinding', {}), false);
  assert.equal(isV2FeatureEnabled('tutorSessionBinding', { YAYA_TUTOR_SESSION_BINDING_V2_ENABLED: '1' }), true);

  const withKey = validateTutorV2Request(makeRequest('教我 apple', { sessionBindingKey: KEY_A }));
  assert.equal(withKey.ok, true, JSON.stringify(withKey.errors));
  assert.equal(withKey.value.sessionBindingKey, KEY_A);

  const withoutKey = validateTutorV2Request(makeRequest('教我 apple'));
  assert.equal(withoutKey.ok, true, JSON.stringify(withoutKey.errors));
  assert.equal('sessionBindingKey' in withoutKey.value, false);

  for (const sessionBindingKey of ['', 'short', 'has space', 'x'.repeat(129), 'bad/key', 42, null]) {
    const checked = validateTutorV2Request(makeRequest('教我 apple', { sessionBindingKey }));
    assert.equal(checked.ok, false, JSON.stringify(sessionBindingKey));
    assert.equal(checked.errors.includes('sessionBindingKey_invalid'), true);
  }
});

test('binding flag requires a matching per-session capability in the in-memory Tutor V2 path', async () => {
  const service = createTutorV2Service(envFor({ tutor: true, session: false, binding: true }), { now: () => NOW });

  const missing = await service.turn(makeRequest('教我 apple'));
  assert.equal(missing.status, 403);
  assert.equal(missing.body.error.code, 'session_binding_required');
  assert.equal(service.sessionCount(), 0);
  assert.equal('responseText' in missing.body, false);

  const first = await service.turn(makeRequest('教我 apple', { sessionBindingKey: KEY_A }));
  assert.equal(first.status, 200);
  assert.equal(first.body.state.turnCount, 1);

  const wrong = await service.turn(makeRequest('apple', { sessionBindingKey: KEY_B }));
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error.code, 'session_binding_mismatch');

  const noKeyAgain = await service.turn(makeRequest('apple'));
  assert.equal(noKeyAgain.status, 403);
  assert.equal(noKeyAgain.body.error.code, 'session_binding_required');

  const next = await service.turn(makeRequest('apple', { sessionBindingKey: KEY_A }));
  assert.equal(next.status, 200);
  assert.equal(next.body.state.turnCount, 2);
  assert.equal(next.body.evidenceProposal.outcome, 'correct');

  const otherLearner = await service.turn(makeRequest('教我 apple', { learnerId: 'other-learner', sessionBindingKey: KEY_B }));
  assert.equal(otherLearner.status, 200);
  assert.equal(otherLearner.body.state.turnCount, 1);
  assert.equal(otherLearner.body.state.learnerId, 'other-learner');
  assert.equal(service.sessionCount(), 2);

  const disabled = createTutorV2Service(envFor({ tutor: true, session: false, binding: false }), { now: () => NOW });
  assert.equal((await disabled.turn(makeRequest('教我 apple'))).status, 200, 'flag off keeps the key-free request path');

  const noTutor = createTutorV2Service(envFor({ tutor: false, session: false, binding: true }), { now: () => NOW });
  const noTutorResult = await noTutor.turn(makeRequest('教我 apple', { sessionBindingKey: KEY_A }));
  assert.equal(noTutorResult.status, 503);
  assert.equal(noTutorResult.body.error.code, 'tutor_disabled');
});

test('binding capability is stored only as a hash in SQLite, survives reopen, blocks wrong replays and isolates learners', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'yaya-tutor-binding-'));
  const dbPath = join(root, 'sessions.sqlite3');
  let store = createTutorSessionStore({ dbPath });
  t.after(() => {
    try { store?.close(); } catch { /* already closed */ }
    rmSync(root, { recursive: true, force: true });
  });

  const service = createTutorV2Service(envFor({ tutor: true, session: true, binding: true }), {
    now: () => NOW,
    sessionStore: store,
  });

  const missing = await service.turn(makeRequest('教我 apple', { turnId: 'bind-turn-1' }));
  assert.equal(missing.status, 403);
  assert.equal(missing.body.error.code, 'session_binding_required');
  assert.equal(store.countSessions(), 0);

  const first = await service.turn(makeRequest('教我 apple', { turnId: 'bind-turn-1', sessionBindingKey: KEY_A }));
  assert.equal(first.status, 200);
  assert.equal(first.body.state.turnCount, 1);

  assert.equal(TUTOR_SESSION_SCHEMA_VERSION, 1);
  assert.equal(store.loadSession('local-learner', 'session-a', NOW).bindingHash, hashTutorSessionBinding(KEY_A));
  const db = new DatabaseSync(dbPath);
  assert.equal(Number(db.prepare('PRAGMA user_version').get()?.user_version), 1);
  assert.equal(db.prepare('PRAGMA table_info(tutor_sessions)').all().some((column) => column.name === 'binding_hash'), true);
  const row = db.prepare('SELECT binding_hash FROM tutor_sessions WHERE learner_id = ? AND session_id = ?')
    .get('local-learner', 'session-a');
  assert.match(String(row.binding_hash), /^[a-f0-9]{64}$/);
  assert.equal(String(row.binding_hash).includes(KEY_A), false);
  db.close();
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) assert.equal(readFileSync(path).includes(Buffer.from(KEY_A)), false, `raw binding key leaked into ${path}`);
  }

  const wrongReplay = await service.turn(makeRequest('教我 apple', { turnId: 'bind-turn-1', sessionBindingKey: KEY_B }));
  assert.equal(wrongReplay.status, 403);
  assert.equal(wrongReplay.body.error.code, 'session_binding_mismatch');
  const replay = await service.turn(makeRequest('教我 apple', { turnId: 'bind-turn-1', sessionBindingKey: KEY_A }));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.state.turnCount, 1);

  const wrongNext = await service.turn(makeRequest('apple', { turnId: 'bind-turn-2', sessionBindingKey: KEY_B }));
  assert.equal(wrongNext.status, 403);
  assert.equal(store.loadSession('local-learner', 'session-a', NOW).state.turnCount, 1);

  const expiredService = createTutorV2Service(envFor({ tutor: true, session: true, binding: true }), {
    now: () => new Date(NOW.getTime() + TUTOR_SESSION_TTL_MS + 60_000),
    sessionStore: store,
  });
  const expiredWrongNext = await expiredService.turn(makeRequest('apple', { turnId: 'bind-turn-expired-1', sessionBindingKey: KEY_B }));
  assert.equal(expiredWrongNext.status, 403);
  const expiredWrongReplay = await expiredService.turn(makeRequest('教我 apple', { turnId: 'bind-turn-1', sessionBindingKey: KEY_B }));
  assert.equal(expiredWrongReplay.status, 403);
  const expiredRightReplay = await expiredService.turn(makeRequest('教我 apple', { turnId: 'bind-turn-1', sessionBindingKey: KEY_A }));
  assert.equal(expiredRightReplay.status, 200);
  assert.equal(store.loadSession('local-learner', 'session-a', new Date(NOW.getTime() + TUTOR_SESSION_TTL_MS + 60_000)), null);

  store.close();
  store = createTutorSessionStore({ dbPath });
  const restarted = createTutorV2Service(envFor({ tutor: true, session: true, binding: true }), {
    now: () => new Date(NOW.getTime() + 60_000),
    sessionStore: store,
  });

  const wrongAfterRestart = await restarted.turn(makeRequest('apple', { turnId: 'bind-turn-2', sessionBindingKey: KEY_B }));
  assert.equal(wrongAfterRestart.status, 403);
  assert.equal(wrongAfterRestart.body.error.code, 'session_binding_mismatch');
  const afterRestart = await restarted.turn(makeRequest('apple', { turnId: 'bind-turn-2', sessionBindingKey: KEY_A }));
  assert.equal(afterRestart.status, 200);
  assert.equal(afterRestart.body.state.turnCount, 2);
  assert.equal(afterRestart.body.evidenceProposal.outcome, 'correct');

  const otherLearner = await restarted.turn(makeRequest('教我 apple', {
    learnerId: 'other-learner', turnId: 'bind-turn-3', sessionBindingKey: KEY_B,
  }));
  assert.equal(otherLearner.status, 200);
  assert.equal(otherLearner.body.state.turnCount, 1);
  assert.equal(otherLearner.body.state.learnerId, 'other-learner');
  assert.equal(store.loadSession('other-learner', 'session-a', NOW).bindingHash, hashTutorSessionBinding(KEY_B));
});

test('the additive nullable binding_hash column migrates a v1 tutor session DB without losing state or changing user_version', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'yaya-tutor-binding-migration-'));
  const dbPath = join(root, 'sessions.sqlite3');
  let store = null;
  t.after(() => {
    try { store?.close(); } catch { /* already closed */ }
    rmSync(root, { recursive: true, force: true });
  });
  const at = new Date('2026-12-26T01:00:00.000Z');
  const expiresAt = new Date(at.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const state = {
    sessionId: 'legacy-session',
    learnerId: 'local-learner',
    schemaVersion: 2,
    turnCount: 1,
    pending: null,
    lastAction: 'demonstrate',
    lastDifficulty: 'easy',
  };

  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE tutor_sessions (
      learner_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      state_json TEXT NOT NULL,
      state_version INTEGER NOT NULL CHECK(state_version >= 1),
      turn_sequence INTEGER NOT NULL CHECK(turn_sequence >= 0),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'completed', 'expired')),
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (learner_id, session_id)
    );
    CREATE TABLE tutor_turns (
      learner_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('processing', 'completed', 'failed')),
      sequence INTEGER,
      response_json TEXT,
      error_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (learner_id, session_id, turn_id)
    );
  `);
  legacy.prepare(`
    INSERT INTO tutor_sessions (
      learner_id, session_id, state_json, state_version, turn_sequence,
      status, expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, 1, 1, 'active', ?, ?, ?)
  `).run('local-learner', 'legacy-session', JSON.stringify(state), expiresAt, at.toISOString(), at.toISOString());
  legacy.exec('PRAGMA user_version = 1');
  legacy.close();

  store = createTutorSessionStore({ dbPath });
  const inspector = new DatabaseSync(dbPath);
  const columns = inspector.prepare('PRAGMA table_info(tutor_sessions)').all().map((column) => column.name);
  inspector.close();
  assert.equal(columns.includes('binding_hash'), true);
  const loaded = store.loadSession('local-learner', 'legacy-session', at);
  assert.equal(loaded.stateVersion, 1);
  assert.equal(loaded.bindingHash, null);
  assert.deepEqual(loaded.state, state);

  const service = createTutorV2Service(envFor({ tutor: true, session: true, binding: true }), {
    now: () => at,
    sessionStore: store,
  });
  const bound = await service.turn(makeRequest('教我 apple', {
    sessionId: 'legacy-session', turnId: 'legacy-turn-2', sessionBindingKey: KEY_A,
  }));
  assert.equal(bound.status, 200);
  assert.equal(bound.body.state.turnCount, 2);
  const afterBinding = store.loadSession('local-learner', 'legacy-session', at);
  assert.equal(afterBinding.stateVersion, 2);
  assert.equal(afterBinding.bindingHash, hashTutorSessionBinding(KEY_A));

  const wrong = await service.turn(makeRequest('apple', {
    sessionId: 'legacy-session', turnId: 'legacy-turn-3', sessionBindingKey: KEY_B,
  }));
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error.code, 'session_binding_mismatch');

  store.close();
  store = null;
  const check = new DatabaseSync(dbPath);
  assert.equal(Number(check.prepare('PRAGMA user_version').get()?.user_version), TUTOR_SESSION_SCHEMA_VERSION);
  check.close();
});
