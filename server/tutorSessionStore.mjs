// Default-off, Node-local durable storage for Tutor V2 sessions and completed
// turn replays. It stores bounded structured session state, hashes of requests
// (never the raw request text), and validated response JSON for idempotency.
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_TUTOR_SESSION_DB_PATH = 'tutor-sessions/.data/tutor-sessions.sqlite3';
// `user_version` stays 1: Phase 1E only adds a nullable column so a previous
// app build can still open the same DB after the binding flag is rolled back.
export const TUTOR_SESSION_SCHEMA_VERSION = 1;
export const TUTOR_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/** A processing row older than this is treated as an interrupted handler and failed on replay. */
export const TUTOR_SESSION_PROCESSING_TIMEOUT_MS = 5 * 60 * 1000;
/** Expired session rows and their turn rows are kept for replay for this long before cleanup. */
export const TUTOR_SESSION_EXPIRED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Stored sentinel: no client capability can match it, so revoked sessions stay closed until purge. */
export const TUTOR_SESSION_REVOKED_BINDING_HASH = '0'.repeat(64);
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

/** Hash a client-held session capability; only this digest is ever persisted. */
export function hashTutorSessionBinding(bindingKey) {
  if (typeof bindingKey !== 'string' || bindingKey.length === 0) {
    throw new Error('invalid_tutor_session_binding_key');
  }
  return createHash('sha256').update(bindingKey, 'utf8').digest('hex');
}

