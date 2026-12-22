import { expect, test, type Page } from '@playwright/test';
import { emitRealtime, installRealtimeHarness, startRealtime } from './realtimeHarness';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse';
import { flattenCourseActivities } from '../src/lib/coursePackage';
import {
  CLASSROOM_STORAGE_KEY,
  completeClassroomActivity,
  createClassroomProgress,
  emptyClassroomStore,
  setClassroomProgress,
} from '../src/lib/classroom';

async function readLatestDecision(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1) || null);
}

async function readPlanHistory(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('yaya-lesson-plans-v1') || '{}'));
}

async function readPlanRunStore(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('yaya-lesson-plan-runs-v1') || '{}'));
}

test('导学完成后回写 completed、绑定计划步骤，并在侧栏解释下一步调整', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
  await page.goto('/');
  const comparison = page.getByRole('region', { name: '计划调整说明' });
  await expect(comparison).toContainText('首次生成下一课计划');

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const started = await readLatestDecision(page);
  expect(started.outcome).toBeUndefined();
  expect(started.planRef).toMatchObject({
    order: 2,
    stepId: `${started.planRef.planId}:step-2`,
  });
  const history = await readPlanHistory(page);
  expect(history.version).toBe(1);
  expect(history.plans).toHaveLength(1);
  expect(history.plans[0].plan.planId).toBe(started.planRef.planId);
  expect(history.plans[0].decisionId).toBe(started.id);

  const pick = (name: string) => lesson.getByRole('button', { name, exact: true });
  await expect(pick('milk')).toBeEnabled();
  await pick('milk').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(lesson).toContainText('All done!');
  await expect(lesson).toContainText('独立找对 3 / 3 个目标词');

  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('completed');
  const finished = await readLatestDecision(page);
  expect(finished.planRef).toEqual(started.planRef);
  expect(finished.outcome).toMatchObject({ status: 'completed', activityKey: started.decision.activityKey });
  expect(finished.outcome.resultSummary).toContain('独立找对 3 / 3 个目标词');
  expect(finished.outcome.resultSummary).toContain('总点按 3 次');
  expect(finished.outcome.evidenceCountDelta).toBeGreaterThanOrEqual(3);
  expect(Array.isArray(finished.outcome.evidenceIds)).toBe(true);
  expect(finished.outcome.evidenceIds.length).toBe(finished.outcome.evidenceCountDelta);
  const runStore = await readPlanRunStore(page);
  expect(runStore.version).toBe(1);
  const run = runStore.runs.at(-1);
  expect(run.planId).toBe(started.planRef.planId);
  expect(run.status).toBe('active');
  expect(run.startedAt).toBeTruthy();
  const runStep = run.steps.find((step: { decisionId: string | null }) => step.decisionId === finished.id);
  expect(runStep).toMatchObject({
    stepId: started.planRef.stepId,
    order: 2,
    status: 'completed',
    outcomeStatus: 'completed',
    outcomeId: `${finished.id}:outcome`,
  });
  expect(runStep.evidenceIds).toEqual(finished.outcome.evidenceIds);
  expect(run.steps.find((step: { order: number }) => step.order === 3).status).toBe('ready');

  await expect(comparison).toHaveAttribute('data-relation', 'changed');
  await expect(comparison).toContainText('上一计划已完成，下一步已调整');
  await comparison.locator('summary').filter({ hasText: '查看计划变化' }).click();
  await expect(comparison).toContainText('上一计划已完成：独立找对 3 / 3 个目标词');
  await expect(comparison).toContainText('已根据新证据重算下一步');
  const completedAdvice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(completedAdvice).toHaveAttribute('data-action', 'continue');
  await expect(completedAdvice).toContainText('按当前规则计划继续');
  await expect(completedAdvice).toContainText('一次完成不等于长期掌握');

  await lesson.getByRole('button', { name: '完成', exact: true }).click();
  await expect(lesson).toHaveCount(0);
  const afterClose = await readLatestDecision(page);
  expect(afterClose.outcome).toEqual(finished.outcome);
  expect((await readPlanHistory(page)).plans).toHaveLength(1);

  // 家长设置能看到执行时间线：计划步骤 → 决策 → 结果 → 证据 ID。
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const timeline = settings.getByRole('region', { name: '教学执行时间线' });
  await expect(timeline).toContainText('听词点图');
  await expect(timeline).toContainText('结果：已完成');
  await expect(timeline).toContainText(`决策 ${finished.id}`);
  await expect(timeline).toContainText(`证据 ${finished.outcome.evidenceIds.length} 条`);
  await timeline.locator('summary').filter({ hasText: '查看证据 ID' }).first().click();
  await expect(timeline).toContainText(finished.outcome.evidenceIds[0]);
  await settings.getByRole('button', { name: '完成', exact: true }).click();

  // 刷新后计划历史、决策结果与调整说明都应保留。
  await page.reload();
  await expect(page.getByRole('region', { name: '计划调整说明' })).toContainText('上一计划已完成');
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('completed');
});

