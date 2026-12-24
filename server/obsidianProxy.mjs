// Feature-flagged local Obsidian status and manual incremental indexing adapter.
// It reads the existing POC SQLite status read-only and delegates indexing to
// the already-tested `python -m rag_poc obsidian` CLI. No indexing logic is
// duplicated here, and the browser never receives a local Vault/DB path.
import { spawn as nodeSpawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isV2FeatureEnabled } from '../shared/featureFlags.mjs';

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_LIST_ITEMS = 20;
const DEVICE_PATTERN = /^(auto|cpu|cuda(?::\d{1,2})?)$/;

function errorBody(code, message) {
  return { error: { code, message } };
}

function response(status, body) {
  return { status, body };
}

function parseDirList(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return text.split(/[,;]/).map((item) => item.trim()).filter(Boolean);
}

function normalizeRelativeDir(value, allowDot) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw) return allowDot ? '.' : null;
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  const cleaned = raw.replace(/\/+$/, '');
  if (!cleaned || cleaned === '.') return allowDot ? '.' : null;
  const parts = cleaned.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

function normalizeDirList(value, { requireOne, allowDot }) {
  if (!Array.isArray(value) || value.length > 20) return null;
  const normalized = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 240) return null;
    const dir = normalizeRelativeDir(item, allowDot);
    if (!dir) return null;
    if (!normalized.includes(dir)) normalized.push(dir);
  }
  if (requireOne && normalized.length === 0) return null;
  return normalized;
}

