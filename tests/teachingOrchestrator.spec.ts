import { expect, test } from '@playwright/test';

const REVIEW_KEY = 'unit-23-play::unit-23-play-lesson-1::unit-23-play-words';

test('知识状态为需要再复习时，实际导学入口优先选择包含该概念的另一活动并记录决策理由', async ({ page }) => {
  await page.addInitScript((activityKey) => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
    localStorage.setItem('yaya-evidence-v1', JSON.stringify({
      version: 1,
      nextSeq: 3,
      events: [
        {
          id: 'evt-toy-1', at: '2026-12-19T08:00:00.000Z', kind: 'selection', context: 'guided_words',
          activityKey, targetId: 'toy', outcome: 'hit', independent: true, supported: false, revealed: false,
        },
        {
          id: 'evt-toy-2', at: '2026-12-19T08:05:00.000Z', kind: 'selection', context: 'guided_words',
          activityKey, targetId: 'toy', outcome: 'miss', independent: false, supported: false, revealed: false,
        },
      ],
    }));
  }, REVIEW_KEY);
  await page.goto('/');
  const progress = page.getByRole('region', { name: '教材进度' });
  await expect(progress).toContainText('最近一次明确理解未成功');

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('轮流与收拾玩具 · 听词点图');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.decision)).toMatchObject({
    action: 'review',
    strategyId: 'review-needs',
    activityKey: REVIEW_KEY,
    difficulty: 'easier',
  });
  expect(await page.evaluate(() => {
    const log = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}');
    const decision = log.entries?.at(-1)?.decision;
    return {
      hasEvidenceIds: Array.isArray(decision?.evidenceIds) && decision.evidenceIds.length >= 2,
      hasRationale: typeof decision?.rationale === 'string' && decision.rationale.includes('复习'),
      policyVersion: decision?.policyVersion,
    };
  })).toEqual({ hasEvidenceIds: true, hasRationale: true, policyVersion: 'yaya-learning-policy-v1' });
});
