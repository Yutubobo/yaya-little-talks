import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_IDENTIFY_AFTER_MS,
  shouldAutoIdentify,
} from '../src/lib/teaching.ts';
import {
  clearLearningProfile,
  emptyLearningProfile,
  LEARNING_STORAGE_KEY,
  learningSummary,
  loadLearningProfile,
  lookupLearningObject,
  recentLearningCards,
  recordIdentification,
  recordPractice,
  saveLearningProfile,
  startLearningSession,
} from '../src/lib/learning.ts';
import { findObjectKnowledge, objectKnowledgeResult } from '../src/lib/objectLibrary.ts';
import { isStableFocusSample, pointFocusBox } from '../src/lib/media.ts';

const apple = {
  status: 'ok', english: 'apple', chinese: '苹果',
  example: 'An apple is red.', exampleChinese: '苹果是红色的。',
};
const now = new Date('2026-11-30T08:00:00.000Z');

function memoryStorage(initial) {
  const values = new Map(initial ? [[LEARNING_STORAGE_KEY, initial]] : []);
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test('automatic identification starts only after two minutes of eligible silence', () => {
  const base = {
    active: true,
    muted: false,
    cameraEnabled: true,
    identifying: false,
    phase: 'listening',
    lastChildSpeechAt: 1_000,
  };
  assert.equal(AUTO_IDENTIFY_AFTER_MS, 120_000);
  assert.equal(shouldAutoIdentify({ ...base, now: 120_999 }), false);
  assert.equal(shouldAutoIdentify({ ...base, now: 121_000 }), true);
  assert.equal(shouldAutoIdentify({ ...base, now: 121_000, active: false }), false);
  assert.equal(shouldAutoIdentify({ ...base, now: 121_000, muted: true }), false);
  assert.equal(shouldAutoIdentify({ ...base, now: 121_000, cameraEnabled: false }), false);
  assert.equal(shouldAutoIdentify({ ...base, now: 121_000, identifying: true }), false);
  assert.equal(shouldAutoIdentify({ ...base, now: 121_000, phase: 'speaking' }), false);
  assert.equal(shouldAutoIdentify({ ...base, now: 121_000, lastChildSpeechAt: 0 }), false);
});

test('point focus boxes stay in frame and stability rejects moving pixels', () => {
  assert.deepEqual(pointFocusBox({ x: 0.5, y: 0.5 }), { x: 0.32, y: 0.32, width: 0.36, height: 0.36 });
  assert.deepEqual(pointFocusBox({ x: 0.01, y: 0.99 }), { x: 0, y: 0.64, width: 0.36, height: 0.36 });
  const previous = new Uint8ClampedArray(16);
  const stable = previous.slice();
  stable[0] = 8;
  stable[1] = 8;
  stable[2] = 8;
  const moving = previous.slice();
  moving[0] = 200;
  moving[1] = 200;
  moving[2] = 200;
  assert.equal(isStableFocusSample(previous, stable), true);
  assert.equal(isStableFocusSample(previous, moving), false);
  assert.equal(isStableFocusSample(previous, new Uint8ClampedArray(4)), false);
});

test('object aliases find trusted teaching material without inventing unknown objects', () => {
  assert.equal(findObjectKnowledge('这是我的小猫咪。')?.english, 'cat');
  assert.equal(findObjectKnowledge('puppy')?.english, 'dog');
  assert.equal(findObjectKnowledge('telescope'), null);
  const found = objectKnowledgeResult(findObjectKnowledge('书本'));
  assert.equal(found.found, true);
  assert.equal(found.object.example, 'I read a book.');
  assert.equal(objectKnowledgeResult(null).found, false);
});

test('identification creates cards and repeated sightings retain practice progress', () => {
  const first = recordIdentification(emptyLearningProfile(), apple, now);
  assert.equal(first.card.id, 'apple');
  assert.equal(first.card.source, 'builtin');
  assert.equal(first.card.example, 'I eat an apple.');
  assert.equal(first.card.seenCount, 1);
  assert.equal(first.profile.currentCardId, 'apple');
  const practiced = recordPractice(first.profile, 'apple', true, now);
  const second = recordIdentification(practiced, apple, new Date('2026-11-30T08:05:00.000Z'));
  assert.equal(second.card.seenCount, 2);
  assert.equal(second.card.practiceCount, 1);
  assert.equal(second.card.successCount, 1);
  const failed = recordPractice(second.profile, 'apple', false, now);
  assert.equal(failed.cards[0].practiceCount, 2);
  assert.equal(failed.cards[0].successCount, 1);
  assert.equal(recentLearningCards(failed)[0].english, 'apple');
  assert.equal(startLearningSession(failed, now).sessionCount, 1);
});

test('new identifications use stable IDs and can be looked up later', () => {
  const recorded = recordIdentification(emptyLearningProfile(), {
    status: 'ok', english: 'red pencil', chinese: '红铅笔',
    example: 'I use a pencil.', exampleChinese: '我用铅笔。',
  }, now);
  assert.equal(recorded.card.id, 'red-pencil');
  assert.equal(recorded.card.source, 'identified');
  const repeated = recordIdentification(recorded.profile, {
    status: 'ok', english: 'red pencil', chinese: '红铅笔',
    example: 'I use a pencil.', exampleChinese: '我用铅笔。',
  }, now);
  assert.equal(repeated.profile.cards.length, 1);
  assert.equal(repeated.card.seenCount, 2);
  assert.equal(lookupLearningObject(repeated.profile, '红铅笔').id, 'red-pencil');
});

test('learning persistence round-trips, rejects damaged data, and clears locally', () => {
  const storage = memoryStorage();
  const recorded = recordIdentification(emptyLearningProfile(), apple, now).profile;
  assert.equal(saveLearningProfile(recorded, storage), true);
  assert.deepEqual(loadLearningProfile(storage), recorded);
  storage.setItem(LEARNING_STORAGE_KEY, '{broken');
  assert.deepEqual(loadLearningProfile(storage), emptyLearningProfile());
  storage.setItem(LEARNING_STORAGE_KEY, JSON.stringify({ version: 2, cards: [] }));
  assert.deepEqual(loadLearningProfile(storage), emptyLearningProfile());
  saveLearningProfile(recorded, storage);
  clearLearningProfile(storage);
  assert.equal(storage.getItem(LEARNING_STORAGE_KEY), null);
});

test('learning summaries preserve context without raw child media or conversation', () => {
  const recorded = recordIdentification(emptyLearningProfile(), apple, now).profile;
  const summary = learningSummary(recorded);
  assert.match(summary, /当前正在学习：苹果\/apple/);
  assert.match(summary, /见过1次/);
  assert.match(summary, /练习0次，成功0次/);
  assert.match(summary, /先以听、看和温和示范为主/);
  const practiced = recordPractice(recordPractice(recorded, 'apple', true, now), 'apple', true, now);
  assert.match(learningSummary(practiced), /可以在已会单词上尝试增加一个短句/);
  const struggling = recordPractice(recordPractice(recorded, 'apple', false, now), 'apple', false, now);
  assert.match(learningSummary(struggling), /先降回单词或极短短语，多示范，不催促/);
  assert.doesNotMatch(summary, /原始对话|raw transcript|audio data/i);
});
