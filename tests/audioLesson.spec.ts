import { expect, test, type Page } from '@playwright/test';

function speechWav(seconds: number) {
  const sampleRate = 8000;
  const frames = Math.round(seconds * sampleRate);
  const buffer = Buffer.alloc(44 + frames * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + frames * 2, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(frames * 2, 40);
  return buffer;
}

interface HarnessOptions {
  // 写进 yaya-settings-v1 的家长设置；缺省字段由 sanitizeSettings 补默认值。
  settings?: Record<string, unknown>;
  // offline 表示 /api/speak 直接断网，html 表示网关返回 HTML 页面，都用来验证降级。
  speak?: 'ok' | 'offline' | 'html';
  // false 表示设备没有 speechSynthesis，用来验证没有离线朗读可退时的提示。
  offlineSpeech?: boolean;
}

async function installLessonHarness(page: Page, options: HarnessOptions = {}) {
  const { settings = null, speak = 'ok', offlineSpeech = true } = options;
  let speakRequests = 0;
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
  await page.route('**/api/plan', (route) => {
    const input = route.request().postDataJSON() as { sentenceCandidates?: Array<{ id: string; en: string; zh: string; isNew: boolean }> };
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ scenario: '今日课程', sentences: (input.sentenceCandidates || []).map((sentence) => ({ ...sentence })), coreWords: [] }),
    });
  });
  await page.route('**/api/speak', (route) => {
    speakRequests += 1;
    if (speak === 'offline') return route.abort('failed');
    if (speak === 'html') return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"></html>' });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ audioUrl: '/__lesson-speech.wav' }) });
  });
  await page.route('**/__lesson-speech.wav', (route) => route.fulfill({ contentType: 'audio/wav', body: speechWav(0.4) }));
  await page.addInitScript(({ seed, speech }: { seed: Record<string, unknown> | null; speech: boolean }) => {
    localStorage.setItem('yaya-parent-consent-v1', JSON.stringify({ version: 1, acceptedAt: '2026-01-01T00:00:00.000Z' }));
    if (seed) localStorage.setItem('yaya-settings-v1', JSON.stringify(seed));
    const testWindow = window as unknown as { mediaCalls: string[]; mediaSessionActions: string[]; spokenTexts: string[] };
    testWindow.mediaCalls = [];
    testWindow.mediaSessionActions = [];
    testWindow.spokenTexts = [];
    const devices = navigator.mediaDevices;
    if (devices) {
      Object.defineProperty(devices, 'getUserMedia', {
        configurable: true,
        value: () => {
          testWindow.mediaCalls.push('getUserMedia');
          return Promise.reject(new Error('音频课不该申请麦克风'));
        },
      });
    }
    Object.defineProperty(window, 'RTCPeerConnection', {
      configurable: true,
      value: function RTCPeerConnectionSpy() {
        testWindow.mediaCalls.push('RTCPeerConnection');
        throw new Error('音频课不该建立 WebRTC');
      },
    });
    const mediaSession = navigator.mediaSession;
    if (mediaSession) {
      const original = mediaSession.setActionHandler.bind(mediaSession);
      Object.defineProperty(mediaSession, 'setActionHandler', {
        configurable: true,
        value: (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
          if (handler) testWindow.mediaSessionActions.push(String(action));
          return original(action, handler);
        },
      });
    }
    // 离线朗读桩：speak() 之后先开始再结束，模拟一台支持 speechSynthesis 的设备。
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: unknown = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) { this.text = text; }
    }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: speech ? FakeUtterance : undefined });
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: speech ? {
        speak(utterance: FakeUtterance) {
          testWindow.spokenTexts.push(utterance.text);
          window.setTimeout(() => { utterance.onstart?.(); }, 0);
          window.setTimeout(() => { utterance.onend?.(); }, 30);
        },
        cancel() {},
        getVoices() { return []; },
      } : undefined,
    });
  }, { seed: settings, speech: offlineSpeech });
  return { getSpeakRequests: () => speakRequests };
}

