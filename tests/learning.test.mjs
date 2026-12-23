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
  recordExposure,
  recordIdentification,
  saveLearningProfile,
  startLearningSession,
} from '../src/lib/learning.ts';
import { findObjectKnowledge, objectKnowledgeResult } from '../src/lib/objectLibrary.ts';
import { evaluateFocusWindow, isStableFocusSample, pointFocusBox } from '../src/lib/media.ts';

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

test('focus window tolerates a brief flicker and locks faster than one full second', () => {
  const stable = (at) => ({ at, stable: true });
  const moving = (at) => ({ at, stable: false });
  const stableWindow = [stable(100), stable(200), stable(300), stable(400), stable(500), stable(600), stable(700)];
  assert.equal(evaluateFocusWindow(stableWindow, 600).ready, false, '需要窗口跨度达到稳定阈值');
  assert.equal(evaluateFocusWindow(stableWindow, 700).ready, true);
  const oneFlicker = [stable(100), stable(200), moving(300), stable(400), stable(500), stable(600), stable(700)];
  assert.equal(evaluateFocusWindow(oneFlicker, 700).ready, true, '单次轻微闪动不应清零重等一秒');
  assert.equal(evaluateFocusWindow(oneFlicker, 700).unstable, 1);
  const shaky = [moving(100), stable(200), moving(300), moving(400), stable(500), moving(600), moving(700)];
  assert.equal(evaluateFocusWindow(shaky, 700).ready, false);
  assert.equal(evaluateFocusWindow([], 100).ready, false);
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

test('identification retains exposure history without inferring practice success', () => {
  const first = recordIdentification(emptyLearningProfile(), apple, now);
  assert.equal(first.card.id, 'apple');
  assert.equal(first.card.source, 'builtin');
  assert.equal(first.card.example, 'I eat an apple.');
  assert.equal(first.card.seenCount, 1);
  assert.equal(first.card.exposureCount, 0);
  assert.equal(first.profile.currentCardId, 'apple');
  const played = recordExposure(first.profile, 'apple', now);
  const second = recordIdentification(played, apple, new Date('2026-11-30T08:05:00.000Z'));
  assert.equal(second.card.seenCount, 2);
  assert.equal(second.card.exposureCount, 1);
  assert.equal(second.card.practiceCount, 0);
  assert.equal(second.card.successCount, 0);
  const playedAgain = recordExposure(second.profile, 'apple', now);
  assert.equal(playedAgain.cards[0].exposureCount, 2);
  assert.equal(playedAgain.cards[0].successCount, 0);
  assert.equal(recentLearningCards(playedAgain)[0].english, 'apple');
  assert.equal(startLearningSession(playedAgain, now).sessionCount, 1);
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

test('legacy stored cards load without exposure data and retain legacy counters', () => {
  const storage = memoryStorage(JSON.stringify({
    version: 1,
    cards: [{
      id: 'apple', english: 'apple', chinese: '苹果',
      example: 'I eat an apple.', exampleChinese: '我吃一个苹果。',
      aliases: ['apple', '苹果'], category: '食物', facts: [], prompts: [],
      seenCount: 2, practiceCount: 3, successCount: 1,
      lastSeenAt: '2026-11-30T08:00:00.000Z', source: 'builtin',
    }],
    currentCardId: 'apple', recentCardIds: ['apple'], sessionCount: 2,
    lastLearningAt: '2026-11-30T08:00:00.000Z',
  }));
  const loaded = loadLearningProfile(storage);
  assert.equal(loaded.cards[0].exposureCount, 0);
  assert.equal(loaded.cards[0].practiceCount, 3);
  assert.equal(loaded.cards[0].successCount, 1);
  const played = recordExposure(loaded, 'apple', now);
  assert.equal(played.cards[0].exposureCount, 1);
  assert.equal(played.cards[0].practiceCount, 3);
  assert.equal(played.cards[0].successCount, 1);
});

test('learning summaries report playback exposure without claiming mastery', () => {
  const recorded = recordIdentification(emptyLearningProfile(), apple, now).profile;
  const summary = learningSummary(recorded);
  assert.match(summary, /当前正在学习：苹果\/apple/);
  assert.match(summary, /已见1次，例句已播放0次/);
  assert.match(summary, /播放次数只表示接触量，不代表孩子说对或掌握/);
  const played = recordExposure(recordExposure(recorded, 'apple', now), 'apple', now);
  const playedSummary = learningSummary(played);
  assert.match(playedSummary, /例句已播放2次/);
  assert.match(playedSummary, /苹果\/apple（见过1次，例句播放2次）/);
  assert.doesNotMatch(playedSummary, /成功|已会|能否模仿/);
  assert.doesNotMatch(summary, /原始对话|raw transcript|audio data/i);
});
