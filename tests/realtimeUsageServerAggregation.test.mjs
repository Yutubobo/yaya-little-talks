import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { V2_FEATURE_FLAGS, isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { buildRealtimeUsageReport, validateRealtimeUsageReport } from '../shared/realtimeUsageV2.ts';
import { createRealtimeClientUsageLedger } from '../server/realtimeClientUsageLedger.mjs';
import { reportRealtimeUsage } from '../src/lib/realtimeUsageReporting.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const rawUsage = {
  input_tokens: 100,
  output_tokens: 40,
  total_tokens: 140,
  input_token_details: { cached_tokens: 20, text_tokens: 25, audio_tokens: 75 },
  output_token_details: { text_tokens: 15, audio_tokens: 25 },
  transcript: 'private child utterance not for reports',
  audio: 'private audio bytes not for reports',
  responseId: 'private-response-id-not-for-reports',
};
const canonical = {
  promptTokens: 100,
  completionTokens: 40,
  totalTokens: 140,
  cachedPromptTokens: 20,
  reasoningTokens: 0,
  textInputTokens: 25,
  audioInputTokens: 75,
  textOutputTokens: 15,
  audioOutputTokens: 25,
};

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function childEnv(port, overrides) {
  const env = { ...process.env };
  for (const key of Object.values(V2_FEATURE_FLAGS)) env[key] = '0';
  return {
    ...env,
    PORT: String(port),
    HOST: '127.0.0.1',
    APP_PASSPHRASE: '',
    ADMIN_PASSWORD: '',
    DASHSCOPE_API_KEY: '',
    DASHSCOPE_WORKSPACE_ID: '',
    YAYA_MEMORY_DB_PATH: '',
    YAYA_OBSERVABILITY_DB_PATH: '',
    ...overrides,
  };
}

async function startServer(port, overrides) {
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: repoRoot,
    env: childEnv(port, overrides),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${base}/api/config`);
      if (response.ok) return { child, base, output: () => output };
    } catch { /* not ready yet */ }
    await delay(100);
  }
  if (child.exitCode === null) child.kill();
  throw new Error(`test server did not become ready: ${output.slice(-1200)}`);
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null) return;
  const exited = once(server.child, 'exit');
  server.child.kill();
  await Promise.race([exited, delay(3000)]);
  if (server.child.exitCode === null) {
    server.child.kill('SIGKILL');
    await Promise.race([once(server.child, 'exit'), delay(1000)]);
  }
}

async function adminOverview(base, password) {
  const login = await fetch(`${base}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password }),
  });
  assert.equal(login.status, 200, 'admin login should succeed in integration test');
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || '';
  assert.ok(cookie);
  const response = await fetch(`${base}/api/admin/overview`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  return response.json();
}

