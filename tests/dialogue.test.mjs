import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import worker from '../functions/worker.mjs';
import { config as planFunctionConfig } from '../netlify/functions/plan.mjs';
import { config as talkFunctionConfig } from '../netlify/functions/talk.mjs';

const env = {
  DASHSCOPE_API_KEY: 'sk-dialogue-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-dialogue-test',
};
const getEnv = (name) => env[name];
const plan = {
  scenario: '早餐时间',
  sentences: [
    { en: 'Hello there.', zh: '你好。', isNew: true },
    { en: 'I like apples.', zh: '我喜欢苹果。', isNew: false },
  ],
  coreWords: [{ en: 'apple', zh: '苹果' }],
};
const planInput = { ageMonths: 23, date: '2026-12-14', recentSentences: ['I like milk.'] };
const talkInput = { plan, history: [], childUtterance: '苹果', state: 'model' };

function modelResponse(content, status = 200) {
  return Response.json({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] }, { status });
}

function post(route, body, headers) {
  return new Request(`https://example.com/functions/v1/app/${route}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

test('plan returns a normalized daily card from PLANNER_MODEL', async () => {
  const handler = createHandler(getEnv, async (url, options) => {
    assert.equal(url, 'https://llm-dialogue-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions');
    const payload = JSON.parse(options.body);
    assert.equal(payload.model, 'qwen4-max');
    assert.deepEqual(payload.modalities, ['text']);
    assert.deepEqual(payload.response_format, { type: 'json_object' });
    assert.equal(JSON.parse(payload.messages[1].content).ageMonths, 23);
    return modelResponse(plan);
  });
  const response = await handler(post('plan', planInput));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), plan);
});

test('plan clips card counts and drops sentences over five words', async () => {
  const handler = createHandler(getEnv, async () => modelResponse({
    scenario: '复习日',
    sentences: [
      ...Array.from({ length: 22 }, () => ({ en: 'This is good.', zh: '这很好。', isNew: true })),
      { en: 'This sentence has six words here.', zh: '这句话太长。', isNew: true },
    ],
    coreWords: Array.from({ length: 15 }, () => ({ en: 'apple', zh: '苹果' })),
  }));
  const response = await handler(post('plan', planInput));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.sentences.length, 20);
  assert.equal(data.sentences.filter((sentence) => sentence.isNew).length, 5);
  assert.equal(data.coreWords.length, 12);
  assert.equal(data.sentences.every((sentence) => (sentence.en.match(/[A-Za-z]+/g) || []).length <= 5), true);
});

test('plan rejects malformed model JSON', async () => {
  const handler = createHandler(getEnv, async () => modelResponse('not json'));
  const response = await handler(post('plan', planInput));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /格式异常/);
});

test('plan preserves upstream errors and redacts secrets', async () => {
  const handler = createHandler(getEnv, async () => Response.json({ message: `failed for ${env.DASHSCOPE_API_KEY}` }, { status: 429 }));
  const response = await handler(post('plan', planInput));
  const data = await response.json();
  assert.equal(response.status, 429);
  assert.match(data.error, /已隐藏配置/);
  assert.equal(JSON.stringify(data).includes(env.DASHSCOPE_API_KEY), false);
});

test('plan reports an upstream timeout', async () => {
  const handler = createHandler(getEnv, async () => { throw new DOMException('timeout', 'TimeoutError'); });
  const response = await handler(post('plan', planInput));
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /超时/);
});

test('talk only returns canonical English and Chinese from the current plan', async () => {
  const handler = createHandler(getEnv, async (url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(String(url).includes('llm-dialogue-test.cn-beijing.maas.aliyuncs.com'), true);
    assert.equal(payload.model, 'qwen4-max');
    assert.deepEqual(payload.modalities, ['text']);
    assert.deepEqual(payload.response_format, { type: 'json_object' });
    assert.equal(JSON.parse(payload.messages[1].content).childUtterance, '苹果');
    return modelResponse({ en: 'i like  apples.', zh: '模型自己改的译文。', state: 'next' });
  });
  const response = await handler(post('talk', talkInput));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { en: 'I like apples.', zh: '我喜欢苹果。', state: 'model' }, '模型不能自行把 model 回合改成 next');
});

test('talk rejects off-plan model output and falls back to a plan sentence', async () => {
  const handler = createHandler(getEnv, async () => modelResponse({ en: 'I see apples.', zh: '我看见苹果。', state: 'recast' }));
  const response = await handler(post('talk', talkInput));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { en: 'Hello there.', zh: '你好。', state: 'next' });
});

test('talk falls back to the plan for malformed model JSON', async () => {
  const handler = createHandler(getEnv, async () => modelResponse('not json'));
  const response = await handler(post('talk', talkInput));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { en: 'Hello there.', zh: '你好。', state: 'next' });
});

test('conversation talk returns a freeform short reply instead of forcing a plan sentence', async () => {
  const handler = createHandler(getEnv, async (url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(String(url).includes('llm-dialogue-test.cn-beijing.maas.aliyuncs.com'), true);
    assert.equal(payload.model, 'qwen4-max');
    assert.match(payload.messages[0].content, /不要机械背诵今日句卡/);
    assert.ok(payload.messages[0].content.includes('Hello there.'));
    const input = JSON.parse(payload.messages[1].content);
    assert.equal(input.childUtterance, 'apple');
    return modelResponse({ en: 'That is an apple!', zh: '那是苹果！' });
  });
  const response = await handler(post('talk', { ...talkInput, conversation: true, childUtterance: 'apple' }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { en: 'That is an apple!', zh: '那是苹果！', state: 'model' });
});

test('conversation talk falls back to an open invitation when the model output is invalid', async () => {
  const handler = createHandler(getEnv, async () => modelResponse('not json at all'));
  const response = await handler(post('talk', { ...talkInput, conversation: true, childUtterance: 'mystery' }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { en: 'Tell me more!', zh: '再多说一点吧！', state: 'model' });
});

test('conversation talk rejects overlong or overly complex replies before truncation', async () => {
  const cases = [
    { en: 'a'.repeat(200), zh: '苹果' },
    { en: 'Apple.', zh: '苹'.repeat(150) },
    { en: 'One. Two. Three.', zh: '好。' },
    { en: 'This sentence definitely has way more than nine words here.', zh: '太长。' },
  ];
  for (const reply of cases) {
    const handler = createHandler(getEnv, async () => modelResponse(reply));
    const response = await handler(post('talk', { ...talkInput, conversation: true, childUtterance: 'apple' }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { en: 'Tell me more!', zh: '再多说一点吧！', state: 'model' });
  }
});

test('talk falls back to the next plan sentence after an upstream error', async () => {
  const handler = createHandler(getEnv, async () => Response.json({ message: 'upstream failed' }, { status: 500 }));
  const response = await handler(post('talk', {
    ...talkInput,
    history: [{ role: 'assistant', text: 'Hello there.' }],
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { en: 'I like apples.', zh: '我喜欢苹果。', state: 'next' });
});

test('talk still returns a plan sentence after an upstream timeout', async () => {
  const handler = createHandler(getEnv, async () => { throw new DOMException('timeout', 'TimeoutError'); });
  const response = await handler(post('talk', talkInput));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { en: 'Hello there.', zh: '你好。', state: 'next' });
});

test('plan and talk keep same-origin and missing-configuration behavior', async () => {
  const configured = createHandler(getEnv, async () => modelResponse(plan));
  for (const [route, body] of [['plan', planInput], ['talk', talkInput]]) {
    const rejected = await configured(post(route, body, { Origin: 'https://attacker.invalid' }));
    assert.equal(rejected.status, 403);
    const unconfigured = await createHandler(() => undefined)(post(route, body));
    assert.equal(unconfigured.status, 503);
    assert.match((await unconfigured.json()).error, /体验演示/);
  }
});

test('plan and talk declare platform rate limits and fail closed', async () => {
  for (const [config, path, windowLimit] of [
    [planFunctionConfig, '/functions/v1/app/plan', 6],
    [talkFunctionConfig, '/functions/v1/app/talk', 60],
  ]) {
    assert.equal(config.path, path);
    assert.deepEqual(config.rateLimit, { windowLimit, windowSize: 60, aggregateBy: ['ip', 'domain'] });
  }
  for (const [route, binding] of [['plan', 'YAYA_PLAN_LIMITER'], ['talk', 'YAYA_TALK_LIMITER']]) {
    const request = post(route, route === 'plan' ? planInput : talkInput);
    const limited = await worker.fetch(request, { [binding]: { limit: async () => ({ success: false }) } });
    assert.equal(limited.status, 429);
    const missing = await worker.fetch(post(route, route === 'plan' ? planInput : talkInput), {});
    assert.equal(missing.status, 503);
  }
});
