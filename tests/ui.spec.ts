import { test, expect } from '@playwright/test';
import { WAIT_AFTER_MODEL_MS } from '../src/lib/sessionLoopConstants';
import { completeIceGathering, completeResponse, emitRealtime, getPlanSentences, identifyResponse, installRealtimeHarness, releaseMedia, releaseRemoteDescription, realtimeDiagnostics, realtimeEvents, startRealtime } from './realtimeHarness';

function spokenTexts(events: Array<Record<string, unknown>>) {
  return events.flatMap((event) => {
    if (event.type !== 'conversation.item.create') return [];
    const item = event.item as { type?: string; role?: string; content?: Array<{ type?: string; text?: string }> } | undefined;
    const text = item?.content?.[0]?.text;
    return item?.type === 'message' && item.role === 'user' && item.content?.[0]?.type === 'input_text' && text ? [text] : [];
  });
}

function hasIdentificationTeaching(events: Array<Record<string, unknown>>, english: string) {
  return spokenTexts(events).some((text) => text.includes(`${english}。`));
}

function visionObject(english: string) {
  const objects: Record<string, { chinese: string; example: string; exampleChinese: string }> = {
    apple: { chinese: '苹果', example: 'I eat an apple.', exampleChinese: '我吃一个苹果。' },
    banana: { chinese: '香蕉', example: 'I like this banana.', exampleChinese: '我喜欢这根香蕉。' },
    book: { chinese: '书', example: 'I read a book.', exampleChinese: '我读一本书。' },
  };
  return { status: 'ok', english, ...objects[english] };
}

function birthDateForMonths(months: number) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1)).toISOString().slice(0, 10);
}

test('all demo objects teach the matching word and a simple example', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      (window as unknown as { lastUtterance: string }).lastUtterance = utterance.text;
      (window as unknown as { lastUtterancePitch: number }).lastUtterancePitch = utterance.pitch;
      utterance.onstart?.(new SpeechSynthesisEvent('start'));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end')), 20);
    };
  });
  await page.goto('/');
  const examples = [
    ['苹果 apple', 'apple', 'I eat an apple.'],
    ['香蕉 banana', 'banana', 'I like bananas.'],
    ['书 book', 'book', 'I read a book.'],
    ['杯子 cup', 'cup', 'This is my cup.'],
  ];
  for (const [label, english, sentence] of examples) {
    await page.getByRole('button', { name: `学习${label}` }).click();
    await expect(page.getByRole('region', { name: `当前单词 ${english}` })).toContainText(sentence);
    await expect(page.locator('.message-assistant').last()).toContainText(english);
    const utterance = await page.evaluate(() => (window as unknown as { lastUtterance: string }).lastUtterance);
    expect(utterance).toContain(english);
    expect(await page.evaluate(() => (window as unknown as { lastUtterancePitch: number }).lastUtterancePitch)).toBe(1);
  }
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('voice, speed, and birth date settings persist after reload', async ({ page }) => {
  const birthDate = birthDateForMonths(25);
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByRole('button', { name: /茉兔.*甜美俏皮/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /苏瑶.*温柔小姐姐/ }).click();
  await page.getByRole('button', { name: /很慢.*一词一顿/ }).click();
  await page.locator('.birth-date-field input').fill(birthDate);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').voice)).toBe('Serena');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').speed)).toBe('very-slow');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').birthDate)).toBe(birthDate);
  await page.getByRole('button', { name: '完成' }).click();
  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByRole('button', { name: /苏瑶.*温柔小姐姐/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /很慢.*一词一顿/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.birth-date-field input')).toHaveValue(birthDate);
});

test('realtime applies birth-date stage, voice, and speed, and explains restart for active changes', async ({ page }) => {
  await installRealtimeHarness(page);
  let planInput: { ageMonths?: number; themes?: string[]; sentenceCandidates?: Array<{ id: string }> } | null = null;
  await page.route('**/api/plan', (route) => {
    planInput = route.request().postDataJSON() as { ageMonths?: number; themes?: string[]; sentenceCandidates?: Array<{ id: string }> };
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ scenario: '今日课程', sentences: getPlanSentences(route), coreWords: [] }),
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('button', { name: /苏瑶.*温柔小姐姐/ }).click();
  await page.getByRole('button', { name: /很慢.*一词一顿/ }).click();
  await page.locator('.birth-date-field input').fill(birthDateForMonths(25));
  await page.getByRole('button', { name: '完成' }).click();
  await startRealtime(page);

  expect(planInput?.ageMonths).toBe(25);
  expect(planInput?.themes).toEqual(['洗澡与擦干']);
  expect(planInput?.sentenceCandidates?.length).toBeGreaterThan(0);
  expect(planInput?.sentenceCandidates?.every((sentence) => sentence.id.startsWith('bath-'))).toBe(true);
  const initial = (await realtimeEvents(page)).find((event) => event.type === 'session.update' && Boolean((event.session as { audio?: unknown } | undefined)?.audio));
  const session = initial?.session as { audio?: { output?: { voice?: string; format?: { sample_rate?: number } } }; instructions?: string } | undefined;
  expect(session?.audio?.output?.voice).toBe('Serena');
  expect(session?.audio?.output?.format?.sample_rate).toBe(24000);
  expect(session?.instructions).toContain('你只负责语音识别和朗读');
  expect(session?.instructions).toContain('不要回答、不要改写、不要翻译、不要追加内容、不要主动提问');
  expect(session?.instructions).toContain('英文朗读速度：很慢');

  await page.getByRole('button', { name: '家长设置' }).click();
  await page.locator('.birth-date-field input').fill(birthDateForMonths(31));
  await expect(page.locator('.toast')).toContainText('请结束并重新开始实时学习后生效');
  await page.getByRole('button', { name: /茉兔.*甜美俏皮/ }).click();
  await expect(page.locator('.toast')).toContainText('实时音色需要重新建立连接');
  await page.getByRole('button', { name: /自然.*仍然温和/ }).click();
  await expect(page.locator('.toast')).toContainText('当前实时会话会在结束并重新开始后更新教学节奏');
  await page.getByRole('button', { name: '完成' }).click();
  await page.getByRole('button', { name: '结束学习' }).click();
});

test('realtime opening delegates the first proactive turn to talk without child input', async ({ page }) => {
  await installRealtimeHarness(page);
  const talkRequests: Array<{ childUtterance: string; state: string; objectLabel: string; ageMonths: number; scaffold: unknown }> = [];
  await page.route('**/api/talk', async (route) => {
    talkRequests.push(route.request().postDataJSON() as { childUtterance: string; state: string; objectLabel: string; ageMonths: number; scaffold: unknown });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'Opening.', zh: '开场。', state: 'model' }) });
  });
  await startRealtime(page);

  expect(talkRequests).toHaveLength(1);
  expect(talkRequests[0]).toMatchObject({
    plan: expect.any(Object),
    history: [],
    childUtterance: '',
    state: 'model',
    objectLabel: '',
    ageMonths: 23,
    scaffold: { level: 2, consecutive_no_response: 0, consecutive_english_responses: 0 },
  });
  const events = await realtimeEvents(page);
  const injectionIndex = events.findIndex((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text' && item.content[0].text === 'Opening.';
  });
  expect(injectionIndex).toBeGreaterThanOrEqual(0);
  expect(events.slice(injectionIndex + 1).some((event) => event.type === 'response.create')).toBe(true);
  expect(JSON.stringify(events)).not.toContain('[系统开场事件]');
});

