import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createHandler } from '../functions/handler.mjs';

const passphrase = 'family-test-passphrase-2026';
const planInput = { ageMonths: 23, date: '2026-12-15', recentSentences: [] };
const plan = {
  scenario: '早餐时间',
  sentences: [{ en: 'More milk.', zh: '再来点牛奶。', isNew: true }],
  coreWords: [],
};

function request(route, headers = {}, body = planInput) {
  return new Request(`https://example.com/functions/v1/app/${route}`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function protectedHandler(fetchImpl = async () => Response.json({})) {
  return createHandler((name) => ({
    DASHSCOPE_API_KEY: 'sk-access-test-only',
    DASHSCOPE_WORKSPACE_ID: 'llm-access-test',
    APP_PASSPHRASE: passphrase,
  }[name]), fetchImpl);
}

test('public config reports passphrase protection without exposing its value', async () => {
  const response = await protectedHandler()(new Request('https://example.com/functions/v1/app/config'));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.passphraseRequired, true);
  assert.equal(JSON.stringify(data).includes(passphrase), false);
});

test('all protected function routes reject missing and incorrect passphrases before upstream calls', async () => {
  let calls = 0;
  const handler = protectedHandler(async () => { calls += 1; return Response.json({}); });
  const bodies = {
    plan: planInput,
    talk: {},
    identify: {},
    speak: {},
    'realtime/offer': 'v=0\r\n',
    'teaching/choose': {},
  };
  for (const [route, body] of Object.entries(bodies)) {
    for (const headers of [{}, { 'X-App-Passphrase': 'definitely-wrong-passphrase' }]) {
      const response = await handler(request(route, headers, body));
      const data = await response.json();
      assert.equal(response.status, 401, route);
      assert.match(data.error, /访问口令不正确/);
      assert.equal(JSON.stringify(data).includes(passphrase), false);
    }
  }
  assert.equal(calls, 0);
});

test('a correct passphrase allows planning and invalid server configuration fails closed', async () => {
  const handler = protectedHandler(async () => Response.json({
    choices: [{ message: { content: JSON.stringify(plan) } }],
  }));
  const accepted = await handler(request('plan', { 'X-App-Passphrase': passphrase }));
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), plan);

  const invalid = createHandler((name) => name === 'APP_PASSPHRASE' ? 'too-short' : undefined);
  const rejected = await invalid(request('plan'));
  assert.equal(rejected.status, 503);
  assert.match((await rejected.json()).error, /配置不正确/);
});

test('protected function routes reject cross-origin requests before checking the passphrase', async () => {
  let calls = 0;
  const handler = protectedHandler(async () => { calls += 1; return Response.json({}); });
  const response = await handler(request('plan', {
    Origin: 'https://cross-origin.invalid',
    'X-App-Passphrase': passphrase,
  }));
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /请从芽芽应用页面发起请求/);
  assert.equal(calls, 0);
});

test('Express enforces the same passphrase contract without contacting Bailian', async (context) => {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  reservation.close();
  await once(reservation, 'close');

  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd,
    env: {
      ...process.env,
      PORT: String(port),
      APP_PASSPHRASE: passphrase,
      DASHSCOPE_API_KEY: '',
      DASHSCOPE_WORKSPACE_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(() => {
    if (child.exitCode === null) child.kill();
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${base}/api/config`);
      if (response.ok) {
        const config = await response.json();
        assert.equal(config.passphraseRequired, true);
        ready = true;
        break;
      }
    } catch {
      // 等待测试服务器开始监听。
    }
    await delay(100);
  }
  assert.equal(ready, true, output);

  const crossOrigin = await fetch(`${base}/api/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://cross-origin.invalid', 'X-App-Passphrase': passphrase },
    body: JSON.stringify(planInput),
  });
  assert.equal(crossOrigin.status, 403);
  assert.match((await crossOrigin.json()).error, /请从芽芽应用页面发起请求/);

  for (const headers of [{}, { 'X-App-Passphrase': 'definitely-wrong-passphrase' }]) {
    const response = await fetch(`${base}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(planInput),
    });
    assert.equal(response.status, 401);
    assert.match((await response.json()).error, /访问口令不正确/);
  }
  const accepted = await fetch(`${base}/api/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': passphrase },
    body: JSON.stringify(planInput),
  });
  assert.equal(accepted.status, 503);
  assert.match((await accepted.json()).error, /体验演示/);
});
