import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHandler } from '../functions/handler.mjs';
import worker from '../functions/worker.mjs';
import { config as realtimeFunctionConfig } from '../netlify/functions/realtime.mjs';
import { config as identifyFunctionConfig } from '../netlify/functions/identify.mjs';
import { config as speakFunctionConfig } from '../netlify/functions/speak.mjs';
import { config as adminLoginFunctionConfig } from '../netlify/functions/admin-login.mjs';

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

test('cloud responses correlate validated request IDs and expose numeric timing only', async () => {
  const handler = createHandler(() => undefined);
  const response = await handler(new Request('https://example.com/functions/v1/app/config', {
    headers: { 'X-Request-Id': 'req_test-session-1' },
  }));
  assert.equal(response.headers.get('x-request-id'), 'req_test-session-1');
  assert.match(response.headers.get('server-timing') || '', /^app;dur=\d+(\.\d)?$/);
  const regenerated = await handler(new Request('https://example.com/functions/v1/app/config', {
    headers: { 'X-Request-Id': 'not a valid request id' },
  }));
  assert.match(regenerated.headers.get('x-request-id') || '', /^req_[a-z0-9-]+$/);
  assert.notEqual(regenerated.headers.get('x-request-id'), 'not a valid request id');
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
  const task = { taskId: 'identify_session-a_1', sessionId: 'session-a', captureSeq: 1 };
  const response = await handler(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST',
    body: JSON.stringify({ image, point: { x: 0.3, y: 0.4 }, ...task }),
  }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(upstreamUrl, 'https://llm-test-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(data.english, 'apple');
  assert.equal(data.taskId, task.taskId);
  assert.equal(data.sessionId, task.sessionId);
  assert.equal(data.captureSeq, 1);
  assert.equal(data.bbox.x, 0.1);
  assert.equal(data.bbox.y, 0.2);
  assert.ok(Math.abs(data.bbox.width - 0.4) < 1e-10);
  assert.ok(Math.abs(data.bbox.height - 0.6) < 1e-10);
});

test('cloud identification rejects malformed task identity before contacting Bailian', async () => {
  let called = false;
  const handler = createHandler(getConfiguredEnv, async () => {
    called = true;
    return Response.json({});
  });
  const response = await handler(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST',
    body: JSON.stringify({ image, taskId: 'task-without-session' }),
  }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /任务标识/);
  assert.equal(called, false);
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

test('public cloud AI routes reject cross-site browser requests before contacting Bailian', async () => {
  let calls = 0;
  const handler = createHandler(getConfiguredEnv, async () => { calls += 1; return Response.json({}); });
  const requests = [
    ['identify', JSON.stringify({ image, point: null })],
    ['speak', JSON.stringify({ text: 'apple', voice: 'Serena' })],
    ['realtime/offer', 'v=0\r\n'],
  ];
  for (const [route, body] of requests) {
    const crossOrigin = await handler(new Request(`https://example.com/functions/v1/app/${route}`, {
      method: 'POST', headers: { Origin: 'https://attacker.invalid' }, body,
    }));
    assert.equal(crossOrigin.status, 403);
  }
  const crossSiteMetadata = await handler(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' }, body: JSON.stringify({ image, point: null }),
  }));
  assert.equal(crossSiteMetadata.status, 403);
  assert.equal(calls, 0);
});

test('public cloud AI routes allow same-origin and originless non-browser requests', async () => {
  const handler = createHandler(getConfiguredEnv, async () => new Response('v=0\r\nanswer', {
    headers: { 'Content-Type': 'application/sdp' },
  }));
  for (const headers of [{ Origin: 'https://example.com' }, {}]) {
    const response = await handler(new Request('https://example.com/functions/v1/app/realtime/offer', {
      method: 'POST', headers, body: 'v=0\r\noffer',
    }));
    assert.equal(response.status, 200);
  }
});

test('cloud request bodies enforce route-specific byte limits before upstream calls', async () => {
  let calls = 0;
  const handler = createHandler(getConfiguredEnv, async () => { calls += 1; return Response.json({}); });
  const cases = [
    ['realtime/offer', 65_537],
    ['identify', 3_145_729],
    ['speak', 16_385],
  ];
  for (const [route, size] of cases) {
    const response = await handler(new Request(`https://example.com/functions/v1/app/${route}`, {
      method: 'POST', body: 'A'.repeat(size),
    }));
    assert.equal(response.status, 413);
  }
  assert.equal(calls, 0);
});