test('manual identification dispatches result teaching without an interim waiting response', async ({ page }) => {
  let release = () => undefined;
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(identifyResponse(request, { ...visionObject('apple'), bbox: { x: 0.12, y: 0.18, width: 0.3, height: 0.4 } })) });
  });
  await startRealtime(page);
  const openingResponseCount = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);
  let events = await realtimeEvents(page);
  expect(events.filter((event) => event.type === 'response.create')).toHaveLength(openingResponseCount);
  expect(JSON.stringify(events)).not.toContain('系统识物开始事件');

  release();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await expect(page.locator('.recognition-box')).toBeVisible();
  await expect(page.locator('.recognition-box')).toHaveAttribute('style', 'left: 12%; top: 18%; width: 30%; height: 40%;');
  await expect(page.locator('.recognition-box')).toContainText('苹果 · apple');
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  events = await realtimeEvents(page);
  expect(events.filter((event) => event.type === 'response.create')).toHaveLength(openingResponseCount + 1);
  expect(events.filter((event) => event.type === 'response.cancel')).toHaveLength(0);
  expect(spokenTexts(events).at(-1)).toBe('这是苹果，apple。');
  await completeResponse(page, 'immediate-apple-teaching', ['这是苹果，apple。']);
});

test('manual identification speaks the server-selected guide and never calls the guides endpoint', async ({ page }) => {
  const { identifyRequests, guideRequests } = await installRealtimeHarness(page, async (route, request) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(identifyResponse(request, {
        ...visionObject('apple'),
        guide: { id: 'apple-1-naming-1', level: 1, question_type: 'naming', text: 'Look! An apple.', zh_anchor: '看！一个苹果。', score: 1 },
      })),
    });
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  expect(guideRequests).toHaveLength(0);
  expect(identifyRequests[0]).toMatchObject({
    ageMonths: 23,
    scaffold: { level: 2, consecutive_no_response: 0, consecutive_english_responses: 0 },
  });
  const events = await realtimeEvents(page);
  expect(spokenTexts(events).at(-1)).toBe('这是苹果，apple。 Look! An apple.');
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toContainText('I eat an apple.');
  await completeResponse(page, 'guide-apple-teaching', ['这是苹果，apple。']);
});

test('identification reports the scaffold counters after silent child turns', async ({ page }) => {
  const { identifyRequests, guideRequests } = await installRealtimeHarness(page, async (route, request) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(identifyResponse(request, {
        ...visionObject('apple'),
        guide: { id: 'apple-1-naming-1', level: 1, question_type: 'naming', text: 'Look! An apple.', zh_anchor: '看！一个苹果。', score: 1 },
      })),
    });
  });
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance?: string; state: string };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(request.childUtterance
        ? { en: 'Yes, apple.', zh: '是的，苹果。', state: request.state }
        : { en: 'Opening.', zh: '开场。', state: request.state }),
    });
  });
  await startRealtime(page);
  for (const responseId of ['first-child-turn', 'second-child-turn']) {
    const responseCreates = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
    await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
    await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
    await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
    await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(responseCreates + 1);
    await completeResponse(page, responseId, ['Yes, apple.']);
    await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  }
  await page.locator('.identify-button').click();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  expect(guideRequests).toHaveLength(0);
  expect(identifyRequests[0]).toMatchObject({
    ageMonths: 23,
    scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 },
  });
  const events = await realtimeEvents(page);
  expect(spokenTexts(events).at(-1)).toBe('这是苹果，apple。 Look! An apple.');
  await completeResponse(page, 'degraded-apple-teaching', ['这是苹果，apple。']);
});

test('a silent timeout reports a no-response scaffold state to talk', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  const { guideRequests } = await installRealtimeHarness(page);
  const talkRequests: Array<{ state: string; scaffold: { level: number; consecutive_no_response: number; consecutive_english_responses: number } }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { state: string; scaffold: { level: number; consecutive_no_response: number; consecutive_english_responses: number } };
    talkRequests.push(request);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'Hello there.', zh: '你好。', state: request.state }) });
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
  expect(talkRequests[0].scaffold).toEqual({ level: 2, consecutive_no_response: 0, consecutive_english_responses: 0 });
  await completeResponse(page, 'opening-silence', ['Hello there.']);
  await page.clock.fastForward(WAIT_AFTER_MODEL_MS);
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[1].state).toBe('action');
  expect(talkRequests[1].scaffold).toEqual({ level: 2, consecutive_no_response: 1, consecutive_english_responses: 0 });
  expect(guideRequests).toHaveLength(0);
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(2);
  await completeResponse(page, 'nudge-silence', ['Hello there.']);
});

test('manual identification falls back to the short base answer when the server returns no guide', async ({ page }) => {
  const { guideRequests } = await installRealtimeHarness(page);
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  const events = await realtimeEvents(page);
  expect(spokenTexts(events).at(-1)).toBe('这是苹果，apple。');
  expect(guideRequests).toHaveLength(0);
  await completeResponse(page, 'no-guide-apple-teaching', ['这是苹果，apple。']);
});

test('a point focus waits for one stable second and identifies only once', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-04T08:00:00.000Z') });
  const { identifyRequests } = await installRealtimeHarness(page);
  await startRealtime(page);
  await page.locator('.learning-stage').click({ position: { x: 180, y: 160 } });
  await expect(page.getByRole('status', { name: '点选取景框' })).toBeVisible();
  await page.clock.runFor(900);
  expect(identifyRequests).toHaveLength(0);
  await page.clock.runFor(350);
  await expect.poll(() => identifyRequests.length).toBe(1);
  expect(identifyRequests[0]).toMatchObject({ captureSeq: 1 });
  expect((identifyRequests[0] as unknown as { point?: { x: number; y: number } }).point).not.toBeNull();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  await completeResponse(page, 'stable-apple-teaching', ['这是苹果，apple。']);
  await page.clock.runFor(3_000);
  expect(identifyRequests).toHaveLength(1);
});

test('focus movement restarts stability and closing the camera prevents capture', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-04T09:00:00.000Z') });
  await page.addInitScript(() => {
    const state = window as unknown as { focusPixel: number };
    state.focusPixel = 0;
    const original = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
      const image = original.apply(this, args);
      for (let index = 0; index < image.data.length; index += 4) {
        image.data[index] = state.focusPixel;
        image.data[index + 1] = state.focusPixel;
        image.data[index + 2] = state.focusPixel;
      }
      return image;
    };
  });
  const { identifyRequests } = await installRealtimeHarness(page);
  await startRealtime(page);
  await page.locator('.learning-stage').click({ position: { x: 180, y: 160 } });
  await page.clock.runFor(500);
  await page.evaluate(() => { (window as unknown as { focusPixel: number }).focusPixel = 255; });
  await page.clock.runFor(200);
  await page.clock.runFor(700);
  expect(identifyRequests).toHaveLength(0);
  await page.clock.runFor(350);
  await expect.poll(() => identifyRequests.length).toBe(1);
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await completeResponse(page, 'movement-apple-teaching', ['这是苹果，apple。']);

  await page.locator('.learning-stage').click({ position: { x: 210, y: 180 } });
  await page.clock.runFor(400);
  await page.getByRole('button', { name: '关闭摄像头' }).click();
  await page.clock.runFor(1_500);
  expect(identifyRequests).toHaveLength(1);
  await expect(page.getByText('摄像头已关闭')).toBeVisible();
});