async function curriculumTotals(page: Page) {
  return page.evaluate(() => {
    const raw = localStorage.getItem('yaya-curriculum-v1');
    const records = raw ? (JSON.parse(raw) as { records?: Array<{ exposureCount: number; childRespondedCount: number }> }).records || [] : [];
    return {
      exposures: records.reduce((total, record) => total + record.exposureCount, 0),
      responded: records.reduce((total, record) => total + record.childRespondedCount, 0),
    };
  });
}

async function sessionRecords(page: Page) {
  return page.evaluate(() => {
    const raw = localStorage.getItem('yaya-sessions-v1');
    if (!raw) return [] as Array<{ startedAt: string; durationMs: number; turns: number; childUtterances: number }>;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed as Array<{ startedAt: string; durationMs: number; turns: number; childUtterances: number }>;
    return (parsed as { sessions?: Array<{ startedAt: string; durationMs: number; turns: number; childUtterances: number }> }).sessions ?? [];
  });
}

test('the audio lesson plays a sentence with no media permission and counts one exposure', async ({ page }) => {
  test.setTimeout(60_000);
  const harness = await installLessonHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '音频课', exact: true }).click();

  const panel = page.getByRole('region', { name: '音频课' });
  await expect(panel.getByText('只听，不互动')).toBeVisible();
  await expect(panel.locator('.audio-lesson-sentences li')).toHaveCount(12);

  const start = panel.getByRole('button', { name: '开始', exact: true });
  await expect(start).toBeEnabled();
  await start.click();
  await expect(panel.locator('.audio-lesson-status')).toContainText('正在播放第 1 句');

  const session = await page.evaluate(() => ({
    title: navigator.mediaSession?.metadata?.title ?? null,
    artist: navigator.mediaSession?.metadata?.artist ?? null,
    state: navigator.mediaSession?.playbackState ?? null,
    actions: (window as unknown as { mediaSessionActions: string[] }).mediaSessionActions,
    playing: !document.querySelector('audio')?.paused,
  }));
  expect(session).toMatchObject({ title: '芽芽 · 今日跟读', artist: '芽芽', state: 'playing', playing: true });
  // 开发模式下 StrictMode 会把副作用跑两遍，这里按去重后的动作集合断言。
  expect([...new Set(session.actions)]).toEqual(['play', 'pause', 'previoustrack', 'nexttrack']);

  await expect.poll(async () => (await curriculumTotals(page)).exposures, { timeout: 25_000 }).toBe(1);
  expect((await curriculumTotals(page)).responded).toBe(0);

  await panel.getByRole('button', { name: '下一句' }).click();
  await expect(panel.locator('.audio-lesson-status')).toContainText('正在播放第 2 句');
  await panel.getByRole('button', { name: '暂停', exact: true }).click();
  await expect(panel.locator('.audio-lesson-status')).toContainText('已暂停');

  expect(await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls)).toEqual([]);
  expect(harness.getSpeakRequests()).toBeLessThan(12);
});

test('the lesson shows the current sentence, the next sentence and the progress without any scoring', async ({ page }) => {
  test.setTimeout(60_000);
  await installLessonHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '音频课', exact: true }).click();

  const panel = page.getByRole('region', { name: '音频课' });
  await expect(panel.locator('.audio-lesson-sentences li')).toHaveCount(12);
  const first = await panel.locator('.audio-lesson-sentences li').first().locator('strong').innerText();
  const second = await panel.locator('.audio-lesson-sentences li').nth(1).locator('strong').innerText();

  await panel.getByRole('button', { name: '开始', exact: true }).click();
  await expect(panel.locator('.audio-lesson-status')).toContainText('正在播放第 1 句');
  await expect(panel.locator('.audio-lesson-current strong')).toHaveText(first);
  await expect(panel.locator('.audio-lesson-next strong')).toHaveText(second);
  await expect.poll(async () => panel.locator('.audio-lesson-progress').evaluate((node) => ({
    value: (node as HTMLProgressElement).value,
    max: (node as HTMLProgressElement).max,
  }))).toEqual({ value: 1, max: 12 });
  // 家长端不显示任何计分或对错。
  await expect(panel).not.toContainText(/得分|计分|正确|错误/);
});