test('提前退出导学不会伪造完成：回写 interrupted 并在调整说明中如实提示', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const started = await readLatestDecision(page);

  await lesson.getByRole('button', { name: '退出导学小课堂' }).click();
  await expect(lesson).toHaveCount(0);
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const ended = await readLatestDecision(page);
  expect(ended.planRef).toEqual(started.planRef);
  expect(ended.outcome).toMatchObject({
    status: 'interrupted',
    activityKey: started.decision.activityKey,
    resultSummary: '在完成全部目标前退出导学小课堂',
  });
  expect(ended.outcome.evidenceCountDelta).toBeGreaterThanOrEqual(0);
  const endedRun = (await readPlanRunStore(page)).runs.at(-1);
  const endedStep = endedRun.steps.find((step: { decisionId: string | null }) => step.decisionId === started.id);
  expect(endedRun.status).toBe('paused');
  expect(endedRun.currentStepRunId).toBeNull();
  expect(endedStep).toMatchObject({ status: 'interrupted', outcomeStatus: 'interrupted' });
  expect(endedStep.evidenceIds).toEqual(ended.outcome.evidenceIds);

  const comparison = page.getByRole('region', { name: '计划调整说明' });
  await expect(comparison).toContainText(/上一计划提前结束/);
  await comparison.locator('summary').filter({ hasText: '查看计划变化' }).click();
  await expect(comparison).toContainText('提前结束：在完成全部目标前退出导学小课堂');
  await expect(comparison).toContainText('未取得预期证据，本次未改变下一步计划');

  // 仅时间/计划标识因窗口聚焦刷新而改变时，不能把未变化的步骤说成“已重排”。
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(comparison).toContainText('上一计划提前结束，步骤未变化（仅计划标识更新）');
  await expect(comparison).toContainText('未取得预期证据，步骤未变化（仅计划标识更新）');
  await expect(comparison).not.toContainText('计划已重排');
  const interruptedAdvice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(interruptedAdvice).toHaveAttribute('data-action', 'pause');
  await expect(interruptedAdvice).toHaveAttribute('data-strategy', 'pause_and_resume');
  await expect(interruptedAdvice).toContainText('暂停并保留，稍后继续');
  await expect(interruptedAdvice).toContainText('不把中断当作已掌握');

  // 聚焦刷新换了 planId 后再次开始同一份计划：复用同一个 run 并重绑 stepId，不能留下重复的 active run。
  const runsBeforeRestart = (await readPlanRunStore(page)).runs;
  expect(runsBeforeRestart).toHaveLength(1);
  const oldRunId = runsBeforeRestart[0].id;
  const oldPlanId = runsBeforeRestart[0].planId;
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const restartedDecision = await readLatestDecision(page);
  await expect.poll(async () => (await readPlanRunStore(page)).runs.length).toBe(1);
  const restartedRuns = (await readPlanRunStore(page)).runs;
  expect(restartedRuns[0].id).toBe(oldRunId);
  expect(restartedRuns[0].planId).not.toBe(oldPlanId);
  expect(restartedRuns[0].planId).toBe(restartedDecision.planRef.planId);
  expect(restartedRuns[0].status).toBe('active');
  expect(restartedRuns[0].steps.find((step: { decisionId: string | null }) => step.decisionId === restartedDecision.id)).toMatchObject({
    status: 'running',
    stepId: restartedDecision.planRef.stepId,
    order: 2,
  });
});