test('child and admin pages provide two-way navigation', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: '打开调试后台' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: '芽芽调试台' })).toBeVisible();
  await page.getByRole('link', { name: '返回儿童端' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: '小小世界，一起说' })).toBeVisible();
});

test('iPad and iPhone layouts keep controls usable without horizontal overflow', async ({ browser }) => {
  const sizes = [
    { name: 'desktop', width: 1440, height: 900, mobile: false },
    { name: 'ipad-landscape', width: 1180, height: 820, mobile: false },
    { name: 'ipad-portrait', width: 820, height: 1180, mobile: true },
    { name: 'iphone-portrait', width: 390, height: 844, mobile: true },
    { name: 'iphone-small', width: 375, height: 667, mobile: true },
    { name: 'iphone-landscape', width: 844, height: 390, mobile: true },
  ];
  for (const size of sizes) {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.mobile, hasTouch: size.mobile });
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '小小世界，一起说' })).toBeVisible({ visible: size.height > 540 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const primary = page.locator('.primary-learning-button');
    await expect(primary).toBeInViewport();
    await expect(page.locator('.learning-stage')).toBeInViewport();
    await page.getByRole('button', { name: '学习书 book' }).click();
    await expect(page.getByRole('region', { name: '当前单词 book' })).toContainText('I read a book.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `tests/screenshots/${size.name}.png`, fullPage: size.height > 540 });
    await context.close();
  }
});

test('read-only realtime sends child turns to talk and stores identified objects locally', async ({ page }) => {
  const { identifyRequests, getOfferCount } = await installRealtimeHarness(page);
  const talkRequests: Array<{ childUtterance: string; state: string }> = [];
  let releaseChildTalk: () => void = () => undefined;
  // 孩子这一轮先由本地模板出声，等它读完再放模型句子。
  const childTalk = new Promise<void>((resolve) => { releaseChildTalk = resolve; });
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { childUtterance: string; state: string };
    talkRequests.push(request);
    if (request.childUtterance) await childTalk;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: 'Red apples.', zh: '红苹果。', state: 'model' }) });
  });
  await startRealtime(page);
  expect(getOfferCount()).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { realtimeTransceivers: string[] }).realtimeTransceivers)).toEqual(['audio']);
  const sessionContract = JSON.stringify(await realtimeEvents(page));
  expect(sessionContract).not.toContain('representation_compact');
  expect(sessionContract).toContain('你只负责语音识别和朗读');
  expect(sessionContract).not.toContain('request_object_identification');
  expect(sessionContract).not.toContain('lookup_object');
  expect(sessionContract).not.toContain('"tools"');

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '这是什么？' });
  await expect(page.locator('.message-child')).toContainText('这是什么？');
  expect(identifyRequests).toHaveLength(0);
  await expect.poll(() => talkRequests.length).toBe(2);
  expect(talkRequests[0]).toMatchObject({ childUtterance: '', state: 'model' });
  expect(talkRequests[1]).toMatchObject({ childUtterance: '这是什么？', state: 'model' });
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(2);
  await completeResponse(page, 'quick-reply', ['Yes!']);
  releaseChildTalk();
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(3);
  await completeResponse(page, 'child-answer', ['Red apples.']);

  await page.locator('.identify-button').click();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toContainText('I eat an apple.');
  await expect(page.getByRole('region', { name: '本机物品库' })).toContainText('苹果 · apple');
  expect(identifyRequests).toHaveLength(1);
  expect(identifyRequests[0].excludeEnglish).toEqual([]);
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  const events = await realtimeEvents(page);
  expect(spokenTexts(events).at(-1)).toBe('这是苹果，apple。');
  expect(events.some((event) => (event.item as { type?: string } | undefined)?.type === 'function_call_output')).toBe(false);
  await completeResponse(page, 'apple-taught', ['I eat an apple.']);
  await page.getByRole('button', { name: '结束学习' }).click();
});

test('rapid repeated realtime narration reuses the active response and allows replay after completion', async ({ page }) => {
  await installRealtimeHarness(page);
  let ordinarySpeechRequests = 0;
  await page.route('**/api/speak', (route) => {
    ordinarySpeechRequests += 1;
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '不应降级到普通点读' }) });
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  await completeResponse(page, 'narration-identify-teaching', ['这是苹果，apple。']);

  const repeat = page.getByRole('button', { name: '朗读 apple', exact: true });
  const initialCreateCount = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
  const initialNarrationCount = spokenTexts(await realtimeEvents(page)).filter((text) => text.startsWith('这是苹果，apple。')).length;
  await repeat.dblclick();
  const events = await realtimeEvents(page);
  expect(spokenTexts(events).filter((text) => text.startsWith('这是苹果，apple。'))).toHaveLength(initialNarrationCount + 1);
  expect(events.filter((event) => event.type === 'response.create')).toHaveLength(initialCreateCount + 1);
  expect(events.filter((event) => event.type === 'response.cancel')).toHaveLength(0);
  expect(ordinarySpeechRequests).toBe(0);

  await completeResponse(page, 'narration-response', ['这是苹果，apple。']);
  await expect(repeat).toContainText('听一听');
  await repeat.click();
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(initialCreateCount + 2);
  expect(ordinarySpeechRequests).toBe(0);
});

test('slow identification stays asynchronous and stale cancellation cannot interrupt the active child turn', async ({ page }) => {
  let releaseFirst: () => void = () => undefined;
  let speakRequests = 0;
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request, index) => {
    if (index === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(identifyResponse(request, index === 1
        ? { status: 'ok', chinese: '苹果', english: 'apple', example: 'I eat an apple.', exampleChinese: '我吃一个苹果。' }
        : { status: 'ok', chinese: '香蕉', english: 'banana', example: 'I like this banana.', exampleChinese: '我喜欢这根香蕉。' })),
    });
  });
  await page.route('**/api/speak', async (route) => {
    speakRequests += 1;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ audioUrl: 'https://example.com/unused.mp3' }) });
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'I like red. What about you?' });
  // 本地模板先排一条，模型句子随后把它顶掉：两条 response.create 要各配一个 response.created。
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(3);
  await emitRealtime(page, { type: 'response.created', response: { id: 'superseded-quick-reply' } });
  await emitRealtime(page, { type: 'response.created', response: { id: 'english-new-response' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'english-new-response', delta: 'I like ' });
  releaseFirst();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  expect(hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(false);

  await emitRealtime(page, { type: 'response.cancelled', response: { id: 'waiting-response' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'english-new-response', delta: 'apples.' });
  expect(hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(false);
  await emitRealtime(page, { type: 'response.done', response: { id: 'english-new-response' } });
  await expect(page.locator('.message-assistant').filter({ hasText: 'I like apples.' })).toBeVisible();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  await completeResponse(page, 'apple-open-teaching', ['I eat an apple.']);
  await expect(page.locator('.message-assistant').last()).toContainText('I eat an apple.');

  await page.getByRole('button', { name: '点选识物' }).click();
  await expect(page.getByRole('region', { name: '当前单词 banana' })).toBeVisible();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'banana')).toBe(true);
  await completeResponse(page, 'banana-open-teaching', ['I like this banana.']);
  expect(speakRequests).toBe(0);
  expect(identifyRequests).toHaveLength(2);
});

