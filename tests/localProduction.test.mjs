import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createHandler } from '../functions/handler.mjs';
import { REALTIME_MODEL } from '../shared/models.mjs';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const passphrase = 'local-production-test-passphrase';
const planInput = { ageMonths: 23, date: '2026-12-19', recentSentences: [] };

function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, agent: false, headers: { ...headers, Connection: 'close' } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function freePort() {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert.ok(address && typeof address === 'object');
  reservation.close();
  await once(reservation, 'close');
  return address.port;
}

async function startProduction(context, allowedOrigins) {
  const dist = await mkdtemp(join(tmpdir(), 'yaya-local-production-'));
  await mkdir(join(dist, 'assets'));
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>芽芽本机版</title><div id="root">local production</div>');
  await writeFile(join(dist, 'assets', 'app.js'), 'window.localProduction = true;');
  const port = await freePort();
  const child = spawn(process.execPath, ['server/index.mjs', '--production'], {
    cwd,
    env: {
      ...process.env,
      PORT: String(port),
      APP_PASSPHRASE: passphrase,
      DASHSCOPE_API_KEY: '',
      DASHSCOPE_WORKSPACE_ID: '',
      DEPLOYMENT_MODE: 'local',
      ALLOWED_ORIGINS: allowedOrigins,
      DIST_DIR: dist,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (child.exitCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await rm(dist, { recursive: true, force: true });
  };
  context.after(stop);
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      if ((await request(`${base}/api/health`)).status === 200) {
        ready = true;
        break;
      }
    } catch {
      // 等待测试服务器开始监听。
    }
    await delay(50);
  }
  assert.equal(ready, true, output);
  return { base, stop };
}

function planRequest(base, origin) {
  return request(`${base}/api/plan`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-App-Passphrase': passphrase,
      Origin: origin,
      'Sec-Fetch-Site': 'cross-site',
    },
    body: JSON.stringify(planInput),
  });
}

test('production serves dist assets and SPA fallbacks while health exposes only operational fields', async (context) => {
  const { base, stop } = await startProduction(context, 'https://phone.example.test');
  const index = await request(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.text, /local production/);
  assert.match(index.headers['cache-control'], /no-cache/);

  const asset = await request(`${base}/assets/app.js`);
  assert.equal(asset.status, 200);
  assert.equal(asset.text, 'window.localProduction = true;');
  assert.match(asset.headers['cache-control'], /immutable/);
  for (const path of ['/admin', '/parent/weekly', '/missing/route']) {
    const fallback = await request(`${base}${path}`);
    assert.equal(fallback.status, 200);
    assert.match(fallback.text, /local production/);
  }
  const missingApi = await request(`${base}/api/missing`, { headers: { 'X-App-Passphrase': passphrase } });
  assert.equal(missingApi.status, 404);
  assert.doesNotMatch(missingApi.text, /local production/);

  const healthResponse = await request(`${base}/api/health`);
  assert.equal(healthResponse.status, 200);
  const health = JSON.parse(healthResponse.text);
  assert.equal(health.status, 'ok');
  assert.equal(health.deploymentMode, 'local');
  assert.equal(health.realtimeModel, REALTIME_MODEL);
  assert.equal(typeof health.uptimeSeconds, 'number');
  assert.ok(health.uptimeSeconds >= 0);
  assert.equal(typeof health.diskFreeBytes, 'number');
  assert.ok(health.diskFreeBytes > 0);
  assert.equal(healthResponse.text.includes(passphrase), false);
  assert.equal('apiKey' in health, false);
  assert.equal('workspaceId' in health, false);
  assert.equal(JSON.parse((await request(`${base}/api/config`)).text).deploymentMode, 'local');
  await stop();
});

test('Express origin whitelist accepts listed origins and rejects others; an empty list rejects every cross-origin request', async (context) => {
  const listed = await startProduction(context, 'https://phone.example.test, https://second.example.test');
  const accepted = await planRequest(listed.base, 'https://phone.example.test');
  assert.equal(accepted.status, 503);
  assert.match(accepted.text, /体验演示/);
  const rejected = await planRequest(listed.base, 'https://attacker.example.test');
  assert.equal(rejected.status, 403);
  assert.match(rejected.text, /请从芽芽应用页面发起请求/);
  await listed.stop();

  const empty = await startProduction(context, '');
  const emptyRejected = await planRequest(empty.base, 'https://phone.example.test');
  assert.equal(emptyRejected.status, 403);
  const sameOrigin = await request(`${empty.base}/api/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': passphrase, Origin: empty.base },
    body: JSON.stringify(planInput),
  });
  assert.equal(sameOrigin.status, 503);
  const noOrigin = await request(`${empty.base}/api/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': passphrase },
    body: JSON.stringify(planInput),
  });
  assert.equal(noOrigin.status, 503);
  await empty.stop();
});

test('Functions health, deployment mode and origin whitelist stay aligned with the local server', async () => {
  let upstreamCalls = 0;
  const handler = createHandler((name) => ({
    APP_PASSPHRASE: passphrase,
    DEPLOYMENT_MODE: 'netlify',
    ALLOWED_ORIGINS: 'https://phone.example.test',
  }[name]), async () => { upstreamCalls += 1; throw new Error('must not call upstream'); });
  const health = await handler(new Request('https://example.com/functions/v1/app/health'));
  assert.equal(health.status, 200);
  const healthData = await health.json();
  assert.equal(healthData.status, 'ok');
  assert.equal(healthData.deploymentMode, 'netlify');
  assert.equal(healthData.realtimeModel, REALTIME_MODEL);
  assert.ok(healthData.diskFreeBytes > 0);
  assert.equal(JSON.stringify(healthData).includes(passphrase), false);

  const config = await handler(new Request('https://example.com/functions/v1/app/config'));
  assert.equal((await config.json()).deploymentMode, 'netlify');
  const accepted = await handler(new Request('https://example.com/functions/v1/app/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': passphrase, Origin: 'https://phone.example.test', 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify(planInput),
  }));
  assert.equal(accepted.status, 503);
  const rejected = await handler(new Request('https://example.com/functions/v1/app/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': passphrase, Origin: 'https://attacker.example.test' },
    body: JSON.stringify(planInput),
  }));
  assert.equal(rejected.status, 403);

  const empty = createHandler((name) => name === 'APP_PASSPHRASE' ? passphrase : undefined);
  for (const route of ['health', 'config']) {
    const publicRoute = await empty(new Request(`https://example.com/functions/v1/app/${route}`, {
      headers: { Origin: 'https://phone.example.test', 'Sec-Fetch-Site': 'cross-site' },
    }));
    assert.equal(publicRoute.status, 403, route);
  }
  const emptyRejected = await empty(new Request('https://example.com/functions/v1/app/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-App-Passphrase': passphrase, Origin: 'https://phone.example.test' },
    body: JSON.stringify(planInput),
  }));
  assert.equal(emptyRejected.status, 403);
  assert.equal(upstreamCalls, 0);
});
