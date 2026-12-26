// Default-off, Node-local durable storage for Tutor V2 sessions and completed
// turn replays. It stores bounded structured session state, hashes of requests
// (never the raw request text), and validated response JSON for idempotency.
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_TUTOR_SESSION_DB_PATH = 'tutor-sessions/.data/tutor-sessions.sqlite3';
export const TUTOR_SESSION_SCHEMA_VERSION = 1;
export const TUTOR_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_JSON_BYTES = 256 * 1024;

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) result[key] = canonicalize(value[key]);
    }
    return result;
  }
  return value;
}

/** Stable SHA-256 of the validated request; raw child text is never persisted. */
export function hashTutorRequest(value) {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function toIso(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function assertStoredJson(value, label) {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > MAX_STORED_JSON_BYTES) {
    throw new Error(`tutor_session_${label}_too_large`);
  }
  return json;
}

function parseStoredJson(value) {
  if (typeof value !== 'string' || !value) return null;
  try { return JSON.parse(value); } catch { throw new Error('tutor_session_stored_json_corrupt'); }
}

function mapTurn(row) {
  return {
    turnId: String(row.turn_id),
    requestHash: String(row.request_hash),
    status: String(row.status),
    sequence: row.sequence === null || row.sequence === undefined ? null : Number(row.sequence),
    response: row.response_json ? parseStoredJson(row.response_json) : null,
    errorCode: row.error_code === null || row.error_code === undefined ? null : String(row.error_code),
  };
}

export function createTutorSessionStore(options = {}) {
  const dbPath = resolve(options.cwd || process.cwd(), options.dbPath || DEFAULT_TUTOR_SESSION_DB_PATH);
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  let closed = false;

  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version !== 0 && version !== TUTOR_SESSION_SCHEMA_VERSION) {
      throw new Error('unsupported_tutor_session_schema_version');
    }
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS tutor_sessions (
        learner_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        state_json TEXT NOT NULL,
        state_version INTEGER NOT NULL CHECK(state_version >= 1),
        turn_sequence INTEGER NOT NULL CHECK(turn_sequence >= 0),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'completed', 'expired')),
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (learner_id, session_id)
      );
      CREATE TABLE IF NOT EXISTS tutor_turns (
        learner_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('processing', 'completed', 'failed')),
        sequence INTEGER,
        response_json TEXT,
        error_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (learner_id, session_id, turn_id)
      );
      CREATE INDEX IF NOT EXISTS idx_tutor_turns_session_updated
        ON tutor_turns(learner_id, session_id, updated_at);
      PRAGMA user_version = 1;
    `);
  } catch (error) {
    try { db.close(); } catch { /* best effort */ }
    throw error;
  }

  function claimTurn({ learnerId, sessionId, turnId, requestHash, now = new Date() }) {
    if (!learnerId || !sessionId || !turnId || !requestHash) throw new Error('invalid_turn_identity');
    const at = toIso(now);
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`
        SELECT turn_id, request_hash, status, sequence, response_json, error_code
        FROM tutor_turns WHERE learner_id = ? AND session_id = ? AND turn_id = ?
      `).get(learnerId, sessionId, turnId);
      if (row) {
        db.exec('COMMIT');
        return { status: 'existing', record: mapTurn(row) };
      }
      db.prepare(`
        INSERT INTO tutor_turns (
          learner_id, session_id, turn_id, request_hash, status, sequence,
          response_json, error_code, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'processing', NULL, NULL, NULL, ?, ?)
      `).run(learnerId, sessionId, turnId, requestHash, at, at);
      db.exec('COMMIT');
      return { status: 'claimed' };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  function loadSession(learnerId, sessionId, at = new Date()) {
    const row = db.prepare(`
      SELECT state_json, state_version, expires_at
      FROM tutor_sessions WHERE learner_id = ? AND session_id = ?
    `).get(learnerId, sessionId);
    if (!row) return null;
    const nowMs = new Date(toIso(at)).getTime();
    const expiresAt = row.expires_at ? String(row.expires_at) : null;
    if (expiresAt && Date.parse(expiresAt) <= nowMs) return null;
    const state = parseStoredJson(row.state_json);
    if (!state || typeof state !== 'object' || Array.isArray(state)
      || state.schemaVersion !== 2
      || state.learnerId !== learnerId
      || state.sessionId !== sessionId
      || !Number.isInteger(state.turnCount) || state.turnCount < 1) {
      throw new Error('tutor_session_state_corrupt');
    }
    return { state, stateVersion: Number(row.state_version), expiresAt };
  }

  function completeTurn({
    learnerId, sessionId, turnId, requestHash, state, response,
    expectedStateVersion, expiresAt, now = new Date(),
  }) {
    if (!state || state.learnerId !== learnerId || state.sessionId !== sessionId
      || !Number.isInteger(state.turnCount) || state.turnCount < 1) {
      throw new Error('invalid_turn_state');
    }
    const stateJson = assertStoredJson(state, 'state');
    const responseJson = assertStoredJson(response, 'response');
    const at = toIso(now);
    const nowMs = Date.parse(at);
    const expires = expiresAt ? String(expiresAt) : null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const turn = db.prepare(`
        SELECT request_hash, status FROM tutor_turns
        WHERE learner_id = ? AND session_id = ? AND turn_id = ?
      `).get(learnerId, sessionId, turnId);
      if (!turn) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'turn_missing' };
      }
      if (String(turn.request_hash) !== requestHash) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'request_hash_mismatch' };
      }
      if (turn.status !== 'processing') {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'turn_not_processing' };
      }
      const session = db.prepare(`
        SELECT state_version, expires_at FROM tutor_sessions
        WHERE learner_id = ? AND session_id = ?
      `).get(learnerId, sessionId);
      const actualVersion = session ? Number(session.state_version) : 0;
      const expired = Boolean(session && session.expires_at && Date.parse(String(session.expires_at)) <= nowMs);
      if (!expired && actualVersion !== expectedStateVersion) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'session_conflict' };
      }
      const nextVersion = expired ? 1 : expectedStateVersion + 1;
      if (session) {
        db.prepare(`
          UPDATE tutor_sessions
          SET state_json = ?, state_version = ?, turn_sequence = ?, expires_at = ?, updated_at = ?
          WHERE learner_id = ? AND session_id = ?
        `).run(stateJson, nextVersion, state.turnCount, expires, at, learnerId, sessionId);
      } else {
        db.prepare(`
          INSERT INTO tutor_sessions (
            learner_id, session_id, state_json, state_version, turn_sequence,
            status, expires_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)
        `).run(learnerId, sessionId, stateJson, nextVersion, state.turnCount, expires, at, at);
      }
      const updated = db.prepare(`
        UPDATE tutor_turns
        SET status = 'completed', sequence = ?, response_json = ?, error_code = NULL, updated_at = ?
        WHERE learner_id = ? AND session_id = ? AND turn_id = ? AND status = 'processing'
      `).run(state.turnCount, responseJson, at, learnerId, sessionId, turnId);
      if (Number(updated.changes) !== 1) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'turn_update_conflict' };
      }
      db.exec('COMMIT');
      return { ok: true, stateVersion: nextVersion };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  function failTurn({ learnerId, sessionId, turnId, requestHash, errorCode, now = new Date() }) {
    const result = db.prepare(`
      UPDATE tutor_turns
      SET status = 'failed', error_code = ?, updated_at = ?
      WHERE learner_id = ? AND session_id = ? AND turn_id = ?
        AND request_hash = ? AND status = 'processing'
    `).run(String(errorCode || 'tutor_turn_failed').slice(0, 120), toIso(now), learnerId, sessionId, turnId, requestHash);
    return Number(result.changes) === 1;
  }

  function countSessions() {
    return Number(db.prepare('SELECT COUNT(*) AS count FROM tutor_sessions').get()?.count ?? 0);
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return { claimTurn, loadSession, completeTurn, failTurn, countSessions, close };
}