test('identification completed during child speech resumes when no follow-up response arrives', async ({ page }) => {
  let releaseIdentification: () => void = () => undefined;
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request) => {
    await new Promise<void>((resolve) => { releaseIdentification = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(identifyResponse(request, visionObject('apple'))) });
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  releaseIdentification();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  expect(hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(false);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple'), { timeout: 3500 }).toBe(true);
  await completeResponse(page, 'speech-gap-teaching', ['这是苹果，apple。']);
  await expect(page.locator('.message-assistant').last()).toContainText('这是苹果，apple。');
});

test('three consecutive manual identifications keep separate task IDs and increasing captures', async ({ page }) => {
  const words = ['apple', 'banana', 'book'];
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request, index) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(identifyResponse(request, visionObject(words[index - 1]))) });
  });
  await startRealtime(page);
  for (let index = 0; index < words.length; index += 1) {
    await page.locator('.identify-button').click();
    await expect.poll(() => identifyRequests.length).toBe(index + 1);
    await expect(page.getByRole('region', { name: `当前单词 ${words[index]}` })).toBeVisible();
    await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), words[index])).toBe(true);
    await completeResponse(page, `manual-taught-${index}`, [visionObject(words[index]).example]);
  }
  expect(identifyRequests.map((request) => request.captureSeq)).toEqual([1, 2, 3]);
  expect(new Set(identifyRequests.map((request) => request.taskId)).size).toBe(3);
  expect(new Set(identifyRequests.map((request) => request.sessionId)).size).toBe(1);
  const events = await realtimeEvents(page);
  expect(spokenTexts(events).filter((text) => words.some((word) => text.includes(`${word}。`)))).toHaveLength(3);
  expect(events.some((event) => (event.item as { type?: string } | undefined)?.type === 'function_call_output')).toBe(false);
  const lastUpdate = events.filter((event) => event.type === 'session.update').at(-1);
  expect((lastUpdate?.session as { instructions?: string } | undefined)?.instructions).toContain('你只负责语音识别和朗读');
  await expect(page.locator('.message-child')).toHaveCount(0);
});

test('when the first of three captures returns last, only the newest target updates teaching', async ({ page }) => {
  const releases: Array<() => void> = [];
  const words = ['apple', 'banana', 'book'];
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request, index) => {
    await new Promise<void>((resolve) => { releases[index - 1] = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(identifyResponse(request, visionObject(words[index - 1]))) }).catch(() => undefined);
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(2);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(3);
  releases[2]();
  await expect(page.getByRole('region', { name: '当前单词 book' })).toBeVisible();
  releases[0]();
  releases[1]();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'book')).toBe(true);
  await completeResponse(page, 'manual-newest-teaching', ['I read a book.']);
  const events = await realtimeEvents(page);
  expect(hasIdentificationTeaching(events, 'apple')).toBe(false);
  expect(hasIdentificationTeaching(events, 'banana')).toBe(false);
  await expect(page.getByRole('region', { name: '当前单词 book' })).toBeVisible();
});

test('ending a session during identification aborts it and ignores its late result', async ({ page }) => {
  let release = () => undefined;
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(identifyResponse(request, visionObject('apple'))) }).catch(() => undefined);
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);
  await page.getByRole('button', { name: '结束学习' }).click();
  release();
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toHaveCount(0);
  expect(hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(false);
  expect((await realtimeDiagnostics(page)).peers[0].connectionState).toBe('closed');
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('switching learning mode during identification cancels only the vision task', async ({ page }) => {
  let release = () => undefined;
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(identifyResponse(request, visionObject('apple'))) }).catch(() => undefined);
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);
  await page.getByRole('button', { name: '演示', exact: true }).click();
  release();
  await expect(page.getByRole('heading', { name: '小小世界，一起说' })).toBeVisible();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toHaveCount(0);
  expect(hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(false);
  expect((await realtimeDiagnostics(page)).peers[0].connectionState).toBe('closed');
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('vision timeout returns an explicit failure without ending realtime audio', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-03T08:00:00.000Z') });
  await installRealtimeHarness(page);
  await startRealtime(page);
  await page.evaluate(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, window.location.origin);
      if (url.pathname !== '/api/identify') return nativeFetch(input, init);
      return new Promise<Response>((_resolve, reject) => {
        (window as unknown as { visionSignal?: AbortSignal | null }).visionSignal = init?.signal;
        if (init?.signal?.aborted) reject(init.signal.reason);
        else init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    };
  });
  await page.locator('.identify-button').click();
  await expect(page.getByRole('button', { name: '重新识物' })).toBeVisible();
  await page.clock.runFor(50_000);
  await expect(page.locator('.toast')).toContainText('超时');
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  const events = await realtimeEvents(page);
  expect(spokenTexts(events)).not.toContain('Please point again.');
  expect(hasIdentificationTeaching(events, 'apple')).toBe(false);
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toHaveCount(0);
  expect((await realtimeDiagnostics(page)).peers[0].connectionState).toBe('connected');
});

test('an HTTP vision failure stays separate from speech and produces no word card', async ({ page }) => {
  const { identifyRequests } = await installRealtimeHarness(page, async (route) => {
    await route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: '识物服务暂时不可用，请检查网络后重试。' }) });
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);
  expect(identifyRequests[0]).toMatchObject({ captureSeq: 1 });
  await expect(page.locator('.toast')).toContainText('识物服务暂时不可用');
  await expect.poll(async () => spokenTexts(await realtimeEvents(page))).toContain('Please point again.');
  await completeResponse(page, 'manual-failure-fallback', ['Please point again.']);
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  expect((await realtimeDiagnostics(page)).peers[0].connectionState).toBe('connected');
});

test('a result from an ended session cannot affect the replacement session', async ({ page }) => {
  let releaseFirst = () => undefined;
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request, index) => {
    if (index === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(identifyResponse(request, visionObject(index === 1 ? 'apple' : 'banana'))),
    }).catch(() => undefined);
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);
  await page.getByRole('button', { name: '结束学习' }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(async () => (await realtimeDiagnostics(page)).peers.length).toBe(2);
  await emitRealtime(page, { type: 'session.created' }, 1);
  await emitRealtime(page, { type: 'session.updated' }, 1);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(2);
  await completeResponse(page, 'replacement-opening');
  releaseFirst();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toHaveCount(0);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(2);
  expect(identifyRequests[1].sessionId).not.toBe(identifyRequests[0].sessionId);
  expect(identifyRequests[1].captureSeq).toBe(1);
  await expect(page.getByRole('region', { name: '当前单词 banana' })).toBeVisible();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'banana')).toBe(true);
  await completeResponse(page, 'replacement-banana-teaching', ['I like this banana.']);
  const events = await realtimeEvents(page);
  expect(hasIdentificationTeaching(events, 'apple')).toBe(false);
  expect(hasIdentificationTeaching(events, 'banana')).toBe(true);
  expect((await realtimeDiagnostics(page)).peers.map((peer) => peer.connectionState)).toEqual(['closed', 'connected']);
});

