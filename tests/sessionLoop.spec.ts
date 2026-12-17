import { expect, test, type Page } from '@playwright/test';
import {
  SESSION_MAX_MS,
  SILENCE_MS,
  WAIT_AFTER_ACTION_MS,
  WAIT_AFTER_MODEL_MS,
  WAIT_AFTER_RECAST_MS,
} from '../src/lib/sessionLoopConstants';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeDiagnostics, realtimeEvents } from './realtimeHarness';

interface TalkRequest {
  childUtterance: string;
  state: string;
}

async function startProactiveSession(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
}

async function expectSpokenText(page: Page, text: string, occurrence = 1) {
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text' && item.content[0].text === text;
  }).length).toBeGreaterThanOrEqual(occurrence);
}

test('AI proactively models, nudges, recasts, and advances without child speech or camera input', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  const { identifyRequests } = await installRealtimeHarness(page);
  const talkRequests: TalkRequest[] = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    talkRequests.push(request);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.state === 'next'
        ? { en: 'I like apples.', zh: '我喜欢苹果。', state: 'next' }
        : request.state === 'action'
          ? { en: 'Clap!', zh: '拍拍手！', state: 'action' }
          : { en: 'Hello there.', zh: '你好。', state: request.state }),
    });
  });
  await startProactiveSession(page);
  await expect.poll(() => talkRequests.length).toBe(1);
  expect(talkRequests[0]).toMatchObject({ state: 'model', childUtterance: '' });
  await expectSpokenText(page, 'Hello there.');
  await completeResponse(page, 'model-speech', ['Hello there.']);

  // 示范后等三秒：孩子没出声先给一个轻提示。
  await page.clock.fastForward(WAIT_AFTER_MODEL_MS - 1);
  expect(talkRequests).toHaveLength(1);
  await page.clock.fastForward(1);
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1]).toMatchObject({ state: 'action', childUtterance: '' });
  await expectSpokenText(page, 'Clap!');
  await completeResponse(page, 'nudge-speech', ['Clap!']);

  // 再等五秒才重述同一句。
  await page.clock.fastForward(WAIT_AFTER_ACTION_MS);
  await expect.poll(() => talkRequests.length).toBe(3);
  expect(talkRequests[2]).toMatchObject({ state: 'recast', childUtterance: '' });
  await expectSpokenText(page, 'Hello there.', 2);
  await completeResponse(page, 'recast-speech', ['Hello there.']);

  // 再等六秒仍然没有回应才换句。
  await page.clock.fastForward(WAIT_AFTER_RECAST_MS);
  await expect.poll(() => talkRequests.length).toBe(4);
  expect(talkRequests[3]).toMatchObject({ state: 'next', childUtterance: '' });
  await expectSpokenText(page, 'I like apples.');
  expect(identifyRequests).toHaveLength(0);
});

test('child speech cancels the wait and transcription requests a model turn', async ({ page }) => {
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
        ? { en: 'Red apples.', zh: '红苹果。', state: 'model' }
        : { en: 'Hello there.', zh: '你好。', state: request.state }),
    });
  });
  await startProactiveSession(page);
  await expectSpokenText(page, 'Hello there.');
  await completeResponse(page, 'opening-speech', ['Hello there.']);
  await page.clock.fastForward(1_000);
  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await page.clock.fastForward(10_000);
  expect(talkRequests).toHaveLength(1);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'apple' });
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1]).toMatchObject({ state: 'model', childUtterance: 'apple' });
  await expectSpokenText(page, 'Red apples.');
});

