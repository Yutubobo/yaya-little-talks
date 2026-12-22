import { expect, test, type Page } from '@playwright/test';

const READING_KEY = 'book-baby-babble::read-baby-babble::read-baby-babble-pages';

async function readDecisionState(page: Page) {
  return page.evaluate(() => {
    const log = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}');
    const runs = JSON.parse(localStorage.getItem('yaya-lesson-plan-runs-v1') || '{}');
    const history = JSON.parse(localStorage.getItem('yaya-lesson-plans-v1') || '{}');
    return {
      entries: log.entries || [],
      latest: log.entries?.at(-1) || null,
      latestRun: runs.runs?.at(-1) || null,
      latestPlan: history.plans?.at(-1) || null,
      evidence: JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events || [],
    };
  });
}

test('绘本可从自由翻读切到引导共读，完成朗读、提问、提示、再试和翻页，并记录到同一课堂进度', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      (window as unknown as { lastUtterance: string }).lastUtterance = utterance.text;
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
  });
  await page.goto('/');

  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  await expect(settings.getByRole('region', { name: '教材与课程包' })).toContainText('芽芽双语启蒙 · 内置课程');
  await settings.getByLabel('选一本书').selectOption('baby-babble');
  await settings.getByLabel('选一页').selectOption('0');
  await settings.getByRole('button', { name: '引导共读', exact: true }).click();

  const reader = page.getByRole('region', { name: '绘本引导共读' });
  await expect(reader).toContainText('引导共读：Baby Babble');
  await expect(reader).toContainText('More peas!');
  const choice = (name: string) => reader.getByRole('button', { name, exact: true });

  // 进入引导共读即开始一条真实 decision + 单步计划 + run；不是只写课堂进度。
  await expect.poll(async () => {
    const state = await readDecisionState(page);
    return state.latest?.decision?.activityKey;
  }).toBe(READING_KEY);
  const started = await readDecisionState(page);
  expect(started.latest.decision).toMatchObject({ activityKey: READING_KEY, action: 'ask' });
  expect(started.latest.selection).toMatchObject({ mode: 'rule-only', chosenCandidateId: 'c1' });
  expect(started.latest.planRef).toMatchObject({ order: 1 });
  expect(started.latest.outcome).toBeUndefined();
  expect(started.latestPlan.plan.planId).toBe(started.latest.planRef.planId);
  expect(started.latestPlan.plan.steps[0]).toMatchObject({ activityKey: READING_KEY, order: 1 });
  expect(started.latestRun.steps.find((step: { decisionId: string | null }) => step.decisionId === started.latest.id)).toMatchObject({
    activityKey: READING_KEY,
    status: 'running',
  });

  await expect(choice('peas')).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as { lastUtterance: string }).lastUtterance)).toBe('Find the peas!');
  await choice('milk').click();
  await expect(reader).toContainText('Look! Milk. Find the peas!');
  await expect(choice('peas')).toBeEnabled();
  await choice('peas').click();

  await expect(reader).toContainText('Teddy bear!');
  await expect(choice('teddy bear')).toBeEnabled();
  await choice('teddy bear').click();

  await expect(reader).toContainText('Time to wash.');
  await expect(choice('milk')).toBeEnabled();
  await choice('milk').click();
  await expect(choice('bath')).toBeEnabled();
  await choice('apple').click();

  await expect(reader).toContainText('All done!');
  await expect(reader).toContainText('自己找到 1 / 3 个任务');
  await expect(reader).toContainText('不代表已经掌握');
  await expect.poll(() => page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = store.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    return progress?.activities?.['book-baby-babble::read-baby-babble::read-baby-babble-pages']?.status;
  })).toBe('completed');
  await expect.poll(async () => (await readDecisionState(page)).latest?.outcome?.status).toBe('completed');
  const completed = await readDecisionState(page);
  expect(completed.latest.planRef).toEqual(started.latest.planRef);
  expect(completed.latest.outcome.resultSummary).toContain('共读任务全部走完（3 个）：独立找对 1 / 3 个');
  expect(completed.latest.outcome.resultSummary).toContain('活动完成不等于全部独立掌握');
  expect(completed.latest.outcome.evidenceCountDelta).toBe(completed.latest.outcome.evidenceIds.length);
  const guidedEvidence = completed.evidence.filter((event: { context: string }) => event.context === 'guided_reading');
  expect(completed.latest.outcome.evidenceIds).toHaveLength(guidedEvidence.length);
  expect(completed.latest.outcome.evidenceIds.every((id: string) => guidedEvidence.some((event: { id: string }) => event.id === id))).toBe(true);
  expect(completed.latestRun.steps.find((step: { decisionId: string | null }) => step.decisionId === started.latest.id)).toMatchObject({
    activityKey: READING_KEY,
    status: 'completed',
  });
  expect(completed.latestRun.status).toBe('completed');
  expect(await page.evaluate(() => {
    const ledger = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    const events = ledger.events || [];
    return {
      exposures: events.filter((event: { kind: string; context: string }) => event.kind === 'exposure' && event.context === 'guided_reading').length,
      selections: events.filter((event: { kind: string; context: string }) => event.kind === 'selection' && event.context === 'guided_reading').length,
      independent: events.filter((event: { kind: string; independent?: boolean }) => event.kind === 'selection' && event.independent === true).length,
    };
  })).toEqual({ exposures: 5, selections: 5, independent: 1 });

  // “再读一次”不新开 decision/attempt；仍沿用本次 completed outcome，不伪造新审计。
  const decisionsBeforeReread = (await readDecisionState(page)).entries.length;
  await reader.getByRole('button', { name: '再读一次' }).click();
  await expect(reader).toContainText('Find the peas!');
  await expect(reader.getByRole('button', { name: '跳过当前活动' })).toHaveCount(0);
  await expect.poll(async () => (await readDecisionState(page)).entries.length).toBe(decisionsBeforeReread);
  await expect.poll(async () => (await readDecisionState(page)).latest?.outcome?.status).toBe('completed');

  await reader.locator('.book-mode-switch').click();
  const free = page.getByRole('region', { name: '绘本模式' });
  await expect(free).toContainText('请家长陪同');
  await expect(free.getByRole('button', { name: '下一页' })).toBeDisabled();
  await expect(free.getByRole('button', { name: '引导共读', exact: true })).toBeVisible();
  // 完成后切自由翻读不会把 completed 降级成 interrupted。
  await expect.poll(async () => (await readDecisionState(page)).latest?.outcome?.status).toBe('completed');
});

