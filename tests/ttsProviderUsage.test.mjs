import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';

const adminPassword = 'test-only-tts-usage-password';
const env = {
  DASHSCOPE_API_KEY: 'sk-tts-usage-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-tts-usage-test',
  ADMIN_PASSWORD: adminPassword,
};
const testOrigin = 'https://example.com';
const audioUrl = 'https://audio.example.aliyuncs.com/test.wav';

function ttsResponse(usage) {
  return Response.json({
    output: { audio: { url: audioUrl } },
    ...(usage !== undefined ? { usage } : {}),
  });
}

function speakRequest(text = 'apple') {
  return new Request(`${testOrigin}/functions/v1/app/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice: 'Serena' }),
  });
}

async function overviewFor(handler) {
  const login = await handler(new Request(`${testOrigin}/functions/v1/app/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: testOrigin },
    body: JSON.stringify({ password: adminPassword }),
  }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await handler(new Request(`${testOrigin}/functions/v1/app/admin/overview`, {
    headers: { Cookie: cookie },
  }));
  assert.equal(response.status, 200);
  return response.json();
}

test('TTS speak records real token usage when present without changing its audio response', async () => {
  const handler = createHandler((name) => env[name], async () => ttsResponse({
    input_tokens: 50,
    output_tokens: 70,
    total_tokens: 120,
    prompt_tokens_details: { cached_tokens: 10 },
    completion_tokens_details: { reasoning_tokens: 5 },
  }));
  const response = await handler(speakRequest('apple-tts-secret-text'));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, { audioUrl });
  for (const forbidden of ['providerUsage', 'provider_usage', 'input_tokens', 'total_tokens']) {
    assert.equal(JSON.stringify(body).includes(forbidden), false);
  }

  const overview = await overviewFor(handler);
  const summary = overview.providerUsage;
  assert.equal(summary.source, 'provider_usage');
  assert.equal(summary.estimated, false);
  assert.equal(summary.total.calls, 1);
  assert.equal(summary.total.totalTokens, 120);
  assert.equal(summary.total.cachedPromptTokens, 10);
  assert.equal(summary.total.reasoningTokens, 5);
  assert.deepEqual(summary.byRoute.tts, {
    calls: 1, promptTokens: 50, completionTokens: 70, totalTokens: 120, cachedPromptTokens: 10, reasoningTokens: 5,
  });
  const raw = JSON.stringify(overview);
  for (const forbidden of ['apple-tts-secret-text', audioUrl, env.DASHSCOPE_API_KEY, adminPassword]) {
    assert.equal(raw.includes(forbidden), false);
  }
});

test('TTS responses with missing, non-token or malformed usage never estimate or record token counts', async () => {
  const responses = [
    ttsResponse(undefined),
    ttsResponse({ characters: 120, duration_ms: 3000 }),
    ttsResponse({ input_tokens: 5, output_tokens: 2, total_tokens: 1 }),
    ttsResponse({ prompt_tokens: -1, completion_tokens: 2, total_tokens: 1 }),
  ];
  let calls = 0;
  const handler = createHandler((name) => env[name], async () => {
    calls += 1;
    return responses.shift();
  });
  for (let index = 0; index < 4; index += 1) {
    const response = await handler(speakRequest());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body, { audioUrl });
  }
  assert.equal(calls, 4);
  const overview = await overviewFor(handler);
  assert.equal(overview.providerUsage.total.calls, 0);
  assert.equal('tts' in overview.providerUsage.byRoute, false);
});
