import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendSession,
  createMoveCounts,
  isSessionRecord,
  loadSessions,
  MAX_SESSIONS,
  saveSessions,
  SESSION_MOVES,
  SESSIONS_STORAGE_KEY,
} from '../src/lib/sessions.ts';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    snapshot: () => Object.fromEntries(values),
  };
}

function session(index = 0) {
  return {
    startedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    durationMs: 60_000 + index,
    turns: index,
    childUtterances: index % 3,
  };
}

test('sessions persist only aggregate fields in a versioned store', () => {
  const storage = memoryStorage();
  const record = { ...session(), transcript: '不应保存的原始对话', audio: '不应保存' };
  assert.equal(isSessionRecord(record), true);
  assert.deepEqual(appendSession(record, storage), [session()]);
  assert.deepEqual(loadSessions(storage), [session()]);
  assert.deepEqual(JSON.parse(storage.getItem(SESSIONS_STORAGE_KEY)), { version: 1, sessions: [session()] });
  assert.doesNotMatch(storage.getItem(SESSIONS_STORAGE_KEY), /transcript|audio|原始对话/);
});

test('sessions retain the latest 180 appended records', () => {
  const storage = memoryStorage();
  for (let index = 0; index < 185; index += 1) appendSession(session(index), storage);
  const loaded = loadSessions(storage);
  assert.equal(MAX_SESSIONS, 180);
  assert.equal(loaded.length, 180);
  assert.deepEqual(loaded[0], session(5));
  assert.deepEqual(loaded.at(-1), session(184));
  assert.equal(JSON.parse(storage.getItem(SESSIONS_STORAGE_KEY)).sessions.length, 180);
});

test('damaged session stores safely reject bad versions and migrate usable records', () => {
  const damaged = memoryStorage({ [SESSIONS_STORAGE_KEY]: '{broken' });
  assert.deepEqual(loadSessions(damaged), []);
  damaged.setItem(SESSIONS_STORAGE_KEY, JSON.stringify({ version: 2, sessions: [session()] }));
  assert.deepEqual(loadSessions(damaged), []);
  damaged.setItem(SESSIONS_STORAGE_KEY, JSON.stringify({ version: 1, sessions: [
    session(1),
    { ...session(2), turns: -1 },
    { startedAt: '2026-01-01T00:00:00.000Z', durationMs: 10 },
    null,
  ] }));
  assert.deepEqual(loadSessions(damaged), [session(1)]);
  damaged.setItem(SESSIONS_STORAGE_KEY, JSON.stringify([{ ...session(3), extra: 'discard me' }]));
  assert.deepEqual(loadSessions(damaged), [session(3)]);
});

test('move counts and mode round-trip as copies, and malformed values are dropped without losing the session', () => {
  assert.deepEqual(SESSION_MOVES, ['ack', 'model', 'recast', 'expand', 'action', 'next', 'wait', 'end']);
  assert.deepEqual(createMoveCounts(), { ack: 0, model: 0, recast: 0, expand: 0, action: 0, next: 0, wait: 0, end: 0 });

  const storage = memoryStorage();
  const moves = { ack: 0, model: 3, recast: 1, expand: 0, action: 0, next: 2, wait: 5, end: 1 };
  const record = { ...session(1), moveCounts: moves, mode: 'realtime' };
  assert.equal(isSessionRecord(record), true);
  const appended = appendSession(record, storage);
  assert.deepEqual(appended, [record]);
  assert.notEqual(appended[0].moveCounts, moves, '动作统计必须拷贝，不能和调用方共享引用');
  assert.deepEqual(loadSessions(storage), [record]);
  assert.deepEqual(JSON.parse(storage.getItem(SESSIONS_STORAGE_KEY)).sessions[0].moveCounts, moves);

  const partial = memoryStorage();
  appendSession({ ...session(2), moveCounts: { model: 1 }, mode: 'party' }, partial);
  assert.deepEqual(loadSessions(partial), [session(2)], '动作统计缺键、模式不认识时只丢这两项');

  const negative = memoryStorage();
  appendSession({ ...session(3), moveCounts: { ...moves, wait: -1 }, mode: 'audio' }, negative);
  assert.deepEqual(loadSessions(negative), [{ ...session(3), mode: 'audio' }]);
});

test('used praise ids round-trip in order and malformed ids are dropped', () => {
  const storage = memoryStorage();
  const usedPraiseIds = ['vocalized-01', 'said-target-02', 'vocalized-01'];
  const record = { ...session(4), usedPraiseIds };
  appendSession(record, storage);
  assert.deepEqual(loadSessions(storage), [record]);
  assert.notEqual(loadSessions(storage)[0].usedPraiseIds, usedPraiseIds, '会话记录必须拷贝 id 数组');
  assert.doesNotMatch(storage.getItem(SESSIONS_STORAGE_KEY), /transcript|audio|孩子原话/);

  const malformed = memoryStorage();
  appendSession({ ...session(5), usedPraiseIds: ['not a valid id'] }, malformed);
  assert.deepEqual(loadSessions(malformed), [session(5)]);
});

test('word milestones and speech events round-trip without inventing fields for old records', () => {
  const storage = memoryStorage();
  const record = {
    ...session(6),
    words: ['milk', 'more'],
    firstSpoken: ['milk'],
    speakEvents: [
      { id: 'speech-1', at: '2026-01-01T00:00:06.010Z', kind: 'target', wordIds: ['milk'] },
      { id: 'speech-2', at: '2026-01-01T00:00:06.020Z', kind: 'vocalized', wordIds: [] },
    ],
  };
  appendSession(record, storage);
  const loaded = loadSessions(storage);
  assert.deepEqual(loaded, [record]);
  assert.notEqual(loaded[0].speakEvents, record.speakEvents);
  assert.notEqual(loaded[0].speakEvents[0].wordIds, record.speakEvents[0].wordIds);
  assert.doesNotMatch(storage.getItem(SESSIONS_STORAGE_KEY), /transcript|audio|孩子原话/);

  const oldStorage = memoryStorage();
  appendSession(session(7), oldStorage);
  assert.deepEqual(loadSessions(oldStorage), [session(7)]);
  assert.equal('words' in loadSessions(oldStorage)[0], false);
  assert.equal('firstSpoken' in loadSessions(oldStorage)[0], false);
  assert.equal('speakEvents' in loadSessions(oldStorage)[0], false);

  const damaged = memoryStorage();
  appendSession({
    ...session(8),
    words: ['milk'],
    firstSpoken: ['not a word id'],
    speakEvents: [{ id: 'speech-1', at: 'bad-time', kind: 'target', wordIds: ['milk'] }],
  }, damaged);
  assert.deepEqual(loadSessions(damaged), [{ ...session(8), words: ['milk'] }]);
});

test('invalid new records and unavailable storage never corrupt existing sessions', () => {
  const storage = memoryStorage();
  assert.equal(saveSessions([session()], storage), true);
  const before = storage.getItem(SESSIONS_STORAGE_KEY);
  assert.equal(saveSessions([{ ...session(2), durationMs: Number.POSITIVE_INFINITY }], storage), false);
  assert.deepEqual(appendSession({ ...session(2), childUtterances: 1.5 }, storage), [session()]);
  assert.equal(storage.getItem(SESSIONS_STORAGE_KEY), before);
  const blocked = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('full'); },
  };
  assert.deepEqual(loadSessions(blocked), []);
  assert.equal(saveSessions([session()], blocked), false);
  assert.deepEqual(loadSessions(null), []);
});
