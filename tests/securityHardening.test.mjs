import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  canonicalAppRoute,
  APP_FUNCTION_BASE_PATH,
  CONTENT_SECURITY_POLICY,
} from '../functions/security.mjs';
import worker from '../functions/worker.mjs';
import { createHandler } from '../functions/handler.mjs';
import { adminOverview, adminPasswordStatus, createAdminHandler, hasValidAdminSession } from '../functions/admin.mjs';
import { evaluateBindSecurity, isLoopbackBindHost, normalizeBindHost } from '../functions/bindPolicy.mjs';
import { isPlaceholderSecret, validAppPassphrase } from '../functions/access.mjs';

const planInput = { ageMonths: 23, date: '2026-12-15', recentSentences: [] };
const validAdminPassword = 'test-server-admin-password-2026';

test('E 路径规范化：接受规范 /functions/v1/app/<route>，拒绝尾斜杠/双斜杠/点段/反斜杠；未知/额外段由 handler 404', () => {
  assert.equal(canonicalAppRoute(`${APP_FUNCTION_BASE_PATH}/plan`), 'plan');
  assert.equal(canonicalAppRoute(`${APP_FUNCTION_BASE_PATH}/realtime/offer`), 'realtime/offer');
  assert.equal(canonicalAppRoute(`${APP_FUNCTION_BASE_PATH}/teaching/choose`), 'teaching/choose');
  assert.equal(canonicalAppRoute(`${APP_FUNCTION_BASE_PATH}/admin/voice/tts`), 'admin/voice/tts');
  assert.equal(canonicalAppRoute(`${APP_FUNCTION_BASE_PATH}/x/plan`), 'x/plan', '结构规范但未知路由由 handler 404');
  assert.equal(canonicalAppRoute(APP_FUNCTION_BASE_PATH), '');
  for (const bad of [
    `${APP_FUNCTION_BASE_PATH}/plan/`,
    `${APP_FUNCTION_BASE_PATH}//plan`,
    `${APP_FUNCTION_BASE_PATH}/./plan`,
    `${APP_FUNCTION_BASE_PATH}/a/../plan`,
    `${APP_FUNCTION_BASE_PATH}/plan\\`,
    `${APP_FUNCTION_BASE_PATH}/`,
    '/functions/v1/appx/plan',
    '/api/plan',
    '/',
    null,
  ]) {
    assert.equal(canonicalAppRoute(bad), null, String(bad));
  }
});

test('E Cloudflare 路由：非规范路径直接 404 且不调用限流/上游；静态资源仍走 ASSETS', async () => {
  let limiterCalls = 0;
  let handlerCalls = 0;
  let assetCalls = 0;
  const env = {
    YAYA_PLAN_LIMITER: { limit: async () => { limiterCalls += 1; return { success: true }; } },
    ASSETS: { fetch: async () => { assetCalls += 1; return new Response('ok'); } },
  };
  for (const path of [
    `${APP_FUNCTION_BASE_PATH}/plan/`,
    `${APP_FUNCTION_BASE_PATH}//plan`,
  ]) {
    const response = await worker.fetch(new Request(`https://example.com${path}`, { method: 'POST', body: '{}' }), env);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('content-security-policy'), CONTENT_SECURITY_POLICY);
    assert.equal(limiterCalls, 0, 'noncanonical path must not reach limiter');
    assert.equal(handlerCalls, 0);
  }
  const home = await worker.fetch(new Request('https://example.com/'), env);
  assert.equal(home.status, 200);
  await home.text();
  assert.equal(assetCalls, 1);
});

test('E 函数 handler：非规范路径 404 且不调用上游；规范 plan 仍可进入', async () => {
  let calls = 0;
  const handler = createHandler((name) => ({
    DASHSCOPE_API_KEY: 'sk-hardening-test-only',
    DASHSCOPE_WORKSPACE_ID: 'hardening-workspace',
  }[name]), async () => {
    calls += 1;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ scenario: '测试', sentences: [{ en: 'Hi.', zh: '你好。', isNew: true }], coreWords: [] }) } }] });
  });
  for (const path of [
    `${APP_FUNCTION_BASE_PATH}/plan/`,
    `${APP_FUNCTION_BASE_PATH}/admin/login/`,
  ]) {
    const response = await handler(new Request(`https://example.com${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(planInput) }));
    assert.equal(response.status, 404, path);
    assert.equal(calls, 0);
  }
  const canonical = await handler(new Request(`https://example.com${APP_FUNCTION_BASE_PATH}/plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(planInput),
  }));
  assert.equal(canonical.status, 200);
  assert.equal(calls, 1);
});

