import test from 'node:test';
import assert from 'node:assert/strict';
import { COURSE_OBJECTS } from '../shared/guideLibrary.mjs';
import { EMOJI_BY_OBJECT, emojiForObject } from '../src/lib/emojiMap.ts';
import {
  judgePick,
  pickRound,
  pointPrompt,
  POINT_GAME_POOL,
  RECENT_TARGET_LIMIT,
  REVEAL_AFTER_MISSES,
  ROUND_OPTION_COUNT,
  roundPrompt,
} from '../src/lib/pointGame.ts';
import { emptyLearningProfile, recordExposure, recordIdentification, recordPointAttempt } from '../src/lib/learning.ts';

const now = new Date('2026-12-16T08:00:00.000Z');
const courseIndex = new Map(COURSE_OBJECTS.map((object) => [object.key, object]));
const fixedRandom = () => 0.5;

function item(id) {
  const found = POINT_GAME_POOL.find((entry) => entry.id === id);
  assert.ok(found, `词表里应有 ${id}`);
  return found;
}

function manualRound() {
  return {
    target: item('apple'),
    options: [item('apple'), item('dog'), item('cup')],
  };
}

test('emoji 映射覆盖课程词表，且不收录词表外的词', () => {
  const keys = Object.keys(EMOJI_BY_OBJECT);
  assert.ok(keys.length >= 30 && keys.length <= 40, `emoji 数量应在 30–40 之间，实际 ${keys.length}`);
  for (const key of keys) {
    assert.ok(courseIndex.has(key), `${key} 不在课程词表内`);
    assert.ok(typeof EMOJI_BY_OBJECT[key] === 'string' && EMOJI_BY_OBJECT[key].trim().length > 0);
  }
  assert.equal(emojiForObject('apple'), '🍎');
  assert.equal(emojiForObject('  Apple '), '🍎');
  assert.equal(emojiForObject('towel'), null);
  assert.equal(emojiForObject('soap'), null);
  assert.equal(emojiForObject(''), null);
  assert.equal(emojiForObject(undefined), null);
});

test('点图词池只保留有 emoji 的课程词，并与课程词表的类别一致', () => {
  assert.ok(POINT_GAME_POOL.length >= 30);
  for (const entry of POINT_GAME_POOL) {
    const course = courseIndex.get(entry.id);
    assert.ok(course, `${entry.id} 不在课程词表内`);
    assert.equal(entry.category, course.category);
    assert.equal(entry.english, course.key);
    assert.ok(entry.emoji);
  }
  assert.ok(!POINT_GAME_POOL.some((entry) => entry.id === 'towel' || entry.id === 'mommy' || entry.id === 'daddy'));
  assert.equal(new Set(POINT_GAME_POOL.map((entry) => entry.id)).size, POINT_GAME_POOL.length);
});

test('每轮三个选项互不相同，且包含目标词', () => {
  for (let index = 0; index < 60; index += 1) {
    const round = pickRound(null, POINT_GAME_POOL, [], () => (index % 7) / 7);
    assert.ok(round);
    assert.equal(round.options.length, ROUND_OPTION_COUNT);
    assert.equal(new Set(round.options.map((option) => option.id)).size, ROUND_OPTION_COUNT);
    assert.ok(round.options.some((option) => option.id === round.target.id));
  }
  assert.equal(pickRound(null, POINT_GAME_POOL.slice(0, 2), [], fixedRandom), null);
});

test('干扰项优先选同类别', () => {
  const round = pickRound(item('dog'), POINT_GAME_POOL, [], fixedRandom);
  assert.equal(round.target.id, 'dog');
  const distractors = round.options.filter((option) => option.id !== 'dog');
  assert.equal(distractors.length, 2);
  for (const distractor of distractors) assert.equal(distractor.category, 'animal');
});

