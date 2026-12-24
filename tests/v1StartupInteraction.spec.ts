import { expect, test } from './fixtures';
import { installRealtimeHarness } from './realtimeHarness';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse';
import {
  CLASSROOM_STORAGE_KEY,
  completeClassroomActivity,
  createClassroomProgress,
  emptyClassroomStore,
  setClassroomProgress,
} from '../src/lib/classroom';
import { flattenCourseActivities } from '../src/lib/coursePackage';

const CONFIGURED = {
  configured: true, region: 'cn-beijing',
  realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash',
};
const UNCONFIGURED = { configured: false, region: 'cn-beijing', realtimeModel: '', visionModel: '', ttsModel: '' };

test('V1.0 B4 启动配置检查：服务不可达有明确提示，重新检查成功后恢复实时入口', async ({ page }) => {
  let calls = 0;
  let available = false;
  await page.route('**/api/config', (route) => {
    calls += 1;
    if (!available) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"config unavailable"}' });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(CONFIGURED) });
  });
  await page.goto('/');
  const notice = page.getByRole('alert', { name: '启动与配置检查' });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('无法连接本机服务');
  await expect(notice).toContainText('/api/config');
  await expect(notice).toContainText('演示与内置课程');
  await expect(page.getByRole('button', { name: '实时', exact: true })).toHaveCount(0);
  await expect(page.getByText('百炼已就绪')).toHaveCount(0);

  available = true;
  await notice.getByRole('button', { name: '重新检查' }).click();
  await expect(page.getByRole('button', { name: '实时', exact: true })).toBeVisible();
  await expect(page.getByText('百炼已就绪')).toBeVisible();
  await expect(page.getByRole('alert', { name: '启动与配置检查' })).toHaveCount(0);
  expect(calls).toBeGreaterThanOrEqual(2);
});

test('V1.0 B4 启动配置检查：未配置百炼时明确区分演示可用与实时未配置，不显示“已就绪”', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/config', (route) => {
    calls += 1;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(UNCONFIGURED) });
  });
  await page.goto('/');
  const notice = page.getByRole('status', { name: '启动与配置检查' });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('实时能力尚未配置');
  await expect(notice).toContainText('演示与内置课程可用');
  await expect(notice).toContainText('.env');
  await expect(page.getByText('百炼已就绪')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '实时', exact: true })).toHaveCount(0);
  // 未配置时核心演示仍可用
  await expect(page.getByRole('button', { name: '点一个物品开始吧' })).toBeEnabled();
  await expect(page.getByText('体验演示', { exact: true })).toBeVisible();
  // configured:false 是合法配置，不得触发自动重试（StrictMode 最多两次挂载请求）。
  await page.waitForTimeout(800);
  expect(calls).toBeLessThanOrEqual(2);
});

test('V1.0 B4 启动配置检查：首次 /api/config 失败会自动重试一次，成功即恢复实时入口', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/config', (route) => {
    calls += 1;
    // StrictMode 首次挂载的请求可能被 cleanup 取消；前两次 mock 都失败，确保第二次挂载后的第一次真实尝试失败、自动重试才成功。
    if (calls <= 2) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"config unavailable"}' });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(CONFIGURED) });
  });
  await page.goto('/');
  // 全量并行/CI 的慢加载下仍给自动重试留出足够时间（此前 5s 偶发超时）。
  await expect(page.getByRole('button', { name: '实时', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('百炼已就绪')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('alert', { name: '启动与配置检查' })).toHaveCount(0, { timeout: 15_000 });
  expect(calls).toBeGreaterThanOrEqual(3);
  expect(calls).toBeLessThanOrEqual(4);
});

test('V1.0 B4 启动配置检查：/api/config 超时会被中止并自动重试，重试成功恢复入口', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/config', async (route) => {
    calls += 1;
    if (calls <= 2) {
      // StrictMode 首次挂载的请求可能被 cleanup 取消；前两次都不响应，确保第二次挂载后的第一次真实尝试确实等到 4 秒超时并自动重试。
      await new Promise((resolve) => setTimeout(resolve, 4_600));
      try { await route.abort(); } catch { /* 页面已关闭或请求已中止 */ }
      return;
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(CONFIGURED) });
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: '实时', exact: true })).toBeVisible({ timeout: 12_000 });
  await expect(page.getByText('百炼已就绪')).toBeVisible();
  expect(calls).toBeGreaterThanOrEqual(3);
  expect(calls).toBeLessThanOrEqual(4);
});