test('实时课堂结束会回写 interrupted，并关联到计划的实时步骤', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(1);
  const started = await readLatestDecision(page);
  expect(started.outcome).toBeUndefined();
  expect(started.planRef.stepId).toBe(`${started.planRef.planId}:step-1`);
  expect((await readPlanHistory(page)).plans.at(-1).plan.planId).toBe(started.planRef.planId);

  await page.getByRole('button', { name: '结束学习' }).click();
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const ended = await readLatestDecision(page);
  expect(ended.planRef).toEqual(started.planRef);
  expect(ended.outcome).toMatchObject({ status: 'interrupted', activityKey: started.decision.activityKey });
  expect(ended.outcome.resultSummary).toMatch(/实时课堂结束，本次仅完整播放 \d+\/\d+ 句/);
  expect(ended.outcome.evidenceCountDelta).toBeGreaterThanOrEqual(0);
  const pausedAdvice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(pausedAdvice).toHaveAttribute('data-action', 'pause');
  await expect(pausedAdvice).toHaveAttribute('data-strategy', 'pause_and_resume');
  await expect(pausedAdvice).toContainText('家长已暂停');

  const comparison = page.getByRole('region', { name: '计划调整说明' });
  await expect(comparison).toContainText(/上一计划提前结束/);
  await comparison.locator('summary').filter({ hasText: '查看计划变化' }).click();
  await expect(comparison).toContainText('提前结束：实时课堂结束');
});

test('家长跳过实时活动：立即结束、回写 interrupted 与家长跳过原因，不把跳过当作学习证据也不自动开新活动', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(1);
  const started = await readLatestDecision(page);
  const countBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.length || 0);
  const evidenceBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0);

  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  await expect(page.getByRole('button', { name: '跳过当前活动' })).toHaveCount(0);
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const skipped = await readLatestDecision(page);
  expect(skipped.id).toBe(started.id);
  expect(skipped.planRef).toEqual(started.planRef);
  expect(skipped.outcome).toMatchObject({ status: 'interrupted', activityKey: started.decision.activityKey });
  expect(skipped.outcome.resultSummary).toBe('家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容');
  const evidenceAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0);
  expect(evidenceAfter).toBe(evidenceBefore);

  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toHaveAttribute('data-action', 'pause');
  await expect(advice).toHaveAttribute('data-strategy', 'pause_and_resume');
  await expect(advice).toContainText('家长已跳过当前活动');
  await expect(advice).toContainText('不把跳过当作学习证据');
  await expect(advice).toContainText('等待下一次规则重算');
  const countAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.length || 0);
  expect(countAfter).toBe(countBefore);

  // 跳过之后家长可再次开始 live：新 decision 在 starting 阶段不得被上一活动的 parentSkipped 提前结算为 interrupted。
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await expect(page.getByRole('button', { name: '跳过当前活动' })).toBeVisible();
  const restarted = await readLatestDecision(page);
  expect(restarted.id).not.toBe(started.id);
  expect(restarted.outcome).toBeUndefined();
  await expect(page.locator('body')).not.toContainText('家长已跳过当前活动');

  // 新 live 正常结束仍按暂停/结束语义，不被上一活动的跳过信号污染。
  await page.getByRole('button', { name: '结束学习' }).click();
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const endedAfterRestart = await readLatestDecision(page);
  expect(endedAfterRestart.outcome.resultSummary).toMatch(/实时课堂结束，本次仅完整播放 \d+\/\d+ 句/);
  await expect(page.getByRole('region', { name: '下一步策略建议' })).toContainText('家长已暂停');
});