test('ending the audio lesson early closes the panel and still saves a session record', async ({ page }) => {
  test.setTimeout(60_000);
  await installLessonHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '音频课', exact: true }).click();

  const panel = page.getByRole('region', { name: '音频课' });
  await panel.getByRole('button', { name: '开始', exact: true }).click();
  await expect(panel.locator('.audio-lesson-status')).toContainText('正在播放第 1 句');

  await panel.getByRole('button', { name: '提前结束' }).click();
  await expect(panel).toBeHidden();

  const records = await sessionRecords(page);
  expect(records).toHaveLength(1);
  expect(records[0].childUtterances).toBe(0);
  expect(records[0].turns).toBeGreaterThanOrEqual(0);
  expect(records[0].durationMs).toBeGreaterThanOrEqual(0);
});

test('switching to 实时 while the lesson plays stops playback and keeps the lesson record', async ({ page }) => {
  test.setTimeout(60_000);
  await installLessonHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '音频课', exact: true }).click();

  const panel = page.getByRole('region', { name: '音频课' });
  await panel.getByRole('button', { name: '开始', exact: true }).click();
  await expect(panel.locator('.audio-lesson-status')).toContainText('正在播放第 1 句');

  await page.getByRole('button', { name: '实时', exact: true }).click();
  await expect(panel).toBeHidden();
  expect(await page.evaluate(() => [...document.querySelectorAll('audio')].some((audio) => !audio.paused))).toBe(false);
  expect(await sessionRecords(page)).toHaveLength(1);
  // 切模式本身不该顺带申请麦克风或建立连接。
  expect(await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls)).toEqual([]);
});

test('a synthesis failure falls back to the browser voice and labels the lesson as offline', async ({ page }) => {
  test.setTimeout(60_000);
  await installLessonHarness(page, { speak: 'offline' });
  await page.goto('/');
  await page.getByRole('button', { name: '音频课', exact: true }).click();

  const panel = page.getByRole('region', { name: '音频课' });
  await expect(panel.locator('.audio-lesson-sentences li')).toHaveCount(12);
  const first = await panel.locator('.audio-lesson-sentences li').first().locator('strong').innerText();

  const start = panel.getByRole('button', { name: '开始', exact: true });
  await expect(start).toBeEnabled();
  await start.click();

  await expect(panel.locator('.audio-lesson-offline')).toHaveText('当前为离线朗读，锁屏后可能停止');
  await expect.poll(async () => page.evaluate(() => (window as unknown as { spokenTexts: string[] }).spokenTexts)).toContain(first);
  await expect(panel.locator('.audio-lesson-skip-notice')).toHaveCount(0);
  await expect(panel.locator('.audio-lesson-skipped')).toHaveCount(0);
});

test('the 音频课 default mode opens the lesson with the saved sentence count', async ({ page }) => {
  test.setTimeout(60_000);
  await installLessonHarness(page, { settings: { defaultMode: 'audio-lesson', lessonSentenceCount: 8 } });
  await page.goto('/');

  const panel = page.getByRole('region', { name: '音频课' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('.audio-lesson-sentences li')).toHaveCount(8);
});

test('the 每次询问 default mode asks before starting and opens the lesson on request', async ({ page }) => {
  test.setTimeout(60_000);
  await installLessonHarness(page, { settings: { defaultMode: 'ask' } });
  await page.goto('/');

  const chooser = page.getByRole('dialog', { name: '选择今天的学习方式' });
  await expect(chooser).toBeVisible();
  await expect(page.getByRole('region', { name: '音频课' })).toHaveCount(0);

  await chooser.getByRole('button', { name: '音频课' }).click();
  await expect(page.getByRole('region', { name: '音频课' })).toBeVisible();
});

test('a gateway HTML speak response skips the sentence with a parent-readable reason when the device has no offline voice', async ({ page }) => {
  test.setTimeout(60_000);
  await installLessonHarness(page, { speak: 'html', offlineSpeech: false });
  await page.goto('/');
  await page.getByRole('button', { name: '音频课', exact: true }).click();

  const panel = page.getByRole('region', { name: '音频课' });
  const start = panel.getByRole('button', { name: '开始', exact: true });
  await expect(start).toBeEnabled();
  await start.click();

  const notice = panel.locator('.audio-lesson-skip-notice');
  await expect(notice).toContainText('语音合成失败');
  await expect(notice).not.toContainText(/JSON|SyntaxError|pattern/);
});
