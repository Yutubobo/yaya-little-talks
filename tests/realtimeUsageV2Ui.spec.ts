import { test, expect, type Page } from './fixtures';
import { completeResponse, emitRealtime, installRealtimeHarness, startRealtime } from './realtimeHarness';

const usage = {
  input_tokens: 100,
  output_tokens: 40,
  total_tokens: 140,
  input_token_details: { cached_tokens: 20, text_tokens: 25, audio_tokens: 75 },
  output_token_details: { text_tokens: 15, audio_tokens: 25 },
  transcript: 'private child utterance',
  audio: 'private audio bytes',
};

async function enableRealtimeUsage(page: Page, extraFlags: Record<string, boolean> = {}) {
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime',
      visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash',
      v2Features: { realtimeUsage: true, ...extraFlags },
    }),
  }));
}

test('Realtime usage stays unrecorded when the default-off flag is not present in config', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);
  await completeResponse(page, 'usage-default-off', [], usage);
  expect(await page.evaluate(() => localStorage.getItem('yaya-realtime-usage-v1'))).toBeNull();
});

test('Realtime response.usage is captured locally once when enabled, without raw text or audio', async ({ page }) => {
  await installRealtimeHarness(page);
  let reportRequests = 0;
  await page.route('**/api/realtime/usage', async (route) => {
    reportRequests += 1;
    await route.fulfill({ status: 202, json: { accepted: true } });
  });
  await enableRealtimeUsage(page);
  await startRealtime(page);
  await completeResponse(page, 'usage-on', [], usage);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-realtime-usage-v1') || '[]').length)).toBe(1);
  const records = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-realtime-usage-v1') || '[]'));
  expect(records[0]).toMatchObject({
    responseId: 'usage-on',
    source: 'realtime_response_usage',
    promptTokens: 100,
    completionTokens: 40,
    totalTokens: 140,
    cachedPromptTokens: 20,
    textInputTokens: 25,
    audioInputTokens: 75,
    textOutputTokens: 15,
    audioOutputTokens: 25,
  });
  const serialized = JSON.stringify(records);
  expect(serialized).not.toContain('private child utterance');
  expect(serialized).not.toContain('private audio bytes');
  expect(serialized).not.toContain('transcript');

  await emitRealtime(page, { type: 'response.done', response: { id: 'usage-on', usage } });
  await completeResponse(page, 'usage-missing');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-realtime-usage-v1') || '[]').length)).toBe(1);
  await page.waitForTimeout(150);
  expect(reportRequests).toBe(0);
});

test('Realtime usage reporting posts only canonical counts once after a new local capture when both flags are on', async ({ page }) => {
  await installRealtimeHarness(page);
  const posted: unknown[] = [];
  await page.route('**/api/realtime/usage', async (route) => {
    posted.push(JSON.parse(route.request().postData() || '{}'));
    await route.fulfill({ status: 202, json: { accepted: true } });
  });
  await enableRealtimeUsage(page, { realtimeUsageReporting: true });
  await startRealtime(page);
  await completeResponse(page, 'usage-report-on', [], usage);
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).toEqual({
    usage: {
      promptTokens: 100,
      completionTokens: 40,
      totalTokens: 140,
      cachedPromptTokens: 20,
      reasoningTokens: 0,
      textInputTokens: 25,
      audioInputTokens: 75,
      textOutputTokens: 15,
      audioOutputTokens: 25,
    },
  });
  const sent = JSON.stringify(posted[0]);
  expect(sent).not.toContain('usage-report-on');
  expect(sent).not.toContain('private child utterance');
  expect(sent).not.toContain('private audio bytes');
  expect(sent).not.toContain('transcript');
  expect(sent).not.toContain('responseId');
  expect(Object.keys((posted[0] as { usage: Record<string, unknown> }).usage).sort()).toEqual([
    'audioInputTokens', 'audioOutputTokens', 'cachedPromptTokens', 'completionTokens',
    'promptTokens', 'reasoningTokens', 'textInputTokens', 'textOutputTokens', 'totalTokens',
  ]);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-realtime-usage-v1') || '[]').length)).toBe(1);

  await emitRealtime(page, { type: 'response.done', response: { id: 'usage-report-on', usage } });
  await completeResponse(page, 'usage-report-missing');
  await page.waitForTimeout(150);
  expect(posted.length).toBe(1);
});

test('Realtime usage reporting failures stay best-effort and keep the local capture', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => { pageErrors.push(String(error)); });
  await installRealtimeHarness(page);
  await page.route('**/api/realtime/usage', (route) => route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'reporting unavailable' }),
  }));
  await enableRealtimeUsage(page, { realtimeUsageReporting: true });
  await startRealtime(page);
  await completeResponse(page, 'usage-report-failure', [], usage);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-realtime-usage-v1') || '[]').length)).toBe(1);
  await page.waitForTimeout(150);
  expect(pageErrors).toEqual([]);
});