function readConfig(getEnv, options) {
  const enabled = isV2FeatureEnabled('obsidian', {
    YAYA_OBSIDIAN_V2_ENABLED: getEnv('YAYA_OBSIDIAN_V2_ENABLED'),
  });
  const cwd = resolve(options.cwd || process.cwd());
  const rawVault = String(getEnv('YAYA_OBSIDIAN_VAULT_PATH') || '').trim();
  const rawIncludes = parseDirList(getEnv('YAYA_OBSIDIAN_INCLUDE_DIRS'));
  const rawExcludes = parseDirList(getEnv('YAYA_OBSIDIAN_EXCLUDE_DIRS'));
  const includeDirs = normalizeDirList(rawIncludes, { requireOne: true, allowDot: true });
  const excludeDirs = rawExcludes === null
    ? null
    : normalizeDirList(rawExcludes, { requireOne: false, allowDot: false });
  const rawDb = String(getEnv('YAYA_OBSIDIAN_DB_PATH') || '').trim();
  const dbPath = resolve(cwd, rawDb || 'rag_poc/.data/obsidian.sqlite3');
  const rawTimeout = Number(getEnv('YAYA_OBSIDIAN_INDEX_TIMEOUT_MS') || DEFAULT_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(60 * 60 * 1000, Math.max(10, Math.round(rawTimeout)))
    : DEFAULT_TIMEOUT_MS;
  const rawDevice = String(getEnv('YAYA_OBSIDIAN_DEVICE') || 'auto').trim();
  const device = DEVICE_PATTERN.test(rawDevice) ? rawDevice : 'auto';
  const vaultPath = rawVault ? resolve(cwd, rawVault) : '';
  let vaultId = null;
  let vaultExists = false;
  if (vaultPath && existsSync(vaultPath)) {
    try {
      if (statSync(vaultPath).isDirectory()) {
        vaultExists = true;
        const real = realpathSync.native(vaultPath).replace(/\\/g, '/').toLowerCase();
        vaultId = `vault-${createHash('sha256').update(real, 'utf8').digest('hex').slice(0, 12)}`;
      }
    } catch {
      vaultExists = false;
    }
  }
  const rawPython = String(getEnv('YAYA_OBSIDIAN_PYTHON') || '').trim();
  const localPython = process.platform === 'win32'
    ? resolve(cwd, '.venv-rag-poc/Scripts/python.exe')
    : resolve(cwd, '.venv-rag-poc/bin/python');
  const python = rawPython || (existsSync(localPython) ? localPython : 'python');
  const configured = Boolean(vaultPath && vaultExists && includeDirs && excludeDirs !== null);
  let configIssue = null;
  if (!rawVault) configIssue = 'missing_vault';
  else if (!vaultExists) configIssue = 'vault_not_found';
  else if (!includeDirs) configIssue = 'invalid_include_dirs';
  else if (excludeDirs === null) configIssue = 'invalid_exclude_dirs';
  return {
    enabled,
    configured,
    configIssue,
    vaultPath,
    vaultId,
    vaultExists,
    includeDirs: includeDirs || [],
    excludeDirs: excludeDirs || [],
    dbPath,
    python,
    device,
    timeoutMs,
  };
}

function safeIso(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function safeErrorText(value, config) {
  if (typeof value !== 'string') return null;
  let text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!text) return null;
  for (const path of [config.vaultPath, config.vaultPath.replace(/\\/g, '/')]) {
    if (!path) continue;
    text = text.split(path).join('[vault]');
  }
  return text.slice(0, 300);
}

function parseJsonList(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function readDatabaseStatus(config) {
  const base = {
    databaseReady: false,
    databaseIssue: null,
    schemaVersion: null,
    activeGeneration: null,
    vaults: [],
  };
  if (!existsSync(config.dbPath)) return { ...base, databaseIssue: 'missing' };
  let db;
  try {
    db = new DatabaseSync(config.dbPath, { readOnly: true });
    const tableExists = (name) => Boolean(db.prepare(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(name));
    if (!tableExists('meta') || !tableExists('obsidian_vaults') || !tableExists('obsidian_notes')) {
      return { ...base, databaseIssue: 'schema_missing' };
    }
    const metaRows = db.prepare('SELECT key, value FROM meta WHERE key IN (?, ?, ?)').all(
      'schema_version', 'active_generation_id', 'embedding_dimension',
    );
    const meta = Object.fromEntries(metaRows.map((row) => [String(row.key), String(row.value)]));
    const vaultRows = db.prepare(
      'SELECT * FROM obsidian_vaults ORDER BY vault_id',
    ).all();
    const vaults = vaultRows.map((row) => {
      const counts = {};
      const noteRows = db.prepare(
        'SELECT status, COUNT(*) AS count FROM obsidian_notes WHERE vault_id = ? GROUP BY status',
      ).all(row.vault_id);
      for (const item of noteRows) counts[String(item.status)] = Number(item.count) || 0;
      return {
        vaultId: String(row.vault_id),
        includeDirs: parseJsonList(row.include_dirs),
        excludeDirs: parseJsonList(row.exclude_dirs),
        lastSyncAt: safeIso(row.last_sync_at),
        lastStatus: typeof row.last_status === 'string' ? row.last_status : 'unknown',
        lastError: safeErrorText(row.last_error, config),
        noteCount: Object.values(counts).reduce((sum, count) => sum + count, 0),
        noteStatusCounts: counts,
      };
    });
    let activeGeneration = null;
    if (meta.active_generation_id && tableExists('index_generations')) {
      const generation = db.prepare(
        'SELECT * FROM index_generations WHERE generation_id = ?',
      ).get(meta.active_generation_id);
      if (generation) {
        let obsidianSourceCount = 0;
        let obsidianChunkCount = 0;
        if (tableExists('sources') && tableExists('chunks')) {
          const counts = db.prepare(
            `SELECT COUNT(DISTINCT c.source_id) AS source_count, COUNT(*) AS chunk_count
               FROM chunks c JOIN sources s ON s.source_id = c.source_id
              WHERE c.generation_id = ? AND s.kind = 'obsidian'`,
          ).get(meta.active_generation_id);
          obsidianSourceCount = Number(counts?.source_count) || 0;
          obsidianChunkCount = Number(counts?.chunk_count) || 0;
        }
        activeGeneration = {
          generationId: String(generation.generation_id),
          createdAt: safeIso(generation.created_at),
          sourceCount: Number(generation.source_count) || 0,
          chunkCount: Number(generation.chunk_count) || 0,
          obsidianSourceCount,
          obsidianChunkCount,
        };
      }
    }
    return {
      databaseReady: true,
      databaseIssue: null,
      schemaVersion: meta.schema_version || null,
      activeGeneration,
      vaults,
    };
  } catch {
    return { ...base, databaseIssue: 'unreadable' };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failures for a read-only status connection.
    }
  }
}

function sanitizeRelativeList(value, maxItems = MAX_LIST_ITEMS) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string').slice(0, maxItems);
}

function summarizeSkipped(value, maxItems = MAX_LIST_ITEMS) {
  if (!Array.isArray(value)) return [];
  const items = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.path !== 'string' || typeof item.reason !== 'string') continue;
    items.push({ path: item.path.slice(0, 500), reason: item.reason.slice(0, 80) });
    if (items.length >= maxItems) break;
  }
  return items;
}

