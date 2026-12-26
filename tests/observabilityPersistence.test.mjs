import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { V2_FEATURE_FLAGS, isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { createPersistentObservabilityLedgers } from '../server/observabilityStore.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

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
    DASHSCOPE_API_KEY: '',
    DASHSCOPE_WORKSPACE_ID: '',
    YAYA_MEMORY_DB_PATH: '',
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
    } catch {}
    await delay(100);
  }
  if (child.exitCode === null) child.kill();
  throw new Error('test server did not become ready: ' + output.slice(-1000));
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
  assert.equal(login.status, 200, 'admin login should succeed in the integration test');
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || '';
  assert.ok(cookie);
  const response = await fetch(`${base}/api/admin/overview`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  return response.json();
}

async function tutorTurn(base, sessionId) {
  const response = await fetch(`${base}/api/teaching/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      learnerId: 'observability-persistence-test',
      sessionId,
      input: { type: 'text', text: '教我 apple' },
      mode: 'interactive',
      context: {
        courseId: 'demo-course',
        ageMonths: 30,
        concepts: [{ conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } }],
        retrieval: { enabled: false },
      },
    }),
  });
  assert.equal(response.status, 200);
}

test('persistent local observability ledgers survive reopen, aggregate across local connections and keep bounded content-free windows', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'yaya-observability-store-'));
  const dbPath = join(root, 'observability.sqlite3');
  const stores = [];
  t.after(() => {
    for (const store of stores) {
      try { store.close(); } catch {}
    }
    rmSync(root, { recursive: true, force: true });
  });
  let tick = 0;
  const now = () => new Date(Date.parse('2026-12-26T12:00:00.000Z') + tick++ * 1000);
  const open = () => {
    const store = createPersistentObservabilityLedgers({ dbPath, maxSamples: 2, now });
    stores.push(store);
    return store;
  };
  const store = open();
  const provider = store.providerUsage;
  const latency = store.latency;

  assert.equal(provider.record({ route: 'unknown', usage: { prompt_tokens: 100, completion_tokens: 20 } }), false);
  assert.equal(provider.record({ route: 'talk', usage: { prompt_tokens: 100 } }), false);
  assert.equal(provider.record({ route: 'plan', usage: { estimatedPromptTokens: 50, providerCalls: 0 } }), false);
  assert.equal(provider.record({
    route: 'plan',
    prompt: 'SECRET_CHILD_UTTERANCE',
    childUtterance: 'SECRET_CHILD_UTTERANCE',
    usage: {
      prompt_tokens: 100, completion_tokens: 20, total_tokens: 120,
      prompt_tokens_details: { cached_tokens: 40 },
    },
  }), true);
  assert.equal(provider.record({
    route: 'chat',
    usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 },
  }), true);
  assert.equal(provider.record({
    route: 'chat',
    usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35, completion_tokens_details: { reasoning_tokens: 2 } },
  }), true);
  let summary = provider.summary();
  assert.equal(summary.source, 'provider_usage');
  assert.equal(summary.estimated, false);
  assert.deepEqual(summary.total, {
    calls: 3, promptTokens: 180, completionTokens: 35, totalTokens: 215, cachedPromptTokens: 40, reasoningTokens: 2,
  });
  assert.deepEqual(summary.byRoute.plan, {
    calls: 1, promptTokens: 100, completionTokens: 20, totalTokens: 120, cachedPromptTokens: 40, reasoningTokens: 0,
  });
  assert.deepEqual(summary.byRoute.chat, {
    calls: 2, promptTokens: 80, completionTokens: 15, totalTokens: 95, cachedPromptTokens: 0, reasoningTokens: 2,
  });
  assert.deepEqual(summary.window, {
    maxSamples: 2, sampleCount: 2, droppedSamples: 1, lastAt: '2026-12-26T12:00:02.000Z',
  });
  assert.equal(summary.persistence.mode, 'sqlite_local');
  assert.equal(summary.persistence.durable, true);
  assert.equal(summary.persistence.sharedAcrossLocalProcesses, true);
  assert.equal(summary.persistence.scope, 'local_node_only');
  assert.equal(summary.persistence.writeErrors, 0);

  assert.equal(latency.record({ route: 'plan', status: 200, durationMs: 10 }), false);
  assert.equal(latency.record({ route: 'knowledge_search', status: 200, durationMs: Number.NaN }), false);
  assert.equal(latency.record({ route: 'knowledge_search', status: 200, durationMs: -1 }), false);
  assert.equal(latency.record({ route: 'knowledge_search', status: 99, durationMs: 10 }), false);
  assert.equal(latency.record({
    route: 'knowledge_search', status: 200, durationMs: 10,
    stages: { lexicalMs: 1, embeddingMs: 2, rerankMs: -1, totalMs: 3 },
  }), true);
  assert.equal(latency.record({
    route: 'knowledge_search', status: 503, durationMs: 20,
    stages: { lexicalMs: 3, rerankMs: -5, embeddingMs: '2', totalMs: 5 },
  }), true);
  assert.equal(latency.record({ route: 'knowledge_search', status: 200, durationMs: 30 }), true);
  assert.equal(latency.record({
    route: 'knowledge_search', status: 200, durationMs: 40,
    stages: { lexicalMs: 4, totalMs: 6 },
  }), true);
  let latencySummary = latency.summary();
  assert.equal(latencySummary.source, 'server_latency');
  assert.equal(latencySummary.unit, 'ms');
  assert.equal(latencySummary.measured, true);
  assert.equal(latencySummary.totals.samples, 4);
  assert.equal(latencySummary.totals.droppedSamples, 2);
  assert.deepEqual(latencySummary.totals.byRoute.knowledge_search, { samples: 4, errorCount: 1 });
  assert.equal(latencySummary.window.maxSamples, 2);
  assert.equal(latencySummary.window.sampleCount, 2);
  assert.equal(latencySummary.window.droppedSamples, 2);
  assert.equal(latencySummary.window.lastAt, '2026-12-26T12:00:06.000Z');
  assert.deepEqual(latencySummary.window.byRoute.knowledge_search, {
    samples: 2, errorCount: 0, p50Ms: 30, p95Ms: 40, maxMs: 40, meanMs: 35,
  });
  assert.deepEqual(latencySummary.window.byRoute.tutor_v2_turn, {
    samples: 0, errorCount: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null,
  });
  assert.deepEqual(latencySummary.stages.knowledge_search.lexical, {
    samples: 1, p50Ms: 4, p95Ms: 4, maxMs: 4, meanMs: 4,
  });
  assert.deepEqual(latencySummary.stages.knowledge_search.embedding, {
    samples: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null,
  });
  assert.equal(latencySummary.persistence.mode, 'sqlite_local');

  const database = new DatabaseSync(dbPath);
  const serializedRows = ['observability_provider_usage_samples', 'observability_provider_usage_totals',
    'observability_latency_samples', 'observability_latency_totals', 'observability_meta']
    .map((table) => JSON.stringify(database.prepare(`SELECT * FROM ${table}`).all())).join('\n');
  database.close();
  assert.equal(serializedRows.includes('SECRET_CHILD_UTTERANCE'), false);
  assert.equal(JSON.stringify(summary).includes('SECRET_CHILD_UTTERANCE'), false);
  assert.equal(JSON.stringify(latencySummary).includes('SECRET_CHILD_UTTERANCE'), false);

  // Close and reopen the same local file: totals + bounded window survive restart.
  store.close();
  const reopened = open();
  summary = reopened.providerUsage.summary();
  assert.equal(summary.total.calls, 3);
  assert.equal(summary.window.sampleCount, 2);
  assert.equal(summary.window.droppedSamples, 1);
  latencySummary = reopened.latency.summary();
  assert.equal(latencySummary.totals.samples, 4);
  assert.equal(latencySummary.window.sampleCount, 2);

  // A second independent connection sharing the DB file is a local multi-process analog.
  const other = open();
  assert.equal(other.providerUsage.summary().total.calls, 3);
  assert.equal(other.providerUsage.record({
    route: 'talk',
    usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
  }), true);
  assert.equal(other.latency.record({ route: 'tutor_v2_turn', status: 200, durationMs: 7 }), true);
  assert.equal(reopened.providerUsage.summary().total.calls, 4);
  assert.equal(reopened.providerUsage.summary().byRoute.talk.totalTokens, 15);
  assert.deepEqual(reopened.latency.summary().totals.byRoute.tutor_v2_turn, { samples: 1, errorCount: 0 });
  assert.equal(reopened.latency.summary().window.byRoute.tutor_v2_turn.samples, 1);

  reopened.providerUsage.clear();
  reopened.latency.clear();
  assert.equal(other.providerUsage.summary().total.calls, 0);
  assert.deepEqual(other.providerUsage.summary().byRoute, {});
  assert.equal(other.providerUsage.summary().window.lastAt, null);
  assert.equal(other.latency.summary().totals.samples, 0);
  assert.deepEqual(other.latency.summary().totals.byRoute, {});
  assert.equal(other.latency.summary().window.lastAt, null);
});

test('observabilityStore flag is default-off and the Node server only opens the SQLite file after explicit opt-in, then retains latency after restart', { timeout: 60_000 }, async (t) => {
  assert.equal(isV2FeatureEnabled('observabilityStore', {}), false);
  assert.equal(isV2FeatureEnabled('observabilityStore', { YAYA_OBSERVABILITY_STORE_V2_ENABLED: '0' }), false);
  assert.equal(isV2FeatureEnabled('observabilityStore', { YAYA_OBSERVABILITY_STORE_V2_ENABLED: '1' }), true);
  const root = mkdtempSync(join(tmpdir(), 'yaya-observability-server-'));
  const dbPath = join(root, 'observability.sqlite3');
  const adminPassword = 'observability-test-admin-password';
  let server = null;
  t.after(async () => {
    await stopServer(server);
    rmSync(root, { recursive: true, force: true });
  });
  const envBase = {
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_OBSERVABILITY_DB_PATH: dbPath,
    ADMIN_PASSWORD: adminPassword,
  };

  let port = await freePort();
  server = await startServer(port, {
    ...envBase,
    YAYA_OBSERVABILITY_STORE_V2_ENABLED: '0',
  });
  let config = await (await fetch(`${server.base}/api/config`)).json();
  assert.equal(config.v2Features.tutor, true);
  assert.equal(config.v2Features.observabilityStore, false);
  await tutorTurn(server.base, 'observability-off');
  let overview = await adminOverview(server.base, adminPassword);
  assert.equal(overview.serverLatency.totals.samples >= 1, true);
  assert.equal(overview.serverLatency.persistence, undefined);
  assert.equal(overview.providerUsage.persistence, undefined);
  assert.equal(existsSync(dbPath), false, 'default-off store must not create its SQLite file');
  await stopServer(server);
  server = null;

  port = await freePort();
  server = await startServer(port, {
    ...envBase,
    YAYA_OBSERVABILITY_STORE_V2_ENABLED: '1',
  });
  config = await (await fetch(`${server.base}/api/config`)).json();
  assert.equal(config.v2Features.observabilityStore, true);
  assert.equal(existsSync(dbPath), true);
  await tutorTurn(server.base, 'observability-on');
  overview = await adminOverview(server.base, adminPassword);
  assert.equal(overview.serverLatency.persistence.mode, 'sqlite_local');
  assert.equal(overview.serverLatency.persistence.durable, true);
  assert.equal(overview.providerUsage.persistence.mode, 'sqlite_local');
  assert.equal(overview.serverLatency.totals.samples, 1);
  assert.equal(overview.serverLatency.window.sampleCount, 1);
  const latencyBeforeRestart = overview.serverLatency.totals.samples;
  const lastAt = overview.serverLatency.window.lastAt;
  assert.equal(typeof lastAt, 'string');
  await stopServer(server);
  server = null;

  port = await freePort();
  server = await startServer(port, {
    ...envBase,
    YAYA_OBSERVABILITY_STORE_V2_ENABLED: '1',
  });
  overview = await adminOverview(server.base, adminPassword);
  assert.equal(overview.serverLatency.persistence.mode, 'sqlite_local');
  assert.equal(overview.serverLatency.totals.samples, latencyBeforeRestart);
  assert.equal(overview.serverLatency.window.lastAt, lastAt);
  assert.equal(overview.serverLatency.window.byRoute.tutor_v2_turn.samples >= 1, true);
  assert.equal(JSON.stringify(overview).includes(adminPassword), false);
  await stopServer(server);
  server = null;
});
