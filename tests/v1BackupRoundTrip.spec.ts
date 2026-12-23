import { expect, test } from './fixtures';
import { readFile } from 'node:fs/promises';

test('V1.0 同一流程导出→全新浏览器环境导入恢复：设置 voice/证据/课堂/报告/计划完整回来', async ({ page, browser }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });

  // 在环境 A 真实走完一节导学，产生课堂进度、证据、决策与学习报告。
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  const pick = (name: string) => lesson.getByRole('button', { name, exact: true });
  await expect(pick('milk')).toBeEnabled();
  await pick('milk').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(lesson).toContainText('独立找对 3 / 3 个目标词');
  await expect.poll(async () => page.evaluate(() => {
    const log = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}');
    return log.entries?.at(-1)?.outcome?.status;
  })).toBe('completed');

  await page.getByRole('button', { name: '家长设置' }).click();
  let report = page.getByRole('dialog').getByRole('region', { name: '学习报告' });
  await expect(report.getByLabel('评估汇总')).toContainText('正在积累 3');
  await expect(report).toContainText('独立理解命中 3');
  await expect(report.getByLabel('薄弱点').locator('li')).toHaveCount(3);
  // 改一个非默认设置（Momo → Jennifer），确保下方“设置恢复”不是默认值碰巧相等。
  await page.getByRole('dialog').locator('.voice-option').filter({ hasText: '詹妮弗' }).click();
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').voice)).toBe('Jennifer');

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出备份' }).click();
  const download = await downloadPromise;
  const exportedPath = await download.path();
  expect(exportedPath).not.toBeNull();
  const exportedText = await readFile(exportedPath as string, 'utf8');
  const backup = JSON.parse(exportedText) as {
    evidence: { events: unknown[] };
    classroom: { progresses: unknown[] };
    lessonPlanRuns: { runs: unknown[] };
    settings: { voice: string };
  };
  expect(backup.evidence.events.length).toBeGreaterThanOrEqual(3);
  expect(backup.classroom.progresses.length).toBeGreaterThan(0);
  expect(backup.lessonPlanRuns.runs.length).toBeGreaterThan(0);
  expect(backup.settings.voice).toBe('Jennifer');

  // 环境 B：全新浏览器上下文（localStorage 为空），不是同一个页面。
  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  try {
    await pageB.goto(new URL('/', page.url()).toString());
    expect(await pageB.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{"events":[]}').events.length)).toBe(0);
    await pageB.getByRole('button', { name: '家长设置' }).click();
    const dialogB = pageB.getByRole('dialog');
    await expect(dialogB.getByRole('region', { name: '学习报告' })).toContainText('正在积累 0');
    expect(await pageB.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').voice)).not.toBe('Jennifer');

    let importDialogs = 0;
    pageB.on('dialog', (dialog) => { importDialogs += 1; void dialog.accept(); });
    await pageB.locator('.backup-section input[type="file"]').setInputFiles({
      name: 'roundtrip-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exportedText),
    });
    await expect.poll(() => importDialogs).toBe(1);
    await expect(pageB.locator('.toast')).toContainText('备份已恢复：设置、课程与学习记录按备份替换');
    const restoredReport = dialogB.getByRole('region', { name: '学习报告' });
    await expect(restoredReport.getByLabel('评估汇总')).toContainText('正在积累 3');
    await expect(restoredReport).toContainText('独立理解命中 3');
    await expect(restoredReport.getByLabel('薄弱点').locator('li')).toHaveCount(3);
    await expect(dialogB.getByRole('region', { name: '学习进度' })).toContainText('吃饭与喝水');

    // 恢复后的本地数据完整：证据、decision outcome、课堂活动 completed、plan/run 保留。
    const restored = await pageB.evaluate(() => {
      const classroom = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
      const progress = classroom.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
      const log = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}');
      return {
        evidenceCount: JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0,
        latestOutcome: log.entries?.at(-1)?.outcome?.status,
        completedActivities: Object.values(progress?.activities || {}).filter((activity: { status?: string }) => activity.status === 'completed').length,
        runs: JSON.parse(localStorage.getItem('yaya-lesson-plan-runs-v1') || '{}').runs?.length || 0,
        settingsVoice: JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').voice,
      };
    });
    expect(restored.evidenceCount).toBeGreaterThanOrEqual(3);
    expect(restored.latestOutcome).toBe('completed');
    expect(restored.completedActivities).toBeGreaterThanOrEqual(1);
    expect(restored.runs).toBeGreaterThanOrEqual(1);
    expect(restored.settingsVoice).toBe('Jennifer');

    // 刷新后仍保留（导入不是只更新内存）。
    await pageB.getByRole('dialog').getByRole('button', { name: '完成' }).click();
    await pageB.reload();
    await pageB.getByRole('button', { name: '家长设置' }).click();
    const afterReloadReport = pageB.getByRole('dialog').getByRole('region', { name: '学习报告' });
    await expect(afterReloadReport.getByLabel('评估汇总')).toContainText('正在积累 3');
    await expect(pageB.getByRole('dialog').getByRole('region', { name: '学习进度' })).toContainText('吃饭与喝水');
  } finally {
    await contextB.close();
  }
});