test('V1.0 B4 启动配置检查：两次 /api/config 都超时，显示超时提示且演示仍可用', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/config', async (route) => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 4_400));
    try { await route.abort(); } catch { /* 页面已关闭或请求已中止 */ }
  });
  await page.goto('/');
  const notice = page.getByRole('alert', { name: '启动与配置检查' });
  await expect(notice).toBeVisible({ timeout: 14_000 });
  await expect(notice).toContainText('配置检查超时');
  await expect(notice).toContainText('4 秒内没有响应');
  await expect(notice).toContainText('已自动重试一次');
  await expect(notice).toContainText('演示与内置课程');
  await expect(page.getByRole('button', { name: '实时', exact: true })).toHaveCount(0);
  await expect(page.getByText('体验演示', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '点一个物品开始吧' })).toBeEnabled();
  // React StrictMode 首次挂载可能额外发起/取消一次；至少应看到首轮+自动重试，不能无限重试。
  expect(calls).toBeGreaterThanOrEqual(2);
  expect(calls).toBeLessThanOrEqual(3);
});

test('V1.0 B4 实时启动防双击：同步双点只发出一次实时 offer', async ({ page }) => {
  const harness = await installRealtimeHarness(page);
  await page.goto('/');
  const start = page.getByRole('button', { name: '开始和芽芽对话' });
  await expect(start).toBeEnabled();
  await start.evaluate((element) => {
    const button = element as HTMLButtonElement;
    button.click();
    button.click();
  });
  await expect.poll(() => harness.getOfferCount()).toBe(1);
  await page.waitForTimeout(250);
  expect(harness.getOfferCount()).toBe(1);
});

test('V1.0 B4 下一课计划 start_now 步骤有“开始下一步”CTA：从计划直达听词点图导学', async ({ page }) => {
  const pkg = createBuiltinCoursePackage();
  const liveKey = 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-live';
  let progress = createClassroomProgress(pkg);
  progress = completeClassroomActivity(progress, pkg, liveKey, new Date('2026-12-20T12:00:00.000Z'), 23);
  const classroomStore = setClassroomProgress(emptyClassroomStore(), progress);
  await page.addInitScript(({ store }) => {
    localStorage.setItem('yaya-classroom-v1', JSON.stringify(store));
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  }, { store: classroomStore });
  await page.goto('/');
  const plan = page.getByRole('region', { name: '下一课计划' });
  const first = plan.locator('ol > li').first();
  await expect(first).toHaveAttribute('data-readiness', 'start_now');
  await expect(first).toContainText('听词点图');
  const cta = first.getByRole('button', { name: '开始下一步：听词点图' });
  await expect(cta).toBeVisible();
  await cta.click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toBeVisible();
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(async () => page.evaluate(() => {
    const entries = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries || [];
    return entries.at(-1)?.decision?.activityKey;
  })).toContain('unit-23-meals-words');
});

test('V1.0 B4 下一步 CTA：实时对话步骤需要配置并启动实时会话', async ({ page }) => {
  const harness = await installRealtimeHarness(page);
  await page.goto('/');
  const plan = page.getByRole('region', { name: '下一课计划' });
  const first = plan.locator('ol > li').first();
  await expect(first).toContainText('实时对话');
  const cta = first.getByRole('button', { name: '开始下一步：实时对话' });
  await expect(cta).toBeEnabled();
  await cta.click();
  await expect.poll(() => harness.getOfferCount()).toBe(1);
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
});

