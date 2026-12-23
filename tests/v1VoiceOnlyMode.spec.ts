import { expect, test } from './fixtures';
import { completeResponse, installRealtimeHarness, realtimeDiagnostics, realtimeEvents, startRealtime } from './realtimeHarness';

async function requestedConstraints(page: import('@playwright/test').Page) {
  return page.evaluate(() => (window as unknown as {
    requestedMediaConstraints?: Array<Record<string, unknown>>;
  }).requestedMediaConstraints || []);
}

test('V1.0 B4 纯语音模式：只请求麦克风、不显示摄像头画面，识物禁用、实时对话可用', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const toggle = settings.getByRole('checkbox', { name: /纯语音模式/ });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();
  await settings.getByRole('button', { name: '完成' }).click();

  await startRealtime(page);

  const requests = await requestedConstraints(page);
  expect(requests.length).toBeGreaterThan(0);
  const last = requests[requests.length - 1];
  expect(last.audio).toBeTruthy();
  expect(last.video).toBeUndefined();
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks.flat().map((track) => track.kind)).toEqual(['audio']);

  await expect(page.getByText('纯语音模式（未启用摄像头）', { exact: true })).toBeVisible();
  await expect(page.getByText('AI 正在听', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '点选识物' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '关闭摄像头' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '打开摄像头' })).toHaveCount(0);
  await expect(page.locator('.control-caption')).toContainText('纯语音模式');
  await expect(page.locator('.stage-guide')).toContainText('纯语音模式：只用麦克风，不启用摄像头');
  await expect(page.locator('.stage-guide')).not.toContainText('点一下物品');
  await expect(page.locator('video.camera-preview')).toHaveAttribute('aria-label', '纯语音模式不显示摄像头画面');
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
});

test('V1.0 B4 纯语音模式：设置持久化到刷新后；关闭后下次实时恢复摄像头+麦克风', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('checkbox', { name: /纯语音模式/ }).check();
  await page.getByRole('button', { name: '完成' }).click();
  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  const toggle = page.getByRole('checkbox', { name: /纯语音模式/ });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await page.getByRole('button', { name: '完成' }).click();

  await startRealtime(page);
  const requests = await requestedConstraints(page);
  const last = requests[requests.length - 1];
  expect(last.audio).toBeTruthy();
  expect(last.video).toBeTruthy();
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks.flat().map((track) => track.kind).sort()).toEqual(['audio', 'video']);
  await expect(page.getByText('AI 正在看', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '关闭摄像头' })).toBeVisible();
  await expect(page.getByRole('button', { name: '点选识物' })).toBeEnabled();
});

test('V1.0 B4 纯语音模式：连续 talk 失败与无语音窗口也不会自动抓拍（无摄像头）', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-14T08:00:00.000Z') });
  const { identifyRequests } = await installRealtimeHarness(page);
  await page.addInitScript(() => {
    const raw = JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}') as Record<string, unknown>;
    localStorage.setItem('yaya-settings-v1', JSON.stringify({ ...raw, voiceOnlyMode: true }));
  });
  await page.route('**/api/talk', (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: '测试决策服务不可用' }),
  }));
  await startRealtime(page);
  await expect(page.getByText('纯语音模式（未启用摄像头）', { exact: true })).toBeVisible();

  let responseCount = 1;
  for (let failure = 1; failure < 3; failure += 1) {
    await page.clock.fastForward(4_000);
    responseCount += 1;
    await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(responseCount);
    await completeResponse(page, `voice-failed-talk-${failure}`);
  }
  expect(identifyRequests).toHaveLength(0);
  for (let elapsed = 4_000; elapsed <= 120_000; elapsed += 4_000) {
    await page.clock.fastForward(4_000);
    responseCount += 1;
    await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBeGreaterThanOrEqual(responseCount);
    await completeResponse(page, `voice-quiet-fallback-${elapsed}`);
  }
  // 不发起自动识物（没有摄像头），也不请求 /api/identify。
  expect(identifyRequests).toHaveLength(0);
  await expect(page.getByText('纯语音模式（未启用摄像头）', { exact: true })).toBeVisible();
});

test('V1.0 B4 纯语音模式：麦克风权限被拒时只提示麦克风，不再要求摄像头', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.addInitScript(() => {
    const raw = JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}') as Record<string, unknown>;
    localStorage.setItem('yaya-settings-v1', JSON.stringify({ ...raw, voiceOnlyMode: true }));
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => { throw new DOMException('Denied for test', 'NotAllowedError'); },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect(page.locator('.toast')).toContainText('请允许使用麦克风');
  await expect(page.locator('.toast')).not.toContainText('摄像头');
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeEnabled();
});