test('E 托管入口 fail-closed：Cloudflare/Netlify 绑定必须设 APP_PASSPHRASE，缺失时受保护接口 503；本机 createHandler 默认不强制', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ scenario: '托管', sentences: [{ en: 'Hi.', zh: '你好。', isNew: true }], coreWords: [] }) } }] });
  };
  const getEnv = (name) => ({
    DASHSCOPE_API_KEY: 'sk-hosted-test-only',
    DASHSCOPE_WORKSPACE_ID: 'hosted-workspace',
  }[name]);
  const hosted = createHandler(getEnv, fetchImpl, { requireAppPassphrase: true });
  const hostedPlan = (headers = {}) => hosted(new Request(`https://example.com${APP_FUNCTION_BASE_PATH}/plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(planInput),
  }));
  const config = await hosted(new Request(`https://example.com${APP_FUNCTION_BASE_PATH}/config`));
  assert.equal(config.status, 200);
  const configData = await config.json();
  assert.equal(configData.passphraseRequired, false);
  const missingPassphrase = await hostedPlan();
  assert.equal(missingPassphrase.status, 503);
  assert.match((await missingPassphrase.json()).error, /APP_PASSPHRASE/);
  assert.equal(calls, 0);

  const phrase = 'hosted-family-passphrase-2026';
  const hostedProtected = createHandler((name) => ({ ...{
    DASHSCOPE_API_KEY: 'sk-hosted-test-only', DASHSCOPE_WORKSPACE_ID: 'hosted-workspace', APP_PASSPHRASE: phrase,
  } }[name]), fetchImpl, { requireAppPassphrase: true });
  const denied = await hostedProtected(new Request(`https://example.com${APP_FUNCTION_BASE_PATH}/plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(planInput),
  }));
  assert.equal(denied.status, 401);
  const accepted = await hostedProtected(new Request(`https://example.com${APP_FUNCTION_BASE_PATH}/plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': phrase }, body: JSON.stringify(planInput),
  }));
  assert.equal(accepted.status, 200);
  assert.equal(calls, 1);

  // 照抄 .env.example 的 APP_PASSPHRASE 占位值：长度合规但公开可知，托管入口必须拒绝且不调用上游。
  const placeholderPhrase = 'replace-with-a-separate-long-passphrase';
  assert.equal(validAppPassphrase(placeholderPhrase), false);
  assert.equal(isPlaceholderSecret(placeholderPhrase), true);
  assert.equal(isPlaceholderSecret('CHANGE_ME_2026_long_password'), true);
  assert.equal(validAppPassphrase('CHANGE_ME_2026_long_password'), false);
  const hostedPlaceholder = createHandler((name) => ({
    DASHSCOPE_API_KEY: 'sk-hosted-test-only', DASHSCOPE_WORKSPACE_ID: 'hosted-workspace', APP_PASSPHRASE: placeholderPhrase,
  }[name]), fetchImpl, { requireAppPassphrase: true });
  const placeholderAccepted = await hostedPlaceholder(new Request(`https://example.com${APP_FUNCTION_BASE_PATH}/plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': placeholderPhrase }, body: JSON.stringify(planInput),
  }));
  assert.equal(placeholderAccepted.status, 503);
  assert.match((await placeholderAccepted.json()).error, /占位/);
  assert.equal(calls, 1, 'placeholder APP_PASSPHRASE must not reach upstream');

  // 本机直接 createHandler（默认选项）不强制口令：保持现有本地/单测嵌入行为。
  const local = createHandler(getEnv, fetchImpl);
  const localPlan = await local(new Request(`https://example.com${APP_FUNCTION_BASE_PATH}/plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(planInput),
  }));
  assert.equal(localPlan.status, 200);
  assert.equal(calls, 2);
});

