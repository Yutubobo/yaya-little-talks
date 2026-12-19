import { expect, test } from '@playwright/test';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeEvents } from './realtimeHarness';

test('parent dashboard counts loose speech once and persists reversible corrections', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.route('**/api/plan', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      scenario: '吃饭与喝水',
      sentences: [{ id: 'meal-more-milk', en: 'More milk.', zh: '再来点牛奶。', isNew: true }],
      coreWords: [{ en: 'milk', zh: '牛奶' }, { en: 'more', zh: '更多' }],
    }),
  }));
  await page.route('**/api/talk', async (route) => {
    const input = route.request().postDataJSON() as { childUtterance?: string };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(input.childUtterance
        ? { en: 'Milk.', zh: '牛奶。', state: 'recast' }
        : { en: 'More milk.', zh: '再来点牛奶。', state: 'model' }),
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'response.create')).toBe(true);
  await completeResponse(page, 'opening', ['More milk.']);
  await expect(page.locator('.message-assistant').last()).toContainText('More milk.');

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'milk 私密原话' });
  await expect(page.locator('.message-child').last()).toContainText('milk 私密原话');
  await page.getByRole('button', { name: '结束学习' }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-sessions-v1') || '{}').sessions?.length)).toBe(1);

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-sessions-v1') || '{}').sessions[0]);
  expect(saved.childUtterances).toBe(2);
  expect(saved.words).toEqual(['milk', 'more']);
  expect(saved.firstSpoken).toEqual(['milk']);
  expect(saved.speakEvents).toHaveLength(2);
  expect(saved.speakEvents[0]).toMatchObject({ kind: 'vocalized', wordIds: [] });
  expect(saved.speakEvents[1]).toMatchObject({ kind: 'target', wordIds: ['milk'] });
  expect(saved.speakEvents[0].at).toBeTruthy();
  expect(JSON.stringify(saved)).not.toContain('私密原话');

  await expect(page.locator('.app-main')).not.toContainText(/今天开口|累计开口|连续学习/);
  await page.getByRole('button', { name: '家长设置' }).click();
  const dashboard = page.getByRole('region', { name: '今日开口与学习里程碑' });
  await expect(dashboard.locator('.today-progress-grid > span').first()).toContainText('2 次');
  await expect(dashboard.locator('.today-progress-grid > span').nth(2)).toContainText('2 次');
  await expect(dashboard.locator('.parent-word-summary > div').nth(1)).toContainText('milk · 牛奶');
  await expect(dashboard.locator('.parent-word-summary > div').nth(2)).toContainText('milk · 牛奶');
  await expect(dashboard.locator('.speech-trend .trend-day').last()).toContainText('2 次');
  await expect(dashboard).not.toContainText(/正确|错误|得分/);

  await page.getByText('修正今天的开口记录', { exact: true }).click();
  const corrections = page.locator('.speech-corrections');
  await corrections.getByRole('button', { name: '只保留出声' }).click();
  await expect(dashboard.locator('.today-progress-grid > span').first()).toContainText('2 次');
  await expect(dashboard.locator('.parent-word-summary > div').nth(2)).toContainText('今天还没有第一次说出的词');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-sessions-v1') || '{}').sessions[0].firstSpoken)).toEqual([]);

  await corrections.getByRole('button', { name: '撤销上次修正' }).click();
  await expect(dashboard.locator('.parent-word-summary > div').nth(2)).toContainText('milk · 牛奶');
  await corrections.getByRole('button', { name: '移出记录' }).last().click();
  await expect(dashboard.locator('.today-progress-grid > span').first()).toContainText('1 次');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-sessions-v1') || '{}').sessions[0].speakEvents)).toHaveLength(1);

  await corrections.getByRole('button', { name: '撤销上次修正' }).click();
  await expect(dashboard.locator('.today-progress-grid > span').first()).toContainText('2 次');
  await corrections.getByRole('button', { name: '补记一次出声' }).click();
  await expect(dashboard.locator('.today-progress-grid > span').first()).toContainText('3 次');
  await corrections.getByRole('button', { name: '撤销上次修正' }).click();
  await expect(dashboard.locator('.today-progress-grid > span').first()).toContainText('2 次');

  await page.getByRole('button', { name: '完成' }).click();
  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByRole('region', { name: '今日开口与学习里程碑' }).locator('.today-progress-grid > span').first()).toContainText('2 次');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-sessions-v1') || '{}').sessions[0].speakEvents)).toHaveLength(2);
});
