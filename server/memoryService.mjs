// Phase 4: self-built, feature-flagged SQLite Learner Memory Service.
// Knowledge content, LearningEvidence/Mastery and learner memory stay separate.
// The service stores structured memories and opaque session/evidence/turn IDs;
// it never receives or stores raw child utterances, transcripts, audio or video.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { LEARNER_MEMORY_TYPES } from '../shared/contracts/memory.ts';
import {
  MEMORY_V2_DEFAULT_MAX_CHARS,
  MEMORY_V2_DEFAULT_RECALL_LIMIT,
  MEMORY_V2_POLICY_VERSION,
  MEMORY_V2_SCHEMA_VERSION,
  formatMemoryError,
  scoreMemoryMatch,
  validateMemoryCandidateSubmitRequest,
  validateMemoryGetInput,
  validateMemoryListInput,
  validateMemoryPatchRequest,
  validateMemoryRecallRequest,
  validateMemorySettingsRequest,
  validateMemorySummaryInput,
} from '../shared/memoryV2.ts';

const DEFAULT_DB_PATH = 'memory/.data/memory.sqlite3';
const MAX_EVIDENCE_IDS = 50;

function errorBody(code, message, details) {
  return { error: { code, message, ...(details ? { details } : {}) } };
}

function response(status, body) {
  return { status, body };
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeContent(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function contentHash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 32);
}

function queryDigest(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function stringArray(value) {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
}

function disabledTypesFromRow(row) {
  if (!row) return [];
  const parsed = stringArray(row.disabled_types_json);
  return parsed.filter((type) => LEARNER_MEMORY_TYPES.includes(type));
}

function settingsShape(learnerId, disabledTypes, updatedAt) {
  return { learnerId, disabledTypes, updatedAt };
}

function combineConfidence(left, right) {
  const combined = 1 - (1 - Math.max(0, Math.min(1, left))) * (1 - Math.max(0, Math.min(1, right)));
  return Math.round(Math.min(0.99, combined) * 10000) / 10000;
}

function mappedMemory(row) {
  const structured = parseJson(row.structured_data_json, {});
  const memory = {
    id: String(row.id),
    learnerId: String(row.learner_id),
    type: String(row.type),
    content: String(row.content),
    ...(isRecord(structured) && Object.keys(structured).length ? { structuredData: structured } : {}),
    ...(row.source_session_id ? { sourceSessionId: String(row.source_session_id) } : {}),
    ...(stringArray(row.source_evidence_ids_json).length
      ? { sourceEvidenceIds: stringArray(row.source_evidence_ids_json) }
      : {}),
    sourceKind: String(row.source_kind || 'parent'),
    version: Number(row.version) || 1,
    confidence: Number(row.confidence),
    importance: Number(row.importance),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.last_accessed_at ? { lastAccessedAt: String(row.last_accessed_at) } : {}),
    ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
    status: String(row.status),
  };
  return memory;
}

function versionSnapshot(row, changeReason) {
  const memory = mappedMemory(row);
  return {
    version: memory.version,
    content: memory.content,
    type: memory.type,
    status: memory.status,
    confidence: memory.confidence,
    importance: memory.importance,
    ...(memory.structuredData ? { structuredData: memory.structuredData } : {}),
    ...(memory.sourceSessionId ? { sourceSessionId: memory.sourceSessionId } : {}),
    ...(memory.sourceEvidenceIds ? { sourceEvidenceIds: memory.sourceEvidenceIds } : {}),
    ...(memory.expiresAt ? { expiresAt: memory.expiresAt } : {}),
    changeReason,
    createdAt: memory.updatedAt,
  };
}