test('Realtime client report builder strips content and the server ledger stays bounded and explicitly unverified', () => {
  assert.equal(isV2FeatureEnabled('realtimeUsageReporting', {}), false);
  const report = buildRealtimeUsageReport(rawUsage);
  assert.deepEqual(report, canonical);
  assert.equal(Object.isFrozen(report), true);
  assert.deepEqual(Object.keys(report).sort(), Object.keys(canonical).sort());
  const serialized = JSON.stringify(report);
  for (const forbidden of [
    'private child utterance', 'private audio bytes', 'private-response-id',
    'transcript', 'audio"', 'responseId', 'source',
  ]) assert.equal(serialized.includes(forbidden), false);
  assert.deepEqual(validateRealtimeUsageReport(canonical), canonical);
  assert.equal(validateRealtimeUsageReport({ ...canonical, transcript: 'extra field must fail' }), null);
  assert.equal(validateRealtimeUsageReport({ ...canonical, source: 'trusted_bill' }), null);
  assert.equal(validateRealtimeUsageReport({ promptTokens: -1, completionTokens: 4, totalTokens: 3 }), null);
  assert.equal(validateRealtimeUsageReport({ estimatedPromptTokens: 100, providerCalls: 0 }), null);

  let tick = 0;
  const ledger = createRealtimeClientUsageLedger({
    maxSamples: 2,
    now: () => new Date(Date.parse('2026-12-26T13:00:00.000Z') + (tick++) * 1000),
  });
  const second = {
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    cachedPromptTokens: 0,
    reasoningTokens: 1,
    textInputTokens: 4,
    audioInputTokens: 6,
    textOutputTokens: 2,
    audioOutputTokens: 3,
  };
  assert.equal(ledger.record(report), true);
  assert.equal(ledger.record({ ...report, transcript: 'must be rejected' }), false);
  assert.equal(ledger.record(second), true);
  assert.equal(ledger.record(second), true);
  const summary = ledger.summary();
  assert.equal(summary.source, 'realtime_client_reported_usage');
  assert.equal(summary.reportedBy, 'browser_client');
  assert.equal(summary.verified, false);
  assert.equal(summary.serverVerified, false);
  assert.equal(summary.estimated, false);
  assert.equal(summary.billable, false);
  assert.deepEqual(summary.total, {
    calls: 3,
    promptTokens: 120,
    completionTokens: 50,
    totalTokens: 170,
    cachedPromptTokens: 20,
    reasoningTokens: 2,
    textInputTokens: 33,
    audioInputTokens: 87,
    textOutputTokens: 19,
    audioOutputTokens: 31,
  });
  assert.deepEqual(summary.window, {
    maxSamples: 2,
    sampleCount: 2,
    droppedSamples: 1,
    lastAt: '2026-12-26T13:00:02.000Z',
  });
  assert.equal(summary.byRoute, undefined);
  const { note: _summaryNote, ...summaryData } = summary;
  const summaryJson = JSON.stringify(summaryData);
  for (const forbidden of ['private child utterance', 'private audio bytes', 'private-response-id', 'transcript', 'prompt text']) {
    assert.equal(summaryJson.includes(forbidden), false);
  }
  ledger.clear();
  assert.equal(ledger.summary().total.calls, 0);
  assert.equal(ledger.summary().window.sampleCount, 0);
  assert.equal(ledger.summary().window.lastAt, null);
});

test('client Realtime usage report helper sends only canonical counts and fails closed without throwing', async () => {
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ accepted: true }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  assert.equal(await reportRealtimeUsage(rawUsage, okFetch), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/realtime/usage');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.keepalive, true);
  assert.deepEqual(JSON.parse(calls[0].init.body), { usage: canonical });
  const headers = new Headers(calls[0].init.headers);
  assert.match(headers.get('content-type') || '', /^application\/json/i);
  const sent = JSON.stringify(calls[0].init.body);
  for (const forbidden of ['private child utterance', 'private audio bytes', 'private-response-id', 'transcript', 'responseId']) {
    assert.equal(sent.includes(forbidden), false);
  }
  assert.equal(await reportRealtimeUsage({ input_tokens: 100 }, okFetch), false);
  assert.equal(calls.length, 1);
  assert.equal(await reportRealtimeUsage(rawUsage, async () => new Response('{}', { status: 500 })), false);
  assert.equal(await reportRealtimeUsage(rawUsage, async () => { throw new Error('network down'); }), false);
});

test('Node Realtime usage reporting is default-off and requires both capture and reporting flags', { timeout: 60_000 }, async (t) => {
  let server = null;
  t.after(async () => { await stopServer(server); });

  let port = await freePort();
  server = await startServer(port, {});
  let config = await (await fetch(`${server.base}/api/config`)).json();
  assert.equal(config.v2Features.realtimeUsage, false);
  assert.equal(config.v2Features.realtimeUsageReporting, false);
  let response = await fetch(`${server.base}/api/realtime/usage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: server.base },
    body: JSON.stringify({ usage: canonical }),
  });
  assert.equal(response.status, 404);
  await stopServer(server);
  server = null;

  port = await freePort();
  server = await startServer(port, { YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED: '1' });
  config = await (await fetch(`${server.base}/api/config`)).json();
  assert.equal(config.v2Features.realtimeUsage, false);
  assert.equal(config.v2Features.realtimeUsageReporting, true);
  response = await fetch(`${server.base}/api/realtime/usage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: server.base },
    body: JSON.stringify({ usage: canonical }),
  });
  assert.equal(response.status, 404, 'reporting alone must not enable the server route');
  await stopServer(server);
  server = null;
});