test('talk requests report the previous sentence, recast count, child words and last ack word', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  const talkRequests: Array<Record<string, unknown>> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as Record<string, unknown>;
    talkRequests.push(request);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
        ? { en: 'Yes! Ball.', zh: '对，球。', state: 'model' }
        : { en: 'Hello there.', zh: '你好。', state: request.state }),
    });
  });
  await startProactiveSession(page);
  await expect.poll(() => talkRequests.length).toBe(1);
  expect(talkRequests[0]).toMatchObject({
    state: 'model',
    childUtterance: '',
    lastSentence: null,
    recastCount: 0,
    recentChildWords: [],
    lastAckWord: '',
  });
  await completeResponse(page, 'opening-speech', ['Hello there.']);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'ball' });
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1]).toMatchObject({
    state: 'model',
    childUtterance: 'ball',
    // 上一句取自这一轮开口之前的快照：开场示范句；本地模板只是这一轮的先声，不算上一句。
    lastSentence: { en: 'Hello there.', zh: '你好。' },
    recastCount: 0,
    recentChildWords: ['ball'],
    lastAckWord: '',
  });
  expect((talkRequests[1].history as Array<Record<string, unknown>>).slice(-2)).toMatchObject([
    { role: 'child', text: 'ball' },
    { role: 'assistant', text: 'ball! ball.' },
  ]);
  await completeResponse(page, 'child-ack', ['Yes! Ball.']);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'ball' });
  await expect.poll(() => talkRequests.length).toBe(3);
  expect(talkRequests[2]).toMatchObject({
    childUtterance: 'ball',
    lastSentence: { en: 'Yes! Ball.', zh: '对，球。' },
    recentChildWords: ['ball'],
    lastAckWord: 'yes',
  });
});

test('microphone mute freezes the loop and resumes only the remaining wait', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  const talkRequests: TalkRequest[] = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    talkRequests.push(request);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'Hello there.', zh: '你好。', state: request.state }) });
  });
  await startProactiveSession(page);
  await expectSpokenText(page, 'Hello there.');
  await completeResponse(page, 'model-speech', ['Hello there.']);
  await page.clock.fastForward(2_000);

  await page.getByRole('button', { name: '我在听，直接说' }).click();
  await expect(page.getByRole('button', { name: '点一下继续说话' })).toBeVisible();
  await page.clock.fastForward(20_000);
  expect(talkRequests).toHaveLength(1);

  await page.getByRole('button', { name: '点一下继续说话' }).click();
  await page.clock.fastForward(WAIT_AFTER_MODEL_MS - 2_000 - 1);
  expect(talkRequests).toHaveLength(1);
  await page.clock.fastForward(1);
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1].state).toBe('action');
});

test('eight-minute limit speaks the fixed goodbye and automatically closes media', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  const talkRequests: TalkRequest[] = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    talkRequests.push(request);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.state === 'action' || request.state === 'recast'
        ? { en: 'Hello there.', zh: '你好。', state: request.state }
        : { en: 'I like apples.', zh: '我喜欢苹果。', state: request.state }),
    });
  });
  await startProactiveSession(page);
  await expectSpokenText(page, 'I like apples.');
  await completeResponse(page, 'model-speech', ['I like apples.']);
  await page.clock.fastForward(WAIT_AFTER_MODEL_MS);
  await expectSpokenText(page, 'Hello there.');
  await emitRealtime(page, { type: 'response.created', response: { id: 'interrupted-nudge' } });

  await page.clock.fastForward(SESSION_MAX_MS - WAIT_AFTER_MODEL_MS);
  await expectSpokenText(page, 'Bye-bye! See you tomorrow.');
  await completeResponse(page, 'goodbye-speech', ['Bye-bye! See you tomorrow.']);
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('今天的学习结束啦');
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks.flat().every((track) => track.readyState === 'ended')).toBe(true);
});

