import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateTutorV2Request } from '../shared/tutorV2.ts';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import {
  TUTOR_SESSION_EXPIRED_RETENTION_MS,
  TUTOR_SESSION_PROCESSING_TIMEOUT_MS,
  TUTOR_SESSION_TTL_MS,
  createTutorSessionStore,
  hashTutorRequest,
} from '../server/tutorSessionStore.mjs';

const T0 = new Date('2026-12-26T01:00:00.000Z');
const CONCEPTS = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
];

function makeRequest(text, overrides = {}) {
  return {
    learnerId: 'maintenance-learner',
    sessionId: 'maintenance-session',
    turnId: 'maintenance-turn-1',
    input: { type: 'text', text },
    mode: 'interactive',
    context: { concepts: CONCEPTS, ageMonths: 36 },
    ...overrides,
  };
}

function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'yaya-session-maintenance-'));
  const dbPath = join(root, 'tutor-sessions.sqlite3');
  const store = createTutorSessionStore({ dbPath, ...options });
  t.after(() => {
    try { store.close(); } catch { /* already closed */ }
    rmSync(root, { recursive: true, force: true });
  });
  return { store, dbPath };
}

function stateFor(sessionId) {
  return {
    sessionId,
    learnerId: 'maintenance-learner',
    schemaVersion: 2,
    turnCount: 1,
    pending: null,
    lastAction: 'demonstrate',
    lastDifficulty: 'easy',
  };
}

function completeSimple(store, sessionId, turnId, at, requestHash = hashTutorRequest({ turnId })) {
  const state = stateFor(sessionId);
  const response = { turnId, action: 'demonstrate', responseText: 'ok', state };
  const expiresAt = new Date(at.getTime() + TUTOR_SESSION_TTL_MS).toISOString();
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId, turnId, requestHash, now: at,
  }).status, 'claimed');
  const done = store.completeTurn({
    learnerId: 'maintenance-learner', sessionId, turnId, requestHash,
    state, response, expectedStateVersion: 0, expiresAt, now: at,
  });
  assert.deepEqual(done, { ok: true, stateVersion: 1 });
  return { hash: requestHash, expiresAt };
}

test('a stale processing turn fails after the timeout while completed replay remains intact', (t) => {
  const { store } = fixture(t);
  const hash = hashTutorRequest({ turnId: 'stale-turn' });
  assert.equal(TUTOR_SESSION_PROCESSING_TIMEOUT_MS, 5 * 60 * 1000);
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'stale-session',
    turnId: 'stale-turn', requestHash: hash, now: T0,
  }).status, 'claimed');

  const almost = store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'stale-session',
    turnId: 'stale-turn', requestHash: hash,
    now: new Date(T0.getTime() + TUTOR_SESSION_PROCESSING_TIMEOUT_MS - 1),
  });
  assert.equal(almost.status, 'existing');
  assert.equal(almost.record.status, 'processing');
  assert.equal(almost.recoveredStale, undefined);

  const stale = store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'stale-session',
    turnId: 'stale-turn', requestHash: hash,
    now: new Date(T0.getTime() + TUTOR_SESSION_PROCESSING_TIMEOUT_MS),
  });
  assert.equal(stale.status, 'existing');
  assert.equal(stale.record.status, 'failed');
  assert.equal(stale.record.errorCode, 'processing_timeout');
  assert.equal(stale.recoveredStale, true);
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'stale-session',
    turnId: 'stale-turn', requestHash: hash, now: new Date(T0.getTime() + 10 * 60 * 1000),
  }).record.status, 'failed', 'a failed stale turn is not silently retried with the same turnId');
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'stale-session',
    turnId: 'retry-with-new-id', requestHash: hashTutorRequest({ turnId: 'retry-with-new-id' }),
    now: new Date(T0.getTime() + 10 * 60 * 1000),
  }).status, 'claimed', 'the caller can continue with a new turnId');

  completeSimple(store, 'done-session', 'done-turn', T0);
  const unchangedDone = store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'done-session', turnId: 'done-turn',
    requestHash: hashTutorRequest({ turnId: 'done-turn' }),
    now: new Date(T0.getTime() + TUTOR_SESSION_PROCESSING_TIMEOUT_MS * 3),
  });
  assert.equal(unchangedDone.status, 'existing');
  assert.equal(unchangedDone.record.status, 'completed');

  // The bulk helper only fails rows that are still processing and past the timeout.
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'bulk-session',
    turnId: 'bulk-turn', requestHash: hashTutorRequest({ turnId: 'bulk-turn' }), now: T0,
  }).status, 'claimed');
  assert.equal(store.failStaleProcessing({ now: new Date(T0.getTime() + TUTOR_SESSION_PROCESSING_TIMEOUT_MS - 1) }).failed, 0);
  assert.equal(store.failStaleProcessing({ now: new Date(T0.getTime() + TUTOR_SESSION_PROCESSING_TIMEOUT_MS) }).failed, 1);
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'bulk-session', turnId: 'bulk-turn',
    requestHash: hashTutorRequest({ turnId: 'bulk-turn' }),
    now: new Date(T0.getTime() + TUTOR_SESSION_PROCESSING_TIMEOUT_MS),
  }).record.errorCode, 'processing_timeout');
});