test('家长跳过导学小课堂：关闭导学、回写 interrupted 与 parent_skip 建议，不自动推进新活动', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const started = await readLatestDecision(page);
  const countBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.length || 0);

  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(lesson).toHaveCount(0);
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const skipped = await readLatestDecision(page);
  expect(skipped.id).toBe(started.id);
  expect(skipped.planRef).toEqual(started.planRef);
  expect(skipped.outcome.resultSummary).toBe('家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容');
  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toHaveAttribute('data-action', 'pause');
  await expect(advice).toHaveAttribute('data-strategy', 'pause_and_resume');
  await expect(advice).toContainText('家长已跳过当前活动');
  await expect(advice).toContainText('等待下一次规则重算');
  const countAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.length || 0);
  expect(countAfter).toBe(countBefore);
});

test('家长跳过绘本引导共读：退出共读、回写 interrupted 与 parent_skip；自由翻读不提供跳过', async ({ page }) => {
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
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(1);
  const started = await readLatestDecision(page);
  const countBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.length || 0);

  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(reader).toHaveCount(0);
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const skipped = await readLatestDecision(page);
  expect(skipped.id).toBe(started.id);
  expect(skipped.planRef).toEqual(started.planRef);
  expect(skipped.outcome.resultSummary).toBe('家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容');
  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toHaveAttribute('data-action', 'pause');
  await expect(advice).toHaveAttribute('data-strategy', 'pause_and_resume');
  await expect(advice).toContainText('家长已跳过当前活动');
  const countAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.length || 0);
  expect(countAfter).toBe(countBefore);

  // 自由翻读不在 decision/outcome 链内，不显示“跳过当前活动”（只有普通退出）。
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '自由翻读', exact: true }).click();
  const free = page.getByRole('region', { name: '绘本模式' });
  await expect(free).toContainText('请家长陪同');
  await expect(page.getByRole('button', { name: '跳过当前活动' })).toHaveCount(0);

  // 自由翻读→顶栏“引导共读”是 BookReader 内部切换（App 的 bookSession.mode 仍可能为 free）：
  // 该路径的“跳过当前活动”也必须生效（verifier26 阻断回归）。
  await free.getByRole('button', { name: '引导共读', exact: true }).click();
  const reenteredReader = page.getByRole('region', { name: '绘本引导共读' });
  await expect(reenteredReader).toContainText('引导共读：Baby Babble');
  await expect.poll(async () => (await readLatestDecision(page))?.decision?.activityKey).toBeTruthy();
  const reentered = await readLatestDecision(page);
  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(reenteredReader).toHaveCount(0);
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const skippedFromFree = await readLatestDecision(page);
  expect(skippedFromFree.id).toBe(reentered.id);
  expect(skippedFromFree.outcome.resultSummary).toBe('家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容');
  await expect(page.getByRole('region', { name: '下一步策略建议' })).toContainText('家长已跳过当前活动');
});

