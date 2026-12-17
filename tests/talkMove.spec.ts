import { expect, test, type Page } from '@playwright/test';
import { WAIT_AFTER_MODEL_MS } from '../src/lib/sessionLoopConstants';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeEvents, startRealtime } from './realtimeHarness';

interface TalkRequest {
  childUtterance: string;
  state: string;
}

async function spokenTexts(page: Page) {
  return (await realtimeEvents(page)).flatMap((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text'
      ? [item.content[0].text as string]
      : [];
  });
}

test('a wait decision stays silent and the loop keeps waiting for the child', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  const talkRequests: TalkRequest[] = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    talkRequests.push(request);
    await route.fulfill({
      contentType: 'application/json',
      // 超时那一轮给一句轻提示，避免和开场句混淆计数。
      body: JSON.stringify(request.childUtterance
        ? { move: 'wait', en: '', zh: '', state: 'wait' }
        : request.state === 'action'
          ? { move: 'action', en: 'Clap!', zh: '拍拍手！', state: 'action' }
          : { move: 'model', en: 'Hello there.', zh: '你好。', state: request.state }),
    });
  });
  await startRealtime(page);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'ball' });
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1]).toMatchObject({ state: 'model', childUtterance: 'ball' });

  // 本地模板先出声；它的 response.done 推进循环，模型这一轮的 wait 决定不再出声。
  await expect.poll(async () => (await spokenTexts(page)).includes('ball! ball.')).toBe(true);
  await completeResponse(page, 'quick-reply', ['ball! ball.']);

  // 模型决定这一轮不出声：等待照常计时，超时后才发下一次决策。
  await page.clock.fastForward(WAIT_AFTER_MODEL_MS - 1);
  expect(talkRequests).toHaveLength(2);
  await page.clock.fastForward(1);
  await expect.poll(() => talkRequests.length).toBe(3);
  expect(talkRequests[2]).toMatchObject({ state: 'action', childUtterance: '' });

  const texts = await spokenTexts(page);
  // wait 那一轮不能出声，也不能把句卡顶上来：除开场句、本地模板和超时后的轻提示外没有别的朗读文本。
  expect(texts.filter((text) => text === 'Hello there.')).toHaveLength(1);
  expect(texts.filter((text) => text !== 'Hello there.' && text !== 'Clap!' && text !== 'ball! ball.')).toHaveLength(0);
});

test('an end decision speaks the fixed goodbye and closes the session', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  const talkRequests: TalkRequest[] = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    talkRequests.push(request);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
        ? { move: 'end', en: '', zh: '', state: 'next' }
        : { move: 'model', en: 'Hello there.', zh: '你好。', state: request.state }),
    });
  });
  await startRealtime(page);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'bye' });
  await expect.poll(() => talkRequests.length).toBe(2);
  await expect.poll(async () => (await spokenTexts(page)).includes('bye! bye.')).toBe(true);
  await expect.poll(async () => (await spokenTexts(page)).includes('Bye-bye! See you tomorrow.')).toBe(true);
  // 收尾句把本地模板顶掉了：被顶掉的那条先有一个 response.created，收尾句才绑得上。
  await emitRealtime(page, { type: 'response.created', response: { id: 'superseded-quick-reply' } });
  await completeResponse(page, 'goodbye-speech', ['Bye-bye! See you tomorrow.']);
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('今天的学习结束啦');
  await page.clock.fastForward(20_000);
  expect(talkRequests).toHaveLength(2);
});
