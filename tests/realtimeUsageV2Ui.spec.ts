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

async function enableRealtimeUsage(page: Page) {
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime',
      visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash',
      v2Features: { realtimeUsage: true },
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
});
