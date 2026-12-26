// Local, temporary-process rollback drill for the default-off V2 feature flags.
// This is an engineering smoke on loopback with a temporary SQLite DB. It never
// touches repository/user data, production deployments, real providers or traffic.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { V2_FEATURE_FLAGS } from '../shared/featureFlags.mjs';

const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LEARNER_ID = 'rollback-drill-learner';

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function freePort() {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  if (!address || typeof address !== 'object') {
    reservation.close();
    throw new Error('could_not_allocate_port');
  }
  const port = address.port;
  reservation.close();
  await once(reservation, 'close');
  return port;
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function childEnv({ port, tempDb, enabledFeatures }) {
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    APP_PASSPHRASE: '',
    ADMIN_PASSWORD: '',
    DASHSCOPE_API_KEY: '',
    DASHSCOPE_WORKSPACE_ID: '',
    YAYA_MEMORY_DB_PATH: tempDb,
    YAYA_OBSERVABILITY_DB_PATH: join(dirname(tempDb), 'observability.sqlite3'),
    YAYA_TUTOR_SESSION_DB_PATH: join(dirname(tempDb), 'tutor-sessions.sqlite3'),
    YAYA_KNOWLEDGE_SERVICE_URL: '',
    YAYA_KNOWLEDGE_SERVICE_TOKEN: '',
  };
  const enabled = new Set(enabledFeatures);
  for (const [feature, key] of Object.entries(V2_FEATURE_FLAGS)) {
    env[key] = enabled.has(feature) ? '1' : '0';
  }
  return env;
}