test('automatic object change waits for current speech and never invents child speech', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-03T08:00:00.000Z') });
  let release = () => undefined;
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(identifyResponse(request, visionObject('apple'))) });
  });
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
    await completeResponse(page, `automatic-failed-talk-${failure}`);
  }
  for (let elapsed = 4_000; elapsed <= 116_000; elapsed += 4_000) {
    await childNoise();
    await page.clock.fastForward(4_000);
    responseCount += 1;
    await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBeGreaterThanOrEqual(responseCount);
    await completeResponse(page, `automatic-quiet-fallback-${elapsed}`);
  }
  await page.clock.fastForward(4_000);
  await expect.poll(() => identifyRequests.length).toBe(1);

  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('button', { name: '试听声音' }).click();
  responseCount += 1;
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(responseCount);
  const currentText = spokenTexts(await realtimeEvents(page)).at(-1) || '';
  expect(currentText).toBe('Hello！我是芽芽。我们一起，慢慢说英语。');
  await emitRealtime(page, { type: 'response.created', response: { id: 'normal-speech' } });
  await emitRealtime(page, { type: 'response.output_audio.started', response_id: 'normal-speech' });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'normal-speech', delta: currentText });
  release();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  expect(hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(false);
  expect((await realtimeEvents(page)).filter((event) => event.type === 'response.cancel')).toHaveLength(0);
  await emitRealtime(page, { type: 'response.done', response: { id: 'normal-speech' } });
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  const events = await realtimeEvents(page);
  expect(JSON.stringify(events)).not.toContain('孩子已经两分钟没有开口');
  expect(events.some((event) => (event.item as { type?: string } | undefined)?.type === 'function_call_output')).toBe(false);
  await expect(page.locator('.message-child')).toHaveCount(0);
  expect((await realtimeDiagnostics(page)).peers[0].connectionState).toBe('connected');
  await completeResponse(page, 'automatic-taught', ['I eat an apple.']);
  const lastUpdate = (await realtimeEvents(page)).filter((event) => event.type === 'session.update').at(-1);
  expect((lastUpdate?.session as { instructions?: string } | undefined)?.instructions).toContain('你只负责语音识别和朗读');
});

test('unclear recognition completes honestly without inventing an object or child speech', async ({ page }) => {
  const { identifyRequests } = await installRealtimeHarness(page, async (route, request) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(identifyResponse(request, { status: 'unclear', message: '我还看不清，请再指一指。' })),
    });
  });
  await startRealtime(page);
  await page.locator('.identify-button').click();
  await expect.poll(() => identifyRequests.length).toBe(1);
  await expect.poll(async () => spokenTexts(await realtimeEvents(page))).toContain('Please point again.');
  await completeResponse(page, 'manual-unclear-fallback', ['Please point again.']);
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toHaveCount(0);
  await expect(page.locator('.message-child')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
});

test('parent consent gates media access and revocation stops the active session', async ({ page }) => {
  const { getOfferCount } = await installRealtimeHarness(page);
  await page.addInitScript(() => localStorage.removeItem('yaya-parent-consent-v1'));
  await page.goto('/');
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  const consent = page.getByRole('checkbox', { name: /我是家长或监护人/ });
  await expect(consent).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(page.getByText('原始媒体会发送给阿里云百炼处理')).toBeVisible();
  await expect(page.getByText(/不承诺“数据绝不留存”/)).toBeVisible();
  expect((await realtimeDiagnostics(page)).mediaTracks).toHaveLength(0);
  expect(getOfferCount()).toBe(0);

  await consent.check();
  await page.getByRole('button', { name: '完成' }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await completeResponse(page, 'consented-opening');
  expect(getOfferCount()).toBe(1);

  await page.getByRole('button', { name: '家长设置' }).click();
  await consent.uncheck();
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks.flat().every((track) => track.readyState === 'ended')).toBe(true);
  expect(diagnostics.peers.every((peer) => peer.connectionState === 'closed')).toBe(true);
  await page.getByRole('button', { name: '完成' }).click();
  await expect(page.getByRole('button', { name: '点一个物品开始吧' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('yaya-parent-consent-v1'))).toBeNull();
  await expect(page.locator('.toast')).toContainText('已撤销实时学习授权');
});

test('camera permission denial stops startup and explains how to recover', async ({ page }) => {
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
  await page.addInitScript(() => {
    localStorage.setItem('yaya-parent-consent-v1', JSON.stringify({ version: 1, acceptedAt: '2026-01-01T00:00:00.000Z' }));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => { throw new DOMException('Denied for test', 'NotAllowedError'); } },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect(page.locator('.toast')).toContainText('请允许使用摄像头和麦克风');
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '结束学习' })).toHaveCount(0);
});

test('pending permission, repeated start, and repeated stop clean up only their own media and peer', async ({ page }) => {
  await installRealtimeHarness(page, undefined, 0, { holdMedia: true });
  await page.goto('/');
  const start = page.getByRole('button', { name: '开始和芽芽对话' });
  await start.click();
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
  await expect.poll(async () => (await realtimeDiagnostics(page)).pendingMedia).toBe(1);
  await page.getByRole('button', { name: '结束学习' }).click();
  await expect(start).toBeVisible();
  await start.click();
  await expect.poll(async () => (await realtimeDiagnostics(page)).pendingMedia).toBe(2);

  await releaseMedia(page);
  await expect.poll(async () => (await realtimeDiagnostics(page)).mediaTracks.length).toBe(1);
  expect((await realtimeDiagnostics(page)).mediaTracks[0].every((track) => track.readyState === 'ended')).toBe(true);
  expect((await realtimeDiagnostics(page)).peers).toHaveLength(0);
  await releaseMedia(page);
  await expect.poll(async () => (await realtimeDiagnostics(page)).peers.length).toBe(1);
  await emitRealtime(page, { type: 'session.created' });
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  let diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks[1].map((track) => track.kind).sort()).toEqual(['audio', 'video']);
  expect(diagnostics.mediaTracks[1].every((track) => track.readyState === 'live')).toBe(true);
  expect(diagnostics.peers[0].audioTrackState).toBe('live');

  await page.getByRole('button', { name: '结束学习' }).click();
  await page.getByRole('button', { name: '演示', exact: true }).click();
  diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.peers[0].connectionState).toBe('closed');
  expect(diagnostics.mediaTracks.flat().every((track) => track.readyState === 'ended')).toBe(true);
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('stopping an SDP request aborts it without tearing down the next session', async ({ page }) => {
  let offers = 0;
  let releaseFirst = () => undefined;
  const failedOffers: string[] = [];
  page.on('requestfailed', (request) => {
    if (request.url().includes('/api/realtime/offer')) failedOffers.push(request.failure()?.errorText || '');
  });
  await installRealtimeHarness(page);
  await page.unroute('**/api/realtime/offer');
  await page.route('**/api/realtime/offer', async (route) => {
    offers += 1;
    if (offers === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
    await route.fulfill({ status: 200, contentType: 'application/sdp', body: 'v=0\r\n' }).catch(() => undefined);
  });
  await page.goto('/');
  const start = page.getByRole('button', { name: '开始和芽芽对话' });
  await start.click();
  await expect.poll(() => offers).toBe(1);
  await page.getByRole('button', { name: '结束学习' }).click();
  await start.click();
  await expect.poll(() => offers).toBe(2);
  await expect.poll(async () => (await realtimeDiagnostics(page)).peers.length).toBe(2);
  releaseFirst();
  await expect.poll(() => failedOffers.length).toBe(1);
  expect(failedOffers[0]).toContain('ERR_ABORTED');
  await emitRealtime(page, { type: 'session.created' }, 1);
  await emitRealtime(page, { type: 'session.updated' }, 1);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);
  expect((await realtimeDiagnostics(page)).peers.map((peer) => peer.connectionState)).toEqual(['closed', 'connected']);
});