export function tutorSessionBindingMatches(storedHash, bindingHash) {
  if (typeof storedHash !== 'string' || typeof bindingHash !== 'string') return false;
  if (!/^[a-f0-9]{64}$/.test(storedHash) || !/^[a-f0-9]{64}$/.test(bindingHash)) return false;
  const stored = Buffer.from(storedHash, 'hex');
  const provided = Buffer.from(bindingHash, 'hex');
  return stored.length === provided.length && timingSafeEqual(stored, provided);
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
  const processingTimeoutMs = Number.isFinite(options.processingTimeoutMs) && options.processingTimeoutMs > 0
    ? Math.min(Math.max(1, Math.round(options.processingTimeoutMs)), 24 * 60 * 60 * 1000)
    : TUTOR_SESSION_PROCESSING_TIMEOUT_MS;
  const expiredRetentionMs = Number.isFinite(options.expiredRetentionMs) && options.expiredRetentionMs >= 0
    ? Math.min(Math.round(options.expiredRetentionMs), 30 * 24 * 60 * 60 * 1000)
    : TUTOR_SESSION_EXPIRED_RETENTION_MS;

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
        binding_hash TEXT,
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
    `);
    const sessionColumns = db.prepare('PRAGMA table_info(tutor_sessions)').all();
    if (!sessionColumns.some((column) => column.name === 'binding_hash')) {
      db.exec('ALTER TABLE tutor_sessions ADD COLUMN binding_hash TEXT');
    }
    db.exec(`PRAGMA user_version = ${TUTOR_SESSION_SCHEMA_VERSION}`);
  } catch (error) {
    try { db.close(); } catch { /* best effort */ }
    throw error;
  }

  function claimTurn({
    learnerId, sessionId, turnId, requestHash, now = new Date(),
    requireBinding = false, bindingHash = null,
  }) {
    if (!learnerId || !sessionId || !turnId || !requestHash) throw new Error('invalid_turn_identity');
    const at = toIso(now);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (requireBinding) {
        const session = db.prepare(`
          SELECT binding_hash FROM tutor_sessions
          WHERE learner_id = ? AND session_id = ?
        `).get(learnerId, sessionId);
        if (session && session.binding_hash) {
          const storedHash = String(session.binding_hash);
          if (storedHash === TUTOR_SESSION_REVOKED_BINDING_HASH) {
            db.exec('ROLLBACK');
            return { status: 'binding_revoked' };
          }
          // Keep enforcing the stored capability even after the state TTL:
          // completed-turn replays of an expired session still return data.
          if (!tutorSessionBindingMatches(storedHash, bindingHash)) {
            db.exec('ROLLBACK');
            return { status: 'binding_conflict' };
          }
        }
      }
      const row = db.prepare(`
        SELECT turn_id, request_hash, status, sequence, response_json, error_code, updated_at
        FROM tutor_turns WHERE learner_id = ? AND session_id = ? AND turn_id = ?
      `).get(learnerId, sessionId, turnId);
      if (row) {
        let record = mapTurn(row);
        let recoveredStale = false;
        if (record.status === 'processing') {
          const updatedMs = Date.parse(String(row.updated_at));
          if (Number.isFinite(updatedMs) && Date.parse(at) - updatedMs >= processingTimeoutMs) {
            db.prepare(`
              UPDATE tutor_turns
              SET status = 'failed', error_code = 'processing_timeout', updated_at = ?
              WHERE learner_id = ? AND session_id = ? AND turn_id = ? AND status = 'processing'
            `).run(at, learnerId, sessionId, turnId);
            record = { ...record, status: 'failed', errorCode: 'processing_timeout' };
            recoveredStale = true;
          }
        }
        db.exec('COMMIT');
        return { status: 'existing', record, ...(recoveredStale ? { recoveredStale: true } : {}) };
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
      SELECT state_json, state_version, expires_at, binding_hash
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
    return {
      state,
      stateVersion: Number(row.state_version),
      expiresAt,
      bindingHash: row.binding_hash ? String(row.binding_hash) : null,
    };
  }

  function completeTurn({
    learnerId, sessionId, turnId, requestHash, state, response,
    expectedStateVersion, expiresAt, now = new Date(), bindingHash = null,
  }) {
    if (!state || state.learnerId !== learnerId || state.sessionId !== sessionId
      || !Number.isInteger(state.turnCount) || state.turnCount < 1) {
      throw new Error('invalid_turn_state');
    }
    const stateJson = assertStoredJson(state, 'state');
    const responseJson = assertStoredJson(response, 'response');
    if (bindingHash !== null && !/^[a-f0-9]{64}$/.test(bindingHash)) {
      throw new Error('invalid_tutor_session_binding_hash');
    }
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
        if (expired) {
          db.prepare(`
            UPDATE tutor_sessions
            SET state_json = ?, state_version = ?, turn_sequence = ?, expires_at = ?, updated_at = ?,
                binding_hash = ?
            WHERE learner_id = ? AND session_id = ?
          `).run(stateJson, nextVersion, state.turnCount, expires, at, bindingHash, learnerId, sessionId);
        } else {
          db.prepare(`
            UPDATE tutor_sessions
            SET state_json = ?, state_version = ?, turn_sequence = ?, expires_at = ?, updated_at = ?,
                binding_hash = COALESCE(binding_hash, ?)
            WHERE learner_id = ? AND session_id = ?
          `).run(stateJson, nextVersion, state.turnCount, expires, at, bindingHash, learnerId, sessionId);
        }
      } else {
        db.prepare(`
          INSERT INTO tutor_sessions (
            learner_id, session_id, state_json, state_version, turn_sequence,
            status, expires_at, binding_hash, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
        `).run(learnerId, sessionId, stateJson, nextVersion, state.turnCount, expires, bindingHash, at, at);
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

  function rotateBinding({ learnerId, sessionId, currentHash, newHash, now = new Date() }) {
    if (typeof currentHash !== 'string' || !/^[a-f0-9]{64}$/.test(currentHash)
      || typeof newHash !== 'string' || !/^[a-f0-9]{64}$/.test(newHash)
      || newHash === TUTOR_SESSION_REVOKED_BINDING_HASH) {
      throw new Error('invalid_tutor_session_binding_hash');
    }
    const at = toIso(now);
    db.exec('BEGIN IMMEDIATE');
    try {
      const session = db.prepare(`
        SELECT binding_hash FROM tutor_sessions WHERE learner_id = ? AND session_id = ?
      `).get(learnerId, sessionId);
      if (!session) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'binding_not_found' };
      }
      const storedHash = session.binding_hash ? String(session.binding_hash) : null;
      if (!storedHash) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'binding_not_bound' };
      }
      if (storedHash === TUTOR_SESSION_REVOKED_BINDING_HASH) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'binding_revoked' };
      }
      // Retrying with the same new key after a lost response is idempotent.
      if (tutorSessionBindingMatches(storedHash, newHash)) {
        db.exec('COMMIT');
        return { ok: true, changed: false, idempotent: true };
      }
      if (!tutorSessionBindingMatches(storedHash, currentHash)) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'binding_conflict' };
      }
      const updated = db.prepare(`
        UPDATE tutor_sessions
        SET binding_hash = ?, updated_at = ?
        WHERE learner_id = ? AND session_id = ? AND binding_hash = ?
      `).run(newHash, at, learnerId, sessionId, storedHash);
      if (Number(updated.changes) !== 1) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'binding_conflict' };
      }
      db.exec('COMMIT');
      return { ok: true, changed: true };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  function revokeBinding({ learnerId, sessionId, currentHash, now = new Date() }) {
    if (typeof currentHash !== 'string' || !/^[a-f0-9]{64}$/.test(currentHash)) {
      throw new Error('invalid_tutor_session_binding_hash');
    }
    const at = toIso(now);
    db.exec('BEGIN IMMEDIATE');
    try {
      const session = db.prepare(`
        SELECT binding_hash FROM tutor_sessions WHERE learner_id = ? AND session_id = ?
      `).get(learnerId, sessionId);
      if (!session) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'binding_not_found' };
      }
      const storedHash = session.binding_hash ? String(session.binding_hash) : null;
      if (!storedHash) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'binding_not_bound' };
      }
      if (storedHash === TUTOR_SESSION_REVOKED_BINDING_HASH) {
        db.exec('COMMIT');
        return { ok: true, changed: false, alreadyRevoked: true };
      }
      if (!tutorSessionBindingMatches(storedHash, currentHash)) {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'binding_conflict' };
      }
      db.prepare(`
        UPDATE tutor_sessions SET binding_hash = ?, updated_at = ?
        WHERE learner_id = ? AND session_id = ?
      `).run(TUTOR_SESSION_REVOKED_BINDING_HASH, at, learnerId, sessionId);
      db.exec('COMMIT');
      return { ok: true, changed: true };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  function countSessions() {
    return Number(db.prepare('SELECT COUNT(*) AS count FROM tutor_sessions').get()?.count ?? 0);
  }

  function failStaleProcessing({ now = new Date(), olderThanMs = processingTimeoutMs } = {}) {
    const at = toIso(now);
    const nowMs = Date.parse(at);
    const threshold = Number.isFinite(olderThanMs) && olderThanMs >= 0
      ? Math.min(Math.round(olderThanMs), 30 * 24 * 60 * 60 * 1000)
      : processingTimeoutMs;
    const cutoff = new Date(nowMs - threshold).toISOString();
    const result = db.prepare(`
      UPDATE tutor_turns
      SET status = 'failed', error_code = 'processing_timeout', updated_at = ?
      WHERE status = 'processing' AND updated_at <= ?
    `).run(at, cutoff);
    return { failed: Number(result.changes) };
  }

  function purgeExpired({ now = new Date(), retentionMs = expiredRetentionMs } = {}) {
    const at = toIso(now);
    const nowMs = Date.parse(at);
    const retention = Number.isFinite(retentionMs) && retentionMs >= 0
      ? Math.min(Math.round(retentionMs), 365 * 24 * 60 * 60 * 1000)
      : expiredRetentionMs;
    const cutoff = new Date(nowMs - retention).toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      const expired = db.prepare(`
        SELECT learner_id, session_id FROM tutor_sessions
        WHERE expires_at IS NOT NULL AND expires_at <= ?
      `).all(cutoff);
      const deleteTurns = db.prepare('DELETE FROM tutor_turns WHERE learner_id = ? AND session_id = ?');
      const deleteSession = db.prepare('DELETE FROM tutor_sessions WHERE learner_id = ? AND session_id = ?');
      let turnsDeleted = 0;
      for (const row of expired) {
        turnsDeleted += Number(deleteTurns.run(String(row.learner_id), String(row.session_id)).changes);
        deleteSession.run(String(row.learner_id), String(row.session_id));
      }
      const orphaned = db.prepare(`
        DELETE FROM tutor_turns
        WHERE updated_at <= ?
          AND NOT EXISTS (
            SELECT 1 FROM tutor_sessions s
            WHERE s.learner_id = tutor_turns.learner_id AND s.session_id = tutor_turns.session_id
          )
      `).run(cutoff);
      turnsDeleted += Number(orphaned.changes);
      db.exec('COMMIT');
      return { sessionsDeleted: expired.length, turnsDeleted, cutoff };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return {
    claimTurn, loadSession, completeTurn, failTurn, countSessions,
    failStaleProcessing, purgeExpired, rotateBinding, revokeBinding, close,
  };
}