test('自由翻读也能单独记录听过证据，但不会替孩子完成引导共读活动', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '自由翻读', exact: true }).click();
  const free = page.getByRole('region', { name: '绘本模式' });
  await expect(free).toContainText('More peas!');
  await expect.poll(() => page.evaluate(() => {
    const ledger = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    return (ledger.events || []).filter((event: { kind: string; context: string }) => event.kind === 'exposure' && event.context === 'free_reading').length;
  })).toBe(1);
  expect(await page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = store.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    return progress?.activities?.['book-baby-babble::read-baby-babble::read-baby-babble-pages']?.status || 'not_started';
  })).toBe('not_started');
  expect((await readDecisionState(page)).entries).toHaveLength(0);
});

test('引导共读切换自由翻读/再进入/提前退出都如实回写 interrupted 或保持新 running 决策', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  await settings.getByLabel('选一本书').selectOption('baby-babble');
  await settings.getByLabel('选一页').selectOption('0');
  await settings.getByRole('button', { name: '引导共读', exact: true }).click();
  const reader = page.getByRole('region', { name: '绘本引导共读' });
  await expect(reader).toContainText('引导共读：Baby Babble');
  await expect.poll(async () => (await readDecisionState(page)).latest?.decision?.activityKey).toBe(READING_KEY);
  const first = (await readDecisionState(page)).latest;

  // 引导共读 → 自由翻读：中断当前 attempt，run step 同步 interrupted。
  await reader.locator('.book-mode-switch').click();
  const free = page.getByRole('region', { name: '绘本模式' });
  await expect(free).toContainText('请家长陪同');
  await expect.poll(async () => (await readDecisionState(page)).latest?.outcome?.status).toBe('interrupted');
  const exited = await readDecisionState(page);
  expect(exited.latest.id).toBe(first.id);
  expect(exited.latest.planRef).toEqual(first.planRef);
  expect(exited.latest.outcome.resultSummary).toContain('切换到自由翻读');
  expect(exited.latest.outcome.evidenceCountDelta).toBe(exited.latest.outcome.evidenceIds.length);
  expect(exited.latestRun.steps.find((step: { decisionId: string | null }) => step.decisionId === first.id)).toMatchObject({ status: 'interrupted' });
  // 自由翻读的 evidence 必须存在，但不能被算进随后 guided attempt 的 outcome。
  await expect.poll(async () => {
    const state = await readDecisionState(page);
    return state.evidence.filter((event: { context: string }) => event.context === 'free_reading').length;
  }).toBeGreaterThan(0);
  const freeEvidenceIds = (await readDecisionState(page)).evidence
    .filter((event: { context: string }) => event.context === 'free_reading')
    .map((event: { id: string }) => event.id);
  expect(exited.latest.outcome.evidenceIds.some((id: string) => freeEvidenceIds.includes(id))).toBe(false);

  // 自由翻读 → 引导共读：新 decision/plan/run；再点击退出，回写 interrupted。
  await free.getByRole('button', { name: '引导共读', exact: true }).click();
  await expect(reader).toContainText('引导共读：Baby Babble');
  await expect.poll(async () => (await readDecisionState(page)).entries.length).toBe(2);
  const second = (await readDecisionState(page)).latest;
  expect(second.id).not.toBe(first.id);
  expect(second.outcome).toBeUndefined();
  expect(second.decision).toMatchObject({ activityKey: READING_KEY, action: 'ask' });
  expect(second.planRef).toMatchObject({ order: 1 });
  await expect(reader.getByRole('button', { name: '退出绘本' })).toBeVisible();
  await reader.getByRole('button', { name: '退出绘本' }).click();
  await expect(reader).toHaveCount(0);
  await expect.poll(async () => (await readDecisionState(page)).latest?.outcome?.status).toBe('interrupted');
  const ended = await readDecisionState(page);
  expect(ended.latest.id).toBe(second.id);
  expect(ended.latest.outcome.resultSummary).toContain('退出绘本共读');
  expect(ended.latest.outcome.evidenceIds.some((id: string) => freeEvidenceIds.includes(id))).toBe(false);
  expect(ended.latest.outcome.evidenceIds.every((id: string) => ended.evidence.some((event: { id: string; context: string }) => event.id === id && event.context === 'guided_reading'))).toBe(true);
  expect(ended.latestRun.steps.find((step: { decisionId: string | null }) => step.decisionId === second.id)).toMatchObject({ status: 'interrupted' });
});
