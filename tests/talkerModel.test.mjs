import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { DEFAULT_TALKER_MODEL, TALKER_MODEL_OPTIONS, describeModel, isTalkerModel } from '../src/lib/modelInfo.ts';

const env = {
  DASHSCOPE_API_KEY: 'sk-talker-model-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-talker-model-test',
};
const getEnv = (name) => env[name];
const upstreamUrl = 'https://llm-talker-model-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions';
const plan = {
  scenario: '早餐时间',
  sentences: [{ en: 'Hello there.', zh: '你好。', isNew: true }],
  coreWords: [],
};
const planInput = { ageMonths: 23, date: '2026-12-14', recentSentences: [] };
const talkInput = { plan, history: [], childUtterance: '', state: 'model' };

function modelResponse(content) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
}

function post(route, body, headers = {}) {
  return new Request(`https://example.com/functions/v1/app/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function talkHandler(calls) {
  return createHandler(getEnv, async (url, options) => {
    calls.push({ url: String(url), payload: JSON.parse(options.body) });
    return modelResponse({ en: 'Hello there.', zh: '你好。', state: 'model' });
  });
}

let importSequence = 0;

async function loadModels(values) {
  const names = ['PLANNER_MODEL', 'TALKER_MODEL', 'REALTIME_MODEL'];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) {
    if (values[name] === undefined) delete process.env[name];
    else process.env[name] = values[name];
  }
  try {
    importSequence += 1;
    return await import(new URL(`../shared/models.mjs?talker=${importSequence}`, import.meta.url));
  } finally {
    for (const name of names) {
      if (previous.get(name) === undefined) delete process.env[name];
      else process.env[name] = previous.get(name);
    }
  }
}

test('config reports the current model names without exposing secrets', async () => {
  const handler = createHandler(getEnv, async () => Response.json({}));
  const response = await handler(new Request('https://example.com/functions/v1/app/config'));
  const data = await response.json();
  const text = JSON.stringify(data);
  assert.equal(response.status, 200);
  assert.equal(data.plannerModel, 'qwen4-max');
  assert.equal(data.talkerModel, 'qwen3.8-omni-flash');
  assert.equal(data.realtimeModel, 'qwen3.8-omni-flash-realtime');
  assert.equal('apiKey' in data, false);
  assert.equal(text.includes(env.DASHSCOPE_API_KEY), false);
  assert.equal(text.includes(env.DASHSCOPE_WORKSPACE_ID), false);
});

test('talk keeps the default model when no override header is sent', async () => {
  const calls = [];
  const response = await talkHandler(calls)(post('talk', talkInput));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.model, 'qwen3.8-omni-flash');
  assert.equal(calls[0].url, upstreamUrl);
});

test('talk uses a whitelisted model name without putting it in the upstream URL', async () => {
  for (const model of ['qwen3.8-omni-flash', 'qwen3.8-flash', 'qwen3.7-plus']) {
    const calls = [];
    const response = await talkHandler(calls)(post('talk', talkInput, { 'X-Talker-Model': model }));
    assert.equal(response.status, 200);
    assert.equal(calls[0].payload.model, model);
    assert.equal(calls[0].url, upstreamUrl);
  }
});

test('talk ignores model names outside the whitelist', async () => {
  for (const model of ['qwen4-max', 'qwen3.8-omni-flash-realtime', '../../evil', '', '   ']) {
    const calls = [];
    const response = await talkHandler(calls)(post('talk', talkInput, { 'X-Talker-Model': model }));
    assert.equal(response.status, 200);
    assert.equal(calls[0].payload.model, 'qwen3.8-omni-flash');
    assert.equal(calls[0].url, upstreamUrl);
  }
});

test('plan ignores the model override header and stays on the planner model', async () => {
  const calls = [];
  const handler = createHandler(getEnv, async (url, options) => {
    calls.push({ url: String(url), payload: JSON.parse(options.body) });
    return modelResponse(plan);
  });
  const response = await handler(post('plan', planInput, { 'X-Talker-Model': 'qwen3.8-flash' }));
  assert.equal(response.status, 200);
  assert.equal(calls[0].payload.model, 'qwen4-max');
  assert.equal(calls[0].url, upstreamUrl);
});

test('the talker whitelist falls back to the default for unknown names', async () => {
  const models = await loadModels({});
  assert.deepEqual(models.TALKER_MODEL_OPTIONS, ['qwen3.8-omni-flash', 'qwen3.8-flash', 'qwen3.7-plus']);
  assert.equal(models.PLANNER_MODEL, 'qwen4-max');
  assert.equal(models.TALKER_MODEL, 'qwen3.8-omni-flash');
  assert.equal(models.REALTIME_MODEL, 'qwen3.8-omni-flash-realtime');
  assert.equal(models.resolveTalkerModel('qwen3.8-flash'), 'qwen3.8-flash');
  assert.equal(models.resolveTalkerModel(' qwen3.7-plus '), 'qwen3.7-plus');
  assert.equal(models.resolveTalkerModel('qwen4-max'), 'qwen3.8-omni-flash');
  assert.equal(models.resolveTalkerModel(undefined), 'qwen3.8-omni-flash');
});

test('environment overrides change the defaults that unknown names fall back to', async () => {
  const models = await loadModels({ TALKER_MODEL: ' talker-test ', REALTIME_MODEL: ' realtime-test ' });
  assert.equal(models.TALKER_MODEL, 'talker-test');
  assert.equal(models.REALTIME_MODEL, 'realtime-test');
  assert.equal(models.resolveTalkerModel('qwen3.8-flash'), 'qwen3.8-flash');
  assert.equal(models.resolveTalkerModel('unknown-model'), 'talker-test');
});

test('model notes explain known models and leave unknown names as-is', () => {
  assert.deepEqual(TALKER_MODEL_OPTIONS, ['qwen3.8-omni-flash', 'qwen3.8-flash', 'qwen3.7-plus']);
  assert.equal(DEFAULT_TALKER_MODEL, 'qwen3.8-omni-flash');
  assert.equal(isTalkerModel('qwen3.7-plus'), true);
  assert.equal(isTalkerModel('qwen4-max'), false);
  assert.equal(describeModel('talker', 'qwen3.8-omni-flash'), '每轮决策模型：qwen3.8-omni-flash（支持音频输入）');
  assert.equal(describeModel('talker', 'qwen-unknown-1'), '每轮决策模型：qwen-unknown-1');
  assert.equal(describeModel('planner', undefined), '每日规划模型：未配置');
});

test('one environment variable switches the per-turn model and switches back', async () => {
  const switched = await loadModels({ TALKER_MODEL: 'qwen3.8-flash' });
  assert.equal(switched.TALKER_MODEL, 'qwen3.8-flash');
  assert.equal(switched.resolveTalkerModel(undefined), 'qwen3.8-flash');
  assert.equal(switched.resolveTalkerModel('qwen3.8-omni-flash'), 'qwen3.8-omni-flash');

  const restored = await loadModels({});
  assert.equal(restored.TALKER_MODEL, 'qwen3.8-omni-flash');
  assert.equal(restored.resolveTalkerModel(undefined), 'qwen3.8-omni-flash');
});
