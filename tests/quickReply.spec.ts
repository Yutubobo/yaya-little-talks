import { expect, test } from '@playwright/test';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeEvents, startRealtime } from './realtimeHarness';

async function spokenTexts(page: Parameters<typeof realtimeEvents>[0]) {
  return (await realtimeEvents(page)).flatMap((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text'
      ? [item.content[0].text as string]
      : [];
  });
}

test('a child word is answered by the local template while the model is still deciding', async ({ page }) => {
  await installRealtimeHarness(page);
  let releaseTalk = () => {};
  const talkRequests: Array<{ childUtterance: string; state: string }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance: string; state: string };
    talkRequests.push(request);
    if (!request.childUtterance) {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'Opening.', zh: '开场。', state: 'model' }) });
      return;
    }
    // 孩子的这一轮先挂着不回答：模板必须先出声，不能等模型。
    await new Promise<void>((resolve) => { releaseTalk = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'I like red apples.', zh: '我喜欢红苹果。', state: 'model' }) });
  });
  await startRealtime(page);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'Apple!' });

  // 模型还没回答，模板已经送进实时通道（默认语速是慢速，词会重复一遍）。
  await expect.poll(async () => (await spokenTexts(page)).includes('apple! apple.')).toBe(true);
  expect(talkRequests.filter((request) => request.childUtterance)).toHaveLength(1);
  await completeResponse(page, 'quick-reply', ['apple! apple.']);
  await expect(page.locator('.message-assistant').last()).toContainText('apple! apple.');

  releaseTalk();
  await expect.poll(async () => (await spokenTexts(page)).includes('I like red apples.')).toBe(true);
  await completeResponse(page, 'model-answer', ['I like red apples.']);
  await expect(page.locator('.message-assistant').last()).toContainText('I like red apples.');
});

test('a model answer identical to the quick reply is not spoken twice', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance: string };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
        ? { en: 'apple! apple.', zh: '苹果！苹果。', state: 'model' }
        : { en: 'Opening.', zh: '开场。', state: 'model' }),
    });
  });
  await startRealtime(page);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'apple' });
  await expect.poll(async () => (await spokenTexts(page)).includes('apple! apple.')).toBe(true);
  await completeResponse(page, 'quick-reply', ['apple! apple.']);

  // 后台决策回来还是同一句：不重复朗读，改读下一张句卡。
  await expect.poll(async () => (await spokenTexts(page)).length).toBe(3);
  const texts = await spokenTexts(page);
  expect(texts.filter((text) => text === 'apple! apple.')).toHaveLength(1);
  expect(texts.at(-1)).not.toBe('apple! apple.');
});

test('a failed decision after the quick reply never reads the next plan card', async ({ page }) => {
  await installRealtimeHarness(page);
  let answered = 0;
  await page.route('**/api/talk', async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: '测试决策服务不可用' }),
    });
    answered += 1;
  });
  await startRealtime(page);
  const opening = (await spokenTexts(page)).at(-1);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
  await expect.poll(async () => (await spokenTexts(page)).includes('Yes!')).toBe(true);
  await completeResponse(page, 'quick-reply', ['Yes!']);
  await expect.poll(() => answered).toBe(2);
  await page.waitForTimeout(200);
  expect(await spokenTexts(page)).toEqual([opening, 'Yes!']);
});