test('已完成的实时活动再次进入后立即结束，不会把历史完成冒充成本次 completed', async ({ page }) => {
  const pkg = createBuiltinCoursePackage();
  const liveRefs = flattenCourseActivities(pkg).filter((ref) => (
    ref.activity.type === 'live_dialogue' && ref.minMonths <= 23 && ref.maxMonths >= 23
  ));
  let progress = createClassroomProgress(pkg);
  liveRefs.forEach((ref, index) => {
    progress = completeClassroomActivity(progress, pkg, ref.key, new Date(Date.UTC(2026, 11, 19, 1, index)), 23);
  });
  const store = setClassroomProgress(emptyClassroomStore(), progress);
  await installRealtimeHarness(page);
  await page.addInitScript((seed) => {
    localStorage.setItem('yaya-classroom-v1', JSON.stringify(seed));
  }, store);
  await startRealtime(page);
  await expect.poll(async () => (await readLatestDecision(page))?.decision?.activityKey).toBeTruthy();
  const started = await readLatestDecision(page);
  const key = started.decision.activityKey as string;
  expect(liveRefs.some((ref) => ref.key === key)).toBe(true);
  const classroomStatus = await page.evaluate((activityKey) => {
    const raw = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const match = raw.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    return match?.activities?.[activityKey]?.status;
  }, key);
  expect(classroomStatus).toBe('completed');

  await page.getByRole('button', { name: '结束学习' }).click();
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const ended = await readLatestDecision(page);
  expect(ended.outcome).toMatchObject({ status: 'interrupted', activityKey: key });
  expect(ended.outcome.resultSummary).toMatch(/实时课堂结束，本次仅完整播放 0\/\d+ 句/);
  expect(ended.outcome.resultSummary).not.toContain('已完整播放');
});

test('导学中刷新会把未完成尝试如实回写 interrupted，不再永久悬空', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const started = await readLatestDecision(page);
  expect(started.outcome).toBeUndefined();

  await page.reload();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toHaveCount(0);
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const ended = await readLatestDecision(page);
  expect(ended.planRef).toEqual(started.planRef);
  expect(ended.outcome).toMatchObject({
    status: 'interrupted',
    activityKey: started.decision.activityKey,
    resultSummary: '页面刷新或关闭，未记录到活动完成结果',
  });
  const comparison = page.getByRole('region', { name: '计划调整说明' });
  await expect(comparison).toContainText(/上一计划提前结束/);
  await comparison.locator('summary').filter({ hasText: '查看计划变化' }).click();
  await expect(comparison).toContainText('提前结束：页面刷新或关闭，未记录到活动完成结果');
});

test('导学未全部达标后点“再练一次”，最终全部独立达标会把同一 outcome 升级为 completed', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const started = await readLatestDecision(page);
  const pick = (name: string) => lesson.getByRole('button', { name, exact: true });

  // milk 连续两次没有独立找对（第一次点错后揭示；第二次提示下找到），最终只独立找对 2 / 3。
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('milk')).toBeEnabled();
  await pick('milk').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(pick('milk')).toBeEnabled();
  await pick('water').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(lesson).toContainText('All done!');
  await expect(lesson).toContainText('独立找对 2 / 3 个目标词');
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('incomplete');
  const incomplete = await readLatestDecision(page);
  expect(incomplete.planRef).toEqual(started.planRef);
  expect(incomplete.outcome.resultSummary).toContain('独立找对 2 / 3 个目标词');
  expect(incomplete.outcome.resultSummary).toContain('提示/揭示后 1 个');
  const incompleteAdvice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(incompleteAdvice).toHaveAttribute('data-action', 'change_strategy');
  await expect(incompleteAdvice).toHaveAttribute('data-strategy', 'show_visual_example');
  await expect(incompleteAdvice).toContainText('给出可视化示范');
  await expect(incompleteAdvice).toContainText('2 个合法策略候选');
  const blockedRun = (await readPlanRunStore(page)).runs.at(-1);
  const blockedStep = blockedRun.steps.find((step: { decisionId: string | null }) => step.decisionId === incomplete.id);
  expect(blockedRun.status).toBe('paused');
  expect(blockedStep).toMatchObject({ status: 'blocked', outcomeStatus: 'incomplete' });
  expect(blockedStep.evidenceIds).toEqual(incomplete.outcome.evidenceIds);

  await lesson.getByRole('button', { name: '再练一次' }).click();
  await expect(pick('milk')).toBeEnabled();
  await expect(lesson.getByRole('button', { name: '跳过当前活动' })).toHaveCount(0);
  await pick('milk').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(lesson).toContainText('All done!');
  await expect(lesson).toContainText('独立找对 3 / 3 个目标词');
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('completed');
  const upgraded = await readLatestDecision(page);
  expect(upgraded.id).toBe(incomplete.id);
  expect(upgraded.planRef).toEqual(incomplete.planRef);
  expect(upgraded.outcome.status).toBe('completed');
  expect(upgraded.outcome.resultSummary).toContain('独立找对 3 / 3 个目标词');
  expect(upgraded.outcome.recordedAt > incomplete.outcome.recordedAt).toBe(true);
  expect(upgraded.outcome.evidenceCountDelta).toBeGreaterThan(incomplete.outcome.evidenceCountDelta);
  await expect(page.getByRole('region', { name: '下一步策略建议' })).toHaveAttribute('data-action', 'continue');
  const upgradedRun = (await readPlanRunStore(page)).runs.at(-1);
  const upgradedStep = upgradedRun.steps.find((step: { decisionId: string | null }) => step.decisionId === upgraded.id);
  expect(upgradedRun.id).toBe(blockedRun.id);
  expect(upgradedRun.status).toBe('active');
  expect(upgradedStep).toMatchObject({ status: 'completed', outcomeStatus: 'completed' });
  expect(upgradedStep.evidenceIds).toEqual(upgraded.outcome.evidenceIds);
  await expect.poll(() => page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = store.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    return progress?.activities?.['unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words']?.status;
  })).toBe('completed');
});

