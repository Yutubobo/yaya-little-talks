import { expect, test, type Page } from '@playwright/test';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence';
import { PARENT_GOAL_STORAGE_KEY } from '../src/lib/learningGoal';

function append(ledger: ReturnType<typeof emptyEvidenceLedger>, draft: Parameters<typeof appendEvidence>[1], at: string) {
  return appendEvidence(ledger, draft, new Date(at))!.ledger;
}

function hit(ledger: ReturnType<typeof emptyEvidenceLedger>, at: string, activityKey: string, targetId: string) {
  return append(ledger, {
    kind: 'selection', context: 'guided_words', activityKey, targetId,
    outcome: 'hit', independent: true, supported: false, revealed: false,
  }, at);
}

async function openSettings(page: Page) {
  await page.getByRole('button', { name: '家长设置' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '家长小设置' })).toBeVisible();
  return dialog;
}

test('V1.0 B3 学习报告：规则评估汇总、薄弱点、复习建议与下一步均可从本机证据追溯', async ({ page }) => {
  let ledger = emptyEvidenceLedger();
  ledger = hit(ledger, '2026-12-18T01:00:00.000Z', 'unit-23-meals::l1::words-a', 'apple');
  ledger = hit(ledger, '2026-12-18T02:00:00.000Z', 'unit-23-meals::l2::words-b', 'apple');
  ledger = hit(ledger, '2026-12-19T01:00:00.000Z', 'unit-23-meals::l2::words-b', 'apple');
  ledger = hit(ledger, '2026-12-18T01:00:00.000Z', 'unit-23-meals::l1::words-a', 'water');
  ledger = hit(ledger, '2026-12-19T01:00:00.000Z', 'unit-23-meals::l2::words-b', 'water');
  ledger = append(ledger, {
    kind: 'selection', context: 'guided_words', activityKey: 'unit-23-meals::l2::words-b', targetId: 'water',
    outcome: 'miss', independent: false, supported: false, revealed: false,
  }, '2026-12-20T01:00:00.000Z');
  ledger = append(ledger, { kind: 'exposure', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk' }, '2026-12-19T03:00:00.000Z');
  await page.clock.install({ time: new Date('2026-12-20T12:00:00.000Z') });
  await page.addInitScript((payload) => {
    localStorage.setItem('yaya-evidence-v1', JSON.stringify(payload));
    localStorage.setItem('yaya-sessions-v1', JSON.stringify({
      version: 1,
      sessions: [{ startedAt: '2026-12-19T01:00:00.000Z', durationMs: 300_000, turns: 3, childUtterances: 2 }],
    }));
  }, ledger);

  await page.goto('/');
  const dialog = await openSettings(page);
  const report = dialog.getByRole('region', { name: '学习报告' });
  await expect(report).toBeVisible();
  await expect(report).toContainText('学习报告（规则评估）');
  await expect(report).toContainText('证据较充分 1 · 正在积累 0 · 需要再复习 1 · 已接触 1');
  await expect(report.getByLabel('薄弱点')).toContainText('water');
  await expect(report.getByLabel('薄弱点')).toContainText('需要再复习');
  await expect(report.getByLabel('薄弱点')).toContainText('建议：');
  await expect(report.getByLabel('复习建议')).toContainText('apple');
  await expect(report.getByLabel('下一步建议').locator('li').first()).toHaveAttribute('data-activity-key', /unit-23-meals/);
  await expect(report).toContainText('曝光/发声只代表接触或参与，不是掌握');
  await expect(report.getByText('评估依据', { exact: false })).toBeVisible();
});

test('V1.0 B3 家长学习目标：选择后自然顺序偏向目标活动，持久化并在刷新后保留；可恢复自动', async ({ page }) => {
  let ledger = emptyEvidenceLedger();
  ledger = hit(ledger, '2026-12-18T01:00:00.000Z', 'unit-23-meals::l1::words-a', 'apple');
  ledger = hit(ledger, '2026-12-18T02:00:00.000Z', 'unit-23-meals::l2::words-b', 'apple');
  ledger = hit(ledger, '2026-12-19T01:00:00.000Z', 'unit-23-meals::l2::words-b', 'apple');
  await page.clock.install({ time: new Date('2026-12-20T12:00:00.000Z') });
  await page.addInitScript((payload) => {
    localStorage.setItem('yaya-evidence-v1', JSON.stringify(payload));
  }, ledger);

  await page.goto('/');
  let dialog = await openSettings(page);
  let report = dialog.getByRole('region', { name: '学习报告' });
  const firstStep = report.getByLabel('下一步建议').locator('li').first();
  await expect(firstStep).toHaveAttribute('data-activity-key', /unit-23-meals/);
  const initialActivityKey = await firstStep.getAttribute('data-activity-key');

  // 月龄内无任何目标概念覆盖活动：标注“暂不生效”且实际不改自然顺序。
  await expect(report.getByLabel('本阶段学习目标').locator('option[value="goal:unit-25-dressing"]')).toContainText('暂不生效');
  await report.getByLabel('本阶段学习目标').selectOption('goal:unit-25-dressing');
  await expect(report).toContainText('当前月龄没有覆盖该目标概念的适用活动');
  await expect(firstStep).toHaveAttribute('data-activity-key', initialActivityKey as string);

  // 月龄外目标但与适龄活动共享概念：不能标“暂不生效”，实际会改变自然顺序（仍只选适龄活动）。
  await expect(report.getByLabel('本阶段学习目标').locator('option[value="goal:unit-25-bath"]')).not.toContainText('暂不生效');
  await report.getByLabel('本阶段学习目标').selectOption('goal:unit-25-bath');
  await expect(report).not.toContainText('目标暂不生效');
  await expect(firstStep).not.toHaveAttribute('data-activity-key', initialActivityKey as string);
  await expect(firstStep).toHaveAttribute('data-activity-key', /unit-23-/);

  await report.getByLabel('本阶段学习目标').selectOption('goal:unit-23-play');
  await expect(report).toContainText('已选「轮流与收拾玩具」');
  await expect(report.getByLabel('下一步建议').locator('li').first()).toHaveAttribute('data-activity-key', /unit-23-play/);
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || 'null')?.goalId, PARENT_GOAL_STORAGE_KEY)).toBe('goal:unit-23-play');

  await page.reload();
  dialog = await openSettings(page);
  report = dialog.getByRole('region', { name: '学习报告' });
  await expect(report.getByLabel('本阶段学习目标')).toHaveValue('goal:unit-23-play');
  await expect(report).toContainText('已选「轮流与收拾玩具」');
  await expect(report.getByLabel('下一步建议').locator('li').first()).toHaveAttribute('data-activity-key', /unit-23-play/);

  await report.getByLabel('本阶段学习目标').selectOption('');
  await expect(report.getByLabel('下一步建议').locator('li').first()).toHaveAttribute('data-activity-key', /unit-23-meals/);
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), PARENT_GOAL_STORAGE_KEY)).toBeNull();
});