test('Node Realtime usage reporting enforces request boundaries and exposes only a separate unverified admin summary', { timeout: 60_000 }, async (t) => {
  const adminPassword = 'realtime-report-test-admin-password';
  const appPassphrase = 'realtime-report-test-app-passphrase-2026';
  let server = null;
  t.after(async () => { await stopServer(server); });
  const port = await freePort();
  server = await startServer(port, {
    YAYA_REALTIME_USAGE_V2_ENABLED: '1',
    YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED: '1',
    ADMIN_PASSWORD: adminPassword,
    APP_PASSPHRASE: appPassphrase,
  });
  const config = await (await fetch(`${server.base}/api/config`)).json();
  assert.equal(config.v2Features.realtimeUsage, true);
  assert.equal(config.v2Features.realtimeUsageReporting, true);
  assert.equal(config.passphraseRequired, true);

  const headers = {
    'Content-Type': 'application/json',
    Origin: server.base,
    'X-App-Passphrase': appPassphrase,
  };
  const post = (body, extraHeaders = {}) => fetch(`${server.base}/api/realtime/usage`, {
    method: 'POST',
    headers: { ...headers, ...extraHeaders },
    body: JSON.stringify(body),
  });

  let response = await fetch(`${server.base}/api/realtime/usage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: server.base },
    body: JSON.stringify({ usage: canonical }),
  });
  assert.equal(response.status, 401, 'missing app passphrase must not write reports');
  response = await post({ usage: canonical }, { Origin: 'http://cross-origin.invalid' });
  assert.equal(response.status, 403, 'cross-origin reports must be rejected');
  response = await post({ usage: canonical });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true });

  response = await post({ usage: { ...canonical, transcript: 'forbidden transcript field' } });
  assert.equal(response.status, 400);
  response = await post({ usage: canonical, responseId: 'forbidden-response-id' });
  assert.equal(response.status, 400);
  response = await post({ usage: { promptTokens: -1, completionTokens: 4, totalTokens: 3 } });
  assert.equal(response.status, 400);
  response = await post({ usage: canonical, padding: 'x'.repeat(5000) });
  assert.equal(response.status, 413);

  let overviewResponse = await fetch(`${server.base}/api/admin/overview`);
  assert.equal(overviewResponse.status, 401, 'admin summary requires the admin session');
  const overview = await adminOverview(server.base, adminPassword);
  assert.equal(overview.providerUsage.total.calls, 0, 'client-reported Realtime usage must not enter verified Provider Usage');
  assert.deepEqual(overview.realtimeClientUsage.total, {
    calls: 1,
    promptTokens: 100,
    completionTokens: 40,
    totalTokens: 140,
    cachedPromptTokens: 20,
    reasoningTokens: 0,
    textInputTokens: 25,
    audioInputTokens: 75,
    textOutputTokens: 15,
    audioOutputTokens: 25,
  });
  assert.equal(overview.realtimeClientUsage.source, 'realtime_client_reported_usage');
  assert.equal(overview.realtimeClientUsage.reportedBy, 'browser_client');
  assert.equal(overview.realtimeClientUsage.verified, false);
  assert.equal(overview.realtimeClientUsage.serverVerified, false);
  assert.equal(overview.realtimeClientUsage.estimated, false);
  assert.equal(overview.realtimeClientUsage.billable, false);
  assert.equal(overview.realtimeClientUsage.window.sampleCount, 1);
  assert.equal(overview.realtimeClientUsage.window.droppedSamples, 0);
  assert.equal(typeof overview.realtimeClientUsage.window.lastAt, 'string');
  const rawOverview = JSON.stringify(overview);
  for (const forbidden of [
    adminPassword, appPassphrase, 'private child utterance not for reports',
    'private audio bytes not for reports', 'private-response-id-not-for-reports',
    'forbidden transcript field', 'forbidden-response-id',
  ]) assert.equal(rawOverview.includes(forbidden), false);
  await stopServer(server);
  server = null;
});
