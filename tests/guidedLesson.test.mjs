import test from 'node:test';
import assert from 'node:assert/strict';
import { UNITS, unitsForStage } from '../src/lib/curriculum.ts';
import {
  GUIDED_LESSON_STORAGE_KEY,
  GUIDED_MAX_PASSES_PER_TARGET,
  answerGuidedPick,
  createGuidedLessonState,
  emptyGuidedLessonProgress,
  getGuidedLesson,
  guidedPrompt,
  loadGuidedLessonProgress,
  migrateGuidedLessonProgress,
  recordGuidedLessonProgress,
  saveGuidedLessonProgress,
  selectGuidedLessonUnit,
  summarizeGuidedLesson,
} from '../src/lib/guidedLesson.ts';
import { POINT_GAME_POOL } from '../src/lib/pointGame.ts';

function memoryStorage(initial = null) {
  const values = new Map(initial === null ? [] : [[GUIDED_LESSON_STORAGE_KEY, initial]]);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test('每个课程单元都有三目标导学课，且只使用现有点图素材', () => {
  assert.equal(UNITS.length, 8);
  for (const unit of UNITS) {
    const lesson = getGuidedLesson(unit.id);
    assert.ok(lesson, `缺少 ${unit.id} 的导学课`);
    assert.equal(lesson.unitId, unit.id);
    assert.equal(lesson.theme, unit.theme);
    assert.equal(lesson.targets.length, 3);
    assert.equal(new Set(lesson.targets.map((target) => target.id)).size, 3);
    for (const target of lesson.targets) {
      assert.ok(POINT_GAME_POOL.some((item) => item.id === target.id));
      assert.ok(target.option.emoji);
      assert.ok(target.modelEn.length > 0 && target.modelEn.length <= 40);
      assert.ok(target.modelZh.length > 0);
      assert.match(guidedPrompt(target), /^[A-Z].*Find the .+!$/);
      assert.doesNotMatch(guidedPrompt(target), /\bwrong\b|\bno\b|不对|错了/i);
    }
  }
  assert.equal(getGuidedLesson('unknown-unit'), null);
});

test('第一次就点对会记录独立完成并切换到下一目标', () => {
  const lesson = getGuidedLesson('unit-23-meals');
  const initial = createGuidedLessonState(lesson);
  assert.equal(initial.currentTargetId, 'milk');
  assert.equal(initial.phase, 'active');
  assert.equal(initial.stats.milk.passes, 1);
  assert.equal(answerGuidedPick(initial, 'not-an-option', lesson), null);

  const answer = answerGuidedPick(initial, 'milk', lesson);
  assert.ok(answer);
  assert.equal(answer.outcome, 'hit');
  assert.equal(answer.revealed, false);
  assert.equal(answer.firstTry, true);
  assert.equal(answer.supported, false);
  assert.match(answer.feedback, /^Yes! Milk\. More milk\.$/);
  assert.equal(answer.nextTargetId, 'water');
  assert.equal(answer.state.currentTargetId, 'water');
  assert.equal(answer.state.stats.milk.independentHit, true);
  assert.equal(answer.state.stats.milk.passes, 1);
  assert.equal(answer.state.stats.water.passes, 1);
  assert.equal(answer.state.queue.at(-1), 'mouth');
  assert.equal(initial.currentTargetId, 'milk', '不应修改旧状态');
});

test('点错先提示，随后点对会排在后面再练一次；第二次独立点对仍算独立完成', () => {
  const lesson = getGuidedLesson('unit-23-meals');
  let state = createGuidedLessonState(lesson);
  const miss = answerGuidedPick(state, 'water', lesson);
  assert.equal(miss.outcome, 'miss');
  assert.equal(miss.revealed, false);
  assert.equal(miss.nextTargetId, 'milk');
  assert.match(miss.feedback, /^Look! Water\. More milk\. Find the milk!$/);
  state = miss.state;

  const supported = answerGuidedPick(state, 'milk', lesson);
  assert.equal(supported.outcome, 'hit');
  assert.equal(supported.firstTry, false);
  assert.equal(supported.supported, true);
  assert.equal(supported.state.stats.milk.independentHit, false);
  assert.equal(supported.state.stats.milk.supportedHit, true);
  assert.deepEqual(supported.state.queue, ['water', 'mouth', 'milk']);
  assert.equal(supported.state.currentTargetId, 'water');
  assert.equal(supported.state.stats.milk.passes, 1);
  state = supported.state;

  state = answerGuidedPick(state, 'water', lesson).state;
  state = answerGuidedPick(state, 'mouth', lesson).state;
  assert.equal(state.currentTargetId, 'milk', '提示后找到的目标词应再次出现');
  assert.equal(state.stats.milk.passes, 2);
  const retry = answerGuidedPick(state, 'milk', lesson);
  assert.equal(retry.firstTry, false);
  assert.equal(retry.state.stats.milk.independentHit, true);
  assert.equal(retry.state.phase, 'finished');
  assert.deepEqual(retry.summary, {
    unitId: 'unit-23-meals',
    targetCount: 3,
    independentCount: 3,
    supportedCount: 0,
    totalAttempts: 5,
    finished: true,
  });
});

test('连续两次点错会揭示答案并排入第二次练习，不会无限循环或标记为掌握', () => {
  const lesson = getGuidedLesson('unit-23-meals');
  let state = createGuidedLessonState(lesson);
  let answer = answerGuidedPick(state, 'water', lesson);
  state = answer.state;
  answer = answerGuidedPick(state, 'mouth', lesson);
  assert.equal(answer.outcome, 'miss');
  assert.equal(answer.revealed, true);
  assert.match(answer.feedback, /^Here! Milk\. More milk\.$/);
  assert.equal(answer.state.stats.milk.passes, 1);
  assert.equal(answer.state.stats.milk.revealed, true);
  assert.deepEqual(answer.state.queue, ['water', 'mouth', 'milk']);
  state = answer.state;

  state = answerGuidedPick(state, 'water', lesson).state;
  state = answerGuidedPick(state, 'mouth', lesson).state;
  assert.equal(state.stats.milk.passes, GUIDED_MAX_PASSES_PER_TARGET);
  answer = answerGuidedPick(state, 'water', lesson);
  assert.equal(answer.outcome, 'miss');
  assert.equal(answer.revealed, false);
  answer = answerGuidedPick(answer.state, 'water', lesson);
  assert.equal(answer.revealed, true);
  assert.equal(answer.state.phase, 'finished');
  assert.deepEqual(answer.summary, {
    unitId: 'unit-23-meals',
    targetCount: 3,
    independentCount: 2,
    supportedCount: 1,
    totalAttempts: 6,
    finished: true,
  });
  const summary = summarizeGuidedLesson(answer.state, lesson);
  assert.deepEqual(summary, answer.summary);
  assert.equal(answer.state.stats.milk.independentHit, false);
});

test('导学推进只在当前月龄阶段内按顺序选下一课，支持线索不足时留在原课', () => {
  const stage = 'stage-23-25';
  const [first, second] = unitsForStage(stage);
  let progress = emptyGuidedLessonProgress();
  assert.equal(selectGuidedLessonUnit(stage, progress), first.id);

  const supportedSummary = {
    unitId: first.id,
    targetCount: 3,
    independentCount: 2,
    supportedCount: 1,
    totalAttempts: 5,
    finished: true,
  };
  const stillFirst = recordGuidedLessonProgress(progress, supportedSummary, new Date('2026-12-20T01:00:00.000Z'));
  assert.equal(stillFirst.sessionCount, 1);
  assert.equal(stillFirst.lastSummary.independentCount, 2);
  assert.deepEqual(stillFirst.completedUnitIds, []);
  assert.equal(selectGuidedLessonUnit(stage, stillFirst), first.id);

  const readySummary = { ...supportedSummary, independentCount: 3, supportedCount: 0 };
  progress = recordGuidedLessonProgress(stillFirst, readySummary, new Date('2026-12-20T02:00:00.000Z'));
  assert.deepEqual(progress.completedUnitIds, [first.id]);
  assert.equal(progress.lastPlayedAt, '2026-12-20T02:00:00.000Z');
  assert.equal(selectGuidedLessonUnit(stage, progress), second.id);
  assert.notEqual(second.id, unitsForStage('stage-25-27')[0].id);

  progress = recordGuidedLessonProgress(progress, {
    ...readySummary,
    unitId: second.id,
  }, new Date('2026-12-20T03:00:00.000Z'));
  assert.equal(selectGuidedLessonUnit(stage, progress), first.id, '本阶段都体验完后从第一课复习，不跨阶段');
  assert.equal(progress.sessionCount, 3);
});

test('导学进度能持久化、清理损坏字段且重复迁移幂等', () => {
  const storage = memoryStorage();
  const progress = {
    version: 1,
    completedUnitIds: ['unit-23-meals', 'unit-23-meals', 'missing', 42],
    sessionCount: 2,
    lastPlayedAt: '2026-12-20T02:00:00.000Z',
    lastSummary: {
      unitId: 'unit-23-play',
      targetCount: 99,
      independentCount: 2,
      supportedCount: 1,
      totalAttempts: 5,
      finished: true,
    },
  };
  const migrated = migrateGuidedLessonProgress(JSON.stringify(progress));
  assert.deepEqual(migrated.completedUnitIds, ['unit-23-meals']);
  assert.equal(migrated.lastSummary.targetCount, 3);
  assert.equal(migrated.lastSummary.independentCount, 2);
  assert.equal(migrated.lastSummary.supportedCount, 1);
  assert.deepEqual(migrateGuidedLessonProgress(migrated), migrated);
  assert.equal(saveGuidedLessonProgress(migrated, storage), true);
  assert.deepEqual(loadGuidedLessonProgress(storage), migrated);

  assert.deepEqual(migrateGuidedLessonProgress('{broken'), emptyGuidedLessonProgress());
  assert.deepEqual(migrateGuidedLessonProgress(null), emptyGuidedLessonProgress());
  assert.deepEqual(loadGuidedLessonProgress(null), emptyGuidedLessonProgress());
  assert.equal(saveGuidedLessonProgress(migrated, null), false);
  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('full'); } };
  assert.deepEqual(loadGuidedLessonProgress(throwing), emptyGuidedLessonProgress());
  assert.equal(saveGuidedLessonProgress(migrated, throwing), false);
});