test('ICE gathering timeout releases resources and allows a clean restart', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-02T08:00:00.000Z') });
  const { getOfferCount } = await installRealtimeHarness(page, undefined, 0, { holdIceGathering: true });
  await page.goto('/');
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(async () => (await realtimeDiagnostics(page)).iceListeners).toBe(1);
  await page.clock.fastForward(15_000);
  await expect(page.locator('.toast')).toContainText('实时连接等待超时');
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  let diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.iceListeners).toBe(0);
  expect(diagnostics.peers[0].connectionState).toBe('closed');
  expect(diagnostics.mediaTracks[0].every((track) => track.readyState === 'ended')).toBe(true);
  expect(getOfferCount()).toBe(0);

  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(async () => (await realtimeDiagnostics(page)).iceListeners).toBe(1);
  await completeIceGathering(page);
  await expect.poll(() => getOfferCount()).toBe(1);
  await emitRealtime(page, { type: 'session.created' }, 1);
  await emitRealtime(page, { type: 'session.updated' }, 1);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.peers[1].audioTrackState).toBe('live');
  expect(diagnostics.mediaTracks[1].every((track) => track.readyState === 'live')).toBe(true);
});

test('session establishment timeout does not leak into a later start', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-02T08:00:00.000Z') });
  await installRealtimeHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(async () => (await realtimeDiagnostics(page)).peers.length).toBe(1);
  await page.clock.fastForward(20_000);
  await expect(page.locator('.toast')).toContainText('百炼会话建立超时');
  await page.getByRole('button', { name: '结束学习' }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(async () => (await realtimeDiagnostics(page)).peers.length).toBe(2);
  await emitRealtime(page, { type: 'session.created' }, 1);
  await emitRealtime(page, { type: 'session.updated' }, 1);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await page.clock.fastForward(20_000);
  await expect(page.locator('.toast')).toHaveCount(0);
  expect((await realtimeDiagnostics(page)).peers.map((peer) => peer.connectionState)).toEqual(['closed', 'connected']);
});

test('late SDP answers and old channel events cannot activate a replacement session early', async ({ page }) => {
  await installRealtimeHarness(page, undefined, 0, { holdRemoteDescription: true });
  await page.goto('/');
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(async () => (await realtimeDiagnostics(page)).pendingRemoteDescriptions).toBe(1);
  await page.getByRole('button', { name: '结束学习' }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(async () => (await realtimeDiagnostics(page)).pendingRemoteDescriptions).toBe(2);
  await emitRealtime(page, { type: 'session.created' }, 1);
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'session.update')).toHaveLength(1);
  await emitRealtime(page, { type: 'session.updated' }, 0);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toHaveCount(0);
  await releaseRemoteDescription(page);
  await releaseRemoteDescription(page);
  await emitRealtime(page, { type: 'session.updated' }, 1);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.peers.map((peer) => peer.connectionState)).toEqual(['closed', 'connected']);
  expect(diagnostics.peers[1].audioTrackState).toBe('live');
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('rapid repeated and out-of-order TTS requests keep only the newest audio', async ({ page }) => {
  const requests: string[] = [];
  const requestBodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
  await page.route('**/api/speak', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    const text = String(body.text || '');
    requests.push(text);
    requestBodies.push(body);
    await new Promise((resolve) => setTimeout(resolve, text.includes('苹果') ? 180 : 30));
    const name = text.includes('苹果') ? 'apple' : 'banana';
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ audioUrl: `https://example.com/${name}.mp3` }) }).catch(() => undefined);
  });
  await page.addInitScript(() => {
    (window as unknown as { playedAudio: string[] }).playedAudio = [];
    (window as unknown as { audioInstances: FakeAudio[] }).audioInstances = [];
    class FakeAudio {
      onplay: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      defaultPlaybackRate = 1;
      playbackRate = 1;
      preservesPitch = false;
      webkitPreservesPitch = false;
      preload = '';
      constructor(public src: string) {
        (window as unknown as { audioInstances: FakeAudio[] }).audioInstances.push(this);
      }
      async play() {
        (window as unknown as { playedAudio: string[] }).playedAudio.push(this.src);
        this.onplay?.();
      }
      pause() { this.onplay = null; }
    }
    Object.defineProperty(window, 'Audio', { configurable: true, value: FakeAudio });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '演示', exact: true }).click();
  await page.getByRole('button', { name: '学习苹果 apple' }).click();
  await expect.poll(() => requests.length).toBe(1);
  await page.getByRole('button', { name: '学习香蕉 banana' }).click();
  await page.getByRole('button', { name: '学习香蕉 banana' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { playedAudio: string[] }).playedAudio)).toEqual(['https://example.com/banana.mp3']);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toContain('香蕉');
  expect(requestBodies[1]).toEqual({ text: requests[1], voice: 'Momo' });
  const playback = await page.evaluate(() => {
    const audio = (window as unknown as { audioInstances: Array<{ defaultPlaybackRate: number; playbackRate: number; preservesPitch: boolean; webkitPreservesPitch: boolean }> }).audioInstances[0];
    return { defaultRate: audio.defaultPlaybackRate, rate: audio.playbackRate, preservesPitch: audio.preservesPitch, webkitPreservesPitch: audio.webkitPreservesPitch };
  });
  expect(playback).toEqual({ defaultRate: 0.82, rate: 0.82, preservesPitch: true, webkitPreservesPitch: true });
});

test('unconfigured APIs stay in honest demo mode and expose no secret', async ({ request }) => {
  const response = await request.get('/api/config');
  expect(response.ok()).toBe(true);
  const config = await response.json();
  expect(config.configured).toBe(false);
  expect(config).not.toHaveProperty('apiKey');
  expect(config).not.toHaveProperty('workspaceId');
  const identify = await request.post('/api/identify', { data: { image: 'invalid', point: null } });
  expect(identify.status()).toBe(503);
  expect((await identify.json()).error).toContain('体验演示');
});

test('admin requires a valid password and never exposes configuration values', async ({ page, request }) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '芽芽调试台' })).toBeVisible();
  expect((await request.get('/api/admin/overview')).status()).toBe(401);
  await page.getByLabel('管理员密码').fill('incorrect-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  await expect(page.getByRole('alert')).toContainText('密码不正确');
  await page.getByLabel('管理员密码').fill('playwright-admin-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  await expect(page.getByRole('heading', { name: '百炼配置状态' })).toBeVisible();
  const overview = await page.request.get('/api/admin/overview');
  expect(overview.ok()).toBe(true);
  const data = await overview.json();
  expect(data.hasApiKey).toBe(false);
  expect(data).not.toHaveProperty('apiKey');
  expect(data).not.toHaveProperty('workspaceId');
  expect(JSON.stringify(data)).not.toContain('playwright-admin-password');
  const cookies = await page.context().cookies();
  expect(cookies.find((cookie) => cookie.name === 'yaya_admin_session')?.httpOnly).toBe(true);
  expect(cookies.find((cookie) => cookie.name === 'yaya_admin_session')?.sameSite).toBe('Strict');
});