test('V1.0 B4 下一步 CTA：全部实时/听词点图完成后 start_now 是引导共读，直达阅读器并走完整本、回写 completed outcome 与课堂进度', async ({ page }) => {
  const pkg = createBuiltinCoursePackage();
  let progress = createClassroomProgress(pkg);
  for (const ref of flattenCourseActivities(pkg)) {
    if (ref.activity.type === 'live_dialogue' || ref.activity.type === 'guided_words') {
      progress = completeClassroomActivity(progress, pkg, ref.key, new Date('2026-12-20T12:00:00.000Z'), 23);
    }
  }
  const classroomStore = setClassroomProgress(emptyClassroomStore(), progress);
  await page.addInitScript(({ store }) => {
    localStorage.setItem('yaya-classroom-v1', JSON.stringify(store));
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  }, { store: classroomStore });
  await page.goto('/');
  const plan = page.getByRole('region', { name: '下一课计划' });
  const first = plan.locator('ol > li').first();
  await expect(first).toContainText('引导共读：Baby Babble');
  await first.getByRole('button', { name: '开始下一步：引导共读：Baby Babble' }).click();
  const reader = page.getByRole('region', { name: '绘本引导共读' });
  await expect(reader).toBeVisible();

  // 从 start_now CTA 进入后，走完整本引导共读（朗读/提问/提示/再试/翻页），核对 outcome 与课堂进度。
  const choice = (name: string) => reader.getByRole('button', { name, exact: true });
  await expect(reader).toContainText('Find the peas!');
  await choice('milk').click();
  await expect(reader).toContainText('Look! Milk. Find the peas!');
  await choice('peas').click();
  await expect(reader).toContainText('Teddy bear!');
  await choice('teddy bear').click();
  await expect(reader).toContainText('Time to wash.');
  await choice('milk').click();
  await expect(choice('bath')).toBeEnabled();
  await choice('apple').click();
  await expect(reader).toContainText('All done!');
  await expect(reader).toContainText('自己找到 1 / 3 个任务');
  await expect.poll(async () => page.evaluate(() => {
    const log = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}');
    return log.entries?.at(-1)?.outcome?.status;
  })).toBe('completed');
  const state = await page.evaluate(() => {
    const log = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}');
    const classroom = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = classroom.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    const latest = log.entries?.at(-1) || null;
    const evidence = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events || [];
    const latestRun = JSON.parse(localStorage.getItem('yaya-lesson-plan-runs-v1') || '{}').runs?.at(-1) || null;
    return {
      latest,
      activityStatus: progress?.activities?.['book-baby-babble::read-baby-babble::read-baby-babble-pages']?.status,
      guidedEvidenceIds: evidence.filter((event: { context: string }) => event.context === 'guided_reading').map((event: { id: string }) => event.id),
      latestRunStatus: latestRun?.status,
      latestStepStatus: latestRun?.steps?.find((step: { decisionId: string | null }) => step.decisionId === latest?.id)?.status,
    };
  });
  expect(state.latest?.outcome?.resultSummary).toContain('共读任务全部走完（3 个）');
  expect(state.latest?.outcome?.resultSummary).toContain('活动完成不等于全部独立掌握');
  expect(state.activityStatus).toBe('completed');
  expect(state.latest?.outcome?.evidenceIds?.length).toBeGreaterThan(0);
  expect(state.latest?.outcome?.evidenceIds.every((id: string) => state.guidedEvidenceIds.includes(id))).toBe(true);
  expect(state.latestStepStatus).toBe('completed');
  expect(state.latestRunStatus).toBe('completed');
});

test('V1.0 B4 退出保护：进行中的导学在刷新/离开前触发 beforeunload 确认', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toBeVisible();
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.accept();
  });
  await page.reload();
  expect(dialogs).toContain('beforeunload');
  await expect(page.getByRole('button', { name: '家长设置' })).toBeVisible();
});

test('V1.0 B4 导学中清除全部本机数据：只弹清空确认，不额外弹 beforeunload，旧导学不复活', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toBeVisible();
  await page.getByRole('button', { name: '家长设置' }).click();
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.accept();
  });
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.getByRole('button', { name: '清除全部本机数据' }).click(),
  ]);
  expect(dialogs).toEqual(['confirm']);
  await expect(page.getByRole('region', { name: '导学小课堂' })).toHaveCount(0);
  expect(await page.evaluate(() => {
    const classroom = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const evidence = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    return { progresses: classroom.progresses?.length || 0, events: evidence.events?.length || 0 };
  })).toEqual({ progresses: 0, events: 0 });
});
