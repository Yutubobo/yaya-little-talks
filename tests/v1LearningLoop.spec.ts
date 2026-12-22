import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function readLatestDecision(page: import('@playwright/test').Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1) || null);
}

test('V1.0 十步主学习闭环（自动化）：进入→内置课程→计划→导学→证据→评估报告→下一步→刷新保留→备份导出', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });

  // 1–2：启动进入、当前内置课程/单元可用
  await page.goto('/');
  const plan = page.getByRole('region', { name: '下一课计划' });
  await expect(plan).toBeVisible();
  await expect(plan).toContainText('8 分钟 · 3 步');
  await expect(page.getByRole('region', { name: '教材进度' })).toContainText('吃饭与喝水');

  // 3–5：默认规则目标 + 当前计划；进入导学并完成 3 个独立目标
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  const pick = (name: string) => lesson.getByRole('button', { name, exact: true });
  await expect(pick('milk')).toBeEnabled();
  await pick('milk').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(lesson).toContainText('独立找对 3 / 3 个目标词');
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('completed');

  // 6–8：证据 → 规则评估/知识状态
  const finished = await readLatestDecision(page);
  expect(finished.outcome.evidenceIds.length).toBeGreaterThanOrEqual(3);
  const decisionStore = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}'));
  expect(JSON.stringify(decisionStore)).not.toContain('原始转写');
  const runStore = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-lesson-plan-runs-v1') || '{}'));
  expect(runStore.runs.at(-1).steps.find((step: { order: number }) => step.order === 3).status).toBe('ready');

  // 9–10：设置页学习报告（评估、薄弱点、复习、下一步）；报告证据可追溯
  await page.getByRole('button', { name: '家长设置' }).click();
  let report = page.getByRole('dialog').getByRole('region', { name: '学习报告' });
  await expect(report).toContainText('学习报告（规则评估）');
  await expect(report.getByLabel('评估汇总')).toContainText('正在积累 3');
  await expect(report).toContainText('独立理解命中 3');
  await expect(report.getByLabel('薄弱点').locator('li')).toHaveCount(3);
  await expect(report.getByLabel('下一步建议').locator('li').first()).toBeVisible();
  await expect(report.getByText('评估依据', { exact: false })).toBeVisible();

  // 11：刷新后学习记录/报告仍在；备份导出包含证据与报告所依赖的原始事件
  await page.getByRole('dialog').getByRole('button', { name: '完成' }).click();
  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  report = page.getByRole('dialog').getByRole('region', { name: '学习报告' });
  await expect(report.getByLabel('评估汇总')).toContainText('正在积累 3');
  await expect(report).toContainText('独立理解命中 3');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出备份' }).click();
  const download = await downloadPromise;
  const path = await download.path();
  const backup = JSON.parse(await readFile(path as string, 'utf8'));
  expect(backup.evidence.events.length).toBeGreaterThanOrEqual(3);
  expect(backup.classroom.progresses.length).toBeGreaterThan(0);
  expect(backup.lessonPlanRuns.runs.length).toBeGreaterThan(0);
});