function mapLink(row) {
  return {
    refType: String(row.ref_type),
    refId: String(row.ref_id),
    createdAt: String(row.created_at),
  };
}

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS memory_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS learner_memory_settings (
      learner_id TEXT PRIMARY KEY,
      disabled_types_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS learner_memories (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('profile','episodic','semantic','procedural')),
      content TEXT NOT NULL,
      normalized_content TEXT NOT NULL,
      structured_data_json TEXT NOT NULL DEFAULT '{}',
      source_session_id TEXT,
      source_evidence_ids_json TEXT NOT NULL DEFAULT '[]',
      source_kind TEXT NOT NULL DEFAULT 'parent',
      topic_key TEXT,
      dedupe_key TEXT NOT NULL,
      confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
      importance REAL NOT NULL CHECK(importance >= 0 AND importance <= 1),
      status TEXT NOT NULL CHECK(status IN ('candidate','confirmed','superseded')),
      version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_accessed_at TEXT,
      expires_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_active_dedupe
      ON learner_memories(learner_id, dedupe_key) WHERE status != 'superseded';
    CREATE INDEX IF NOT EXISTS idx_memories_learner_status
      ON learner_memories(learner_id, status, type);
    CREATE INDEX IF NOT EXISTS idx_memories_topic
      ON learner_memories(learner_id, type, topic_key);
    CREATE TABLE IF NOT EXISTS memory_links (
      memory_id TEXT NOT NULL REFERENCES learner_memories(id) ON DELETE CASCADE,
      ref_type TEXT NOT NULL CHECK(ref_type IN ('session','evidence','turn','memory')),
      ref_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(memory_id, ref_type, ref_id)
    );
    CREATE TABLE IF NOT EXISTS memory_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      memory_id TEXT NOT NULL REFERENCES learner_memories(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(memory_id, version)
    );
    CREATE TABLE IF NOT EXISTS memory_access_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      learner_id TEXT NOT NULL,
      memory_id TEXT NOT NULL REFERENCES learner_memories(id) ON DELETE CASCADE,
      session_id TEXT,
      query_digest TEXT NOT NULL,
      rank INTEGER NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_access_learner_at
      ON memory_access_events(learner_id, at);
  `);
  const existing = db.prepare('SELECT value FROM memory_meta WHERE key = ?').get('schema_version');
  if (existing && String(existing.value) !== MEMORY_V2_SCHEMA_VERSION) {
    throw new Error('unsupported_memory_schema');
  }
  db.prepare('INSERT OR IGNORE INTO memory_meta(key, value) VALUES (?, ?)')
    .run('schema_version', MEMORY_V2_SCHEMA_VERSION);
  db.prepare('INSERT OR IGNORE INTO memory_meta(key, value) VALUES (?, ?)')
    .run('policy_version', MEMORY_V2_POLICY_VERSION);
}

export function createMemoryService(getEnv, options = {}) {
  const now = options.now || (() => new Date());
  const cwd = resolve(options.cwd || process.cwd());
  let db = null;
  let databaseUnavailable = false;

  function enabled() {
    return isV2FeatureEnabled('memory', { YAYA_MEMORY_V2_ENABLED: getEnv('YAYA_MEMORY_V2_ENABLED') });
  }

  function databasePath() {
    const configured = String(getEnv('YAYA_MEMORY_DB_PATH') || '').trim();
    return resolve(cwd, configured || DEFAULT_DB_PATH);
  }

  function openDatabase() {
    if (databaseUnavailable) throw new Error('memory_database_unavailable');
    if (db) return db;
    try {
      const path = databasePath();
      mkdirSync(dirname(path), { recursive: true });
      const opened = new DatabaseSync(path);
      initSchema(opened);
      db = opened;
      return db;
    } catch (error) {
      databaseUnavailable = true;
      try {
        db?.close();
      } catch {
        // Ignore close errors while failing closed.
      }
      db = null;
      throw error;
    }
  }

  function nowDate() {
    const current = now();
    return current instanceof Date && !Number.isNaN(current.getTime()) ? current : new Date();
  }

  function guarded(operation) {
    if (!enabled()) return response(503, errorBody('memory_disabled', '长期记忆 2.0 尚未开启。'));
    try {
      return operation();
    } catch {
      return response(503, errorBody('memory_unavailable', '长期记忆暂时不可用；本轮不会注入或写入记忆。'));
    }
  }

  function transaction(work) {
    const database = openDatabase();
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = work(database);
      database.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        database.exec('ROLLBACK');
      } catch {
        // Preserve the original error.
      }
      throw error;
    }
  }

  function readSettings(database, learnerId) {
    const row = database.prepare('SELECT * FROM learner_memory_settings WHERE learner_id = ?').get(learnerId);
    return row
      ? settingsShape(learnerId, disabledTypesFromRow(row), String(row.updated_at))
      : settingsShape(learnerId, [], null);
  }

  function writeSettings(database, learnerId, disabledTypes, timestamp) {
    database.prepare(`
      INSERT INTO learner_memory_settings(learner_id, disabled_types_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(learner_id) DO UPDATE SET
        disabled_types_json = excluded.disabled_types_json,
        updated_at = excluded.updated_at
    `).run(learnerId, JSON.stringify(disabledTypes), timestamp);
  }

  function memoryRow(database, id) {
    return database.prepare('SELECT * FROM learner_memories WHERE id = ?').get(id) || null;
  }

  function activeByDedupe(database, learnerId, dedupeKey, excludeId = null) {
    return database.prepare(`
      SELECT * FROM learner_memories
      WHERE learner_id = ? AND dedupe_key = ? AND status != 'superseded'
        AND (? IS NULL OR id != ?)
      LIMIT 1
    `).get(learnerId, dedupeKey, excludeId, excludeId) || null;
  }

  function conflictRows(database, { learnerId, type, topicKey, normalizedContent, excludeId = null }) {
    if (!topicKey) return [];
    return database.prepare(`
      SELECT * FROM learner_memories
      WHERE learner_id = ? AND type = ? AND topic_key = ?
        AND status IN ('candidate','confirmed')
        AND normalized_content != ?
        AND (? IS NULL OR id != ?)
      ORDER BY created_at, id
    `).all(learnerId, type, topicKey, normalizedContent, excludeId, excludeId);
  }

  function addLink(database, memoryId, refType, refId, timestamp) {
    if (typeof refId !== 'string' || !refId) return 0;
    const result = database.prepare(`
      INSERT OR IGNORE INTO memory_links(memory_id, ref_type, ref_id, created_at)
      VALUES (?, ?, ?, ?)
    `).run(memoryId, refType, refId, timestamp);
    return Number(result.changes) || 0;
  }

  function addProvenanceLinks(database, memoryId, candidate, timestamp, turnId) {
    let added = 0;
    if (candidate.sourceSessionId) added += addLink(database, memoryId, 'session', candidate.sourceSessionId, timestamp);
    for (const evidenceId of candidate.sourceEvidenceIds || []) {
      added += addLink(database, memoryId, 'evidence', evidenceId, timestamp);
    }
    if (turnId) added += addLink(database, memoryId, 'turn', turnId, timestamp);
    return added;
  }

  function recordVersion(database, memoryId, changeReason, timestamp) {
    const row = memoryRow(database, memoryId);
    if (!row) throw new Error('memory_row_missing');
    database.prepare(`
      INSERT INTO memory_versions(memory_id, version, snapshot_json, change_reason, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(memoryId, row.version, JSON.stringify(versionSnapshot(row, changeReason)), changeReason, timestamp);
  }

  function memoryLinks(database, memoryId) {
    return database.prepare(`
      SELECT ref_type, ref_id, created_at FROM memory_links
      WHERE memory_id = ? ORDER BY ref_type, created_at, ref_id
    `).all(memoryId).map(mapLink);
  }

  function memoryVersions(database, memoryId) {
    return database.prepare(`
      SELECT snapshot_json, change_reason, created_at FROM memory_versions
      WHERE memory_id = ? ORDER BY version
    `).all(memoryId).map((row) => {
      const snapshot = parseJson(row.snapshot_json, {});
      return { ...snapshot, changeReason: String(row.change_reason), createdAt: String(row.created_at) };
    });
  }

  function detailResult(database, row) {
    const disabled = readSettings(database, row.learner_id).disabledTypes;
    const supersededBy = database.prepare(`
      SELECT memory_id FROM memory_links WHERE ref_type = 'memory' AND ref_id = ? ORDER BY memory_id
    `).all(row.id).map((item) => String(item.memory_id));
    return {
      item: mappedMemory(row),
      versions: memoryVersions(database, row.id),
      links: memoryLinks(database, row.id),
      disabledTypes: disabled,
      ...(supersededBy.length ? { supersededBy } : {}),
    };
  }

  function submitCandidateBatch(database, request, { origin = 'parent', turnId = null } = {}) {
    const timestamp = nowDate().toISOString();
    const settings = readSettings(database, request.learnerId);
    const disabled = new Set(settings.disabledTypes);
    const outcomes = [];
    for (const [index, candidate] of request.candidates.entries()) {
      if (candidate.expiresAt && Date.parse(candidate.expiresAt) <= Date.parse(timestamp)) {
        outcomes.push({ index, type: candidate.type, outcome: 'skipped_expired', reason: 'expires_at_passed' });
        continue;
      }
      if (disabled.has(candidate.type)) {
        outcomes.push({ index, type: candidate.type, outcome: 'type_disabled', reason: 'type_disabled' });
        continue;
      }
      const normalized = normalizeContent(candidate.content);
      const dedupeKey = candidate.dedupeKey || `manual:${candidate.type}:${contentHash(normalized)}`;
      const existing = activeByDedupe(database, request.learnerId, dedupeKey);
      if (existing) {
        if (existing.type !== candidate.type || existing.normalized_content !== normalized) {
          outcomes.push({
            index,
            type: candidate.type,
            outcome: 'conflict',
            memoryId: String(existing.id),
            status: String(existing.status),
            confidence: Number(existing.confidence),
            conflictWith: [String(existing.id)],
            reason: 'dedupe_key_reused_with_different_content',
          });
          continue;
        }
        const oldEvidence = stringArray(existing.source_evidence_ids_json);
        const evidence = [...new Set([...oldEvidence, ...(candidate.sourceEvidenceIds || [])])].slice(-MAX_EVIDENCE_IDS);
        const addedLinks = addProvenanceLinks(database, existing.id, candidate, timestamp, turnId);
        const oldStructured = parseJson(existing.structured_data_json, {});
        const nextStructured = isRecord(oldStructured) && Object.keys(oldStructured).length
          ? oldStructured
          : (candidate.structuredData || {});
        const metadataChanged = !isRecord(oldStructured)
          || JSON.stringify(oldStructured) !== JSON.stringify(nextStructured);
        const evidenceChanged = evidence.length !== oldEvidence.length
          || evidence.some((item, evidenceIndex) => item !== oldEvidence[evidenceIndex]);
        if (addedLinks === 0 && !metadataChanged && !evidenceChanged) {
          outcomes.push({
            index,
            type: candidate.type,
            outcome: 'duplicate',
            memoryId: String(existing.id),
            status: String(existing.status),
            confidence: Number(existing.confidence),
          });
          continue;
        }
        const confidence = combineConfidence(Number(existing.confidence), candidate.confidence);
        const importance = Math.max(Number(existing.importance), candidate.importance);
        database.prepare(`
          UPDATE learner_memories SET
            confidence = ?, importance = ?, source_evidence_ids_json = ?,
            structured_data_json = ?, source_session_id = COALESCE(source_session_id, ?),
            version = version + 1, updated_at = ?
          WHERE id = ?
        `).run(
          confidence,
          importance,
          JSON.stringify(evidence),
          JSON.stringify(nextStructured),
          candidate.sourceSessionId || null,
          timestamp,
          existing.id,
        );
        recordVersion(database, existing.id, 'corroborated', timestamp);
        outcomes.push({
          index,
          type: candidate.type,
          outcome: 'merged',
          memoryId: String(existing.id),
          status: String(existing.status),
          confidence,
        });
        continue;
      }

      const conflicts = conflictRows(database, {
        learnerId: request.learnerId,
        type: candidate.type,
        topicKey: candidate.topicKey || null,
        normalizedContent: normalized,
      });
      const id = `mem_${randomUUID()}`;
      database.prepare(`
        INSERT INTO learner_memories(
          id, learner_id, type, content, normalized_content, structured_data_json,
          source_session_id, source_evidence_ids_json, source_kind, topic_key, dedupe_key,
          confidence, importance, status, version, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', 1, ?, ?, ?)
      `).run(
        id,
        request.learnerId,
        candidate.type,
        normalized,
        normalized,
        JSON.stringify(candidate.structuredData || {}),
        candidate.sourceSessionId || null,
        JSON.stringify((candidate.sourceEvidenceIds || []).slice(0, MAX_EVIDENCE_IDS)),
        origin,
        candidate.topicKey || null,
        dedupeKey,
        candidate.confidence,
        candidate.importance,
        timestamp,
        timestamp,
        candidate.expiresAt || null,
      );
      addProvenanceLinks(database, id, candidate, timestamp, turnId);
      recordVersion(database, id, conflicts.length ? 'created_with_conflict' : 'created', timestamp);
      outcomes.push({
        index,
        type: candidate.type,
        outcome: conflicts.length ? 'conflict' : 'created',
        memoryId: id,
        status: 'candidate',
        confidence: candidate.confidence,
        ...(conflicts.length ? { conflictWith: conflicts.map((item) => String(item.id)) } : {}),
      });
    }
    const counts = {
      created: 0,
      merged: 0,
      duplicate: 0,
      conflict: 0,
      type_disabled: 0,
      skipped_expired: 0,
    };
    for (const outcome of outcomes) counts[outcome.outcome] += 1;
    return { learnerId: request.learnerId, outcomes, counts };
  }

  function summary(input) {
    const checked = validateMemorySummaryInput(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '记忆摘要请求不正确。', checked.errors));
    return guarded(() => {
      const database = openDatabase();
      const settings = readSettings(database, checked.value.learnerId);
      const rows = database.prepare(`
        SELECT type, status, COUNT(*) AS count FROM learner_memories
        WHERE learner_id = ? GROUP BY type, status
      `).all(checked.value.learnerId);
      const byType = Object.fromEntries(LEARNER_MEMORY_TYPES.map((type) => [type, 0]));
      const confirmedByType = Object.fromEntries(LEARNER_MEMORY_TYPES.map((type) => [type, 0]));
      const totals = { candidate: 0, confirmed: 0, superseded: 0 };
      for (const row of rows) {
        const count = Number(row.count) || 0;
        if (row.status in totals) totals[row.status] += count;
        if (row.status === 'candidate' || row.status === 'confirmed') {
          byType[row.type] = (byType[row.type] || 0) + count;
        }
        if (row.status === 'confirmed') confirmedByType[row.type] = (confirmedByType[row.type] || 0) + count;
      }
      const body = {
        enabled: true,
        schemaVersion: MEMORY_V2_SCHEMA_VERSION,
        policyVersion: MEMORY_V2_POLICY_VERSION,
        learnerId: checked.value.learnerId,
        disabledTypes: settings.disabledTypes,
        total: totals.candidate + totals.confirmed + totals.superseded,
        active: totals.candidate + totals.confirmed,
        candidates: totals.candidate,
        confirmed: totals.confirmed,
        superseded: totals.superseded,
        byType,
        confirmedByType,
      };
      return response(200, body);
    });
  }

  function list(input) {
    const checked = validateMemoryListInput(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '记忆列表请求不正确。', checked.errors));
    return guarded(() => {
      const database = openDatabase();
      const conditions = ['learner_id = ?'];
      const params = [checked.value.learnerId];
      if (checked.value.type) {
        conditions.push('type = ?');
        params.push(checked.value.type);
      }
      if (checked.value.status === 'active') conditions.push("status IN ('candidate','confirmed')");
      else if (checked.value.status !== 'all') {
        conditions.push('status = ?');
        params.push(checked.value.status);
      }
      const rows = database.prepare(`
        SELECT * FROM learner_memories WHERE ${conditions.join(' AND ')}
        ORDER BY updated_at DESC, created_at DESC, id LIMIT ?
      `).all(...params, checked.value.limit);
      return response(200, {
        learnerId: checked.value.learnerId,
        items: rows.map(mappedMemory),
        count: rows.length,
        limit: checked.value.limit,
        status: checked.value.status,
        ...(checked.value.type ? { type: checked.value.type } : {}),
      });
    });
  }

  function get(input) {
    const checked = validateMemoryGetInput(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '记忆详情请求不正确。', checked.errors));
    return guarded(() => {
      const database = openDatabase();
      const row = memoryRow(database, checked.value.id);
      if (!row || row.learner_id !== checked.value.learnerId) {
        return response(404, errorBody('memory_not_found', '没有找到这条记忆。'));
      }
      return response(200, detailResult(database, row));
    });
  }

  function submitCandidates(input, submitOptions = {}) {
    const checked = validateMemoryCandidateSubmitRequest(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '记忆候选请求不正确。', checked.errors));
    const origin = submitOptions.origin === 'tutor_v2_rule' ? 'tutor_v2_rule' : 'parent';
    const turnId = submitOptions.turnId || null;
    return guarded(() => response(200, transaction((database) => submitCandidateBatch(
      database,
      checked.value,
      { origin, turnId },
    ))));
  }

  function recall(input) {
    const checked = validateMemoryRecallRequest(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '记忆召回请求不正确。', checked.errors));
    return guarded(() => transaction((database) => {
      const current = nowDate();
      const timestamp = current.toISOString();
      const settings = readSettings(database, checked.value.learnerId);
      const disabled = new Set(settings.disabledTypes);
      const wantedTypes = checked.value.types || LEARNER_MEMORY_TYPES;
      const allowedTypes = wantedTypes.filter((type) => !disabled.has(type));
      const limit = checked.value.limit ?? MEMORY_V2_DEFAULT_RECALL_LIMIT;
      const maxChars = checked.value.maxChars ?? MEMORY_V2_DEFAULT_MAX_CHARS;
      const base = {
        learnerId: checked.value.learnerId,
        limit,
        maxChars,
        disabledTypes: settings.disabledTypes,
        providerCalls: 0,
      };
      if (!allowedTypes.length) {
        return response(200, {
          ...base,
          items: [],
          count: 0,
          reason: 'all_types_disabled',
          usedChars: 0,
          estimatedPromptTokens: 0,
          truncatedByBudget: false,
        });
      }
      const placeholders = allowedTypes.map(() => '?').join(',');
      const rows = database.prepare(`
        SELECT * FROM learner_memories
        WHERE learner_id = ? AND status = 'confirmed' AND type IN (${placeholders})
          AND (expires_at IS NULL OR expires_at > ?)
        ORDER BY updated_at DESC, id
      `).all(checked.value.learnerId, ...allowedTypes, timestamp);
      const ranked = [];
      for (const row of rows) {
        const memory = mappedMemory(row);
        const match = scoreMemoryMatch({
          content: memory.content,
          structuredData: memory.structuredData,
          confidence: memory.confidence,
          importance: memory.importance,
          topicKey: row.topic_key || undefined,
        }, checked.value.query);
        if (match) ranked.push({ memory, match });
      }
      ranked.sort((left, right) => right.match.score - left.match.score
        || right.memory.importance - left.memory.importance
        || right.memory.confidence - left.memory.confidence
        || right.memory.updatedAt.localeCompare(left.memory.updatedAt)
        || right.memory.id.localeCompare(left.memory.id));
      const items = [];
      let usedChars = 0;
      let truncatedByBudget = false;
      for (const { memory, match } of ranked) {
        if (items.length >= limit) break;
        if (usedChars + memory.content.length > maxChars) {
          truncatedByBudget = true;
          continue;
        }
        usedChars += memory.content.length;
        items.push({
          ...memory,
          lastAccessedAt: timestamp,
          score: match.score,
          matchedBy: match.matchedBy,
        });
      }
      const digest = queryDigest(checked.value.query);
      for (const [rank, item] of items.entries()) {
        database.prepare('UPDATE learner_memories SET last_accessed_at = ? WHERE id = ?').run(timestamp, item.id);
        database.prepare(`
          INSERT INTO memory_access_events(learner_id, memory_id, session_id, query_digest, rank, at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          checked.value.learnerId,
          item.id,
          checked.value.sessionId || null,
          digest,
          rank,
          timestamp,
        );
      }
      return response(200, {
        ...base,
        items,
        count: items.length,
        reason: items.length ? 'ok' : 'no_match',
        usedChars,
        estimatedPromptTokens: Math.ceil(usedChars / 4),
        truncatedByBudget,
      });
    }));
  }

  function update(input) {
    const checked = validateMemoryPatchRequest(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '记忆修改请求不正确。', checked.errors));
    return guarded(() => transaction((database) => {
      const patch = checked.value;
      const row = memoryRow(database, patch.id);
      if (!row || row.learner_id !== patch.learnerId) {
        return response(404, errorBody('memory_not_found', '没有找到这条记忆。'));
      }
      if (row.status === 'superseded') {
        return response(409, errorBody('memory_superseded', '这条记忆已被新版本取代，不能再修改；请查看版本历史。'));
      }
      const finalContent = patch.content ?? String(row.content);
      const normalized = normalizeContent(finalContent);
      const finalType = patch.type ?? row.type;
      const oldStructured = parseJson(row.structured_data_json, {});
      const finalStructured = patch.structuredData === undefined
        ? oldStructured
        : (patch.structuredData === null ? {} : patch.structuredData);
      const finalConfidence = patch.confidence ?? Number(row.confidence);
      const finalImportance = patch.importance ?? Number(row.importance);
      const finalExpiresAt = patch.expiresAt === undefined ? row.expires_at : patch.expiresAt;
      const finalStatus = patch.status ?? row.status;
      const timestamp = nowDate().toISOString();
      const contentOrTypeChanged = normalized !== String(row.normalized_content) || finalType !== row.type;
      const nextDedupeKey = contentOrTypeChanged
        ? `manual:${finalType}:${contentHash(normalized)}`
        : String(row.dedupe_key);
      const dedupeConflict = activeByDedupe(database, patch.learnerId, nextDedupeKey, row.id);
      if (dedupeConflict) {
        return response(409, errorBody('duplicate_memory', '已有相同的记忆，不能重复保存。'));
      }
      const conflicts = conflictRows(database, {
        learnerId: patch.learnerId,
        type: finalType,
        topicKey: row.topic_key || null,
        normalizedContent: normalized,
        excludeId: row.id,
      });
      const needsConflictCheck = Boolean(conflicts.length)
        && (contentOrTypeChanged || patch.status === 'confirmed' || patch.resolveConflict === true);
      if (needsConflictCheck) {
        if (patch.resolveConflict === true) {
          if (finalStatus !== 'confirmed') {
            return response(400, errorBody('resolve_requires_confirmation', '解决冲突前需要先确认采用这条记忆。'));
          }
        } else {
          return response(409, errorBody(
            'memory_conflict',
            '这条记忆与已有记忆冲突；请先确认采用哪一条，再解决冲突。',
            conflicts.map((item) => String(item.id)),
          ));
        }
      }
      const structuredChanged = JSON.stringify(oldStructured) !== JSON.stringify(finalStructured);
      const changed = normalized !== String(row.normalized_content)
        || finalType !== row.type
        || structuredChanged
        || finalConfidence !== Number(row.confidence)
        || finalImportance !== Number(row.importance)
        || (finalExpiresAt || null) !== (row.expires_at || null)
        || finalStatus !== row.status
        || nextDedupeKey !== String(row.dedupe_key)
        || Boolean(conflicts.length && patch.resolveConflict === true);
      if (!changed) return response(200, detailResult(database, row));

      if (conflicts.length && patch.resolveConflict === true) {
        for (const conflict of conflicts) {
          database.prepare(`
            UPDATE learner_memories
            SET status = 'superseded', version = version + 1, updated_at = ?
            WHERE id = ?
          `).run(timestamp, conflict.id);
          recordVersion(database, conflict.id, 'superseded_by_conflict_resolution', timestamp);
        }
      }
      database.prepare(`
        UPDATE learner_memories SET
          content = ?, normalized_content = ?, type = ?, structured_data_json = ?,
          confidence = ?, importance = ?, expires_at = ?, status = ?, dedupe_key = ?,
          version = version + 1, updated_at = ?
        WHERE id = ?
      `).run(
        normalized,
        normalized,
        finalType,
        JSON.stringify(finalStructured || {}),
        finalConfidence,
        finalImportance,
        finalExpiresAt || null,
        finalStatus,
        nextDedupeKey,
        timestamp,
        row.id,
      );
      let changeReason = 'edited';
      if (conflicts.length && patch.resolveConflict === true) changeReason = 'conflict_resolved';
      else if (finalStatus !== row.status) changeReason = finalStatus === 'confirmed' ? 'confirmed' : 'reopened';
      recordVersion(database, row.id, changeReason, timestamp);
      for (const conflict of conflicts) {
        if (patch.resolveConflict === true) addLink(database, row.id, 'memory', String(conflict.id), timestamp);
      }
      return response(200, detailResult(database, memoryRow(database, row.id)));
    }));
  }

  function remove(input) {
    const checked = validateMemoryGetInput(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '删除记忆请求不正确。', checked.errors));
    return guarded(() => transaction((database) => {
      const row = memoryRow(database, checked.value.id);
      if (!row || row.learner_id !== checked.value.learnerId) {
        return response(404, errorBody('memory_not_found', '没有找到这条记忆。'));
      }
      database.prepare('DELETE FROM learner_memories WHERE id = ?').run(row.id);
      return response(200, { learnerId: checked.value.learnerId, id: String(row.id), deleted: true });
    }));
  }

  function clearLearner(input) {
    if (!isRecord(input) || typeof input.learnerId !== 'string' || !input.learnerId.trim()
      || input.learnerId.length > 80 || /[\u0000-\u001f\u007f]/.test(input.learnerId)) {
      return response(400, errorBody('invalid_request', '清空记忆请求不正确。', ['learnerId_invalid']));
    }
    const learnerId = input.learnerId;
    return guarded(() => transaction((database) => {
      const count = (table) => Number(database.prepare(
        `SELECT COUNT(*) AS count FROM ${table} WHERE learner_id = ?`,
      ).get(learnerId)?.count) || 0;
      const deletedMemories = Number(database.prepare(
        'SELECT COUNT(*) AS count FROM learner_memories WHERE learner_id = ?',
      ).get(learnerId)?.count) || 0;
      const deletedVersions = Number(database.prepare(`
        SELECT COUNT(*) AS count FROM memory_versions
        WHERE memory_id IN (SELECT id FROM learner_memories WHERE learner_id = ?)
      `).get(learnerId)?.count) || 0;
      const deletedLinks = Number(database.prepare(`
        SELECT COUNT(*) AS count FROM memory_links
        WHERE memory_id IN (SELECT id FROM learner_memories WHERE learner_id = ?)
      `).get(learnerId)?.count) || 0;
      const deletedAccessEvents = count('memory_access_events');
      database.prepare('DELETE FROM learner_memories WHERE learner_id = ?').run(learnerId);
      const reset = database.prepare('DELETE FROM learner_memory_settings WHERE learner_id = ?').run(learnerId);
      return response(200, {
        learnerId,
        cleared: true,
        deletedMemories,
        deletedVersions,
        deletedLinks,
        deletedAccessEvents,
        resetSettings: Number(reset.changes) > 0,
      });
    }));
  }

  function setSettings(input) {
    const checked = validateMemorySettingsRequest(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '记忆类型开关请求不正确。', checked.errors));
    return guarded(() => transaction((database) => {
      const timestamp = nowDate().toISOString();
      const disabledTypes = checked.value.disabledTypes;
      writeSettings(database, checked.value.learnerId, disabledTypes, timestamp);
      return response(200, settingsShape(checked.value.learnerId, disabledTypes, timestamp));
    }));
  }

  function close() {
    try {
      db?.close();
    } catch {
      // Closing is best-effort for shutdown/tests only.
    }
    db = null;
    databaseUnavailable = false;
  }

  return {
    summary,
    list,
    get,
    submitCandidates,
    recall,
    update,
    remove,
    clearLearner,
    setSettings,
    close,
  };
}

function sendResult(res, operation) {
  try {
    const result = operation();
    res.status(result.status).json(result.body);
  } catch {
    res.status(503).json(errorBody('memory_unavailable', '长期记忆暂时不可用；本轮不会注入或写入记忆。'));
  }
}

export function createMemoryHandlers(service) {
  return {
    summary(req, res) {
      sendResult(res, () => service.summary({ learnerId: req.query?.learnerId }));
    },
    list(req, res) {
      sendResult(res, () => service.list({
        learnerId: req.query?.learnerId,
        type: req.query?.type,
        status: req.query?.status,
        limit: req.query?.limit,
      }));
    },
    get(req, res) {
      sendResult(res, () => service.get({ learnerId: req.query?.learnerId, id: req.params.id }));
    },
    submitCandidates(req, res) {
      sendResult(res, () => service.submitCandidates(req.body));
    },
    recall(req, res) {
      sendResult(res, () => service.recall(req.body));
    },
    update(req, res) {
      const body = isRecord(req.body) ? req.body : {};
      sendResult(res, () => service.update({ ...body, id: req.params.id }));
    },
    remove(req, res) {
      sendResult(res, () => service.remove({ learnerId: req.query?.learnerId, id: req.params.id }));
    },
    clearLearner(req, res) {
      sendResult(res, () => service.clearLearner({ learnerId: req.params.learnerId }));
    },
    setSettings(req, res) {
      const body = isRecord(req.body) ? req.body : {};
      sendResult(res, () => service.setSettings({ ...body, learnerId: req.params.learnerId }));
    },
  };
}