test('persona studio saves, regresses, activates, and restores local versions on iPhone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin');
  await page.getByLabel('管理员密码').fill('playwright-admin-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  await expect(page.getByRole('heading', { name: '中英双语启蒙角色方案' })).toBeVisible();
  await page.getByLabel('方案名称').fill('芽芽开放式双语回归方案');
  await page.getByLabel('第一次开场白').fill('Hello！我是芽芽。你可以说中文，也可以说 English。今天想聊什么？');
  await page.getByLabel('实时音色').selectOption('Serena');
  await expect(page.getByLabel('孩子月龄')).toHaveValue('1 岁 11 个月 · 极短表达 · 现在时 · 多听多指');
  await page.getByRole('button', { name: '添加标签' }).click();
  await page.getByLabel('标签 4 名称').fill('低延迟沟通');
  await page.getByLabel('标签 4 版本').fill('2');
  await page.getByRole('button', { name: '保存新草稿' }).click();
  await expect(page.locator('.admin-persona-notice')).toContainText('角色 v2');
  await page.getByRole('button', { name: '运行本地回归' }).click();
  await expect(page.locator('.admin-check-list li')).toHaveCount(8);
  await expect(page.locator('.admin-check-list li.ok')).toHaveCount(8);
  await page.getByRole('button', { name: '应用到本机儿童端' }).click();
  await expect(page.locator('.admin-persona-notice')).toContainText('没有发布网站');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}'));
  expect(saved.voice).toBe('Serena');
  expect(saved.ageBand).toBe('2-3');
  expect(saved.birthDate).toBe('');
  expect(saved.persona.version).toBe(2);
  expect(saved.persona.tags[3].label).toBe('低延迟沟通');
  await page.reload();
  await expect(page.getByLabel('方案名称')).toHaveValue('芽芽开放式双语回归方案');
  await page.getByRole('button', { name: /v2 · 芽芽开放式双语回归方案/ }).click();
  await expect(page.getByLabel('实时音色')).toHaveValue('Serena');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('admin bilingual trial streams Chinese, English, and mixed-language protocol responses', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.goto('/admin');
  await page.getByLabel('管理员密码').fill('playwright-admin-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  await page.getByRole('button', { name: '真实模型中英试打' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  const contract = JSON.stringify(await realtimeEvents(page));
  expect(contract).toContain('中英双语启蒙外教');
  expect(contract).toContain('semantic_vad');
  expect(contract).toContain('request_object_identification');
  await emitRealtime(page, { type: 'session.updated' });
  const replies = [
    '你好！我们可以聊你的玩具。Toy，玩具。你想聊什么？',
    'I like green apples too! What color do you like?',
    'Sure! What color is your ball? 你的球是什么颜色？',
  ];
  for (let index = 0; index < replies.length; index += 1) {
    await expect.poll(async () => (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length).toBe(index + 1);
    await completeResponse(page, `trial-${index}`, [replies[index]]);
  }
  await expect(page.locator('.admin-trial-results article')).toHaveCount(3);
  await expect(page.locator('.admin-trial-results article.ok')).toHaveCount(3);
  await expect(page.locator('.admin-result-list li').first()).toContainText('真实模型完成 3 轮中英试打');
  await expect(page.locator('.admin-result-list li').first()).toContainText('不等于儿童语音或苹果真机验收');
});

test('voice lab exposes current models, compatible voices, and guarded cloning controls on iPhone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin');
  await page.getByLabel('管理员密码').fill('playwright-admin-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  const lab = page.locator('.admin-voice-lab');
  await expect(lab.getByRole('heading', { name: '顶级音色设计与教学试听' })).toBeVisible();
  const model = lab.getByLabel('调试模型');
  await expect(model).toHaveValue('qwen-audio-3.1-tts-plus');
  await expect(lab.getByLabel('当前模型系统音色')).toHaveValue('longanlingxin_v3.1');
  await expect(lab.getByRole('button', { name: '文字音色设计' })).toHaveAttribute('aria-pressed', 'true');

  await model.selectOption('qwen3-tts-flash');
  await expect(lab.getByLabel('当前模型系统音色')).toHaveValue('Momo');
  await expect(lab.getByRole('button', { name: '文字音色设计' })).toBeDisabled();
  await expect(lab.getByRole('button', { name: '授权音频复刻' })).toBeDisabled();
  await expect(lab.getByText('现有点读链路 · 仅系统音色，不支持设计/复刻')).toBeVisible();

  await model.selectOption('qwen-audio-3.1-tts-plus');
  await lab.getByRole('button', { name: '授权音频复刻' }).click();
  const submit = lab.getByRole('button', { name: '分析要求并提交复刻' });
  await expect(submit).toBeDisabled();
  await lab.locator('input[type="file"]').setInputFiles({
    name: 'authorized-sample.wav', mimeType: 'audio/wav', buffer: Buffer.from('UklGRg==', 'base64'),
  });
  await expect(submit).toBeDisabled();
  await lab.getByRole('checkbox').check();
  await expect(submit).toBeEnabled();
  await lab.getByRole('button', { name: '文字音色设计' }).click();
  await expect(lab.locator('input[type="file"]')).toHaveCount(0);
  await expect(lab.getByRole('button', { name: '分析要求并生成设计音色' })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const preview = lab.getByRole('button', { name: '合成当前教学对话' });
  await preview.scrollIntoViewIfNeeded();
  await expect(preview).toBeInViewport();
  await lab.screenshot({ path: 'tests/screenshots/admin-voice-iphone.png' });
});

test('voice lab compares identical teaching text and keeps model-specific speed parameters', async ({ page }) => {
  const previews: Array<Record<string, unknown>> = [];
  await page.route('**/api/admin/voice/preview', async (route) => {
    previews.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ audioUrl: 'data:audio/wav;base64,UklGRg==' }) });
  });
  await page.goto('/admin');
  await page.getByLabel('管理员密码').fill('playwright-admin-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  const lab = page.locator('.admin-voice-lab');
  await expect(lab.getByRole('heading', { name: '顶级音色设计与教学试听' })).toBeVisible();
  await lab.getByLabel('幼儿教学试听内容').fill('这是苹果，apple。I eat an apple. 再听一遍，apple。');
  await lab.getByLabel('教学朗读指令').fill('温柔清晰，英文放慢，允许只听不答。');
  await lab.getByLabel('Qwen-Audio 原生语速').selectOption('0.68');
  await lab.getByLabel('B 系统音色').selectOption('longanlingxin_v3.1');
  await expect(lab.getByRole('button', { name: '开始同文本 A/B 对比' })).toBeDisabled();
  await expect(lab.getByText('A 与 B 当前是同一音色，请为 B 选择另一音色。')).toBeVisible();
  await lab.getByLabel('B 系统音色').selectOption('longanhuan_v3.1');
  await lab.getByRole('button', { name: '开始同文本 A/B 对比' }).click();
  await expect(lab.locator('.admin-ab-audio-grid audio')).toHaveCount(2);
  await expect(lab.locator('.admin-ab-table tbody tr')).toHaveCount(7);
  await lab.getByLabel('A 甜美度').selectOption('5');
  await lab.getByLabel('B 甜美度').selectOption('4');
  await expect(lab.getByLabel('A 甜美度')).toHaveValue('5');
  await expect(lab.getByLabel('B 甜美度')).toHaveValue('4');
  await expect(lab.locator('.admin-ab-table tbody tr').last()).toContainText('延迟');
  await expect(lab.locator('.admin-ab-table tbody tr').last()).toContainText('ms');
  expect(previews).toHaveLength(2);
  expect(previews.map((body) => body.voice)).toEqual(['longanlingxin_v3.1', 'longanhuan_v3.1']);
  for (const body of previews) {
    expect(body.model).toBe('qwen-audio-3.1-tts-plus');
    expect(body.text).toBe('这是苹果，apple。I eat an apple. 再听一遍，apple。');
    expect(body.instruction).toBe('温柔清晰，英文放慢，允许只听不答。');
    expect(body.rate).toBe(0.68);
    expect(body).not.toHaveProperty('pitch');
  }

  await lab.getByLabel('调试模型').selectOption('qwen3-tts-flash');
  await expect(lab.getByLabel('Qwen-Audio 原生语速')).toBeDisabled();
  await expect(lab.getByLabel('教学朗读指令')).toBeDisabled();
  await lab.getByRole('button', { name: '开始同文本 A/B 对比' }).click();
  await expect(lab.locator('.admin-ab-audio-grid audio')).toHaveCount(2);
  expect(previews).toHaveLength(4);
  expect(previews.slice(2).map((body) => body.voice)).toEqual(['Momo', 'Serena']);
  for (const body of previews.slice(2)) {
    expect(body.model).toBe('qwen3-tts-flash');
    expect(body.text).toBe(previews[0].text);
    expect(body).not.toHaveProperty('rate');
    expect(body).not.toHaveProperty('instruction');
    expect(body).not.toHaveProperty('pitch');
  }
});