test('未达标后再次进入导学先执行 show_visual_example 示范，并记录策略使用预算', async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const pick = (name: string) => lesson.getByRole('button', { name, exact: true });

  // 制造 incomplete：milk 连续两次未独立找对，其余两项独立找对。
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('milk')).toBeEnabled();
  await pick('milk').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(pick('milk')).toBeEnabled();
  await pick('water').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(lesson).toContainText('All done!');
  await expect(lesson).toContainText('独立找对 2 / 3 个目标词');
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('incomplete');
  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toHaveAttribute('data-strategy', 'show_visual_example');

  await lesson.getByRole('button', { name: '完成', exact: true }).click();
  await expect(lesson).toHaveCount(0);
  await expect(advice).toHaveAttribute('data-strategy', 'show_visual_example');
  const beforeUsage = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-replan-usage-v1') || '{}'));
  expect(beforeUsage.entries ?? []).toHaveLength(0);
  const evidenceCountBeforePreview = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0);

  // 再次进入导学：先看示范，不直接开始听辨；usage 记一次 show_visual_example。
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const secondLesson = page.getByRole('region', { name: '导学小课堂' });
  const example = secondLesson.getByRole('region', { name: '先看示范' });
  await expect(example).toBeVisible();
  await expect(example).toContainText('先看一遍，再自己找');
  await expect(example).toContainText('milk');
  await expect(example).toContainText('More milk.');
  await expect(secondLesson.getByRole('button', { name: 'milk', exact: true })).toHaveCount(0);
  // 示范预览不产生曝光/理解/表达证据，也不产生新 outcome。
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0)).toBe(evidenceCountBeforePreview);
  expect((await readLatestDecision(page)).outcome).toBeUndefined();
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const secondDecision = await readLatestDecision(page);
  const usage = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-replan-usage-v1') || '{}'));
  expect(usage.entries).toHaveLength(1);
  expect(usage.entries[0]).toMatchObject({
    strategyId: 'show_visual_example',
    decisionId: secondDecision.id,
    activityKey: secondDecision.decision.activityKey,
  });
  const runAfterStart = (await readPlanRunStore(page)).runs.at(-1);
  expect(runAfterStart.steps.find((step: { decisionId: string | null }) => step.decisionId === secondDecision.id)).toMatchObject({ status: 'running' });

  await example.getByRole('button', { name: '看好了，开始练习' }).click();
  await expect(example).toHaveCount(0);
  await expect(secondLesson.getByRole('button', { name: 'milk', exact: true })).toBeEnabled();
  // 示范本身不制造理解证据；此时仍未完成新的一次 outcome。
  expect((await readLatestDecision(page)).outcome).toBeUndefined();
});