test('two silent rounds hold silence and silence ends the session', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  const talkRequests: TalkRequest[] = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    talkRequests.push(request);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'Hello there.', zh: '你好。', state: request.state }) });
  });
  await startProactiveSession(page);
  await expect.poll(() => talkRequests.length).toBe(1);
  await completeResponse(page, 'round-one-model', ['Hello there.']);
  // 等待期间界面停在"我在听"，不是结束态。
  await expect(page.locator('.tutor-presence')).toContainText('我在听，慢慢说就好');

  // 第一轮：轻提示 → 重述 → 换句。
  await page.clock.fastForward(WAIT_AFTER_MODEL_MS);
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1].state).toBe('action');
  await completeResponse(page, 'round-one-nudge', ['Hello there.']);
  await page.clock.fastForward(WAIT_AFTER_ACTION_MS);
  await expect.poll(() => talkRequests.length).toBe(3);
  expect(talkRequests[2].state).toBe('recast');
  await completeResponse(page, 'round-one-recast', ['Hello there.']);
  await page.clock.fastForward(WAIT_AFTER_RECAST_MS);
  await expect.poll(() => talkRequests.length).toBe(4);
  expect(talkRequests[3].state).toBe('next');
  await completeResponse(page, 'round-one-next', ['Hello there.']);

  // 第二轮走完最后一级不再换句，而是留白。
  await page.clock.fastForward(WAIT_AFTER_MODEL_MS);
  await expect.poll(() => talkRequests.length).toBe(5);
  expect(talkRequests[4].state).toBe('action');
  await completeResponse(page, 'round-two-nudge', ['Hello there.']);
  await page.clock.fastForward(WAIT_AFTER_ACTION_MS);
  await expect.poll(() => talkRequests.length).toBe(6);
  expect(talkRequests[5].state).toBe('recast');
  await completeResponse(page, 'round-two-recast', ['Hello there.']);

  const silenceStartedAt = (await realtimeEvents(page)).length;
  await page.clock.fastForward(WAIT_AFTER_RECAST_MS);
  // 留白：不请求 /api/talk，不发 conversation.item.create，麦克风照常开着。
  await page.clock.fastForward(SILENCE_MS - 1_000);
  expect(talkRequests).toHaveLength(6);
  const silenceEvents = (await realtimeEvents(page)).slice(silenceStartedAt);
  expect(silenceEvents.filter((event) => event.type === 'conversation.item.create')).toHaveLength(0);
  expect(silenceEvents.filter((event) => event.type === 'response.create')).toHaveLength(0);
  expect((await realtimeDiagnostics(page)).mediaTracks.flat().every((track) => track.enabled)).toBe(true);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await expect(page.locator('.tutor-presence')).toContainText('我在听，慢慢说就好');

  // 留白结束才收尾。
  await page.clock.fastForward(1_000);
  await expectSpokenText(page, 'Bye-bye! See you tomorrow.');
  await completeResponse(page, 'silence-goodbye', ['Bye-bye! See you tomorrow.']);
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('今天的学习结束啦');
  await expect(page.locator('.tutor-presence')).toContainText('准备好就叫我吧');
});

test('card playback counts exposures and celebration follows child turns rather than praise wording', async ({ page }) => {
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
        ? { en: 'Red apples.', zh: '红苹果。', state: request.state }
        : request.state === 'action'
          ? { en: 'Clap!', zh: '拍拍手！', state: 'action' }
          : { en: 'Well done.', zh: '继续听一听。', state: request.state }),
    });
  });
  await startProactiveSession(page);
  await expectSpokenText(page, 'Well done.');
  await completeResponse(page, 'opening', ['Well done.']);

  await page.getByRole('button', { name: '点选识物' }).click();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await completeResponse(page, 'identified-apple', ['Apple.']);
  await expect(page.getByRole('region', { name: '本机物品库' })).toContainText('听过 1 次');
  await page.getByRole('button', { name: '朗读 apple' }).click();
  await completeResponse(page, 'repeated-apple', ['Apple.']);
  await expect(page.getByRole('region', { name: '本机物品库' })).toContainText('听过 2 次');
  await expect(page.locator('.praise-pop')).toHaveCount(0);

  await page.clock.fastForward(WAIT_AFTER_MODEL_MS);
  await expectSpokenText(page, 'Clap!');
  await completeResponse(page, 'quiet-nudge', ['Clap!']);
  await expect(page.locator('.praise-pop')).toHaveCount(0);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'ba' });
  // 本地模板先接住这一轮，模型句子随后把它顶掉：被顶掉的那条先有一个 response.created，模型句子才绑得上。
  await expectSpokenText(page, 'ba! ba.');
  await expectSpokenText(page, 'Red apples.');
  await emitRealtime(page, { type: 'response.created', response: { id: 'superseded-quick-reply' } });
  await completeResponse(page, 'child-recast', ['Red apples.']);
  await expect(page.locator('.praise-pop')).toContainText('听到你的声音啦！');

  const card = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-learning-v1') || '{}').cards[0]);
  expect(card).toMatchObject({ exposureCount: 2, practiceCount: 0, successCount: 0 });
});