test('同类不足时才用其他类别补齐', () => {
  const pool = [item('sun'), item('rain'), item('apple'), item('dog')];
  const round = pickRound(item('sun'), pool, [], fixedRandom);
  const distractors = round.options.filter((option) => option.id !== 'sun');
  assert.equal(distractors.filter((option) => option.category === 'weather').length, 1);
  assert.equal(distractors.length, 2);
});

test('目标词不重复最近三轮', () => {
  const recent = ['apple', 'cat', 'bird', 'duck'];
  assert.equal(RECENT_TARGET_LIMIT, 3);
  for (let index = 0; index < 80; index += 1) {
    const round = pickRound(null, POINT_GAME_POOL, recent, () => (index % 11) / 11);
    assert.ok(!['cat', 'bird', 'duck'].includes(round.target.id), `目标 ${round.target.id} 重复了最近三轮`);
  }
  const recentTarget = pickRound(item('duck'), POINT_GAME_POOL, recent, fixedRandom);
  assert.notEqual(recentTarget.target.id, 'duck');
  const preferred = pickRound(item('banana'), POINT_GAME_POOL, recent, fixedRandom);
  assert.equal(preferred.target.id, 'banana');
});

test('判定只区分点中与没点中', () => {
  const round = manualRound();
  assert.equal(judgePick(round, 'apple'), 'hit');
  assert.equal(judgePick(round, 'dog'), 'miss');
  assert.equal(judgePick(round, 'unknown'), 'miss');
});

test('提示语：点中直接肯定，点错先示范再重复目标，连续两次点错直接揭示', () => {
  const round = manualRound();
  assert.equal(roundPrompt(round), 'Find the apple!');
  assert.deepEqual(pointPrompt(round, 'apple', 0), { text: 'Yes! Apple.', reveal: false });

  const firstMiss = pointPrompt(round, 'dog', 1);
  assert.deepEqual(firstMiss, { text: 'This is a dog. Find the apple!', reveal: false });

  assert.equal(REVEAL_AFTER_MISSES, 2);
  const revealed = pointPrompt(round, 'dog', 2);
  assert.deepEqual(revealed, { text: 'Here! Apple.', reveal: true });

  const hitAfterMiss = pointPrompt(round, 'apple', 1);
  assert.deepEqual(hitAfterMiss, { text: 'Yes! Apple.', reveal: false });
});

test('提示语不含批评性表达', () => {
  const round = manualRound();
  const texts = [
    roundPrompt(round),
    pointPrompt(round, 'apple', 0).text,
    pointPrompt(round, 'dog', 1).text,
    pointPrompt(round, 'cup', 2).text,
  ];
  for (const text of texts) {
    assert.doesNotMatch(text, /\bno\b|\bwrong\b|\bnot\b|不对|错了|不是|失败/i);
  }
});

test('pointAttempts 只记录点过几次，不改对错相关计数', () => {
  const profile = recordIdentification(emptyLearningProfile(), {
    status: 'ok', english: 'apple', chinese: '苹果',
    example: 'I eat an apple.', exampleChinese: '我吃一个苹果。',
  }, now).profile;
  assert.equal(profile.cards[0].pointAttempts, 0);

  const once = recordPointAttempt(profile, 'apple', now);
  assert.equal(once.cards[0].pointAttempts, 1);
  assert.equal(once.cards[0].successCount, 0);
  assert.equal(once.cards[0].practiceCount, 0);
  assert.equal(once.cards[0].exposureCount, 0);

  const twice = recordPointAttempt(once, 'apple', now);
  assert.equal(twice.cards[0].pointAttempts, 2);

  const played = recordExposure(twice, 'apple', now);
  assert.equal(played.cards[0].exposureCount, 1);
  assert.equal(played.cards[0].pointAttempts, 2);
  assert.equal(played.cards[0].successCount, 0);

  assert.deepEqual(recordPointAttempt(profile, 'missing-card', now).cards, profile.cards);
  assert.equal(recordPointAttempt(profile, 'missing-card', now).lastLearningAt, now.toISOString());
});
