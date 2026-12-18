import { expect, test } from '@playwright/test';
import { createHandler } from '../functions/handler.mjs';
import { completeResponse, emitRealtime, getPlanSentences, installRealtimeHarness, realtimeEvents, startRealtime, type PlanSentenceFixture } from './realtimeHarness';

async function spokenTexts(page: Parameters<typeof realtimeEvents>[0]) {
  return (await realtimeEvents(page)).flatMap((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text'
      ? [item.content[0].text as string]
      : [];
  });
}

test('read-only realtime delegates a child turn to talk and speaks the returned English', async ({ page }) => {
  await installRealtimeHarness(page);
  let talkRequest: Record<string, unknown> | null = null;
  let releaseChildTalk: () => void = () => undefined;
  // 孩子这一轮先由本地模板出声，模型决定的那一句随后才到。
  const childTalk = new Promise<void>((resolve) => { releaseChildTalk = resolve; });
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as Record<string, unknown>;
    talkRequest = request;
    if (request.childUtterance) await childTalk;
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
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
  await expect.poll(async () => (await spokenTexts(page)).includes('Yes!')).toBe(true);
  await completeResponse(page, 'quick-reply', ['Yes!']);
  releaseChildTalk();
  await expect.poll(() => talkRequest?.childUtterance).toBe('苹果');
  expect(talkRequest).toMatchObject({ childUtterance: '苹果', state: 'model' });
  await expect.poll(async () => (await spokenTexts(page)).includes('Red apples.')).toBe(true);
  const events = await realtimeEvents(page);
  const injectionIndex = events.findIndex((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'Red apples.';
  });
  expect(events.slice(injectionIndex + 1).some((event) => event.type === 'response.create')).toBe(true);
  await completeResponse(page, 'talked-apple', ['Red apples.']);
  await expect(page.locator('.message-child')).toContainText('苹果');
  await expect(page.locator('.message-assistant').last()).toContainText('Red apples.');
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
  let releaseChildTalk: () => void = () => undefined;
  const childTalk = new Promise<void>((resolve) => { releaseChildTalk = resolve; });
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance: string; state: string };
    talkRequests.push(request);
    if (request.childUtterance) await childTalk;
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
  // 本地模板先接住这一轮，模型决定的那一句随后才读。
  await expect.poll(async () => (await spokenTexts(page)).includes('Yes!')).toBe(true);
  await completeResponse(page, 'bilingual-quick-reply', ['Yes!']);
  releaseChildTalk();
  await expect.poll(async () => (await spokenTexts(page)).includes('Red apples.')).toBe(true);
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

test('a talk upstream failure answers with the local template and never reads the next plan card', async ({ page }) => {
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
  await expect.poll(async () => (await spokenTexts(page)).includes(plannedSentences[0]?.en)).toBe(true);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'apple' });
  // 服务端标了降级：这一轮只说本地模板，不静默读下一张句卡。
  await expect.poll(async () => (await spokenTexts(page)).includes('apple! apple.')).toBe(true);
  await completeResponse(page, 'local-template-speech', ['apple! apple.']);
  await expect(page.locator('.message-assistant').last()).toContainText('apple! apple.');
  const texts = await spokenTexts(page);
  expect(texts.filter((text) => text === plannedSentences[1]?.en)).toHaveLength(0);
  expect((await realtimeEvents(page)).filter((event) => event.type === 'response.cancel')).toHaveLength(0);
});

test('a superseded pending response cannot cancel the newest child turn', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance?: string };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance === 'second'
        ? { en: 'Second sentence.', zh: '第二句。', state: 'next' }
        : request.childUtterance
          ? { en: 'First sentence.', zh: '第一句。', state: 'next' }
          : { en: 'Opening sentence.', zh: '开场句。', state: 'model' }),
    });
  });
  await startRealtime(page);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'first' });
  await expect.poll(async () => (await spokenTexts(page)).includes('first! first.')).toBe(true);
  await expect.poll(async () => (await spokenTexts(page)).includes('First sentence.')).toBe(true);
  // 第一轮句子还在播的时候孩子又说话了：这一轮直接由模型决定，没有本地模板。
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'second' });
  await expect.poll(async () => (await spokenTexts(page)).includes('Second sentence.')).toBe(true);

  // 排队中的响应依次是：被顶掉的第一轮模板、第一轮句子，最新的第二轮句子排在最后。
  for (const id of ['first-quick-reply', 'first-sentence']) {
    await emitRealtime(page, { type: 'response.created', response: { id } });
  }
  await emitRealtime(page, { type: 'response.created', response: { id: 'new-response' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'new-response', delta: 'Second sentence.' });
  await emitRealtime(page, { type: 'response.done', response: { id: 'new-response' } });
  const events = await realtimeEvents(page);
  expect(events.filter((event) => event.type === 'response.cancel').map((event) => event.response_id)).toEqual(['first-quick-reply', 'first-sentence']);
  expect(events.some((event) => event.type === 'response.cancel' && event.response_id === 'new-response')).toBe(false);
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

test('a gateway HTML identify response shows a parent-readable message instead of a browser parse error', async ({ page }) => {
  await installRealtimeHarness(page, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"></html>' }));
  await startRealtime(page);
  await page.getByRole('button', { name: '点选识物' }).click();
  const toast = page.locator('.toast');
  await expect(toast).toContainText('这次没有看清楚，请再试一次。');
  await expect(toast).not.toContainText(/JSON|SyntaxError|pattern/);
});

test('the realtime session turns off server-side auto responses and interruptions', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);
  const update = (await realtimeEvents(page)).find((event) => event.type === 'session.update' && Boolean((event.session as { audio?: unknown } | undefined)?.audio));
  expect((update?.session as { turn_detection?: Record<string, unknown> } | undefined)?.turn_detection).toMatchObject({
    type: 'semantic_vad',
    create_response: false,
    interrupt_response: false,
  });
});

