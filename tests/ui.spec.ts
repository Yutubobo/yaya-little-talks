import { test, expect } from '@playwright/test';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeEvents, startRealtime } from './realtimeHarness';

function hasIdentificationTeaching(events: Array<Record<string, unknown>>, english: string) {
  return events.some((event) => {
    if (event.type !== 'conversation.item.create') return false;
    const item = event.item as { type?: string; content?: Array<{ text?: string }> } | undefined;
    const text = item?.content?.map((part) => part.text || '').join('') || '';
    return item?.type === 'message' && text.includes('[系统识物完成事件：') && text.includes(`"english":"${english}"`);
  });
}

test('all demo objects teach the matching word and a simple example', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      (window as unknown as { lastUtterance: string }).lastUtterance = utterance.text;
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
  }
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('voice and speed settings persist after reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByRole('button', { name: /茉兔.*甜美俏皮/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /苏瑶.*温柔小姐姐/ }).click();
  await page.getByRole('button', { name: /很慢.*一词一顿/ }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').voice)).toBe('Serena');
  await page.getByRole('button', { name: '完成' }).click();
  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByRole('button', { name: /苏瑶.*温柔小姐姐/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /很慢.*一词一顿/ })).toHaveAttribute('aria-pressed', 'true');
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

test('realtime tool events create cards, query the library, and change objects after two minutes', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-30T08:00:00.000Z') });
  const { identifyRequests, getOfferCount } = await installRealtimeHarness(page, undefined, 100);
  await startRealtime(page);
  expect(getOfferCount()).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { realtimeTransceivers: string[] }).realtimeTransceivers)).toEqual(['audio']);
  const sessionContract = JSON.stringify(await realtimeEvents(page));
  expect(sessionContract).not.toContain('representation_compact');
  expect(sessionContract).toContain('幼儿英语启蒙专家');
  expect(sessionContract).toContain('本机学习记忆');
  expect(sessionContract).toContain('request_object_identification');
  expect(sessionContract).toContain('普通对话和跟读练习不要调用');

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '这是什么？' });
  await expect(page.locator('.message-child')).toContainText('这是什么？');
  expect(identifyRequests).toHaveLength(0);
  await completeResponse(page, 'identify-apple-call');
  await emitRealtime(page, {
    type: 'response.function_call_arguments.done', call_id: 'identify-apple', name: 'request_object_identification',
    arguments: JSON.stringify({ reason: '这是什么？' }),
  });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { call_id?: string; output?: string } | undefined;
    return item?.call_id === 'identify-apple' && JSON.parse(item.output || '{}').status === 'pending';
  })).toBe(true);
  await completeResponse(page, 'waiting-for-apple', ['我来看看。']);
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toContainText('I eat an apple.');
  await expect(page.getByRole('region', { name: '本机物品库' })).toContainText('苹果 · apple');
  expect(identifyRequests).toHaveLength(1);
  expect(identifyRequests[0].excludeEnglish).toEqual([]);
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  await completeResponse(page, 'apple-taught', ['这是苹果，apple。']);

  await completeResponse(page, 'lookup-apple-call');
  await emitRealtime(page, {
    type: 'response.function_call_arguments.done', call_id: 'lookup-apple', name: 'lookup_object', arguments: JSON.stringify({ query: '苹果' }),
  });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { type?: string; call_id?: string; output?: string } | undefined;
    return item?.type === 'function_call_output' && item.call_id === 'lookup-apple' && JSON.parse(item.output || '{}').found === true;
  })).toBe(true);
  await completeResponse(page, 'lookup-answer', ['Apples can be red.']);

  await page.clock.fastForward(120_000);
  await expect(page.getByRole('region', { name: '当前单词 banana' })).toContainText('I like this banana.');
  await expect(page.getByRole('region', { name: '本机物品库' })).toContainText('香蕉 · banana');
  expect(identifyRequests).toHaveLength(2);
  expect(identifyRequests[1].excludeEnglish).toContain('apple');
  const automaticEvent = (await realtimeEvents(page)).some((event) => JSON.stringify(event).includes('孩子已经两分钟没有开口') && JSON.stringify(event).includes('banana'));
  expect(automaticEvent).toBe(true);
  await page.clock.fastForward(2_000);
  expect(identifyRequests).toHaveLength(2);
  await page.getByRole('button', { name: '结束学习' }).click();
});

