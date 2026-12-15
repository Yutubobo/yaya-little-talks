import { expect, test, type Page } from '@playwright/test';
import { emitRealtime, identifyResponse, installRealtimeHarness, startRealtime } from './realtimeHarness';

const passphrase = 'family-browser-passphrase-2026';

async function requirePassphrase(page: Page) {
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, passphraseRequired: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
}

test('a family enters the passphrase once, corrects a rejected value, and reuses it after reload', async ({ page }) => {
  await installRealtimeHarness(page);
  await requirePassphrase(page);
  const received: Array<string | undefined> = [];
  await page.route('**/api/plan', async (route) => {
    const value = route.request().headers()['x-app-passphrase'];
    received.push(value);
    if (value !== passphrase) {
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: '访问口令不正确，请家长重新输入。' }) });
      return;
    }
    const input = route.request().postDataJSON() as { sentenceCandidates?: Array<{ id: string; en: string; zh: string; isNew: boolean }> };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ scenario: '吃饭与喝水', sentences: input.sentenceCandidates?.slice(0, 2) || [], coreWords: [], themes: ['吃饭与喝水'] }),
    });
  });

  await page.goto('/');
  const gate = page.getByRole('dialog', { name: '请输入家庭访问口令' });
  await expect(gate).toBeVisible();
  await gate.getByLabel('访问口令').fill('incorrect-family-passphrase');
  await gate.getByRole('button', { name: '保存并进入' }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect(gate).toBeVisible();
  await expect(gate.getByRole('alert')).toContainText('口令未通过检查');
  expect(received).toEqual(['incorrect-family-passphrase']);

  await gate.getByLabel('访问口令').fill(passphrase);
  await gate.getByRole('button', { name: '保存并进入' }).click();
  await startRealtime(page);
  await expect(gate).toHaveCount(0);
  expect(received.at(-1)).toBe(passphrase);
  expect(await page.evaluate(() => localStorage.getItem('yaya-app-passphrase-v1'))).toBe(passphrase);
});

test('plan, talk, identify, speak, and realtime handshake all carry the saved passphrase', async ({ page }) => {
  await installRealtimeHarness(page);
  await requirePassphrase(page);
  await page.addInitScript((value) => localStorage.setItem('yaya-app-passphrase-v1', value), passphrase);
  const received: Record<string, string[]> = { plan: [], talk: [], identify: [], speak: [], offer: [] };

  await page.route('**/api/plan', async (route) => {
    received.plan.push(route.request().headers()['x-app-passphrase'] || '');
    const input = route.request().postDataJSON() as { sentenceCandidates?: Array<{ id: string; en: string; zh: string; isNew: boolean }> };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '吃饭与喝水', sentences: input.sentenceCandidates?.slice(0, 2) || [], coreWords: [], themes: ['吃饭与喝水'] }) });
  });
  await page.route('**/api/realtime/offer', async (route) => {
    received.offer.push(route.request().headers()['x-app-passphrase'] || '');
    await route.fulfill({ status: 200, contentType: 'application/sdp', body: 'v=0\r\n' });
  });
  await page.route('**/api/talk', async (route) => {
    received.talk.push(route.request().headers()['x-app-passphrase'] || '');
    const input = route.request().postDataJSON() as { childUtterance?: string };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: input.childUtterance ? 'Red apples.' : 'Hello there.', zh: input.childUtterance ? '红苹果。' : '你好。', state: 'recast' }) });
  });
  await page.route('**/api/identify', async (route) => {
    received.identify.push(route.request().headers()['x-app-passphrase'] || '');
    const input = route.request().postDataJSON() as { taskId: string; sessionId: string; captureSeq: number };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(identifyResponse(input, { status: 'ok', chinese: '苹果', english: 'apple', example: 'I eat an apple.', exampleChinese: '我吃一个苹果。' })) });
  });
  await page.route('**/api/speak', async (route) => {
    received.speak.push(route.request().headers()['x-app-passphrase'] || '');
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ audioUrl: 'https://audio.example.aliyuncs.com/test.wav' }) });
  });

  await startRealtime(page);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
  await expect.poll(() => received.talk.length).toBe(2);
  await page.getByRole('button', { name: '点选识物' }).click();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await page.getByRole('button', { name: '结束学习' }).click();
  await page.getByRole('button', { name: '朗读 apple' }).click();
  await expect.poll(() => received.speak.length).toBe(1);

  for (const values of Object.values(received)) {
    expect(values.length).toBeGreaterThan(0);
    expect(values.every((value) => value === passphrase)).toBe(true);
  }
});
