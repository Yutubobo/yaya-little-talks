import { expect, test } from '@playwright/test';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeEvents, startRealtime } from './realtimeHarness';

test('a 429 retries the identical child turn after retryAfter without ending the session', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await installRealtimeHarness(page);
  await page.route('**/api/plan', async (route) => {
    const input = route.request().postDataJSON() as { sentenceCandidates?: Array<{ id: string; en: string; zh: string; isNew: boolean }> };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        scenario: '吃饭与喝水',
        sentences: input.sentenceCandidates?.slice(0, 2) || [],
        coreWords: [],
        themes: ['吃饭与喝水'],
      }),
    });
  });
  const bodies: string[] = [];
  await page.route('**/api/talk', async (route) => {
    const body = route.request().postData() || '';
    const input = JSON.parse(body) as { childUtterance?: string };
    if (!input.childUtterance) {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'Hello there.', zh: '你好。', state: 'model' }) });
      return;
    }
    bodies.push(body);
    if (bodies.length === 1) {
      await route.fulfill({ status: 429, headers: { 'Retry-After': '60' }, contentType: 'application/json', body: JSON.stringify({ retryAfter: 60 }) });
      return;
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'Red apples.', zh: '红苹果。', state: 'recast' }) });
  });
  await startRealtime(page);
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'Hello there.';
  })).toBe(true);
  await completeResponse(page, 'opening-settled', ['Hello there.']);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
  await expect.poll(() => bodies.length).toBe(1);
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
  await page.clock.runFor(1);
  await page.clock.runFor(60_000);
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toBe(bodies[0]);
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'Red apples.';
  })).toBe(true);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
});
