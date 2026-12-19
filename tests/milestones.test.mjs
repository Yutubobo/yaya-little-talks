import test from 'node:test';
import assert from 'node:assert/strict';
import { State } from 'ts-fsrs';
import {
  appendSessionSpeakEvent,
  classifySpeechTranscript,
  cumulativeMilestones,
  learningStreakDays,
  prepareSessionRecord,
  refreshSessionSpeechFacts,
  reviseSessionSpeakEvent,
  sevenDayTrend,
  summarizeToday,
  targetWordIdsInText,
} from '../src/lib/milestones.ts';
import { loadSessions, saveSessions } from '../src/lib/sessions.ts';

function at(day, hour = 9) {
  return new Date(2026, 1, day, hour, 0, 0).toISOString();
}

function record(startedAt, options = {}) {
  return {
    startedAt,
    durationMs: 300_000,
    turns: 4,
    childUtterances: 0,
    ...options,
  };
}

function speech(id, timestamp, kind = 'target', wordIds = ['milk']) {
  return { id, at: timestamp, kind, wordIds };
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

test('speech classification keeps target and other words without retaining a transcript', () => {
  assert.deepEqual(classifySpeechTranscript('More milk, please!', ['milk', 'water']), {
    kind: 'target',
    wordIds: ['milk', 'more', 'please'],
  });
  assert.equal(classifySpeechTranscript('A little bird.', ['milk']).kind, 'other');
  assert.deepEqual(classifySpeechTranscript('嗯…… uh-huh', ['milk']), { kind: 'vocalized', wordIds: [] });
  assert.deepEqual(classifySpeechTranscript('啊！', ['milk']), { kind: 'vocalized', wordIds: [] });
  assert.deepEqual(targetWordIdsInText('I see a teddy bear.', ['teddy bear']), ['teddy-bear']);
});

test('new speech facts are derived while legacy sessions keep missing fields and counts', () => {
  const legacy = record(at(1), { childUtterances: 3 });
  const current = record(at(2), {
    childUtterances: 99,
    words: ['milk'],
    speakEvents: [speech('one', at(2, 9)), speech('two', at(2, 10), 'vocalized', [])],
  });
  const refreshed = refreshSessionSpeechFacts([legacy, current]);
  assert.deepEqual(refreshed[0], legacy);
  assert.equal('words' in refreshed[0], false);
  assert.equal('speakEvents' in refreshed[0], false);
  assert.equal(refreshed[1].childUtterances, 2);
  assert.deepEqual(refreshed[1].firstSpoken, ['milk']);

  const next = prepareSessionRecord([refreshed[1]], record(at(3), {
    childUtterances: 0,
    words: ['milk', 'more'],
    speakEvents: [speech('three', at(3), 'target', ['milk', 'more'])],
  }));
  assert.deepEqual(next.firstSpoken, ['more']);
});

test('today summary and seven day trend combine words, utterances, duration, and moves', () => {
  const now = new Date(2026, 1, 7, 12);
  const sessions = [
    record(at(7), {
      childUtterances: 2,
      words: ['milk', 'more'],
      firstSpoken: ['milk'],
      speakEvents: [speech('one', at(7)), speech('two', at(7, 10), 'vocalized', [])],
      moveCounts: { ack: 1, model: 2, recast: 0, expand: 1, action: 0, next: 0, wait: 1, end: 1 },
    }),
    record(at(6), { childUtterances: 4, durationMs: 120_000 }),
  ];
  const today = summarizeToday(sessions, now);
  assert.equal(today.childUtterances, 2);
  assert.deepEqual(today.words, ['milk', 'more']);
  assert.deepEqual(today.spokenWords, ['milk']);
  assert.deepEqual(today.firstSpoken, ['milk']);
  assert.equal(today.moveCounts.model, 2);
  assert.equal(today.speakEvents.length, 2);

  const trend = sevenDayTrend(sessions, now);
  assert.equal(trend.length, 7);
  assert.equal(trend[0].date, '2026-02-01');
  assert.deepEqual(trend.at(-2), { date: '2026-02-06', childUtterances: 4, durationMs: 120_000 });
  assert.deepEqual(trend.at(-1), { date: '2026-02-07', childUtterances: 2, durationMs: 300_000 });
});

test('learning streak uses local calendar days across month boundaries and allows today to be pending', () => {
  const sessions = [
    record(new Date(2026, 0, 30, 23, 30).toISOString()),
    record(new Date(2026, 0, 31, 0, 15).toISOString()),
    record(new Date(2026, 1, 1, 23, 45).toISOString()),
  ];
  assert.equal(learningStreakDays(sessions, new Date(2026, 1, 2, 8)), 3);
  assert.equal(learningStreakDays(sessions, new Date(2026, 1, 3, 8)), 0);
  assert.equal(learningStreakDays([...sessions, record(at(2))], new Date(2026, 1, 2, 8)), 4);
});

test('cumulative milestones include every retained utterance and only FSRS Review words', () => {
  const sessions = [
    record(at(6), { childUtterances: 2 }),
    record(at(7), {
      childUtterances: 1,
      words: ['milk', 'more', 'ball'],
      speakEvents: [speech('one', at(7), 'target', ['milk']), speech('two', at(7, 10), 'other', ['bird'])],
    }),
  ];
  const result = cumulativeMilestones(sessions, [
    { en: 'More milk.', state: State.Review },
    { en: 'Ball.', state: State.Learning },
    { en: 'Bird.', state: State.Review },
  ], new Date(2026, 1, 7, 12));
  assert.equal(result.totalChildUtterances, 3);
  assert.equal(result.streakDays, 2);
  assert.deepEqual(result.firstSpoken.map((item) => item.wordId), ['milk', 'bird']);
  assert.deepEqual(result.reviewWordIds.sort(), ['milk', 'more']);
});

test('parent corrections recalculate dependent facts and a saved snapshot can undo them', () => {
  const original = refreshSessionSpeechFacts([
    record(at(7), {
      words: ['milk'],
      speakEvents: [speech('one', at(7), 'target', ['milk'])],
    }),
    record(at(8), {
      words: ['milk', 'bird'],
      speakEvents: [speech('two', at(8), 'other', ['milk', 'bird'])],
    }),
  ]);
  assert.deepEqual(original[1].firstSpoken, ['bird']);

  const corrected = reviseSessionSpeakEvent(original, at(7), 'one', 'remove');
  assert.equal(corrected[0].childUtterances, 0);
  assert.deepEqual(corrected[0].firstSpoken, []);
  assert.deepEqual(corrected[1].firstSpoken, ['milk', 'bird']);

  const storage = memoryStorage();
  saveSessions(corrected, storage);
  assert.equal(loadSessions(storage)[0].childUtterances, 0);
  saveSessions(original, storage);
  assert.deepEqual(loadSessions(storage), original);

  const vocalized = reviseSessionSpeakEvent(original, at(8), 'two', 'vocalized');
  assert.equal(vocalized[1].childUtterances, 1);
  assert.deepEqual(vocalized[1].firstSpoken, []);
  assert.deepEqual(vocalized[1].speakEvents[0], speech('two', at(8), 'vocalized', []));
});

test('a parent can append a missed vocalization without changing older records', () => {
  const original = [record(at(7), { words: ['milk'], speakEvents: [] })];
  const event = speech('parent-one', at(7, 11), 'vocalized', []);
  const revised = appendSessionSpeakEvent(original, at(7), event);
  assert.equal(revised[0].childUtterances, 1);
  assert.deepEqual(revised[0].speakEvents, [event]);
  assert.deepEqual(revised[0].firstSpoken, []);
  assert.equal(appendSessionSpeakEvent(revised, at(7), event), revised);
  assert.equal(appendSessionSpeakEvent([record(at(7))], at(7), event).length, 1);
});
