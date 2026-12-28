import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY,
  clearTutorV2SessionRecovery,
  getBrowserTutorV2SessionStorage,
  readTutorV2SessionRecovery,
  writeTutorV2SessionRecovery,
} from '../src/lib/tutorV2SessionRecovery.ts';

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
    raw() { return data.get(TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY) ?? null; },
  };
}

const SESSION = 'tutor-v2-12345678-1234-4234-8234-123456789abc';
const BINDING = 'tutor-bind-12345678-1234-4234-8234-123456789abc';

test('tab-scoped recovery record round-trips only the capability envelope and can be cleared', () => {
  const storage = createMemoryStorage();
  assert.equal(writeTutorV2SessionRecovery(storage, SESSION, BINDING, 1_767_000_000_123.9), true);
  assert.deepEqual(readTutorV2SessionRecovery(storage), {
    version: 1,
    sessionId: SESSION,
    bindingKey: BINDING,
    savedAt: 1_767_000_000_123,
  });
  assert.deepEqual(Object.keys(JSON.parse(storage.raw())).sort(), ['bindingKey', 'savedAt', 'sessionId', 'version']);

  const nextSession = 'tutor-v2-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const nextBinding = 'tutor-bind-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  assert.equal(writeTutorV2SessionRecovery(storage, nextSession, nextBinding, 1_767_000_001_000), true);
  const replaced = readTutorV2SessionRecovery(storage);
  assert.equal(replaced.sessionId, nextSession);
  assert.equal(replaced.bindingKey, nextBinding);

  assert.equal(clearTutorV2SessionRecovery(storage), true);
  assert.equal(readTutorV2SessionRecovery(storage), null);
  assert.equal(storage.raw(), null);
  assert.equal(typeof window, 'undefined');
  assert.equal(getBrowserTutorV2SessionStorage(), null, 'no Web Storage in Node');
});

test('recovery parsing and writes fail closed on malformed, foreign or unavailable storage data', () => {
  const storage = createMemoryStorage();
  const valid = { version: 1, sessionId: SESSION, bindingKey: BINDING, savedAt: 123 };
  const malformed = [
    '', '{', '[]', 'null', JSON.stringify({ ...valid, version: 2 }),
    JSON.stringify({ ...valid, sessionId: 'tutor-v2-short' }),
    JSON.stringify({ ...valid, sessionId: 'not-a-session' }),
    JSON.stringify({ ...valid, bindingKey: 'tutor-bind-bad' }),
    JSON.stringify({ ...valid, bindingKey: 7 }),
    JSON.stringify({ ...valid, savedAt: 0 }),
    JSON.stringify({ ...valid, savedAt: '123' }),
    'x'.repeat(2000),
  ];
  for (const raw of malformed) {
    storage.setItem(TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY, raw);
    assert.equal(readTutorV2SessionRecovery(storage), null, raw.slice(0, 80));
  }

  assert.equal(writeTutorV2SessionRecovery(storage, 'tutor-v2-short', BINDING, 123), false);
  assert.equal(writeTutorV2SessionRecovery(storage, SESSION, 'tutor-bind-bad', 123), false);
  assert.equal(writeTutorV2SessionRecovery(storage, SESSION, BINDING, 0), false);
  assert.equal(writeTutorV2SessionRecovery(storage, SESSION, BINDING, Number.NaN), false);
  assert.equal(writeTutorV2SessionRecovery(null, SESSION, BINDING, 123), false);
  assert.equal(readTutorV2SessionRecovery(null), null);

  const unavailable = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
    removeItem() { throw new Error('blocked'); },
  };
  assert.equal(readTutorV2SessionRecovery(unavailable), null);
  assert.equal(writeTutorV2SessionRecovery(unavailable, SESSION, BINDING, 123), false);
  assert.equal(clearTutorV2SessionRecovery(unavailable), false);
});
