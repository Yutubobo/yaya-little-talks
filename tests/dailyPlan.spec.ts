import { expect, test, type Page } from '@playwright/test';
import { completeResponse, emitRealtime, getPlanSentences, installRealtimeHarness, realtimeEvents, type PlanSentenceFixture } from './realtimeHarness';

async function beginRealtime(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
}

async function spokenSentenceCount(page: Parameters<typeof realtimeEvents>[0], english: string) {
  return (await realtimeEvents(page)).filter((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text' && item.content[0].text === english;
  }).length;
}

test('a failed decision answers with the local template and never rotates the plan; usage still persists across refresh', async ({ page }) => {
  await installRealtimeHarness(page);
  let planRequests = 0;
  let sentences: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', async (route) => {
    planRequests += 1;
    sentences = getPlanSentences(route, 3);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '吃饭与喝水', sentences, coreWords: [] }) });
  });
  await page.route('**/api/talk', (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: '测试决策服务不可用' }),
  }));
  await beginRealtime(page);
  // 开场那一轮没有孩子的话，决策失败后仍然读第一张句卡。
  await expect.poll(() => spokenSentenceCount(page, sentences[0].en)).toBe(1);
  await completeResponse(page, 'daily-plan-opening', [sentences[0].en]);
  const panel = page.getByRole('region', { name: '今日句卡' });
  await expect(panel).toContainText('吃饭与喝水');
  await expect(panel.locator('.daily-plan-sentences li')).toHaveCount(3);
  await expect(panel.locator('.daily-plan-sentences li').nth(1)).toContainText('新句');

  for (const index of [0, 1]) {
    await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: `第 ${index + 1} 次` });
    await expect.poll(() => spokenSentenceCount(page, 'Yes!')).toBe(index + 1);
    await completeResponse(page, `daily-plan-template-${index}`, ['Yes!']);
  }
  // 决策失败不再静默读下一张句卡：后面两张句卡一句都没说。
  expect(await spokenSentenceCount(page, sentences[1].en)).toBe(0);
  expect(await spokenSentenceCount(page, sentences[2].en)).toBe(0);
  await expect(panel.locator('.daily-plan-sentences li').nth(0)).toContainText('说过 1 次');
  await expect(panel.locator('.daily-plan-sentences li').nth(1)).toContainText('说过 0 次');
  await expect(panel.locator('.daily-plan-sentences li').nth(2)).toContainText('说过 0 次');

  await page.reload();
  const restored = page.getByRole('region', { name: '今日句卡' });
  await expect(restored).toContainText('吃饭与喝水');
  await expect(restored.locator('.daily-plan-sentences li').nth(0)).toContainText('说过 1 次');
  await expect(restored.locator('.daily-plan-sentences li').nth(1)).toContainText('说过 0 次');
  await expect(restored.locator('.daily-plan-sentences li').nth(2)).toContainText('说过 0 次');
  expect(planRequests).toBe(1);
});

test('a model repeating the previous plan sentence is replaced with another card', async ({ page }) => {
  await installRealtimeHarness(page);
  let sentences: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    sentences = getPlanSentences(route, 3);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '吃饭与喝水', sentences, coreWords: [] }) });
  });
  await page.route('**/api/talk', (route) => {
    const request = route.request().postDataJSON() as { childUtterance: string };
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
        ? { en: sentences[0].en, zh: sentences[0].zh, state: 'recast' }
        : { en: 'Opening.', zh: '开场。', state: 'model' }),
    });
  });
  await beginRealtime(page);
  await expect.poll(() => spokenSentenceCount(page, 'Opening.')).toBe(1);
  await completeResponse(page, 'repetition-opening', ['Opening.']);

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
  await expect.poll(() => spokenSentenceCount(page, sentences[0].en)).toBe(1);
  await completeResponse(page, 'model-first', [sentences[0].en]);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '还要苹果' });
  await expect.poll(() => spokenSentenceCount(page, sentences[1].en)).toBe(1);
  expect(await spokenSentenceCount(page, sentences[0].en)).toBe(1);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-daily-plan-v1') || 'null'));
  expect(stored.plans[0].sentences.map((sentence: { usedCount: number }) => sentence.usedCount)).toEqual([1, 1, 0]);
});
