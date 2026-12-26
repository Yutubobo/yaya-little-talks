import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { createVoiceHandler } from '../functions/voice.mjs';

const env = {
  DASHSCOPE_API_KEY: 'sk-voice-usage-test',
  DASHSCOPE_WORKSPACE_ID: 'llm-voice-usage-test',
  ADMIN_PASSWORD: 'test-only-voice-usage-admin-password',
};
const getEnv = (name) => env[name];
const audioUrl = 'https://audio.example.aliyuncs.com/test.wav';
const origin = 'https://example.com';
const previewBody = { model: 'qwen3-tts-flash', voice: 'Serena', text: 'apple' };
const designBody = {
  mode: 'design',
  model: 'qwen-audio-3.1-tts-plus',
  prompt: '甜美温柔的成年女声，英文放慢。',
  previewText: '这是苹果，apple。I eat an apple. 轮到你了。',
};

function voiceRequest(body) {
  return new Request(`${origin}/functions/v1/app/admin/voice/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function synthesisResponse(usage) {
  return Response.json({
    output: { audio: { url: audioUrl } },
    ...(usage === undefined ? {} : { usage }),
  });
}

function analysisResponse(usage) {
  return Response.json({
    choices: [{ message: { content: JSON.stringify({
      voicePrompt: '温柔清晰、甜美自然的成年女声。',
      instruction: '中文亲切，英文放慢，留时间跟读。',
    }) } }],
    ...(usage === undefined ? {} : { usage }),
  });
}

async function loginCookie(handler) {
  const response = await handler(new Request(`${origin}/functions/v1/app/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
  }));
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

test('voice preview surfaces real provider usage through the optional callback without changing the audio response or breaking on callback failure', async () => {
  const usage = {
    prompt_tokens: 12,
    completion_tokens: 4,
    total_tokens: 16,
    prompt_tokens_details: { cached_tokens: 2 },
    completion_tokens_details: { reasoning_tokens: 1 },
  };
  const seen = [];
  const handler = createVoiceHandler(getEnv, async () => synthesisResponse(usage), {
    onProviderUsage: (route, normalized) => seen.push({ route, normalized }),
  });
  const response = await handler(voiceRequest(previewBody), 'voice/preview');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['audioUrl', 'model', 'voice']);
  assert.equal(body.audioUrl, audioUrl);
  assert.equal(JSON.stringify(body).includes('providerUsage'), false);
  assert.equal(JSON.stringify(body).includes('provider_usage'), false);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].route, 'voice_preview');
  assert.deepEqual(seen[0].normalized, {
    source: 'provider_usage',
    promptTokens: 12,
    completionTokens: 4,
    totalTokens: 16,
    cachedPromptTokens: 2,
    reasoningTokens: 1,
  });
  assert.equal(JSON.stringify(seen[0].normalized).includes('apple'), false);
  assert.equal(JSON.stringify(seen[0].normalized).includes(audioUrl), false);

  let nonTokenCalls = 0;
  const nonToken = createVoiceHandler(getEnv, async () => synthesisResponse({ characters: 5 }), {
    onProviderUsage: () => { nonTokenCalls += 1; },
  });
  const nonTokenResponse = await nonToken(voiceRequest(previewBody), 'voice/preview');
  assert.equal(nonTokenResponse.status, 200);
  assert.equal(nonTokenCalls, 0);

  const throwing = createVoiceHandler(getEnv, async () => synthesisResponse(usage), {
    onProviderUsage: () => { throw new Error('metrics down'); },
  });
  const healthy = await throwing(voiceRequest(previewBody), 'voice/preview');
  assert.equal(healthy.status, 200);
  assert.equal((await healthy.json()).audioUrl, audioUrl);
});

