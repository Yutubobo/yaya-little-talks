import test from 'node:test';
import assert from 'node:assert/strict';
import { GUIDED_READING_REVIEW_STRATEGIES, guidedReadingOutcomeSummary } from '../src/lib/guidedReadingOutcome.ts';

function summary(independentCount, targetCount = 3) {
  return {
    unitId: 'book-baby-babble::read-baby-babble::read-baby-babble-pages',
    targetCount,
    independentCount,
    supportedCount: targetCount - independentCount,
    totalAttempts: targetCount * 2,
    finished: true,
  };
}

test('绘本共读完成语义：自然共读走完即完成（0 独立也如实写不等于掌握）；复习步骤 0 独立为 incomplete', () => {
  const naturalZero = guidedReadingOutcomeSummary(summary(0), 'guided-reading');
  assert.equal(naturalZero.completed, true);
  assert.equal(naturalZero.resultSummary, '共读任务全部走完（3 个）：独立找对 0 / 3 个；提示/揭示后 3 个；总点按 6 次；活动完成不等于全部独立掌握');
  assert.ok(naturalZero.resultSummary.includes('不等于全部独立掌握'));
  assert.ok(!naturalZero.resultSummary.includes('走完 0 / 3'));

  const naturalPartial = guidedReadingOutcomeSummary(summary(1), 'guided-reading');
  assert.equal(naturalPartial.completed, true);
  assert.ok(naturalPartial.resultSummary.includes('独立找对 1 / 3 个'));

  for (const strategyId of GUIDED_READING_REVIEW_STRATEGIES) {
    const reviewZero = guidedReadingOutcomeSummary(summary(0), strategyId);
    assert.equal(reviewZero.completed, false, strategyId);
    assert.ok(reviewZero.resultSummary.includes('保持待复习'), strategyId);
    const reviewHit = guidedReadingOutcomeSummary(summary(1), strategyId);
    assert.equal(reviewHit.completed, true, strategyId);
    assert.ok(!reviewHit.resultSummary.includes('保持待复习'), strategyId);
  }

  // 没有活跃 decision/策略时不应把自然完成误判为复习失败。
  assert.equal(guidedReadingOutcomeSummary(summary(0), null).completed, true);
  assert.equal(guidedReadingOutcomeSummary(summary(0), 'guided-word-practice').completed, true);
});
