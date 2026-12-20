import { expect, test } from '@playwright/test';
import { createHandler } from '../functions/handler.mjs';
import { completeResponse, emitRealtime, getPlanSentences, installRealtimeHarness, realtimeEvents, startRealtime, type PlanSentenceFixture } from './realtimeHarness';

test('read-only realtime delegates a child turn to talk and speaks the returned English', async ({ page }) => {
  await installRealtimeHarness(page);
  let talkRequest: Record<string, unknown> | null = null;
  await page.route('**/api/talk', async (route) => {
    talkRequest = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(talkRequest.childUtterance
        ? { en: 'Red apples.', zh: '红苹果。', state: 'recast' }
        : { en: 'Opening.', zh: '开场。', state: 'model' }),
    });
  });
  await startRealtime(page);

  const initial = (await realtimeEvents(page)).find((event) => event.type === 'session.update' && Boolean((event.session as { audio?: unknown } | undefined)?.audio));
  const session = initial?.session as {
    instructions?: string;
    tools?: unknown;
    tool_choice?: unknown;
    turn_detection?: { threshold?: number; silence_duration_ms?: number; prefix_padding_ms?: number };
  } | undefined;
  expect(session?.tools).toBeUndefined();
  expect(session?.tool_choice).toBeUndefined();
  expect(session?.instructions).toContain('只逐字朗读消息里的英文原文');
  expect(session?.instructions).toContain('不要回答、不要改写');
  expect(session?.turn_detection).toMatchObject({ threshold: 0.35, silence_duration_ms: 1600, prefix_padding_ms: 500 });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
  await expect.poll(() => talkRequest?.childUtterance).toBe('苹果');
  expect(talkRequest).toMatchObject({ childUtterance: '苹果', state: 'model' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text' && item.content[0].text === 'Red apples.';
  })).toBe(true);
  const events = await realtimeEvents(page);
  const injectionIndex = events.findIndex((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'Red apples.';
  });
  expect(events.slice(injectionIndex + 1).some((event) => event.type === 'response.create')).toBe(true);
  await completeResponse(page, 'talked-apple', ['Red apples.']);
  await expect(page.locator('.message-child')).toContainText('苹果');
});

test('talk responses show English and Chinese while child text and daily cards stay unchanged', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  let plannedSentences: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    plannedSentences = getPlanSentences(route);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '今日课程', sentences: plannedSentences, coreWords: [] }) });
  });
  const talkRequests: Array<{ childUtterance: string }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance: string; state: string };
    talkRequests.push(request);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
        ? { en: 'Red apples.', zh: '红苹果。', state: 'model' }
        : { en: 'Hello there.', zh: '你好。', state: request.state }),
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
  await expect.poll(() => talkRequests.length).toBe(1);
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'Hello there.';
  })).toBe(true);
  await completeResponse(page, 'bilingual-opening', ['Hello there.']);
  const opening = page.locator('.message-assistant').last();
  await expect(opening.locator('.message-original')).toHaveText('Hello there.');
  await expect(opening.locator('.message-translation')).toHaveText('你好。');

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1].childUtterance).toBe('苹果');
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'Red apples.';
  })).toBe(true);
  await completeResponse(page, 'bilingual-child-response', ['Red apples.']);
  const assistant = page.locator('.message-assistant').last();
  await expect(assistant.locator('.message-original')).toHaveText('Red apples.');
  await expect(assistant.locator('.message-translation')).toHaveText('红苹果。');
  await expect(assistant.locator('.message-translation')).toHaveCSS('font-size', '10px');
  await expect(page.locator('.message-child .message-bubble')).toHaveText('苹果');
  await expect(page.locator('.message-child .message-translation')).toHaveCount(0);

  const dailyPlan = page.getByRole('region', { name: '今日句卡' });
  await expect(dailyPlan.locator('.daily-plan-sentences li strong')).toHaveText(plannedSentences.map((sentence) => sentence.en));
  await expect(dailyPlan.locator('.daily-plan-sentences li p')).toHaveText(plannedSentences.map((sentence) => sentence.zh));
  expect(talkRequests).toHaveLength(2);
});

