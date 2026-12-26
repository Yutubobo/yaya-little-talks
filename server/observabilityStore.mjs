// Optional, default-off local SQLite persistence for the existing content-free
// observability ledgers. It is local Node only: processes that point at the same
// DB file aggregate together and data survives restart. It is not a distributed
// store, provider bill or source of prompts/utterances/media/IDs/secrets.
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeProviderUsage } from '../shared/providerUsage.mjs';
import { PROVIDER_USAGE_ROUTES } from './providerUsageLedger.mjs';
import {
  LATENCY_ROUTES,
  LATENCY_STAGE_KEYS,
  emptyLatencyRouteWindow,
  latencyStageWindow,
  nearestRankLatencyMs,
  roundLatencyMs,
} from './latencyLedger.mjs';

export const DEFAULT_OBSERVABILITY_DB_PATH = 'observability/.data/observability.sqlite3';
const STAGE_COLUMNS = Object.freeze({
  lexicalMs: 'lexical_ms',
  embeddingMs: 'embedding_ms',
  vectorSqlMs: 'vector_sql_ms',
  rerankMs: 'rerank_ms',
  totalMs: 'total_ms',
});
const DEFAULT_MAX_SAMPLES = 400;
const MAX_DURATION_MS = 10 * 60 * 1000;

function quotaFromRow(row) {
  return {
    calls: Number(row.calls),
    promptTokens: Number(row.prompt_tokens),
    completionTokens: Number(row.completion_tokens),
    totalTokens: Number(row.total_tokens),
    cachedPromptTokens: Number(row.cached_prompt_tokens),
    reasoningTokens: Number(row.reasoning_tokens),
  };
}

function persistenceInfo(writeErrors) {
  return {
    mode: 'sqlite_local',
    durable: true,
    sharedAcrossLocalProcesses: true,
    scope: 'local_node_only',
    writeErrors,
    note: 'Local Node SQLite file shared by local processes configured with the same path; survives restart. Still not distributed/remote aggregation, provider billing, or a place for prompts, utterances, media, IDs or secrets.',
  };
}