test('E 管理员密码策略：示例占位值即使长度足够也拒绝；短密码/未设置/占位值都不启用后台', async () => {
  assert.equal(adminPasswordStatus(''), 'unset');
  assert.equal(adminPasswordStatus('short'), 'invalid-length');
  assert.equal(adminPasswordStatus('replace-with-a-long-random-password'), 'placeholder');
  assert.equal(adminPasswordStatus('Replace-With-Another-Long-Password'), 'placeholder');
  assert.equal(adminPasswordStatus('change-me-to-a-long-password'), 'placeholder');
  assert.equal(adminPasswordStatus('change_me_to_a_long_random_password'), 'placeholder');
  assert.equal(adminPasswordStatus('CHANGE_ME_2026_long_password'), 'placeholder');
  assert.equal(adminPasswordStatus('replace_this_with_your_own_passphrase'), 'placeholder');
  assert.equal(adminPasswordStatus('playwright-admin-password'), 'ok');
  assert.equal(adminPasswordStatus(validAdminPassword), 'ok');

  const env = { ADMIN_PASSWORD: 'replace-with-a-long-random-password' };
  const handler = createAdminHandler((name) => env[name], () => adminOverview({}), {});
  const session = await handler(new Request('https://example.com/functions/v1/app/admin/session'));
  const sessionData = await session.json();
  assert.equal(sessionData.passwordConfigured, false);
  assert.equal(sessionData.passwordIssue, 'placeholder');
  const login = await handler(new Request('https://example.com/functions/v1/app/admin/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
  }));
  assert.equal(login.status, 503);
  assert.match((await login.json()).error, /占位/);
  const probe = new Request('https://example.com/api/admin/voice/tts', { headers: { cookie: 'yaya_admin_session=1.abc' } });
  assert.equal(await hasValidAdminSession(probe, (name) => env[name]), false);
});

test('E 绑定策略：默认 127.0.0.1；非回环无口令拒绝启动；非回环有有效口令才允许', () => {
  const passphrase = 'family-bind-passphrase-2026';
  assert.equal(normalizeBindHost(undefined), '127.0.0.1');
  assert.equal(normalizeBindHost('  '), '127.0.0.1');
  assert.equal(isLoopbackBindHost(undefined), true);
  assert.equal(isLoopbackBindHost('127.0.0.1'), true);
  assert.equal(isLoopbackBindHost('localhost'), true);
  assert.equal(isLoopbackBindHost('::1'), true);
  assert.equal(isLoopbackBindHost('0.0.0.0'), false);
  assert.equal(isLoopbackBindHost('192.168.1.8'), false);
  assert.equal(evaluateBindSecurity(undefined, undefined).ok, true);
  assert.equal(evaluateBindSecurity('127.0.0.1', undefined).ok, true);
  const rejected = evaluateBindSecurity('0.0.0.0', undefined);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /APP_PASSPHRASE/);
  assert.equal(evaluateBindSecurity('0.0.0.0', 'too-short').ok, false);
  assert.equal(evaluateBindSecurity('0.0.0.0', 'replace-with-a-separate-long-passphrase').ok, false, '占位 APP_PASSPHRASE 不得作为非回环口令');
  assert.equal(evaluateBindSecurity('0.0.0.0', 'CHANGE_ME_2026_long_password').ok, false, 'change_me 变体占位不得作为非回环口令');
  assert.equal(validAppPassphrase('replace-with-a-separate-long-passphrase'), false);
  const allowed = evaluateBindSecurity('0.0.0.0', passphrase);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.loopback, false);
  assert.equal(evaluateBindSecurity('192.168.1.8', passphrase).ok, true);
});

async function freePort() {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  reservation.close();
  await once(reservation, 'close');
  return port;
}

function serverEnv(port, extra = {}) {
  return {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    APP_PASSPHRASE: '',
    ADMIN_PASSWORD: validAdminPassword,
    DASHSCOPE_API_KEY: '',
    DASHSCOPE_WORKSPACE_ID: '',
    ...extra,
  };
}

