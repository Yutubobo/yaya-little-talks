import { expect, test, type Page } from '@playwright/test';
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

test('AI proactively models, recasts, and advances without child speech or camera input', async ({ page }) => {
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
        : { en: 'Hello there.', zh: '你好。', state: request.state }),
    });
  });
  await startProactiveSession(page);
  await expect.poll(() => talkRequests.length).toBe(1);
  expect(talkRequests[0]).toMatchObject({ state: 'model', childUtterance: '' });
  await expectSpokenText(page, 'Hello there.');
  await completeResponse(page, 'model-speech', ['Hello there.']);

  await page.clock.fastForward(3_999);
  expect(talkRequests).toHaveLength(1);
  await page.clock.fastForward(1);
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1]).toMatchObject({ state: 'recast', childUtterance: '' });
  await expectSpokenText(page, 'Hello there.', 2);
  await completeResponse(page, 'recast-speech', ['Hello there.']);

  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(3);
  expect(talkRequests[2]).toMatchObject({ state: 'next', childUtterance: '' });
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
  await page.clock.fastForward(1_999);
  expect(talkRequests).toHaveLength(1);
  await page.clock.fastForward(1);
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1].state).toBe('recast');
});

test('eight-minute limit speaks the fixed goodbye and automatically closes media', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.state === 'recast'
        ? { en: 'Hello there.', zh: '你好。', state: 'recast' }
        : { en: 'I like apples.', zh: '我喜欢苹果。', state: request.state }),
    });
  });
  await startProactiveSession(page);
  await expectSpokenText(page, 'I like apples.');
  await completeResponse(page, 'model-speech', ['I like apples.']);
  await page.clock.fastForward(4_000);
  await expectSpokenText(page, 'Hello there.');
  await emitRealtime(page, { type: 'response.created', response: { id: 'interrupted-recast' } });

  await page.clock.fastForward(476_000);
  await expectSpokenText(page, 'Bye-bye! See you tomorrow.');
  await completeResponse(page, 'goodbye-speech', ['Bye-bye! See you tomorrow.']);
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('今天的学习结束啦');
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks.flat().every((track) => track.readyState === 'ended')).toBe(true);
});

test('card playback counts exposures and celebration follows child turns rather than praise wording', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
        ? { en: 'Red apples.', zh: '红苹果。', state: request.state }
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

  await page.clock.fastForward(4_000);
  await expectSpokenText(page, 'Well done.', 2);
  await completeResponse(page, 'quiet-recast', ['Well done.']);
  await expect(page.locator('.praise-pop')).toHaveCount(0);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'ba' });
  await expectSpokenText(page, 'Red apples.');
  await completeResponse(page, 'child-recast', ['Red apples.']);
  await expect(page.locator('.praise-pop')).toContainText('听到你的声音啦！');

  const card = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-learning-v1') || '{}').cards[0]);
  expect(card).toMatchObject({ exposureCount: 2, practiceCount: 0, successCount: 0 });
});

test('实时课连续沉默的策略建议不会错带到随后开始的导学活动', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-20T10:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-20T10:00:00.000Z'));
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
  await installRealtimeHarness(page);
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as TalkRequest;
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ en: 'Hello there.', zh: '你好。', state: request.state === 'next' ? 'next' : 'recast' }),
    });
  });
  await startProactiveSession(page);
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(1);
  await completeResponse(page, 'opening-model', ['Hello there.']);
  await page.clock.fastForward(4_000);
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(2);
  await completeResponse(page, 'silence-recast', ['Hello there.']);
  await page.clock.fastForward(4_000);
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBeGreaterThanOrEqual(3);
  await completeResponse(page, 'silence-next', ['Hello there.']);

  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toContainText('连续 2 次没有回应');
  await expect(advice).toHaveAttribute('data-strategy', 'repeat_same_prompt');

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toContainText('听词点图');
  await expect(page.getByRole('region', { name: '下一步策略建议' })).toHaveCount(0);
});

test('实时连接失败会给出网络暂停建议，不假装模型已回应', async ({ page }) => {
  await installRealtimeHarness(page);
  await startProactiveSession(page);
  await page.evaluate(() => {
    const peers = (window as unknown as { realtimePeers: Array<{ connectionState: string; onconnectionstatechange: (() => void) | null }> }).realtimePeers;
    const peer = peers.at(-1);
    if (!peer) throw new Error('missing fake peer');
    peer.connectionState = 'failed';
    peer.onconnectionstatechange?.();
  });
  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toHaveAttribute('data-action', 'pause');
  await expect(advice).toHaveAttribute('data-strategy', 'pause_and_resume');
  await expect(advice).toContainText('网络或模型服务失败');
  await expect(advice).toContainText('不伪装成模型已成功回应');

  // 连接恢复后清网络信号；随后真实 error/session.error 事件也会给同一建议。
  await page.evaluate(() => {
    const peers = (window as unknown as { realtimePeers: Array<{ connectionState: string; onconnectionstatechange: (() => void) | null }> }).realtimePeers;
    const peer = peers.at(-1);
    if (!peer) throw new Error('missing fake peer');
    peer.connectionState = 'connected';
    peer.onconnectionstatechange?.();
  });
  await expect(advice).toHaveCount(0);
  await emitRealtime(page, { type: 'session.error', error: { message: 'upstream realtime failed' } });
  await expect(advice).toHaveAttribute('data-action', 'pause');
  await expect(advice).toContainText('网络或模型服务失败');

  // 网络失败后按提示点“结束”：保留网络归因，不改写成“家长已暂停”。
  await page.evaluate(() => {
    const peers = (window as unknown as { realtimePeers: Array<{ connectionState: string; onconnectionstatechange: (() => void) | null }> }).realtimePeers;
    const peer = peers.at(-1);
    if (!peer) throw new Error('missing fake peer');
    peer.connectionState = 'failed';
    peer.onconnectionstatechange?.();
  });
  await page.getByRole('button', { name: '结束学习' }).click();
  await expect.poll(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.outcome?.status))).toBe('interrupted');
  await expect(advice).toHaveAttribute('data-action', 'pause');
  await expect(advice).toContainText('网络或模型服务失败');
  await expect(advice).not.toContainText('家长已暂停');
});

test('实时启动失败（offer 502）也给出网络暂停建议并回写 interrupted', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.route('**/api/realtime/offer', (route) => route.fulfill({
    status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'upstream realtime failed' }),
  }));
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toHaveAttribute('data-action', 'pause');
  await expect(advice).toHaveAttribute('data-strategy', 'pause_and_resume');
  await expect(advice).toContainText('网络或模型服务失败');
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.outcome?.status)).toBe('interrupted');
});