async function startServer({ repoRoot, tempDb, enabledFeatures, port, timeoutMs }) {
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: repoRoot,
    env: childEnv({ port, tempDb, enabledFeatures }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  const collect = (chunk) => { output = `${output}${chunk.toString()}`.slice(-8000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const exited = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill();
    await Promise.race([exited, sleep(2500)]);
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await Promise.race([exited, sleep(1000)]);
    }
  };
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + timeoutMs;
  let config = null;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`server_exited_before_ready: ${output}`);
      }
      try {
        const response = await fetch(`${base}/api/config`);
        if (response.ok) {
          config = await response.json();
          break;
        }
      } catch {
        // Server has not bound yet.
      }
      await sleep(80);
    }
    if (!config) throw new Error(`server_not_ready: ${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
  return { base, child, config, stop, output: () => output };
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
}

function postJson(url, body) {
  return requestJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function allFeatureKeys() {
  return Object.keys(V2_FEATURE_FLAGS);
}

export async function runV2RollbackDrill(options = {}) {
  const repoRoot = resolve(options.repoRoot || DEFAULT_REPO_ROOT);
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs >= 1000 ? options.timeoutMs : 20_000;
  const startedAt = new Date();
  const started = performance.now();
  const checks = [];
  const tempDir = mkdtempSync(join(tmpdir(), 'yaya-v2-rollback-drill-'));
  const tempDb = join(tempDir, 'memory.sqlite3');
  const tempObservabilityDb = join(tempDir, 'observability.sqlite3');
  const tempTutorSessionDb = join(tempDir, 'tutor-sessions.sqlite3');
  let current = null;
  let failure = null;

  const check = (id, ok, detail = '') => {
    checks.push({ id, ok: Boolean(ok), detail });
    if (!ok) throw new Error(`check_failed:${id}`);
  };

  try {
    const keys = allFeatureKeys();

    // Phase 1: every V2 flag is on. Create one temp memory candidate as a data sentinel.
    const firstPort = await freePort();
    current = await startServer({ repoRoot, tempDb, enabledFeatures: keys, port: firstPort, timeoutMs });
    check(
      'v2_config_all_true_before_rollback',
      keys.every((feature) => current.config.v2Features?.[feature] === true),
      `features=${keys.join(',')}`,
    );
    const created = await postJson(`${current.base}/api/memory/candidates`, {
      learnerId: LEARNER_ID,
      candidates: [{
        type: 'profile',
        content: 'rollback drill sentinel',
        structuredData: { drill: 'rollback-sentinel' },
        confidence: 0.8,
        importance: 0.5,
      }],
    });
    check(
      'memory_candidate_created_before_rollback',
      created.status === 200 && created.body?.counts?.created === 1,
      `status=${created.status} created=${created.body?.counts?.created ?? 'n/a'}`,
    );
    check('memory_db_created_in_temp', existsSync(tempDb), 'temporary SQLite file exists after first memory write');
    const summaryBefore = await requestJson(`${current.base}/api/memory/summary?learnerId=${LEARNER_ID}`);
    check(
      'memory_candidate_readable_before_rollback',
      summaryBefore.status === 200 && summaryBefore.body?.total === 1 && summaryBefore.body?.candidates === 1,
      `status=${summaryBefore.status} total=${summaryBefore.body?.total ?? 'n/a'}`,
    );
    const songsOn = await requestJson(`${current.base}/api/songs`);
    check('v2_route_present_before_rollback', songsOn.status === 200, `GET /api/songs status=${songsOn.status}`);
    const realtimeUsageOn = await postJson(`${current.base}/api/realtime/usage`, {
      usage: {
        promptTokens: 7,
        completionTokens: 3,
        totalTokens: 10,
        cachedPromptTokens: 0,
        reasoningTokens: 0,
        textInputTokens: 4,
        audioInputTokens: 3,
        textOutputTokens: 2,
        audioOutputTokens: 1,
      },
    });
    check(
      'realtime_usage_reporting_route_present_before_rollback',
      realtimeUsageOn.status === 202 && realtimeUsageOn.body?.accepted === true,
      `POST /api/realtime/usage status=${realtimeUsageOn.status}`,
    );
    check(
      'observability_db_created_in_temp_before_rollback',
      existsSync(tempObservabilityDb),
      'temporary observability SQLite exists after all V2 flags on',
    );
    check(
      'tutor_session_db_created_in_temp_before_rollback',
      existsSync(tempTutorSessionDb),
      'temporary tutor session SQLite exists after all V2 flags on',
    );
    const dbHashBefore = sha256File(tempDb);
    const observabilityHashBefore = sha256File(tempObservabilityDb);
    await current.stop();
    current = null;
    const tutorSessionHashBefore = sha256File(tempTutorSessionDb);

    // Phase 2: restart with every V2 flag explicitly off. V2 routes must disappear;
    // the temp DB must remain byte-identical; V1 /api/talk must still be registered.
    const secondPort = await freePort();
    current = await startServer({ repoRoot, tempDb, enabledFeatures: [], port: secondPort, timeoutMs });
    check(
      'rollback_config_all_false_after_restart',
      keys.every((feature) => current.config.v2Features?.[feature] === false),
      `features=${keys.join(',')}`,
    );
    const memoryOff = await requestJson(`${current.base}/api/memory/summary?learnerId=${LEARNER_ID}`);
    check('memory_route_absent_after_rollback', memoryOff.status === 404, `status=${memoryOff.status}`);
    const tutorOff = await postJson(`${current.base}/api/teaching/turn`, {
      learnerId: LEARNER_ID, sessionId: 'drill-session', input: { type: 'text', text: 'hi' },
    });
    check('tutor_route_absent_after_rollback', tutorOff.status === 404, `status=${tutorOff.status}`);
    const songsOff = await requestJson(`${current.base}/api/songs`);
    check('songs_route_absent_after_rollback', songsOff.status === 404, `status=${songsOff.status}`);
    const knowledgeOff = await postJson(`${current.base}/api/knowledge/search`, { query: 'drill' });
    check('knowledge_route_absent_after_rollback', knowledgeOff.status === 404, `status=${knowledgeOff.status}`);
    const realtimeUsageOff = await postJson(`${current.base}/api/realtime/usage`, { usage: {} });
    check('realtime_usage_route_absent_after_rollback', realtimeUsageOff.status === 404, `status=${realtimeUsageOff.status}`);
    const obsidianOff = await requestJson(`${current.base}/api/knowledge/sources/obsidian/status`);
    check('obsidian_route_absent_after_rollback', obsidianOff.status === 404, `status=${obsidianOff.status}`);
    check('memory_db_still_exists_after_rollback', existsSync(tempDb), 'temporary SQLite file not deleted');
    check('memory_db_unchanged_while_v2_disabled', sha256File(tempDb) === dbHashBefore, 'temp SQLite sha256 unchanged');
    check(
      'observability_db_unchanged_while_v2_disabled',
      existsSync(tempObservabilityDb) && sha256File(tempObservabilityDb) === observabilityHashBefore,
      'temp observability SQLite remains and sha256 unchanged while flag off',
    );
    check(
      'tutor_session_db_unchanged_while_v2_disabled',
      existsSync(tempTutorSessionDb) && sha256File(tempTutorSessionDb) === tutorSessionHashBefore,
      'temp tutor session SQLite remains and sha256 unchanged while flag off',
    );
    const v1Talk = await postJson(`${current.base}/api/talk`, {});
    check(
      'v1_talk_route_still_registered_without_provider',
      v1Talk.status === 503,
      `status=${v1Talk.status} (route present; intentionally missing provider config, not a real-model reply)`,
    );
    check(
      'v1_config_fields_still_present',
      typeof current.config.configured === 'boolean'
        && typeof current.config.realtimeModel === 'string'
        && current.config.v2Features !== null,
      'configured/realtimeModel/v2Features remain in /api/config',
    );
    await current.stop();
    current = null;

    // Phase 3: re-enable only memory on the same temp DB. Data must still be there.
    const thirdPort = await freePort();
    current = await startServer({ repoRoot, tempDb, enabledFeatures: ['memory'], port: thirdPort, timeoutMs });
    check(
      'restore_only_memory_flag_is_true',
      current.config.v2Features?.memory === true
        && keys.filter((feature) => feature !== 'memory').every((feature) => current.config.v2Features?.[feature] === false),
      'only memory=true; all other V2 flags false',
    );
    const summaryAfter = await requestJson(`${current.base}/api/memory/summary?learnerId=${LEARNER_ID}`);
    check(
      'memory_data_survived_rollback_restart',
      summaryAfter.status === 200 && summaryAfter.body?.total === 1 && summaryAfter.body?.candidates === 1,
      `status=${summaryAfter.status} total=${summaryAfter.body?.total ?? 'n/a'}`,
    );
    await current.stop();
    current = null;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    if (current) {
      try { await current.stop(); } catch { /* best effort */ }
    }
    try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* temp cleanup best effort */ }
  }

  const ok = !failure && checks.length > 0 && checks.every((item) => item.ok);
  return {
    ok,
    scope: 'local-temporary-process rollback drill; not production deployment, traffic cutover, real provider or real user-data acceptance',
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    node: process.version,
    checks,
    error: failure,
    temporaryDataCleaned: !existsSync(tempDir),
    limitations: [
      '临时回环端口、临时 SQLite 与临时进程的开关/重启演练；不证明生产发布、金丝雀/流量切换、跨实例配置中心或恢复耗时 SLA。',
      'V1 /api/talk 仅验证路由仍在、无 provider 配置时返回 503；没有调用真实百炼/Realtime，也没有真实用户数据。',
      '不验证远端 CI、真实账单/价格、GPU/显存、语音首响应或真实供应商延迟；演练不读写仓库业务数据，临时目录结束时清理。',
    ],
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = await runV2RollbackDrill();
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