function summarizeResult(value) {
  const number = (field) => (Number.isFinite(Number(value[field])) ? Number(value[field]) : 0);
  return {
    vaultId: typeof value.vault_id === 'string' ? value.vault_id : null,
    activeNotes: number('active_notes'),
    added: number('added'),
    updated: number('updated'),
    unchanged: number('unchanged'),
    removed: number('removed'),
    chunkCount: number('chunk_count'),
    embeddedChunkCount: number('embedded_chunk_count'),
    reusedVectorCount: number('reused_vector_count'),
    generationId: typeof value.generation_id === 'string' ? value.generation_id : null,
    addedNotes: sanitizeRelativeList(value.added_notes),
    updatedNotes: sanitizeRelativeList(value.updated_notes),
    removedNotes: sanitizeRelativeList(value.removed_notes),
    skippedCount: Array.isArray(value.skipped_notes) ? value.skipped_notes.length : 0,
    skippedNotes: summarizeSkipped(value.skipped_notes),
    scanWarningCount: Array.isArray(value.scan_warnings) ? value.scan_warnings.length : 0,
    scanWarnings: summarizeSkipped(value.scan_warnings),
  };
}

function childFailure(stderr, exitCode) {
  const text = String(stderr || '');
  if (/重复 note id|duplicate note/i.test(text)) {
    return errorBody('duplicate_note_id', 'Vault 中存在重复 note id，已保留旧索引。');
  }
  if (/Vault 目录不存在/.test(text)) {
    return errorBody('vault_not_found', '没有找到配置的 Vault 目录。');
  }
  if (/超过 5000|MAX_VAULT_FILES/.test(text)) {
    return errorBody('too_many_files', '白名单命中的 Markdown 文件超过 5000 个上限。');
  }
  if (/embedding|BGE|CUDA|torch|模型缓存|模型|model cache|huggingface|sentence.?transformers/i.test(text)) {
    return errorBody('model_unavailable', '本地向量模型不可用，请先确认模型缓存与运行环境；旧索引保持不变。');
  }
  if (/no such table|schema|数据库/i.test(text)) {
    return errorBody('database_error', '本地索引数据库不可用；旧索引保持不变。');
  }
  return errorBody('index_failed', `索引未完成（退出码 ${exitCode ?? 'unknown'}）；旧索引保持不变。`);
}

function publicJob(job) {
  return job ? JSON.parse(JSON.stringify(job)) : { state: 'idle', startedAt: null, finishedAt: null };
}