test('child noise during narration no longer truncates the sentence in progress', async ({ page }) => {
  await installRealtimeHarness(page);
  let releaseChildTalk: () => void = () => undefined;
  const childTalk = new Promise<void>((resolve) => { releaseChildTalk = resolve; });
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance?: string };
    if (request.childUtterance) await childTalk;
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
        ? { en: 'I like red apples.', zh: '我喜欢红苹果。', state: 'model' }
        : { en: 'Opening sentence.', zh: '开场句。', state: 'model' }),
    });
  });
  await startRealtime(page);
  const creates = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
  // 本地模板先读完，模型句子才开始：在播的那一句才不会被孩子的声音截断。
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(creates + 1);
  await completeResponse(page, 'quick-reply', ['Yes!']);
  releaseChildTalk();
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(creates + 2);
  await emitRealtime(page, { type: 'response.created', response: { id: 'narration-in-progress' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'narration-in-progress', delta: 'I like ' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'narration-in-progress', delta: 'red apples.' });
  expect((await realtimeEvents(page)).filter((event) => event.type === 'response.cancel')).toHaveLength(0);
  await emitRealtime(page, { type: 'response.done', response: { id: 'narration-in-progress' } });
  await expect(page.locator('.message-assistant').last()).toContainText('I like red apples.');
});

test('a confirmed transcript supersedes the narration with an explicit response id', async ({ page }) => {
  await installRealtimeHarness(page);
  let releaseFirstChildTalk: () => void = () => undefined;
  const firstChildTalk = new Promise<void>((resolve) => { releaseFirstChildTalk = resolve; });
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance?: string };
    // 第一轮等本地模板读完再放模型句子；第二轮要立刻回来，好让它顶掉在播的朗读。
    if (request.childUtterance === 'first') await firstChildTalk;
    const english = request.childUtterance === 'second' ? 'Third sentence.' : request.childUtterance ? 'Second sentence.' : 'Opening sentence.';
    const chinese = request.childUtterance === 'second' ? '第三句。' : request.childUtterance ? '第二句。' : '开场句。';
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: english, zh: chinese, state: 'model' }) });
  });
  await startRealtime(page);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'first' });
  await expect.poll(async () => (await spokenTexts(page)).includes('first! first.')).toBe(true);
  await completeResponse(page, 'first-quick-reply', ['first! first.']);
  releaseFirstChildTalk();
  await expect.poll(async () => (await spokenTexts(page)).includes('Second sentence.')).toBe(true);
  await emitRealtime(page, { type: 'response.created', response: { id: 'narration-in-progress' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'narration-in-progress', delta: 'Second sentence.' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'second' });
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.cancel').map((event) => event.response_id)).toEqual(['narration-in-progress']);
  await expect(page.locator('.message-assistant').filter({ hasText: 'Second sentence.' })).toBeVisible();
  await expect(page.locator('.message-assistant .typing-dots')).toHaveCount(0);
  await expect.poll(async () => (await spokenTexts(page)).includes('Third sentence.')).toBe(true);
  await completeResponse(page, 'newest-response', ['Third sentence.']);
  await expect(page.locator('.message-assistant').last()).toContainText('Third sentence.');
});

test('a response the server ends early is finalized without recording an exposure', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);
  await page.getByRole('button', { name: '点选识物' }).click();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && Boolean(item?.content?.[0]?.text?.includes('apple'));
  })).toBe(true);
  await emitRealtime(page, { type: 'response.created', response: { id: 'teaching-cut-short' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'teaching-cut-short', delta: 'Apple.' });
  await emitRealtime(page, { type: 'response.done', response: { id: 'teaching-cut-short', status: 'cancelled' } });
  await expect(page.locator('.message-assistant').last()).toContainText('Apple.');
  await expect(page.locator('.message-assistant .typing-dots')).toHaveCount(0);
  const card = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-learning-v1') || '{}').cards?.[0]);
  expect(card).toMatchObject({ exposureCount: 0 });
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
  // 孩子一直有动静但没有可用转写：会话不会走进留白收尾，决策失败照常累积。
  const childNoise = async () => {
    await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
    await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  };
  for (let failure = 1; failure < 3; failure += 1) {
    await childNoise();
    await page.clock.fastForward(4_000);
    responseCount += 1;
    await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(responseCount);
    await completeResponse(page, `failed-talk-${failure}`);
  }
  expect(identifyRequests).toHaveLength(0);
  for (let elapsed = 4_000; elapsed <= 120_000; elapsed += 4_000) {
    await childNoise();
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