test('talk upstream failure still produces plan speech in the realtime event loop', async ({ page }) => {
  await installRealtimeHarness(page);
  let plannedSentences: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    plannedSentences = getPlanSentences(route);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '今日课程', sentences: plannedSentences, coreWords: [] }) });
  });
  const handler = createHandler((name) => ({
    DASHSCOPE_API_KEY: 'sk-ui-test-only',
    DASHSCOPE_WORKSPACE_ID: 'llm-ui-test',
  }[name] || undefined), async () => {
    throw new DOMException('timeout', 'TimeoutError');
  });
  await page.route('**/api/talk', async (route) => {
    const response = await handler(new Request('https://example.com/functions/v1/app/talk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: route.request().postData(),
    }));
    await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  await startRealtime(page);
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === plannedSentences[0]?.en;
  })).toBe(true);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'apple' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text' && item.content[0].text === plannedSentences[1]?.en;
  })).toBe(true);
  await completeResponse(page, 'fallback-speech', [plannedSentences[1].en]);
  await expect(page.locator('.message-assistant').last()).toContainText(plannedSentences[1].en);
});

test('a superseded pending response cannot cancel the newest child turn', async ({ page }) => {
  // 显式暂停时钟，避免开场后的 4 秒等待计时器在慢 CI 里抢先触发一次主动重述，
  // 消费掉本用例预定的 talk 回复并污染 pendingSpeechResponses 队列。
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  const childTurns: string[] = [];
  await page.route('**/api/talk', async (route) => {
    const input = route.request().postDataJSON() as { childUtterance?: string; state?: string };
    if (input.childUtterance) childTurns.push(input.childUtterance);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(input.childUtterance === 'first'
        ? { en: 'First sentence.', zh: '第一句。', state: 'next' }
        : input.childUtterance === 'second'
          ? { en: 'Second sentence.', zh: '第二句。', state: 'next' }
          : { en: 'More milk.', zh: '再来点牛奶。', state: input.state || 'model' }),
    });
  });
  await startRealtime(page);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'first' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'First sentence.';
  })).toBe(true);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'second' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'Second sentence.';
  })).toBe(true);

  await emitRealtime(page, { type: 'response.created', response: { id: 'old-response' } });
  await emitRealtime(page, { type: 'response.created', response: { id: 'new-response' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'new-response', delta: 'Second sentence.' });
  await emitRealtime(page, { type: 'response.done', response: { id: 'new-response' } });
  const events = await realtimeEvents(page);
  expect(events.filter((event) => event.type === 'response.cancel').map((event) => event.response_id)).toEqual(['old-response']);
  expect(events.some((event) => event.type === 'response.cancel' && event.response_id === 'new-response')).toBe(false);
  expect(childTurns).toEqual(['first', 'second']);
  await expect(page.locator('.message-assistant').last()).toContainText('Second sentence.');
});

test('manual identification keeps the direct identify route and speaks its result', async ({ page }) => {
  const { identifyRequests } = await installRealtimeHarness(page);
  await startRealtime(page);
  await page.getByRole('button', { name: '点选识物' }).click();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  expect(identifyRequests).toHaveLength(1);
  expect(identifyRequests[0]).toMatchObject({ captureSeq: 1 });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { type?: string; content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create'
      && item?.type === 'message'
      && item.content?.[0]?.type === 'input_text'
      && Boolean(item.content[0].text?.includes('apple'));
  })).toBe(true);
  const events = await realtimeEvents(page);
  expect(events.some((event) => (event.item as { type?: string } | undefined)?.type === 'function_call_output')).toBe(false);
  await completeResponse(page, 'direct-identify-speech', ['Apple.']);
});

test('automatic identification requires three talk failures and a quiet fallback window', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-14T08:00:00.000Z') });
  const { identifyRequests } = await installRealtimeHarness(page);
  await page.route('**/api/talk', (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: '测试决策服务不可用' }),
  }));
  await startRealtime(page);
  let responseCount = 1;
  for (let failure = 1; failure < 3; failure += 1) {
    await page.clock.fastForward(4_000);
    responseCount += 1;
    await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(responseCount);
    await completeResponse(page, `failed-talk-${failure}`);
  }
  expect(identifyRequests).toHaveLength(0);
  for (let elapsed = 4_000; elapsed <= 120_000; elapsed += 4_000) {
    await page.clock.fastForward(4_000);
    responseCount += 1;
    await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBeGreaterThanOrEqual(responseCount);
    await completeResponse(page, `quiet-fallback-${elapsed}`);
  }
  await expect.poll(() => identifyRequests.length).toBe(1);
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && Boolean(item?.content?.[0]?.text?.includes('apple'));
  })).toBe(true);
  await completeResponse(page, 'automatic-identify-speech', ['Apple.']);
  await page.clock.fastForward(2_000);
  expect(identifyRequests).toHaveLength(1);
});