test('purgeExpired only removes sessions expired beyond retention and their turn rows', (t) => {
  const { store } = fixture(t);
  assert.equal(TUTOR_SESSION_EXPIRED_RETENTION_MS, 7 * 24 * 60 * 60 * 1000);
  const old = completeSimple(store, 'old-session', 'old-turn', T0);
  completeSimple(store, 'active-session', 'active-turn', T0);
  // Extend the active session far beyond the purge cutoff by completing a turn now.
  const later = new Date(T0.getTime() + TUTOR_SESSION_TTL_MS + 1000);
  const activeTurn2 = store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'active-session', turnId: 'active-turn-2',
    requestHash: hashTutorRequest({ turnId: 'active-turn-2' }), now: later,
  });
  assert.equal(activeTurn2.status, 'claimed');
  const activeState = { ...stateFor('active-session'), turnCount: 2 };
  assert.equal(store.completeTurn({
    learnerId: 'maintenance-learner', sessionId: 'active-session', turnId: 'active-turn-2',
    requestHash: hashTutorRequest({ turnId: 'active-turn-2' }), state: activeState,
    response: { turnId: 'active-turn-2', state: activeState }, expectedStateVersion: 1,
    expiresAt: new Date(later.getTime() + TUTOR_SESSION_TTL_MS).toISOString(), now: later,
  }).ok, true);

  const oldExpiry = Date.parse(old.expiresAt);
  const beforeRetention = store.purgeExpired({
    now: new Date(oldExpiry + TUTOR_SESSION_EXPIRED_RETENTION_MS - 1),
  });
  assert.equal(beforeRetention.sessionsDeleted, 0);
  assert.equal(beforeRetention.turnsDeleted, 0);
  assert.equal(store.countSessions(), 2);
  const keptReplay = store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'old-session', turnId: 'old-turn',
    requestHash: old.hash, now: new Date(oldExpiry + 1),
  });
  assert.equal(keptReplay.status, 'existing');
  assert.equal(keptReplay.record.status, 'completed');

  const purged = store.purgeExpired({
    now: new Date(oldExpiry + TUTOR_SESSION_EXPIRED_RETENTION_MS + 1),
  });
  assert.equal(purged.sessionsDeleted, 1);
  assert.equal(purged.turnsDeleted, 1);
  assert.equal(store.countSessions(), 1);
  assert.equal(store.loadSession('maintenance-learner', 'active-session', later)?.state.turnCount, 2);
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'old-session', turnId: 'old-turn',
    requestHash: old.hash, now: new Date(oldExpiry + TUTOR_SESSION_EXPIRED_RETENTION_MS + 2),
  }).status, 'claimed', 'purged expired turn IDs can be reused as new work');
});

test('service maintenance makes stale turns return 409 and purges expired sessions before new turns', async (t) => {
  const { store } = fixture(t, { expiredRetentionMs: 1000, processingTimeoutMs: 100 });
  const env = {
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_TUTOR_SESSION_V2_ENABLED: '1',
  };
  let clock = T0;
  const makeService = () => createTutorV2Service((name) => env[name], {
    now: () => new Date(clock),
    sessionStore: store,
    maintenanceIntervalMs: 0,
  });
  const service = makeService();
  const oldRequest = makeRequest('教我 apple', { sessionId: 'old-auto', turnId: 'old-auto-1' });
  const oldTurn = await service.turn(oldRequest);
  assert.equal(oldTurn.status, 200);
  assert.equal(store.countSessions(), 1);
  const oldExpiry = Date.parse(oldTurn.body.state.updatedAt) + TUTOR_SESSION_TTL_MS;

  clock = new Date(oldExpiry - 1);
  const oldAfterTtl = await service.turn(oldRequest);
  assert.equal(oldAfterTtl.status, 200, 'expired replay is still returned before the retention window');
  assert.equal(store.countSessions(), 1);

  clock = new Date(oldExpiry + 1000 + 10);
  const newTurn = await service.turn(makeRequest('教我 apple', { sessionId: 'new-auto', turnId: 'new-auto-1' }));
  assert.equal(newTurn.status, 200);
  assert.equal(store.countSessions(), 1, 'expired old session was purged when the service ran maintenance');
  assert.equal(store.loadSession('maintenance-learner', 'old-auto', new Date(clock)), null);

  const staleRequestRaw = makeRequest('教我 apple', { sessionId: 'stale-service', turnId: 'stale-service-1' });
  const checked = validateTutorV2Request(staleRequestRaw);
  assert.equal(checked.ok, true);
  const staleHash = hashTutorRequest(checked.value);
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'stale-service',
    turnId: 'stale-service-1', requestHash: staleHash, now: new Date(clock),
  }).status, 'claimed');
  clock = new Date(clock.getTime() + 101);
  const staleResponse = await makeService().turn(staleRequestRaw);
  assert.equal(staleResponse.status, 409);
  assert.equal(staleResponse.body.error.code, 'turn_failed');
  assert.equal(store.claimTurn({
    learnerId: 'maintenance-learner', sessionId: 'stale-service', turnId: 'stale-service-1',
    requestHash: staleHash, now: new Date(clock),
  }).record.status, 'failed');
});
