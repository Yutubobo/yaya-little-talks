import { expect, test, type Page } from './fixtures';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeEvents } from './realtimeHarness';

interface ChatTalkRequest {
  childUtterance: string;
  state: string;
  conversation?: boolean;
  history?: Array<{ role: string; text: string }>;
}

async function expectSpokenText(page: Page, text: string) {
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text' && item.content[0].text === text;
  }).length).toBeGreaterThanOrEqual(1);
}

async function startChatSession(page: Page) {
  await installRealtimeHarness(page);
  // 真实服务默认 /api/config 返回 liveMode:'chat'；harness 的通用 mock 没有该字段（走旧的 cards 流程，供既有用例使用）。
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      configured: true,
      configuredAt: '2026-12-23T12:00:00.000Z',
      region: 'cn-beijing',
      realtimeModel: 'qwen3.8-omni-flash-realtime',
      visionModel: 'qwen3.8-omni-flash',
      ttsModel: 'qwen3-tts-flash',
      liveMode: 'chat',
    }),
  }));
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  const sessionUpdate = (await realtimeEvents(page)).find((event) => event.type === 'session.update' && Boolean((event.session as { audio?: unknown } | undefined)?.audio));
  expect((sessionUpdate?.session as { turn_detection?: { create_response?: boolean } } | undefined)?.turn_detection?.create_response).toBe(false);
}

test('对话模式：启动不自动念句卡，孩子原话触发自由回应并可连续多轮', async ({ page }) => {
  const talkRequests: ChatTalkRequest[] = [];
  await startChatSession(page);
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as ChatTalkRequest;
    talkRequests.push(request);
    const reply = request.childUtterance === 'banana'
      ? { en: 'I love bananas too!', zh: '我也喜欢香蕉！', state: 'model' }
      : { en: 'That is an apple!', zh: '那是苹果！', state: 'model' };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(reply) });
  });

  // 启动后不自动发出 talk，也不自动朗读句卡。
  await page.waitForTimeout(1200);
  expect(talkRequests).toHaveLength(0);
  const openingEvents = await realtimeEvents(page);
  expect(openingEvents.filter((event) => event.type === 'response.create')).toHaveLength(0);
  expect(openingEvents.filter((event) => event.type === 'conversation.item.create')).toHaveLength(0);

  // 第一轮：孩子说 "apple" → 自由文本回答 → 实时模型朗读。
  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'apple' });
  await expect.poll(() => talkRequests.length).toBe(1);
  expect(talkRequests[0]).toMatchObject({ conversation: true, state: 'model', childUtterance: 'apple' });
  await expectSpokenText(page, 'That is an apple!');
  await completeResponse(page, 'chat-answer-1', ['That is an apple!']);
  await expect(page.getByText('That is an apple!', { exact: false }).first()).toBeVisible();

  // 第二轮：孩子换说 "banana" → 回答依据新原话，且历史带上上一轮助手回答。
  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'banana' });
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1]).toMatchObject({ conversation: true, state: 'model', childUtterance: 'banana' });
  expect(talkRequests[1].history?.some((item) => item.role === 'assistant' && item.text.includes('That is an apple!'))).toBe(true);
  await expectSpokenText(page, 'I love bananas too!');
  await completeResponse(page, 'chat-answer-2', ['I love bananas too!']);

  // 回答后不再自动 recast/next 念句卡。
  await page.waitForTimeout(4500);
  expect(talkRequests).toHaveLength(2);
});