test('V1.0 B4 纯语音模式：实时中切换只下次生效；结束再开始恢复 audio+video', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('checkbox', { name: /纯语音模式/ }).check();
  await page.getByRole('button', { name: '完成' }).click();
  await startRealtime(page);
  await expect(page.getByText('纯语音模式（未启用摄像头）', { exact: true })).toBeVisible();

  // 实时中关闭纯语音：只保存，不让当前会话突然请求/显示摄像头。
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('checkbox', { name: /纯语音模式/ }).uncheck();
  await page.getByRole('button', { name: '完成' }).click();
  await expect(page.locator('.toast')).toContainText('下一次实时学习生效');
  await expect(page.getByText('纯语音模式（未启用摄像头）', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '关闭摄像头' })).toHaveCount(0);

  await page.getByRole('button', { name: '结束学习' }).click();
  await expect(page.getByRole('button', { name: '结束学习' })).toHaveCount(0);
  await startRealtime(page);
  const requests = await requestedConstraints(page);
  const last = requests[requests.length - 1];
  expect(last.video).toBeTruthy();
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks.at(-1)?.map((track) => track.kind).sort()).toEqual(['audio', 'video']);
  await expect(page.getByRole('button', { name: '关闭摄像头' })).toBeVisible();
  await expect(page.getByText('AI 正在看', { exact: true })).toBeVisible();
});

test('V1.0 B4 自动降级：摄像头获取失败时自动仅用麦克风继续（不持久化设置）', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.addInitScript(() => {
    const state = window as unknown as { fallbackGumCalls: number; fallbackConstraints: unknown[] };
    state.fallbackGumCalls = 0;
    state.fallbackConstraints = [];
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async (constraints: MediaStreamConstraints) => {
        state.fallbackConstraints.push(constraints);
        state.fallbackGumCalls += 1;
        if (state.fallbackGumCalls === 1) throw new DOMException('Camera unavailable', 'NotFoundError');
        const stream = new MediaStream();
        const context = new AudioContext();
        stream.addTrack(context.createMediaStreamDestination().stream.getAudioTracks()[0]);
        return stream;
      },
    });
  });
  await startRealtime(page);
  expect(await page.evaluate(() => (window as unknown as { fallbackGumCalls: number }).fallbackGumCalls)).toBe(2);
  const constraints = await page.evaluate(() => (window as unknown as { fallbackConstraints: Array<Record<string, unknown>> }).fallbackConstraints);
  expect(constraints[0].video).toBeTruthy();
  expect(constraints[1].video).toBeUndefined();
  expect(constraints[1].audio).toBeTruthy();
  await expect(page.getByText('纯语音模式（未启用摄像头）', { exact: true })).toBeVisible();
  await expect(page.locator('.toast')).toContainText('已自动改用纯语音');
  await expect(page.getByRole('button', { name: '点选识物' })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').voiceOnlyMode)).not.toBe(true);
});

test('V1.0 B4 自动降级：待权限期间结束学习后，不再发起麦克风重试也不弹降级成功提示', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.addInitScript(() => {
    const state = window as unknown as { gumCalls: number; rejectGum?: (error: unknown) => void };
    state.gumCalls = 0;
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: () => {
        state.gumCalls += 1;
        return new Promise<MediaStream>((_resolve, reject) => { state.rejectGum = reject; });
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { gumCalls: number }).gumCalls)).toBe(1);

  await page.getByRole('button', { name: '结束学习' }).click();
  await expect(page.locator('.toast')).toContainText('已取消启动');
  await page.evaluate(() => {
    (window as unknown as { rejectGum?: (error: unknown) => void }).rejectGum?.(new DOMException('Denied later', 'NotAllowedError'));
  });
  await page.waitForTimeout(300);

  // 取消后旧启动不得再请求麦克风，也不得弹出“已自动改用纯语音”的成功提示。
  expect(await page.evaluate(() => (window as unknown as { gumCalls: number }).gumCalls)).toBe(1);
  await expect(page.locator('.toast')).not.toContainText('已自动改用纯语音');
  await expect(page.getByText('纯语音模式（未启用摄像头）', { exact: true })).toHaveCount(0);
  expect((await realtimeDiagnostics(page)).mediaTracks.flat()).toHaveLength(0);
});
