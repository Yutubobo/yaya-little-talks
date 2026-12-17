import { expect, test, type Page } from '@playwright/test';
import { emitRealtime, installRealtimeHarness, realtimeEvents, startRealtime } from './realtimeHarness';

async function beginNextSpeech(page: Page, responseId: string) {
  const previousCount = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '继续' });
  // 孩子这一轮先排本地模板，模型那句回来后把它顶掉：两条 response.create 要各配一个 response.created。
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(previousCount + 2);
  await emitRealtime(page, { type: 'response.created', response: { id: `${responseId}-superseded-quick-reply` } });
  await emitRealtime(page, { type: 'response.created', response: { id: responseId } });
}

type BrowserPerformanceRecord = {
  metric: string;
  status: string;
  requestId: string;
  sessionId?: string;
  serverMs?: number;
  at: number;
};

async function browserPerformanceRecords(page: import('@playwright/test').Page): Promise<BrowserPerformanceRecord[]> {
  return await page.evaluate(async () => {
    const performanceModule = await import('/src/lib/performance.ts');
    return performanceModule.getPerformanceRecords();
  });
}

test('realtime and vision metrics share request and session IDs without storing content', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await beginNextSpeech(page, 'response-measured');
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'response-measured', delta: 'Apple.' });
  await emitRealtime(page, { type: 'response.output_audio.started', response_id: 'response-measured' });
  await emitRealtime(page, { type: 'response.done', response: { id: 'response-measured' } });
  const responseCount = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
  await page.getByRole('button', { name: '点选识物' }).click();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(responseCount + 1);
  await emitRealtime(page, { type: 'response.created', response: { id: 'vision-teaching-measured' } });
  await emitRealtime(page, { type: 'response.output_audio.started', response_id: 'vision-teaching-measured' });
  await emitRealtime(page, { type: 'response.done', response: { id: 'vision-teaching-measured' } });

  const records = await browserPerformanceRecords(page);
  const metrics = records.map((record) => record.metric);
  for (const metric of ['media.permission', 'media.get_user_media', 'realtime.peer_connection', 'realtime.ice_gathering', 'realtime.sdp', 'realtime.session_updated', 'realtime.first_text', 'realtime.first_audio_event', 'vision.capture', 'vision.identify', 'vision.teaching_dispatch', 'vision.result_to_audio']) {
    expect(metrics).toContain(metric);
  }
  expect(metrics).not.toContain('realtime.first_audio_playback');
  const sdp = records.find((record) => record.metric === 'realtime.sdp');
  expect(sdp?.requestId).toBe(records.find((record) => record.metric === 'realtime.peer_connection')?.requestId);
  expect(sdp?.sessionId).toBe(records.find((record) => record.metric === 'media.get_user_media')?.sessionId);
  const vision = records.find((record) => record.metric === 'vision.identify');
  expect(vision?.requestId).toMatch(/^identify_session_/);
  expect(vision?.requestId).toBe(records.find((record) => record.metric === 'vision.capture')?.requestId);
  expect(vision?.sessionId).toBe(sdp?.sessionId);
  for (const record of records) {
    expect(record.at).toBeGreaterThan(0);
    expect(Object.keys(record).every((key) => ['metric', 'durationMs', 'status', 'errorCode', 'requestId', 'sessionId', 'serverMs', 'at'].includes(key))).toBe(true);
  }
});

test('120 realtime deltas cause no synchronous storage writes and persist in one idle batch', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.addInitScript(() => {
    const target = window as unknown as { performanceWrites: number };
    target.performanceWrites = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'yaya-performance-v1') target.performanceWrites += 1;
      return setItem.call(this, key, value);
    };
  });
  await startRealtime(page);
  await beginNextSpeech(page, 'response-batch');
  await page.evaluate(async () => {
    const performanceModule = await import('/src/lib/performance.ts');
    performanceModule.flushPerformanceRecords();
    (window as unknown as { performanceWrites: number }).performanceWrites = 0;
  });
  await page.evaluate(() => {
    const emitter = (window as unknown as { emitRealtime: (message: Record<string, unknown>) => void }).emitRealtime;
    for (let index = 0; index < 120; index += 1) {
      emitter({ type: 'response.output_audio_transcript.delta', response_id: 'response-batch', delta: `word${index} ` });
    }
    emitter({ type: 'response.done', response: { id: 'response-batch' } });
  });
  expect(await page.evaluate(() => (window as unknown as { performanceWrites: number }).performanceWrites)).toBe(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { performanceWrites: number }).performanceWrites)).toBe(1);
  await expect(page.locator('.message-assistant').last()).toContainText('word119');
});