test('cloud upstream failures redact configuration and unexpected identify errors stay generic', async () => {
  const upstreamFailure = createHandler(getConfiguredEnv, async () => Response.json({
    message: `Failed for ${configuredEnv.DASHSCOPE_API_KEY}, ${configuredEnv.DASHSCOPE_WORKSPACE_ID}, ${encodeURIComponent(configuredEnv.DASHSCOPE_WORKSPACE_ID)} and sk-another-secret`,
  }, { status: 400 }));
  const failed = await upstreamFailure(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST', body: JSON.stringify({ image, point: null }),
  }));
  const failedText = JSON.stringify(await failed.json());
  assert.equal(failed.status, 400);
  assert.match(failedText, /已隐藏配置/);
  for (const secret of [configuredEnv.DASHSCOPE_API_KEY, configuredEnv.DASHSCOPE_WORKSPACE_ID, 'sk-another-secret']) {
    assert.equal(failedText.includes(secret), false);
  }

  const unexpectedFailure = createHandler(getConfiguredEnv, async () => {
    throw new Error(`unexpected ${configuredEnv.DASHSCOPE_API_KEY} ${configuredEnv.DASHSCOPE_WORKSPACE_ID}`);
  });
  const unexpected = await unexpectedFailure(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST', body: JSON.stringify({ image, point: null }),
  }));
  const unexpectedText = JSON.stringify(await unexpected.json());
  assert.equal(unexpected.status, 502);
  assert.match(unexpectedText, /识物服务暂时不可用/);
  assert.equal(unexpectedText.includes(configuredEnv.DASHSCOPE_API_KEY), false);
  assert.equal(unexpectedText.includes(configuredEnv.DASHSCOPE_WORKSPACE_ID), false);
});

test('cloud responses include security headers without blocking media or realtime connections', async () => {
  const handler = createHandler(() => undefined);
  const response = await handler(new Request('https://example.com/functions/v1/app/config'));
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('permissions-policy'), 'camera=(self), microphone=(self), geolocation=()');
  const csp = response.headers.get('content-security-policy');
  assert.match(csp, /connect-src 'self' https: wss:/);
  assert.match(csp, /media-src 'self' blob: data: https:/);
  assert.match(csp, /frame-ancestors 'none'/);
});

test('Netlify functions declare separate per-IP realtime, identify, speech, and login limits', () => {
  const cases = [
    [realtimeFunctionConfig, '/functions/v1/app/realtime/offer', 6],
    [identifyFunctionConfig, '/functions/v1/app/identify', 12],
    [speakFunctionConfig, '/functions/v1/app/speak', 30],
    [adminLoginFunctionConfig, '/functions/v1/app/admin/login', 10],
  ];
  for (const [config, path, windowLimit] of cases) {
    assert.equal(config.path, path);
    assert.deepEqual(config.rateLimit, { windowLimit, windowSize: 60, aggregateBy: ['ip', 'domain'] });
  }
});

test('Netlify redirects legacy /api requests to the deployed function paths', () => {
  const toml = readFileSync(new URL('../netlify.toml', import.meta.url), 'utf8');
  assert.match(toml, /from = "\/api\/\*"/);
  assert.match(toml, /to = "\/functions\/v1\/app\/:splat"/);
});

test('Cloudflare limits requests by connecting IP and fails closed when a limiter is unavailable', async () => {
  const keys = [];
  const env = {
    YAYA_IDENTIFY_LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: key !== '203.0.113.2' }; } },
  };
  const first = await worker.fetch(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.1' }, body: '{}',
  }), env);
  const limited = await worker.fetch(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.2' }, body: '{}',
  }), env);
  assert.equal(first.status, 503);
  assert.equal(limited.status, 429);
  assert.deepEqual(keys, ['203.0.113.1', '203.0.113.2']);
  assert.equal(limited.headers.get('x-frame-options'), 'DENY');

  const missing = await worker.fetch(new Request('https://example.com/functions/v1/app/speak', {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.1' }, body: '{}',
  }), {});
  assert.equal(missing.status, 503);

  const assets = await worker.fetch(new Request('https://example.com/'), {
    ASSETS: { fetch: async () => new Response('ok') },
  });
  assert.equal(assets.headers.get('permissions-policy'), 'camera=(self), microphone=(self), geolocation=()');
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