test('voice design records real usage for analysis, create_voice and status only when each upstream response has token usage', async () => {
  const responses = [
    analysisResponse({ prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 }),
    Response.json({
      output: {
        voice_id: 'yaya-test-voice',
        target_model: designBody.model,
        status: 'DEPLOYING',
        preview_audio: { data: 'UklGRg==', response_format: 'wav' },
      },
      usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 },
    }),
    Response.json({
      output: { voice_id: 'yaya-test-voice', target_model: designBody.model, status: 'OK' },
      usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 },
    }),
  ];
  const seen = [];
  const handler = createVoiceHandler(getEnv, async () => {
    const next = responses.shift();
    assert.ok(next, 'unexpected upstream call');
    return next;
  }, {
    onProviderUsage: (route, usage) => seen.push({ route, totalTokens: usage.totalTokens }),
  });
  const response = await handler(voiceRequest(designBody), 'voice/create');
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.status, 'OK');
  assert.equal(JSON.stringify(body).includes('providerUsage'), false);
  assert.equal(JSON.stringify(body).includes('provider_usage'), false);
  assert.deepEqual(seen, [
    { route: 'voice_analysis', totalTokens: 28 },
    { route: 'voice_create', totalTokens: 14 },
    { route: 'voice_status', totalTokens: 9 },
  ]);
  assert.equal(responses.length, 0);

  const noUsageRoutes = [];
  const noUsageResponses = [
    analysisResponse(undefined),
    Response.json({
      output: { voice_id: 'yaya-test-voice', target_model: designBody.model, status: 'DEPLOYING' },
    }),
    Response.json({
      output: { voice_id: 'yaya-test-voice', target_model: designBody.model, status: 'OK' },
      usage: { estimatedPromptTokens: 30, providerCalls: 1 },
    }),
  ];
  const noUsage = createVoiceHandler(getEnv, async () => noUsageResponses.shift(), {
    onProviderUsage: (route) => noUsageRoutes.push(route),
  });
  const noUsageResponse = await noUsage(voiceRequest(designBody), 'voice/create');
  assert.equal(noUsageResponse.status, 201);
  assert.deepEqual(noUsageRoutes, []);
});

test('serverless admin voice preview feeds the shared providerUsage ledger and protected overview without leaking content or secrets', async () => {
  let upstreamCalls = 0;
  const handler = createHandler(getEnv, async (url) => {
    upstreamCalls += 1;
    assert.match(String(url), /\/api\/v1\/services\/audio\/tts\/SpeechSynthesizer$/);
    return synthesisResponse({ prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 });
  });
  const cookie = await loginCookie(handler);
  const preview = await handler(new Request(`${origin}/functions/v1/app/admin/voice/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
    body: JSON.stringify(previewBody),
  }));
  assert.equal(preview.status, 200);
  const body = await preview.json();
  assert.deepEqual(Object.keys(body).sort(), ['audioUrl', 'model', 'voice']);
  assert.equal(upstreamCalls, 1);

  const overviewResponse = await handler(new Request(`${origin}/functions/v1/app/admin/overview`, {
    headers: { Cookie: cookie },
  }));
  assert.equal(overviewResponse.status, 200);
  const overview = await overviewResponse.json();
  assert.deepEqual(overview.providerUsage.byRoute.voice_preview, {
    calls: 1,
    promptTokens: 21,
    completionTokens: 9,
    totalTokens: 30,
    cachedPromptTokens: 0,
    reasoningTokens: 0,
  });
  const serialized = JSON.stringify(overview);
  for (const forbidden of [env.DASHSCOPE_API_KEY, env.DASHSCOPE_WORKSPACE_ID, env.ADMIN_PASSWORD, audioUrl, 'apple']) {
    assert.equal(serialized.includes(forbidden), false);
  }

  let missingUsageCalls = 0;
  const noUsageHandler = createHandler(getEnv, async () => synthesisResponse({ characters: 5 }), {
    providerUsageLedger: {
      record: () => { missingUsageCalls += 1; return true; },
      summary: () => ({ total: { calls: 0 }, byRoute: {} }),
    },
  });
  const noUsageCookie = await loginCookie(noUsageHandler);
  const noUsageResponse = await noUsageHandler(new Request(`${origin}/functions/v1/app/admin/voice/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: noUsageCookie },
    body: JSON.stringify(previewBody),
  }));
  assert.equal(noUsageResponse.status, 200);
  assert.equal(missingUsageCalls, 0);
});