test('independent deltas are frame-batched and reset cancels stale pending text', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);
  await beginNextSpeech(page, 'response-frames');
  const mutationBatches = await page.evaluate(async () => {
    const emitter = (window as unknown as { emitRealtime: (message: Record<string, unknown>) => void }).emitRealtime;
    let batches = 0;
    const observer = new MutationObserver(() => { batches += 1; });
    observer.observe(document.querySelector('.messages')!, { childList: true, subtree: true, characterData: true });
    for (let index = 0; index < 120; index += 1) {
      await new Promise<void>((resolve) => setTimeout(() => {
        emitter({ type: 'response.output_audio_transcript.delta', response_id: 'response-frames', delta: `word${index} ` });
        resolve();
      }, 0));
    }
    emitter({ type: 'response.done', response: { id: 'response-frames' } });
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    observer.disconnect();
    return batches;
  });
  expect(mutationBatches).toBeLessThan(120);
  await expect(page.locator('.message-assistant').last()).toContainText('word0 word1');
  await expect(page.locator('.message-assistant').last()).toContainText('word119');
  await expect(page.locator('.message-assistant .typing-dots')).toHaveCount(0);

  await page.evaluate(async () => {
    const emitter = (window as unknown as { emitRealtime: (message: Record<string, unknown>) => void }).emitRealtime;
    emitter({ type: 'response.created', response: { id: 'stale-response' } });
    emitter({ type: 'response.output_audio_transcript.delta', response_id: 'stale-response', delta: 'stale-after-reset' });
    (document.querySelector('.mode-switch button') as HTMLButtonElement).click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await expect(page.locator('.messages')).not.toContainText('stale-after-reset');
});

test('ending a session flushes the latest received text without a pending frame', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);
  await beginNextSpeech(page, 'response-stop');
  await page.evaluate(() => {
    const emitter = (window as unknown as { emitRealtime: (message: Record<string, unknown>) => void }).emitRealtime;
    emitter({ type: 'response.output_audio_transcript.delta', response_id: 'response-stop', delta: 'keep-before-stop' });
    (document.querySelector('.stop-button') as HTMLButtonElement).click();
  });
  await expect(page.locator('.message-assistant').last()).toContainText('keep-before-stop');
  await expect(page.getByRole('button', { name: '结束学习' })).toHaveCount(0);
});

test('permission failures appear in the protected local performance panel and can be cleared', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installRealtimeHarness(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => { throw new DOMException('Denied for test', 'NotAllowedError'); } },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect(page.locator('.toast')).toContainText('请允许使用摄像头和麦克风');
  const failed = await browserPerformanceRecords(page);
  expect(failed.filter((record) => record.metric === 'media.permission' && record.status === 'error')).toHaveLength(1);
  expect(failed.filter((record) => record.metric === 'media.get_user_media' && record.status === 'error')).toHaveLength(1);

  await page.goto('/admin');
  await page.getByLabel('管理员密码').fill('playwright-admin-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  await expect(page.getByRole('heading', { name: '本机性能样本' })).toBeVisible();
  const permissionRow = page.getByRole('row').filter({ hasText: '摄像头/麦克风授权' });
  await expect(permissionRow).toContainText('100.0%');
  expect(await permissionRow.textContent()).not.toContain('permission_denied');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '清空样本' }).click();
  await expect(page.getByText('还没有性能样本。请选择上方一项开始调试。')).not.toBeVisible();
  await expect(page.getByText('还没有性能样本。请先在儿童端完成一次实时连接、识物或 TTS 点读，再回来刷新。')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('yaya-performance-v1'))).toBeNull();
});

test('TTS separates synthesis timing from playback success and blocking failures', async ({ page }) => {
  await installRealtimeHarness(page);
  const requestIds: string[] = [];
  await page.route('**/api/speak', async (route) => {
    requestIds.push(route.request().headers()['x-request-id'] || '');
    await route.fulfill({ contentType: 'application/json', headers: { 'Server-Timing': 'app;dur=120.0', 'X-Request-Id': requestIds.at(-1) || '' }, body: JSON.stringify({ audioUrl: 'data:audio/wav;base64,UklGRg==' }) });
  });
  await page.addInitScript(() => {
    const target = window as unknown as { blockAudio: boolean; audioInstances: Array<{ play: () => Promise<void>; onended: (() => void) | null }> };
    target.blockAudio = false;
    target.audioInstances = [];
    class FakeAudio {
      onplay: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      defaultPlaybackRate = 1;
      playbackRate = 1;
      preservesPitch = false;
      webkitPreservesPitch = false;
      preload = '';
      constructor(public src: string) { target.audioInstances.push(this); }
      async play() {
        if (target.blockAudio) throw new DOMException('Blocked for test', 'NotAllowedError');
        this.onplay?.();
      }
      pause() { return undefined; }
    }
    Object.defineProperty(window, 'Audio', { configurable: true, value: FakeAudio });
  });
  await page.goto('/');
  await expect(page.getByText('百炼已就绪', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('button', { name: '试听声音' }).click();
  await expect(page.getByRole('button', { name: '正在试听' })).toBeVisible();
  await page.evaluate(() => {
    const audio = (window as unknown as { audioInstances: Array<{ onended: (() => void) | null }> }).audioInstances[0];
    audio.onended?.();
  });
  await expect(page.getByRole('button', { name: '试听声音' })).toBeEnabled();
  await page.evaluate(() => { (window as unknown as { blockAudio: boolean }).blockAudio = true; });
  await page.getByRole('button', { name: '试听声音' }).click();
  await expect(page.locator('.toast')).toBeVisible();

  const records = await browserPerformanceRecords(page);
  const synthesis = records.filter((record) => record.metric === 'tts.synthesis');
  const playback = records.filter((record) => record.metric === 'tts.playback');
  expect(synthesis).toHaveLength(2);
  expect(synthesis.every((record) => record.status === 'ok' && record.serverMs === 120)).toBe(true);
  expect(playback.map((record) => record.status)).toEqual(['ok', 'error']);
  expect(synthesis.map((record) => record.requestId)).toEqual(requestIds);
  expect(playback.map((record) => record.requestId)).toEqual(requestIds);
});
