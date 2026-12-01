import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';

const configuredEnv = {
  DASHSCOPE_API_KEY: 'sk-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-test-workspace',
};
const getConfiguredEnv = (name) => configuredEnv[name];
const image = `data:image/jpeg;base64,${'A'.repeat(100)}`;

test('cloud config stays in demo mode when secrets are absent', async () => {
  const handler = createHandler(() => undefined);
  const response = await handler(new Request('https://example.com/functions/v1/app/config'));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.configured, false);
  assert.equal(data.configurationIssue, 'missing-api-key');
  assert.equal('apiKey' in data, false);
  assert.equal('workspaceId' in data, false);
});

test('cloud AI routes explain missing workspace configuration', async () => {
  const handler = createHandler((name) => name === 'DASHSCOPE_API_KEY' ? 'sk-test-only' : undefined);
  const response = await handler(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST',
    body: JSON.stringify({ image, point: null }),
  }));
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /体验演示/);
});

test('cloud identification validates input and normalizes the upstream result', async () => {
  let upstreamUrl = '';
  const handler = createHandler(getConfiguredEnv, async (url, options) => {
    upstreamUrl = String(url);
    const payload = JSON.parse(options.body);
    assert.equal(payload.model, 'qwen3.8-omni-flash');
    assert.equal(options.headers.Authorization, 'Bearer sk-test-only');
    return Response.json({
      choices: [{ message: { content: JSON.stringify({
        status: 'ok', chinese: '苹果', english: 'apple', example: 'I eat an apple.',
        exampleChinese: '我吃一个苹果。', bbox: [0.1, 0.2, 0.5, 0.8],
      }) } }],
    });
  });
  const response = await handler(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST',
    body: JSON.stringify({ image, point: { x: 0.3, y: 0.4 } }),
  }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(upstreamUrl, 'https://llm-test-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(data.english, 'apple');
  assert.equal(data.bbox.x, 0.1);
  assert.equal(data.bbox.y, 0.2);
  assert.ok(Math.abs(data.bbox.width - 0.4) < 1e-10);
  assert.ok(Math.abs(data.bbox.height - 0.6) < 1e-10);
});

test('cloud speech only returns an HTTPS Alibaba audio URL', async () => {
  const handler = createHandler(getConfiguredEnv, async () => Response.json({
    output: { audio: { url: 'http://audio.example.aliyuncs.com/test.wav' } },
  }));
  const response = await handler(new Request('https://example.com/functions/v1/app/speak', {
    method: 'POST',
    body: JSON.stringify({ text: 'apple', voice: 'Serena' }),
  }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.audioUrl, 'https://audio.example.aliyuncs.com/test.wav');
});

test('cloud realtime rejects invalid SDP before contacting Bailian', async () => {
  let called = false;
  const handler = createHandler(getConfiguredEnv, async () => {
    called = true;
    return new Response('unexpected');
  });
  const response = await handler(new Request('https://example.com/functions/v1/app/realtime/offer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/sdp' },
    body: 'not-an-sdp-offer',
  }));
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test('cloud function rejects unknown routes and incorrect methods', async () => {
  const handler = createHandler(() => undefined);
  const unknown = await handler(new Request('https://example.com/functions/v1/app/unknown'));
  const wrongMethod = await handler(new Request('https://example.com/functions/v1/app/config', { method: 'POST' }));
  assert.equal(unknown.status, 404);
  assert.equal(wrongMethod.status, 405);
});

const adminEnv = { ...configuredEnv, ADMIN_PASSWORD: 'test-only-admin-password' };
const getAdminEnv = (name) => adminEnv[name];

test('admin stays disabled until a sufficiently long password is configured', async () => {
  const handler = createHandler(() => undefined);
  const session = await handler(new Request('https://example.com/functions/v1/app/admin/session'));
  const data = await session.json();
  assert.equal(session.status, 200);
  assert.equal(data.passwordConfigured, false);
  assert.equal(data.authenticated, false);
  const overview = await handler(new Request('https://example.com/functions/v1/app/admin/overview'));
  assert.equal(overview.status, 503);
});

test('admin overview rejects anonymous requests and login rejects a wrong password', async () => {
  const handler = createHandler(getAdminEnv);
  const anonymous = await handler(new Request('https://example.com/functions/v1/app/admin/overview'));
  assert.equal(anonymous.status, 401);
  const wrongPassword = await handler(new Request('https://example.com/functions/v1/app/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
    body: JSON.stringify({ password: 'incorrect-password' }),
  }));
  assert.equal(wrongPassword.status, 401);
  assert.equal(wrongPassword.headers.get('set-cookie'), null);
});

test('admin login issues a secure session and overview never returns credentials', async () => {
  const handler = createHandler(getAdminEnv);
  const login = await handler(new Request('https://example.com/functions/v1/app/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
    body: JSON.stringify({ password: 'test-only-admin-password' }),
  }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Secure/);
  const overview = await handler(new Request('https://example.com/functions/v1/app/admin/overview', {
    headers: { Cookie: cookie.split(';')[0] },
  }));
  const data = await overview.json();
  const raw = JSON.stringify(data);
  assert.equal(overview.status, 200);
  assert.equal(data.hasApiKey, true);
  assert.equal(data.hasWorkspaceId, true);
  assert.equal(data.configured, true);
  assert.equal('apiKey' in data, false);
  assert.equal('workspaceId' in data, false);
  assert.equal(raw.includes('sk-test-only'), false);
  assert.equal(raw.includes('llm-test-workspace'), false);
  assert.equal(raw.includes('test-only-admin-password'), false);
});

test('admin login rejects cross-origin requests and logout invalidates the cookie', async () => {
  const handler = createHandler(getAdminEnv);
  const crossOrigin = await handler(new Request('https://example.com/functions/v1/app/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.invalid' },
    body: JSON.stringify({ password: 'test-only-admin-password' }),
  }));
  assert.equal(crossOrigin.status, 403);
  const logout = await handler(new Request('https://example.com/functions/v1/app/admin/logout', {
    method: 'POST',
    headers: { Origin: 'https://example.com' },
  }));
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
});
