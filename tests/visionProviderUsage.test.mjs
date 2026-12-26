import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';

const adminPassword = 'test-only-vision-usage-password';
const env = {
  DASHSCOPE_API_KEY: 'sk-vision-usage-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-vision-usage-test',
  ADMIN_PASSWORD: adminPassword,
};
const testOrigin = 'https://example.com';
const image = 'data:image/jpeg;base64,/9j/2Q==';

function visionResponse(usage) {
  return Response.json({
    choices: [{
      message: {
        content: JSON.stringify({
          status: 'ok',
          chinese: '苹果',
          english: 'apple',
          example: 'I eat an apple.',
          exampleChinese: '我吃一个苹果。',
        }),
      },
    }],
    ...(usage !== undefined ? { usage } : {}),
  });
}

function identifyRequest() {
  return new Request(`${testOrigin}/functions/v1/app/identify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image, point: null, ageMonths: 23 }),
  });
}

async function adminCookie(handler) {
  const login = await handler(new Request(`${testOrigin}/functions/v1/app/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: testOrigin },
    body: JSON.stringify({ password: adminPassword }),
  }));
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie');
  assert.ok(setCookie);
  return setCookie.split(';')[0];
}

async function overviewFor(handler) {
  const cookie = await adminCookie(handler);
  const response = await handler(new Request(`${testOrigin}/functions/v1/app/admin/overview`, {
    headers: { Cookie: cookie },
  }));
  assert.equal(response.status, 200);
  return response.json();
}

test('vision identify records real provider usage when present without changing its response body', async () => {
  const handler = createHandler((name) => env[name], async () => visionResponse({
    prompt_tokens: 123,
    completion_tokens: 45,
    total_tokens: 168,
    prompt_tokens_details: { cached_tokens: 20 },
    completion_tokens_details: { reasoning_tokens: 4 },
  }));
  const response = await handler(identifyRequest());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.english, 'apple');
  assert.ok(body.guide);
  const rawBody = JSON.stringify(body);
  for (const forbidden of ['providerUsage', 'provider_usage', 'prompt_tokens', 'total_tokens']) {
    assert.equal(rawBody.includes(forbidden), false);
  }

  const overview = await overviewFor(handler);
  const summary = overview.providerUsage;
  assert.equal(summary.source, 'provider_usage');
  assert.equal(summary.estimated, false);
  assert.equal(summary.total.calls, 1);
  assert.equal(summary.total.totalTokens, 168);
  assert.equal(summary.total.cachedPromptTokens, 20);
  assert.equal(summary.total.reasoningTokens, 4);
  assert.deepEqual(summary.byRoute.vision, {
    calls: 1, promptTokens: 123, completionTokens: 45, totalTokens: 168, cachedPromptTokens: 20, reasoningTokens: 4,
  });
  const rawOverview = JSON.stringify(overview);
  for (const forbidden of [image, 'I eat an apple.', env.DASHSCOPE_API_KEY, adminPassword]) {
    assert.equal(rawOverview.includes(forbidden), false);
  }
});

test('vision responses with missing or malformed usage are never estimated or recorded', async () => {
  const responses = [
    visionResponse(undefined),
    visionResponse({ prompt_tokens: -1, completion_tokens: 5, total_tokens: 4 }),
    visionResponse({ estimatedPromptTokens: 99, providerCalls: 1 }),
  ];
  let calls = 0;
  const handler = createHandler((name) => env[name], async () => {
    calls += 1;
    return responses.shift();
  });
  for (let index = 0; index < 3; index += 1) {
    const response = await handler(identifyRequest());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.english, 'apple');
    assert.equal(JSON.stringify(body).includes('providerUsage'), false);
  }
  assert.equal(calls, 3);
  const overview = await overviewFor(handler);
  assert.equal(overview.providerUsage.total.calls, 0);
  assert.equal('vision' in overview.providerUsage.byRoute, false);
});