test('slow identification stays asynchronous, deduplicates tool output, and ignores stale cancellation', async ({ page }) => {
  let releaseFirst: () => void = () => undefined;
  let speakRequests = 0;
  const { identifyRequests } = await installRealtimeHarness(page, async (route, _request, index) => {
    if (index === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(index === 1
        ? { status: 'ok', chinese: '苹果', english: 'apple', example: 'I eat an apple.', exampleChinese: '我吃一个苹果。' }
        : { status: 'ok', chinese: '香蕉', english: 'banana', example: 'I like this banana.', exampleChinese: '我喜欢这根香蕉。' }),
    });
  });
  await page.route('**/api/speak', async (route) => {
    speakRequests += 1;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ audioUrl: 'https://example.com/unused.mp3' }) });
  });
  await startRealtime(page);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '这是什么？' });
  await completeResponse(page, 'chinese-tool-call');
  const toolCall = {
    type: 'response.function_call_arguments.done', call_id: 'same-identify-call', name: 'request_object_identification',
    arguments: JSON.stringify({ reason: '这是什么？' }),
  };
  await emitRealtime(page, toolCall);
  await emitRealtime(page, toolCall);
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => {
    const item = event.item as { call_id?: string; output?: string } | undefined;
    return item?.call_id === 'same-identify-call' && JSON.parse(item.output || '{}').status === 'pending';
  })).toHaveLength(1);
  await emitRealtime(page, { type: 'response.created', response: { id: 'waiting-response' } });
  await expect.poll(() => identifyRequests.length).toBe(1);
  releaseFirst();
  await expect(page.getByRole('region', { name: '当前单词 apple' })).toBeVisible();
  expect(hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(false);

  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'I like red. What about you?' });
  await emitRealtime(page, { type: 'response.created', response: { id: 'english-new-response' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'english-new-response', delta: 'Red is nice! ' });
  await emitRealtime(page, { type: 'response.cancelled', response: { id: 'waiting-response' } });
  await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: 'english-new-response', delta: 'I like blue too.' });
  expect(hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(false);
  await emitRealtime(page, { type: 'response.done', response: { id: 'english-new-response' } });
  await expect(page.locator('.message-assistant').filter({ hasText: 'Red is nice! I like blue too.' })).toBeVisible();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'apple')).toBe(true);
  await completeResponse(page, 'apple-open-teaching', ['这是苹果，apple。What color is your apple?']);
  await expect(page.locator('.message-assistant').last()).toContainText('What color is your apple?');

  await page.getByRole('button', { name: '点选识物' }).click();
  await completeResponse(page, 'manual-start', ['我来看看。']);
  await expect(page.getByRole('region', { name: '当前单词 banana' })).toBeVisible();
  await expect.poll(async () => hasIdentificationTeaching(await realtimeEvents(page), 'banana')).toBe(true);
  await completeResponse(page, 'banana-open-teaching', ['这是香蕉，banana。Do you like bananas?']);
  expect(speakRequests).toBe(0);
  expect(identifyRequests).toHaveLength(2);
});

test('camera permission denial stops startup and explains how to recover', async ({ page }) => {
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
  await page.addInitScript(() => {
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

test('rapid repeated and out-of-order TTS requests keep only the newest audio', async ({ page }) => {
  const requests: string[] = [];
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
  await page.route('**/api/speak', async (route) => {
    const text = String(route.request().postDataJSON().text || '');
    requests.push(text);
    await new Promise((resolve) => setTimeout(resolve, text.includes('苹果') ? 180 : 30));
    const name = text.includes('苹果') ? 'apple' : 'banana';
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ audioUrl: `https://example.com/${name}.mp3` }) }).catch(() => undefined);
  });
  await page.addInitScript(() => {
    (window as unknown as { playedAudio: string[] }).playedAudio = [];
    class FakeAudio {
      onplay: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      playbackRate = 1;
      preload = '';
      constructor(public src: string) {}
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
  await page.getByRole('button', { name: '添加标签' }).click();
  await page.getByLabel('标签 4 名称').fill('低延迟沟通');
  await page.getByLabel('标签 4 版本').fill('2');
  await page.getByRole('button', { name: '保存新草稿' }).click();
  await expect(page.locator('.admin-persona-notice')).toContainText('角色 v2');
  await page.getByRole('button', { name: '运行本地回归' }).click();
  await expect(page.locator('.admin-check-list li')).toHaveCount(6);
  await expect(page.locator('.admin-check-list li.ok')).toHaveCount(6);
  await page.getByRole('button', { name: '应用到本机儿童端' }).click();
  await expect(page.locator('.admin-persona-notice')).toContainText('没有发布网站');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}'));
  expect(saved.voice).toBe('Serena');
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
  await expect(library).toContainText('见过 2 次');
  await page.reload();
  await expect(page.getByRole('region', { name: '本机物品库' })).toContainText('苹果 · apple');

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