export function createPersistentObservabilityLedgers(options = {}) {
  const maxSamples = Number.isInteger(options.maxSamples) && options.maxSamples > 0
    ? Math.min(options.maxSamples, 5000)
    : DEFAULT_MAX_SAMPLES;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const dbPath = resolve(options.cwd || process.cwd(), options.dbPath || DEFAULT_OBSERVABILITY_DB_PATH);
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  let closed = false;
  let providerWriteErrors = 0;
  let latencyWriteErrors = 0;

  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version !== 0 && version !== 1) throw new Error('unsupported_observability_schema_version');
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS observability_provider_usage_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        route TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL,
        completion_tokens INTEGER NOT NULL,
        total_tokens INTEGER NOT NULL,
        cached_prompt_tokens INTEGER NOT NULL,
        reasoning_tokens INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS observability_provider_usage_totals (
        route TEXT PRIMARY KEY,
        calls INTEGER NOT NULL,
        prompt_tokens INTEGER NOT NULL,
        completion_tokens INTEGER NOT NULL,
        total_tokens INTEGER NOT NULL,
        cached_prompt_tokens INTEGER NOT NULL,
        reasoning_tokens INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS observability_latency_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        route TEXT NOT NULL,
        duration_ms REAL NOT NULL,
        error INTEGER NOT NULL,
        lexical_ms REAL,
        embedding_ms REAL,
        vector_sql_ms REAL,
        rerank_ms REAL,
        total_ms REAL
      );
      CREATE TABLE IF NOT EXISTS observability_latency_totals (
        route TEXT PRIMARY KEY,
        samples INTEGER NOT NULL,
        error_count INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS observability_meta (
        key TEXT PRIMARY KEY,
        value TEXT
      );
      PRAGMA user_version = 1;
    `);
    const insertMeta = db.prepare('INSERT OR IGNORE INTO observability_meta (key, value) VALUES (?, ?)');
    for (const [key, value] of [
      ['provider_dropped_samples', '0'],
      ['provider_last_at', null],
      ['latency_total_samples', '0'],
      ['latency_dropped_samples', '0'],
      ['latency_last_at', null],
    ]) insertMeta.run(key, value);
  } catch (error) {
    db.close();
    throw error;
  }

  function isoNow() {
    const current = now();
    return current instanceof Date && !Number.isNaN(current.getTime())
      ? current.toISOString()
      : new Date().toISOString();
  }

  function getMeta(key) {
    const row = db.prepare('SELECT value FROM observability_meta WHERE key = ?').get(key);
    return row?.value ?? null;
  }

  function getMetaInteger(key) {
    const parsed = Number.parseInt(getMeta(key) || '0', 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }

  function setMeta(key, value) {
    db.prepare(`
      INSERT INTO observability_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
  }

  function withTransaction(immediate, task) {
    db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const value = task();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function trimSamples(table, metaKey, overflow) {
    if (overflow <= 0) return;
    db.prepare(`
      DELETE FROM ${table}
      WHERE id IN (SELECT id FROM ${table} ORDER BY id ASC LIMIT ?)
    `).run(overflow);
    setMeta(metaKey, String(getMetaInteger(metaKey) + overflow));
  }

  function recordProviderUsage(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
    if (!PROVIDER_USAGE_ROUTES.includes(input.route)) return false;
    const usage = normalizeProviderUsage(input.usage);
    if (!usage) return false;
    const at = isoNow();
    try {
      withTransaction(true, () => {
        db.prepare(`
          INSERT INTO observability_provider_usage_samples
            (at, route, prompt_tokens, completion_tokens, total_tokens, cached_prompt_tokens, reasoning_tokens)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          at, input.route, usage.promptTokens, usage.completionTokens, usage.totalTokens,
          usage.cachedPromptTokens, usage.reasoningTokens,
        );
        db.prepare(`
          INSERT INTO observability_provider_usage_totals
            (route, calls, prompt_tokens, completion_tokens, total_tokens, cached_prompt_tokens, reasoning_tokens)
          VALUES (?, 1, ?, ?, ?, ?, ?)
          ON CONFLICT(route) DO UPDATE SET
            calls = calls + 1,
            prompt_tokens = prompt_tokens + excluded.prompt_tokens,
            completion_tokens = completion_tokens + excluded.completion_tokens,
            total_tokens = total_tokens + excluded.total_tokens,
            cached_prompt_tokens = cached_prompt_tokens + excluded.cached_prompt_tokens,
            reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens
        `).run(
          input.route, usage.promptTokens, usage.completionTokens, usage.totalTokens,
          usage.cachedPromptTokens, usage.reasoningTokens,
        );
        const count = Number(db.prepare('SELECT COUNT(*) AS count FROM observability_provider_usage_samples').get().count);
        trimSamples('observability_provider_usage_samples', 'provider_dropped_samples', count - maxSamples);
        setMeta('provider_last_at', at);
      });
      return true;
    } catch {
      providerWriteErrors += 1;
      return false;
    }
  }

  function providerUsageSummary() {
    return withTransaction(false, () => {
      const totalRow = db.prepare(`
        SELECT
          COALESCE(SUM(calls), 0) AS calls,
          COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
          COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COALESCE(SUM(cached_prompt_tokens), 0) AS cached_prompt_tokens,
          COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens
        FROM observability_provider_usage_totals
      `).get();
      const totalsByRoute = new Map(db.prepare('SELECT * FROM observability_provider_usage_totals').all()
        .map((row) => [row.route, quotaFromRow(row)]));
      const byRoute = {};
      for (const route of PROVIDER_USAGE_ROUTES) {
        if (totalsByRoute.has(route)) byRoute[route] = { ...totalsByRoute.get(route) };
      }
      const sampleCount = Number(db.prepare(
        'SELECT COUNT(*) AS count FROM observability_provider_usage_samples',
      ).get().count);
      return {
        source: 'provider_usage',
        estimated: false,
        note: 'Successful local/serverless text-tutor, vision or TTS provider responses that included token usage only; no prompts, utterances, images, audio, IDs or estimated tokens are stored. Fallback/error/no-usage calls are not counted.',
        total: quotaFromRow(totalRow),
        byRoute,
        window: {
          maxSamples,
          sampleCount,
          droppedSamples: getMetaInteger('provider_dropped_samples'),
          lastAt: getMeta('provider_last_at'),
        },
        persistence: persistenceInfo(providerWriteErrors),
      };
    });
  }

  function clearProviderUsage() {
    return withTransaction(true, () => {
      db.exec('DELETE FROM observability_provider_usage_samples; DELETE FROM observability_provider_usage_totals;');
      setMeta('provider_dropped_samples', '0');
      setMeta('provider_last_at', null);
    });
  }

  function recordLatency(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
    if (!LATENCY_ROUTES.includes(input.route)) return false;
    if (typeof input.durationMs !== 'number' || !Number.isFinite(input.durationMs)
      || input.durationMs < 0 || input.durationMs > MAX_DURATION_MS) return false;
    if (!Number.isInteger(input.status) || input.status < 100 || input.status > 599) return false;
    const isError = input.status >= 500;
    let stages = null;
    if (input.route === 'knowledge_search' && input.stages && typeof input.stages === 'object'
      && !Array.isArray(input.stages)) {
      const picked = {};
      for (const key of LATENCY_STAGE_KEYS) {
        const value = input.stages[key];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_DURATION_MS) {
          picked[key] = roundLatencyMs(value);
        }
      }
      if (Object.keys(picked).length > 0) stages = picked;
    }
    const at = isoNow();
    try {
      withTransaction(true, () => {
        db.prepare(`
          INSERT INTO observability_latency_samples
            (at, route, duration_ms, error, lexical_ms, embedding_ms, vector_sql_ms, rerank_ms, total_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          at, input.route, input.durationMs, isError ? 1 : 0,
          stages?.lexicalMs ?? null,
          stages?.embeddingMs ?? null,
          stages?.vectorSqlMs ?? null,
          stages?.rerankMs ?? null,
          stages?.totalMs ?? null,
        );
        db.prepare(`
          INSERT INTO observability_latency_totals (route, samples, error_count)
          VALUES (?, 1, ?)
          ON CONFLICT(route) DO UPDATE SET
            samples = samples + 1,
            error_count = error_count + excluded.error_count
        `).run(input.route, isError ? 1 : 0);
        setMeta('latency_total_samples', String(getMetaInteger('latency_total_samples') + 1));
        const count = Number(db.prepare(
          'SELECT COUNT(*) AS count FROM observability_latency_samples',
        ).get().count);
        trimSamples('observability_latency_samples', 'latency_dropped_samples', count - maxSamples);
        setMeta('latency_last_at', at);
      });
      return true;
    } catch {
      latencyWriteErrors += 1;
      return false;
    }
  }

  function latencySummary() {
    return withTransaction(false, () => {
      const totalsByRoute = {};
      for (const row of db.prepare('SELECT route, samples, error_count FROM observability_latency_totals').all()) {
        totalsByRoute[row.route] = { samples: Number(row.samples), errorCount: Number(row.error_count) };
      }
      const rows = db.prepare(`
        SELECT route, duration_ms, error, lexical_ms, embedding_ms, vector_sql_ms, rerank_ms, total_ms
        FROM observability_latency_samples ORDER BY id ASC
      `).all();
      const samples = rows.map((row) => {
        const stages = {};
        for (const key of LATENCY_STAGE_KEYS) {
          const value = row[STAGE_COLUMNS[key]];
          if (value !== null && value !== undefined) stages[key] = Number(value);
        }
        return {
          route: row.route,
          durationMs: Number(row.duration_ms),
          error: Boolean(row.error),
          ...(Object.keys(stages).length > 0 ? { stages } : {}),
        };
      });
      const byRoute = {};
      for (const route of LATENCY_ROUTES) {
        const routeSamples = samples.filter((sample) => sample.route === route);
        if (!routeSamples.length) {
          byRoute[route] = emptyLatencyRouteWindow();
          continue;
        }
        const durations = routeSamples.map((sample) => sample.durationMs).sort((a, b) => a - b);
        byRoute[route] = {
          samples: durations.length,
          errorCount: routeSamples.filter((sample) => sample.error).length,
          p50Ms: nearestRankLatencyMs(durations, 0.5),
          p95Ms: nearestRankLatencyMs(durations, 0.95),
          maxMs: roundLatencyMs(durations[durations.length - 1]),
          meanMs: roundLatencyMs(durations.reduce((sum, value) => sum + value, 0) / durations.length),
        };
      }
      const knowledgeSamples = samples.filter((sample) => sample.route === 'knowledge_search');
      const stages = {
        knowledge_search: Object.fromEntries(LATENCY_STAGE_KEYS.map((key) => [
          key.replace(/Ms$/, ''),
          latencyStageWindow(knowledgeSamples, key),
        ])),
      };
      return {
        source: 'server_latency',
        unit: 'ms',
        measured: true,
        note: 'Wall-clock handler durations measured for knowledge_search and tutor_v2_turn in this local Node deployment; optional knowledge_search stages are copied from the local RAG service real timing_ms when present and are never estimated. No queries, text, IDs or prompts are stored. Bounded local SQLite window (survives restart when this store is enabled); not distributed latency, client/voice/provider/GPU/VRAM latency or a bill.',
        stages,
        totals: {
          samples: getMetaInteger('latency_total_samples'),
          droppedSamples: getMetaInteger('latency_dropped_samples'),
          byRoute: totalsByRoute,
        },
        window: {
          maxSamples,
          sampleCount: samples.length,
          droppedSamples: getMetaInteger('latency_dropped_samples'),
          lastAt: getMeta('latency_last_at'),
          byRoute,
        },
        persistence: persistenceInfo(latencyWriteErrors),
      };
    });
  }

  function clearLatency() {
    return withTransaction(true, () => {
      db.exec('DELETE FROM observability_latency_samples; DELETE FROM observability_latency_totals;');
      setMeta('latency_total_samples', '0');
      setMeta('latency_dropped_samples', '0');
      setMeta('latency_last_at', null);
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return {
    dbPath,
    providerUsage: {
      record: recordProviderUsage,
      summary: providerUsageSummary,
      clear: clearProviderUsage,
    },
    latency: {
      record: recordLatency,
      summary: latencySummary,
      clear: clearLatency,
    },
    close,
  };
}