test('重规划有两个合法策略候选时模型只能选候选，c2 选择真实生效并记录来源', async ({ page }) => {
  test.setTimeout(60_000);
  await page.route('**/api/speak', (route) => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'tts unavailable in this test' }),
  }));
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: '', visionModel: '', ttsModel: '', guideMode: 'js' }),
  }));
  const choiceBodies: Array<{ candidates?: Array<{ action?: string; strategyId?: string; expectedEvidence?: string[] }> }> = [];
  await page.route('**/api/teaching/choose', async (route) => {
    const body = route.request().postDataJSON();
    choiceBodies.push(body);
    const replan = Array.isArray(body.candidates) && body.candidates.some((candidate: { action?: string }) => candidate.action === 'change_strategy');
    if (replan) await new Promise((resolve) => setTimeout(resolve, 250));
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        candidateId: replan ? 'c2' : 'c1',
        selectedBy: 'model',
        promptVersion: 'replan-p1',
        model: 'planner-test',
      }),
    });
  });
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  const pick = (name: string) => lesson.getByRole('button', { name, exact: true });

  // 再制造一次 incomplete，让重规划产生 show_visual_example / repeat_same_prompt 两个合法候选。
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('milk')).toBeEnabled();
  await pick('milk').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(pick('milk')).toBeEnabled();
  await pick('water').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(lesson).toContainText('All done!');
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('incomplete');
  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toHaveAttribute('data-strategy', 'show_visual_example');
  await expect(advice).toContainText('2 个合法策略候选');
  await lesson.getByRole('button', { name: '完成', exact: true }).click();
  await expect(lesson).toHaveCount(0);

  // 双击：首击进入 in-flight；等待模型选择期间第二击不得重复发起模型请求/重复记 usage。
  await page.getByRole('button', { name: '跟芽芽上课' }).dblclick();
  const secondLesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(secondLesson).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(() => choiceBodies.filter((body) => body.candidates?.some((candidate) => candidate.action === 'change_strategy')).length).toBe(1);
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.length || 0)).toBe(2);
  const replanBody = choiceBodies.find((body) => body.candidates?.some((candidate) => candidate.action === 'change_strategy'));
  expect(replanBody.candidates).toHaveLength(2);
  expect(replanBody.candidates.map((candidate) => candidate.strategyId)).toEqual(['show_visual_example', 'repeat_same_prompt']);
  expect(replanBody.candidates.every((candidate) => candidate.action === 'change_strategy')).toBe(true);
  expect(replanBody.candidates.every((candidate) => candidate.expectedEvidence?.join(',') === 'comprehension')).toBe(true);

  // 模型选择 c2=repeat_same_prompt：不出现示范预览，直接开始正常听辨。
  await expect(secondLesson.getByRole('region', { name: '先看示范' })).toHaveCount(0);
  await expect(secondLesson.getByRole('button', { name: 'milk', exact: true })).toBeEnabled();
  await expect.poll(async () => (await readLatestDecision(page))?.planRef?.order).toBe(2);
  const secondDecision = await readLatestDecision(page);
  const usage = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-replan-usage-v1') || '{}'));
  expect(usage.entries).toHaveLength(1);
  expect(usage.entries[0]).toMatchObject({
    strategyId: 'repeat_same_prompt',
    decisionId: secondDecision.id,
    activityKey: secondDecision.decision.activityKey,
    selection: {
      mode: 'model',
      candidateIds: ['c1', 'c2'],
      chosenCandidateId: 'c2',
      promptVersion: 'replan-p1',
      model: 'planner-test',
    },
  });
});