export function createObsidianService(getEnv, options = {}) {
  const spawnImpl = options.spawn || nodeSpawn;
  const now = options.now || (() => new Date());
  const cwd = resolve(options.cwd || process.cwd());
  let job = { state: 'idle', startedAt: null, finishedAt: null };
  let running = false;

  function config() {
    return readConfig(getEnv, { cwd });
  }

  function status() {
    const current = config();
    if (!current.enabled) return response(503, errorBody('obsidian_disabled', 'Obsidian 知识库尚未开启。'));
    const database = readDatabaseStatus(current);
    return response(200, {
      enabled: true,
      configured: current.configured,
      configIssue: current.configIssue,
      vault: {
        vaultId: current.vaultId,
        includeDirs: current.includeDirs,
        excludeDirs: current.excludeDirs,
      },
      ...database,
      job: publicJob(job),
    });
  }

  function startIndex() {
    const current = config();
    if (!current.enabled) return response(503, errorBody('obsidian_disabled', 'Obsidian 知识库尚未开启。'));
    if (!current.configured) {
      return response(503, errorBody('obsidian_not_configured', 'Obsidian Vault 尚未正确配置，请检查服务端白名单与目录。'));
    }
    if (running) return response(202, { started: false, job: publicJob(job) });

    running = true;
    const startedAt = now().toISOString();
    job = { state: 'running', startedAt, finishedAt: null, result: null, error: null };
    const args = [
      '-m', 'rag_poc', 'obsidian',
      '--db', current.dbPath,
      '--vault', current.vaultPath,
      '--device', current.device,
    ];
    for (const dir of current.includeDirs) args.push('--include-dir', dir);
    for (const dir of current.excludeDirs) args.push('--exclude-dir', dir);

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timer = null;
    let child;
    const finish = (next) => {
      if (settled) return;
      settled = true;
      running = false;
      if (timer) clearTimeout(timer);
      job = {
        ...job,
        ...next,
        finishedAt: now().toISOString(),
      };
    };
    try {
      child = spawnImpl(current.python, args, {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(options.childEnv || {}) },
      });
    } catch {
      finish({ state: 'failed', error: errorBody('index_spawn_failed', '无法启动本地索引进程。'), result: null });
      return response(202, { started: false, job: publicJob(job) });
    }
    child.stdout?.on?.('data', (chunk) => {
      if (stdout.length < MAX_STDOUT_BYTES) stdout += String(chunk).slice(0, MAX_STDOUT_BYTES - stdout.length);
    });
    child.stderr?.on?.('data', (chunk) => {
      if (stderr.length < MAX_STDERR_BYTES) stderr += String(chunk).slice(0, MAX_STDERR_BYTES - stderr.length);
    });
    child.on?.('error', () => {
      finish({ state: 'failed', error: errorBody('index_spawn_failed', '无法启动本地索引进程。'), result: null });
    });
    child.on?.('close', (code) => {
      if (timedOut || settled) return;
      if (code !== 0) {
        finish({ state: 'failed', error: childFailure(stderr, code), result: null });
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (!parsed || typeof parsed !== 'object' || !parsed.vault_id) throw new Error('bad result');
        finish({ state: 'succeeded', result: summarizeResult(parsed), error: null });
      } catch {
        finish({ state: 'failed', error: errorBody('index_bad_result', '本地索引进程没有返回可识别的结果。'), result: null });
      }
    });
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // The child may have already exited.
      }
      finish({ state: 'failed', error: errorBody('index_timeout', '索引超时，已结束本地索引进程；旧索引保持不变。'), result: null });
    }, current.timeoutMs);
    timer.unref?.();
    return response(202, { started: true, job: publicJob(job) });
  }

  return { status, startIndex };
}

export function createObsidianStatusHandler(service) {
  return async function obsidianStatusHandler(_req, res) {
    const result = service.status();
    res.status(result.status).json(result.body);
  };
}

export function createObsidianIndexHandler(service) {
  return async function obsidianIndexHandler(req, res) {
    const body = req.body;
    if (body !== undefined && body !== null && (typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0)) {
      return res.status(400).json(errorBody('invalid_request', '索引请求不需要字段。'));
    }
    const result = service.startIndex();
    res.status(result.status).json(result.body);
  };
}