test('E Express：拒绝非回环 HOST 无口令启动（fail-closed）', async (context) => {
  const port = await freePort();
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd,
    env: serverEnv(port, { HOST: '0.0.0.0', APP_PASSPHRASE: '' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(() => { if (child.exitCode === null) child.kill(); });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1);
  assert.match(output, /APP_PASSPHRASE/);
  assert.match(output, /启动失败/);
});

test('E Express 鉴权顺序：错误口令消耗限流额度；admin/voice 未登录大请求体先 401，不进入 JSON 解析', async (context) => {
  const port = await freePort();
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const passphrase = 'family-server-passphrase-2026';
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd,
    env: serverEnv(port, { HOST: '127.0.0.1', APP_PASSPHRASE: passphrase }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(() => { if (child.exitCode === null) child.kill(); });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${base}/api/config`);
      if (response.ok) { ready = true; break; }
    } catch { /* wait */ }
    await delay(100);
  }
  assert.equal(ready, true, output);
  assert.match(output, /仅本机回环访问/);

  // planLimiter=6/min：限流在口令校验前，所以 6 次错误口令也消耗额度，第 7 次直接 429。
  const statuses = [];
  for (let index = 0; index < 7; index += 1) {
    const response = await fetch(`${base}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': 'definitely-wrong-passphrase' },
      body: JSON.stringify(planInput),
    });
    statuses.push(response.status);
    await response.text();
  }
  assert.deepEqual(statuses.slice(0, 6), [401, 401, 401, 401, 401, 401], output);
  assert.equal(statuses[6], 429, 'wrong passphrase must hit the rate limit');
  // 额度耗尽后即使带正确口令也先 429（限流前置，不能用正确口令绕过）。
  const afterLimit = await fetch(`${base}/api/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': passphrase },
    body: JSON.stringify(planInput),
  });
  assert.equal(afterLimit.status, 429);
  await afterLimit.text();

  // `/api/admin/voice/*`：未登录 + 非法 JSON 大 body（200KB）必须 401，不能是解析器的 400。
  const malformed = '{"broken":' + 'x'.repeat(200_000);
  const voiceAnonymous = await fetch(`${base}/api/admin/voice/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: malformed,
  });
  assert.equal(voiceAnonymous.status, 401, output);
  assert.match((await voiceAnonymous.json()).error, /请先登录调试后台/);

  // 登录拿到会话后，坏 JSON 才进入解析器并得到 400；证明解析在鉴权之后。
  const login = await fetch(`${base}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password: validAdminPassword }),
  });
  assert.equal(login.status, 200, await login.text().catch(() => ''));
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || '';
  assert.ok(cookie.startsWith('yaya_admin_session='));
  const voiceAuthed = await fetch(`${base}/api/admin/voice/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: malformed,
  });
  assert.equal(voiceAuthed.status, 400, output);
  await voiceAuthed.text();
  assert.match(output, /仅本机回环访问/);
});

test('E Express：npm run dev:https 自签证书可完成 TLS 握手（selfsigned 异步生成已被 await）', async (context) => {
  const port = await freePort();
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const child = spawn(process.execPath, ['server/index.mjs', '--https'], {
    cwd,
    env: serverEnv(port, { HTTPS_KEY_FILE: '', HTTPS_CERT_FILE: '' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(() => { if (child.exitCode === null) child.kill(); });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  const getConfig = () => new Promise((resolve, reject) => {
    const req = httpsRequest({ host: '127.0.0.1', port, path: '/api/config', rejectUnauthorized: false, timeout: 1200 }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    req.on('timeout', () => req.destroy(new Error('https request timeout')));
    req.on('error', reject);
    req.end();
  });

  let response = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      response = await getConfig();
      break;
    } catch {
      await delay(100);
    }
  }
  assert.ok(response, `TLS 握手/服务启动失败；输出：${output.slice(0, 500)}`);
  assert.equal(response.status, 200);
  const config = JSON.parse(response.data);
  assert.equal(config.configured, false);
  assert.match(output, /芽芽已启动：https:\/\/localhost:/);
  assert.doesNotMatch(output, /selfsigned|invalid cert|ERR_INVALID_ARG_TYPE/i);
});

test('E Express HTTPS 反代同源：TRUST_PROXY=1 时按 X-Forwarded-Proto/Host 放行同源，跨源仍 403', async (context) => {
  const port = await freePort();
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd,
    env: serverEnv(port, { TRUST_PROXY: '1' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(() => { if (child.exitCode === null) child.kill(); });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/config`);
      if (response.status === 200) { await response.text(); ready = true; break; }
    } catch { /* retry */ }
    await delay(100);
  }
  assert.ok(ready, `服务未就绪；输出：${output.slice(0, 400)}`);

  const withOrigin = (origin) => new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path: '/api/config',
      method: 'GET',
      headers: {
        Host: 'yaya.example',
        Origin: origin,
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-For': '203.0.113.10',
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });

  assert.equal(await withOrigin('https://yaya.example'), 200, 'TRUST_PROXY=1 应识别 https 反代同源');
  assert.equal(await withOrigin('https://evil.example'), 403, '跨源仍应拒绝');
});
