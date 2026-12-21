import type { GuidedLessonSummary } from './guidedLesson.ts';

export const GUIDED_READING_REVIEW_STRATEGIES = ['review-needs', 'review-due', 'review-all-experienced'] as const;

/**
 * 绘本共读完成语义：
 * - 自然 guided-reading：走完全部任务即活动完成；独立证据另计，0 独立也完成活动但不等于达标。
 * - needs_review/due 复习步骤：至少 1 次独立理解证据才算完成，否则如实 incomplete、保持待复习。
 */
export function guidedReadingOutcomeSummary(
  summary: GuidedLessonSummary,
  strategyId: string | null | undefined,
): { completed: boolean; resultSummary: string } {
  const reviewStep = (GUIDED_READING_REVIEW_STRATEGIES as readonly string[]).includes(strategyId || '');
  const completed = !reviewStep || summary.independentCount > 0;
  const base = `共读任务全部走完（${summary.targetCount} 个）：独立找对 ${summary.independentCount} / ${summary.targetCount} 个；提示/揭示后 ${summary.supportedCount} 个；总点按 ${summary.totalAttempts} 次；活动完成不等于全部独立掌握`;
  return {
    completed,
    resultSummary: completed ? base : `${base}；本次为复习步骤但未取得独立理解证据，保持待复习`,
  };
}