test('local object memory survives reload and clearing requires confirmation', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('yaya-learning-v1', JSON.stringify({
      version: 1,
      cards: [{
        id: 'apple', english: 'apple', chinese: '苹果', phonetic: '/ˈæp.əl/',
        example: 'I eat an apple.', exampleChinese: '我吃一个苹果。',
        aliases: ['苹果', 'apple', 'apples'], category: '食物',
        facts: ['Apples can be red or green.'], prompts: ['What color is it?'],
        seenCount: 2, practiceCount: 1, successCount: 1,
        lastSeenAt: '2026-11-30T08:00:00.000Z', source: 'builtin',
      }],
      currentCardId: 'apple', recentCardIds: ['apple'], sessionCount: 2,
      lastLearningAt: '2026-11-30T08:00:00.000Z',
    }));
  });
  await page.goto('/');
  const library = page.getByRole('region', { name: '本机物品库' });
  await expect(library).toContainText('苹果 · apple');
  await expect(library).toContainText('听过 0 次');
  await page.reload();
  await expect(page.getByRole('region', { name: '本机物品库' })).toContainText('苹果 · apple');
  const restored = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-learning-v1') || '{}').cards[0]);
  expect(restored).toMatchObject({ seenCount: 2, exposureCount: 0 });

  await page.getByRole('button', { name: '家长设置' }).click();
  const clear = page.getByRole('button', { name: '清空学习记忆' });
  await expect(clear).toBeEnabled();
  page.once('dialog', (dialog) => dialog.dismiss());
  await clear.click();
  await expect(clear).toBeEnabled();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-learning-v1') || '{}').cards?.length)).toBe(1);
  page.once('dialog', (dialog) => dialog.accept());
  await clear.click();
  await expect(clear).toBeDisabled();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-learning-v1') || '{}').cards?.length)).toBe(0);
  await page.getByRole('button', { name: '完成' }).click();
  await expect(library).toContainText('识别成功后自动生成卡片，只保存在这台设备。');
});

test('admin debugging tools work on iPhone and report missing AI configuration honestly', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin');
  await page.getByLabel('管理员密码').fill('playwright-admin-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  await expect(page.getByRole('heading', { name: '百炼配置状态' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const results = page.locator('.admin-result-list li');
  await page.getByRole('button', { name: '开始 TTS 测试' }).click();
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText('TTS');
  await expect(results.first()).toContainText('HTTP 503');
  await expect(results.first()).toContainText('体验演示');

  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await page.locator('input[type="file"]').setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: pixel });
  await expect(page.getByRole('img', { name: '待识别测试图' })).toBeVisible();
  await page.getByRole('button', { name: '开始识物测试' }).click();
  await expect(results).toHaveCount(2);
  await expect(results.first()).toContainText('识物');
  await expect(results.first()).toContainText('HTTP 503');
  await expect(results.first()).toContainText('体验演示');

  await page.getByRole('button', { name: '开始实时连接测试' }).click();
  await expect(results).toHaveCount(3);
  await expect(results.first()).toContainText('实时连接');
  await expect(results.first()).toContainText('HTTP 503');
  await expect(results.first()).toContainText('体验演示');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('家长设置的开源内容与许可入口列出每本绘本的署名、来源和许可', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByRole('heading', { name: '开源内容与许可' })).toBeVisible();
  await expect(page.locator('.book-credits')).toHaveCount(0);

  await page.getByRole('button', { name: '查看绘本署名' }).click();
  const credits = page.locator('.book-credits');
  await expect(credits).toBeVisible();
  const total = await credits.locator('.book-credit').count();
  expect(total).toBeGreaterThan(0);
  await expect(credits).toContainText('Book Dash');
  await expect(credits).toContainText('CC BY 4.0');
  await expect(credits.locator('a[href^="https://bookdash.org/books/"]')).toHaveCount(total);
  await expect(credits.locator('a[href="https://creativecommons.org/licenses/by/4.0/"]')).toHaveCount(total);

  await page.getByRole('button', { name: '收起署名' }).click();
  await expect(page.locator('.book-credits')).toHaveCount(0);
});

test('the device voice fallback finishes speaking before the failure toast appears', async ({ page }) => {
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
  await page.route('**/api/speak', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '测试点读不可用' }) }));
  await page.addInitScript(() => {
    const target = window as unknown as { fallbackUtterances: SpeechSynthesisUtterance[] };
    target.fallbackUtterances = [];
    window.speechSynthesis.speak = (utterance) => { target.fallbackUtterances.push(utterance); };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('button', { name: '试听声音' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { fallbackUtterances: SpeechSynthesisUtterance[] }).fallbackUtterances.length)).toBe(1);
  await page.waitForTimeout(200);
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.evaluate(() => {
    const utterance = (window as unknown as { fallbackUtterances: SpeechSynthesisUtterance[] }).fallbackUtterances[0];
    utterance.onstart?.(new Event('start') as unknown as SpeechSynthesisEvent);
    utterance.onend?.(new Event('end') as unknown as SpeechSynthesisEvent);
  });
  await expect(page.locator('.toast')).toContainText('已改用设备自带语音');
});

test('the parent can switch the per-turn decision model and it reaches the talk request', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      configured: true,
      region: 'cn-beijing',
      plannerModel: 'qwen4-max',
      talkerModel: 'qwen3.8-omni-flash',
      realtimeModel: 'qwen3.8-omni-flash-realtime',
      visionModel: 'qwen3.8-omni-flash',
      ttsModel: 'qwen3-tts-flash',
    }),
  }));
  const talkModels: string[] = [];
  await page.route('**/api/talk', async (route) => {
    talkModels.push(route.request().headers()['x-talker-model'] || '');
    const request = route.request().postDataJSON() as { state: string };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ en: 'I like apples.', zh: '我喜欢苹果。', state: request.state }),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const dialog = page.locator('.settings-dialog');
  await expect(dialog).toContainText('每日规划模型：qwen4-max（每天一次，复杂规划）');
  await expect(dialog).toContainText('每轮决策模型：qwen3.8-omni-flash（支持音频输入）');
  await page.getByLabel('每轮决策模型').selectOption('qwen3.7-plus');
  await expect(dialog).toContainText('每轮决策模型：qwen3.7-plus（仅文本输入）');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').talkerModel)).toBe('qwen3.7-plus');
  await page.getByRole('button', { name: '完成' }).click();

  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect.poll(() => talkModels.length).toBe(1);
  expect(talkModels[0]).toBe('qwen3.7-plus');
});
