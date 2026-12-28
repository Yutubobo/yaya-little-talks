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
  MEMORY_V2_BACKUP_FORMAT,
  MEMORY_V2_BACKUP_FORMAT_VERSION,
  MEMORY_V2_DEFAULT_MAX_CHARS,
  MEMORY_V2_DEFAULT_RECALL_LIMIT,
  MEMORY_V2_MAX_BACKUP_BYTES,
  MEMORY_V2_POLICY_VERSION,
  MEMORY_V2_SCHEMA_VERSION,
  formatMemoryError,
  scoreMemoryMatch,
  validateMemoryCandidateSeed,
  validateMemoryCandidateSubmitRequest,
  validateMemoryGetInput,
  validateMemoryListInput,
  validateMemoryPatchRequest,
  validateMemoryRecallRequest,
  validateMemorySettingsRequest,
  validateMemoryStructuredData,
  validateMemorySummaryInput,
} from '../shared/memoryV2.ts';

const DEFAULT_DB_PATH = 'memory/.data/memory.sqlite3';
const MAX_EVIDENCE_IDS = 50;
const MEMORY_ID_PATTERN = /^mem_[A-Za-z0-9-]{8,80}$/;
const MAX_BACKUP_MEMORIES = 500;
const MAX_BACKUP_VERSIONS = 5000;
const MAX_BACKUP_LINKS = 5000;
const MAX_BACKUP_ACCESS_EVENTS = 5000;
const BACKUP_REF_TYPES = new Set(['session', 'evidence', 'turn', 'memory']);
const MEMORY_SEMANTIC_MAX_CANDIDATES = 40;
const MEMORY_SEMANTIC_MAX_NEW_EMBEDDINGS = 8;
const MEMORY_SEMANTIC_DEFAULT_MIN_SIMILARITY = 0.55;
const MEMORY_SEMANTIC_DEFAULT_MODEL = 'memory-semantic-v1';

function validSemanticVector(vector) {
  return Array.isArray(vector)
    && vector.length >= 2
    && vector.length <= 8192
    && vector.every((item) => typeof item === 'number' && Number.isFinite(item));
}

function vectorBlob(vector) {
  return Buffer.from(new Float32Array(vector).buffer);
}

function blobVector(blob) {
  if (!(blob instanceof Uint8Array) || blob.byteLength === 0 || blob.byteLength % 4 !== 0) return null;
  const copy = Buffer.from(blob);
  const array = new Float32Array(copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength));
  return Array.from(array);
}

function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || left.length === 0) return null;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return null;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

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

function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return 'null';
}

function backupDigest(data) {
  return createHash('sha256').update(canonicalJson(data), 'utf8').digest('hex');
}

function isIsoTimestamp(value) {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function isoTimestamp(value) {
  return new Date(value).toISOString();
}

function jsonByteLength(value) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? Infinity : Buffer.byteLength(serialized, 'utf8');
  } catch {
    return Infinity;
  }
}

function hasOnlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function validateBackupMemory(raw, index) {
  const at = `memories[${index}]`;
  if (!isRecord(raw)) return { ok: false, errors: [`${at}_not_object`] };
  const allowed = [
    'id', 'type', 'content', 'normalizedContent', 'structuredData', 'sourceSessionId',
    'sourceEvidenceIds', 'sourceKind', 'topicKey', 'dedupeKey', 'confidence', 'importance',
    'status', 'version', 'createdAt', 'updatedAt', 'lastAccessedAt', 'expiresAt',
  ];
  if (!hasOnlyKeys(raw, allowed)) return { ok: false, errors: [`${at}_field_not_allowed`] };
  const errors = [];
  if (typeof raw.id !== 'string' || !MEMORY_ID_PATTERN.test(raw.id)) errors.push(`${at}_id_invalid`);
  if (!['candidate', 'confirmed', 'superseded'].includes(raw.status)) errors.push(`${at}_status_invalid`);
  if (!Number.isInteger(raw.version) || raw.version < 1) errors.push(`${at}_version_invalid`);
  if (!['parent', 'tutor_v2_rule'].includes(raw.sourceKind)) errors.push(`${at}_sourceKind_invalid`);
  if (!Array.isArray(raw.sourceEvidenceIds)) errors.push(`${at}_sourceEvidenceIds_invalid`);
  if (typeof raw.dedupeKey !== 'string' || !raw.dedupeKey) errors.push(`${at}_dedupeKey_invalid`);
  if (!isIsoTimestamp(raw.createdAt)) errors.push(`${at}_createdAt_invalid`);
  if (!isIsoTimestamp(raw.updatedAt)) errors.push(`${at}_updatedAt_invalid`);
  if (raw.lastAccessedAt !== null && raw.lastAccessedAt !== undefined && !isIsoTimestamp(raw.lastAccessedAt)) {
    errors.push(`${at}_lastAccessedAt_invalid`);
  }
  if (raw.sourceSessionId !== null && raw.sourceSessionId !== undefined && typeof raw.sourceSessionId !== 'string') {
    errors.push(`${at}_sourceSessionId_invalid`);
  }
  if (raw.topicKey !== null && raw.topicKey !== undefined && typeof raw.topicKey !== 'string') {
    errors.push(`${at}_topicKey_invalid`);
  }
  if (raw.expiresAt !== null && raw.expiresAt !== undefined && !isIsoTimestamp(raw.expiresAt)) {
    errors.push(`${at}_expiresAt_invalid`);
  }
  if (raw.structuredData !== undefined && !isRecord(raw.structuredData)) errors.push(`${at}_structuredData_invalid`);
  if (errors.length) return { ok: false, errors };
  const seed = validateMemoryCandidateSeed({
    type: raw.type,
    content: raw.content,
    confidence: raw.confidence,
    importance: raw.importance,
    structuredData: raw.structuredData,
    sourceEvidenceIds: raw.sourceEvidenceIds,
    ...(typeof raw.sourceSessionId === 'string' ? { sourceSessionId: raw.sourceSessionId } : {}),
    ...(typeof raw.topicKey === 'string' ? { topicKey: raw.topicKey } : {}),
    dedupeKey: raw.dedupeKey,
    ...(typeof raw.expiresAt === 'string' ? { expiresAt: raw.expiresAt } : {}),
  });
  if (!seed.ok) return { ok: false, errors: seed.errors.map((error) => `${at}.${error}`) };
  if (raw.normalizedContent !== seed.value.content) errors.push(`${at}_normalizedContent_invalid`);
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    value: {
      id: raw.id,
      type: seed.value.type,
      content: seed.value.content,
      normalizedContent: seed.value.content,
      structuredData: seed.value.structuredData || {},
      sourceSessionId: seed.value.sourceSessionId ?? null,
      sourceEvidenceIds: seed.value.sourceEvidenceIds || [],
      sourceKind: raw.sourceKind,
      topicKey: seed.value.topicKey ?? null,
      dedupeKey: seed.value.dedupeKey,
      confidence: seed.value.confidence,
      importance: seed.value.importance,
      status: raw.status,
      version: raw.version,
      createdAt: isoTimestamp(raw.createdAt),
      updatedAt: isoTimestamp(raw.updatedAt),
      lastAccessedAt: raw.lastAccessedAt ? isoTimestamp(raw.lastAccessedAt) : null,
      expiresAt: seed.value.expiresAt ?? null,
    },
  };
}

function validateBackupVersionSnapshot(raw, expectedVersion) {
  if (!isRecord(raw)) return { ok: false, errors: ['snapshot_not_object'] };
  const allowed = [
    'version', 'content', 'type', 'status', 'confidence', 'importance', 'structuredData',
    'sourceSessionId', 'sourceEvidenceIds', 'expiresAt', 'changeReason', 'createdAt',
  ];
  if (!hasOnlyKeys(raw, allowed)) return { ok: false, errors: ['snapshot_field_not_allowed'] };
  const errors = [];
  if (raw.version !== expectedVersion || !Number.isInteger(raw.version) || raw.version < 1) errors.push('version_invalid');
  if (!['candidate', 'confirmed', 'superseded'].includes(raw.status)) errors.push('status_invalid');
  if (!isIsoTimestamp(raw.createdAt)) errors.push('createdAt_invalid');
  if (typeof raw.changeReason !== 'string' || !raw.changeReason.trim() || raw.changeReason.length > 120
    || /[\u0000-\u001f\u007f]/.test(raw.changeReason)) errors.push('changeReason_invalid');
  if (errors.length) return { ok: false, errors };
  const seed = validateMemoryCandidateSeed({
    type: raw.type,
    content: raw.content,
    confidence: raw.confidence,
    importance: raw.importance,
    ...(raw.structuredData !== undefined ? { structuredData: raw.structuredData } : {}),
    ...(raw.sourceEvidenceIds !== undefined ? { sourceEvidenceIds: raw.sourceEvidenceIds } : {}),
    ...(typeof raw.sourceSessionId === 'string' ? { sourceSessionId: raw.sourceSessionId } : {}),
    ...(typeof raw.expiresAt === 'string' ? { expiresAt: raw.expiresAt } : {}),
  });
  if (!seed.ok) return { ok: false, errors: seed.errors };
  const normalized = {
    ...raw,
    content: seed.value.content,
    type: seed.value.type,
    confidence: seed.value.confidence,
    importance: seed.value.importance,
    ...(seed.value.structuredData !== undefined ? { structuredData: seed.value.structuredData } : {}),
    ...(seed.value.sourceEvidenceIds?.length ? { sourceEvidenceIds: seed.value.sourceEvidenceIds } : {}),
    ...(seed.value.sourceSessionId ? { sourceSessionId: seed.value.sourceSessionId } : {}),
    ...(seed.value.expiresAt ? { expiresAt: seed.value.expiresAt } : {}),
    createdAt: isoTimestamp(raw.createdAt),
  };
  return { ok: true, value: normalized };
}

function validateBackupImportRequest(input) {
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  const learner = validateMemorySummaryInput({ learnerId: input.learnerId });
  const errors = [];
  if (!learner.ok) errors.push(...learner.errors);
  if (input.mode !== 'replace') errors.push('mode_must_be_replace');
  if (!hasOnlyKeys(input, ['learnerId', 'mode', 'backup'])) errors.push('request_field_not_allowed');
  const backup = input.backup;
  if (!isRecord(backup)) return { ok: false, errors: [...errors, 'backup_not_object'] };
  if (jsonByteLength(backup) > MEMORY_V2_MAX_BACKUP_BYTES) {
    return { ok: false, tooLarge: true, errors: [...errors, 'backup_too_large'] };
  }
  if (!hasOnlyKeys(backup, ['format', 'formatVersion', 'exportedAt', 'schemaVersion', 'policyVersion', 'data', 'integrity', 'counts'])) {
    errors.push('backup_field_not_allowed');
  }
  if (backup.format !== MEMORY_V2_BACKUP_FORMAT) errors.push('format_invalid');
  if (backup.formatVersion !== MEMORY_V2_BACKUP_FORMAT_VERSION) errors.push('formatVersion_unsupported');
  if (backup.schemaVersion !== MEMORY_V2_SCHEMA_VERSION) errors.push('schemaVersion_unsupported');
  if (backup.policyVersion !== MEMORY_V2_POLICY_VERSION) errors.push('policyVersion_unsupported');
  if (!isIsoTimestamp(backup.exportedAt)) errors.push('exportedAt_invalid');
  if (!isRecord(backup.integrity) || backup.integrity.algorithm !== 'sha256'
    || typeof backup.integrity.digest !== 'string' || !/^[a-f0-9]{64}$/.test(backup.integrity.digest)
    || !hasOnlyKeys(backup.integrity, ['algorithm', 'digest'])) {
    errors.push('integrity_invalid');
  }
  const data = backup.data;
  if (!isRecord(data)) return { ok: false, errors: [...errors, 'data_not_object'] };
  if (!hasOnlyKeys(data, ['learnerId', 'settings', 'memories', 'versions', 'links', 'accessEvents'])) {
    errors.push('data_field_not_allowed');
  }
  if (learner.ok && data.learnerId !== learner.value.learnerId) errors.push('learner_mismatch');
  if (!Array.isArray(data.memories) || data.memories.length > MAX_BACKUP_MEMORIES) errors.push('memories_invalid');
  if (!Array.isArray(data.versions) || data.versions.length > MAX_BACKUP_VERSIONS) errors.push('versions_invalid');
  if (!Array.isArray(data.links) || data.links.length > MAX_BACKUP_LINKS) errors.push('links_invalid');
  if (!Array.isArray(data.accessEvents) || data.accessEvents.length > MAX_BACKUP_ACCESS_EVENTS) errors.push('accessEvents_invalid');
  if (!isRecord(data.settings) || !hasOnlyKeys(data.settings, ['disabledTypes', 'updatedAt'])
    || !Array.isArray(data.settings.disabledTypes)
    || data.settings.disabledTypes.length > LEARNER_MEMORY_TYPES.length
    || data.settings.disabledTypes.some((type, index, items) => (
      !LEARNER_MEMORY_TYPES.includes(type) || items.indexOf(type) !== index
    ))
    || (data.settings.updatedAt !== null && !isIsoTimestamp(data.settings.updatedAt))) {
    errors.push('settings_invalid');
  }
  if (isRecord(backup.integrity) && backup.integrity.algorithm === 'sha256'
    && typeof backup.integrity.digest === 'string' && backup.integrity.digest !== backupDigest(data)) {
    errors.push('backup_checksum_mismatch');
  }
  const countFields = ['memories', 'versions', 'links', 'accessEvents'];
  if (!isRecord(backup.counts) || !hasOnlyKeys(backup.counts, countFields)
    || countFields.some((field) => backup.counts[field] !== (Array.isArray(data[field]) ? data[field].length : -1))) {
    errors.push('counts_invalid');
  }
  if (!Array.isArray(data.memories) || !Array.isArray(data.versions) || !Array.isArray(data.links)
    || !Array.isArray(data.accessEvents)) {
    return { ok: false, errors: [...new Set(errors)] };
  }

  const memories = [];
  const ids = new Set();
  const activeDedupe = new Set();
  for (const [index, raw] of data.memories.entries()) {
    const checked = validateBackupMemory(raw, index);
    if (!checked.ok) {
      errors.push(...checked.errors);
      continue;
    }
    if (ids.has(checked.value.id)) errors.push(`memories[${index}].id_duplicate`);
    if (checked.value.status !== 'superseded') {
      if (activeDedupe.has(checked.value.dedupeKey)) errors.push(`memories[${index}].dedupeKey_duplicate`);
      activeDedupe.add(checked.value.dedupeKey);
    }
    ids.add(checked.value.id);
    memories.push(checked.value);
  }

  const versions = [];
  const versionKeys = new Set();
  const versionByMemory = new Map();
  for (const [index, raw] of data.versions.entries()) {
    if (!isRecord(raw) || !hasOnlyKeys(raw, ['memoryId', 'version', 'snapshot', 'changeReason', 'createdAt'])) {
      errors.push(`versions[${index}]_invalid`);
      continue;
    }
    if (typeof raw.memoryId !== 'string' || !ids.has(raw.memoryId)) errors.push(`versions[${index}].memoryId_invalid`);
    if (!Number.isInteger(raw.version) || raw.version < 1) errors.push(`versions[${index}].version_invalid`);
    if (!isIsoTimestamp(raw.createdAt)) errors.push(`versions[${index}].createdAt_invalid`);
    if (typeof raw.changeReason !== 'string' || !raw.changeReason.trim() || raw.changeReason.length > 120
      || /[\u0000-\u001f\u007f]/.test(raw.changeReason)) errors.push(`versions[${index}].changeReason_invalid`);
    const snapshot = validateBackupVersionSnapshot(raw.snapshot, raw.version);
    if (!snapshot.ok) errors.push(...snapshot.errors.map((error) => `versions[${index}].snapshot.${error}`));
    if (errors.length) continue;
    const key = `${raw.memoryId}:${raw.version}`;
    if (versionKeys.has(key)) errors.push(`versions[${index}]_duplicate`);
    versionKeys.add(key);
    versionByMemory.set(raw.memoryId, Math.max(versionByMemory.get(raw.memoryId) || 0, raw.version));
    versions.push({
      memoryId: raw.memoryId,
      version: raw.version,
      snapshot: snapshot.value,
      changeReason: raw.changeReason.trim(),
      createdAt: isoTimestamp(raw.createdAt),
    });
  }
  for (const memory of memories) {
    if (versionByMemory.get(memory.id) !== memory.version) errors.push(`memory_version_history_missing:${memory.id}`);
  }

  const links = [];
  const linkKeys = new Set();
  for (const [index, raw] of data.links.entries()) {
    if (!isRecord(raw) || !hasOnlyKeys(raw, ['memoryId', 'refType', 'refId', 'createdAt'])) {
      errors.push(`links[${index}]_invalid`);
      continue;
    }
    if (typeof raw.memoryId !== 'string' || !ids.has(raw.memoryId)) errors.push(`links[${index}].memoryId_invalid`);
    if (typeof raw.refType !== 'string' || !BACKUP_REF_TYPES.has(raw.refType)) errors.push(`links[${index}].refType_invalid`);
    if (typeof raw.refId !== 'string' || !raw.refId || raw.refId.length > 300 || /[\u0000-\u001f\u007f]/.test(raw.refId)) errors.push(`links[${index}].refId_invalid`);
    if (raw.refType === 'memory' && (typeof raw.refId !== 'string' || !ids.has(raw.refId))) errors.push(`links[${index}].refId_invalid`);
    if (!isIsoTimestamp(raw.createdAt)) errors.push(`links[${index}].createdAt_invalid`);
    if (errors.length) continue;
    const key = `${raw.memoryId}\u0000${raw.refType}\u0000${raw.refId}`;
    if (linkKeys.has(key)) errors.push(`links[${index}]_duplicate`);
    linkKeys.add(key);
    links.push({
      memoryId: raw.memoryId,
      refType: raw.refType,
      refId: raw.refId,
      createdAt: isoTimestamp(raw.createdAt),
    });
  }

  const accessEvents = [];
  for (const [index, raw] of data.accessEvents.entries()) {
    if (!isRecord(raw) || !hasOnlyKeys(raw, ['memoryId', 'sessionId', 'queryDigest', 'rank', 'at'])) {
      errors.push(`accessEvents[${index}]_invalid`);
      continue;
    }
    if (typeof raw.memoryId !== 'string' || !ids.has(raw.memoryId)) errors.push(`accessEvents[${index}].memoryId_invalid`);
    if (raw.sessionId !== null && (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()
      || raw.sessionId.length > 120 || /[\u0000-\u001f\u007f]/.test(raw.sessionId))) errors.push(`accessEvents[${index}].sessionId_invalid`);
    if (typeof raw.queryDigest !== 'string' || !/^[a-f0-9]{64}$/.test(raw.queryDigest)) errors.push(`accessEvents[${index}].queryDigest_invalid`);
    if (!Number.isInteger(raw.rank) || raw.rank < 0 || raw.rank > 10000) errors.push(`accessEvents[${index}].rank_invalid`);
    if (!isIsoTimestamp(raw.at)) errors.push(`accessEvents[${index}].at_invalid`);
    if (errors.length) continue;
    accessEvents.push({
      memoryId: raw.memoryId,
      sessionId: raw.sessionId,
      queryDigest: raw.queryDigest,
      rank: raw.rank,
      at: isoTimestamp(raw.at),
    });
  }

  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    value: {
      learnerId: learner.value.learnerId,
      settings: {
        disabledTypes: [...data.settings.disabledTypes],
        updatedAt: data.settings.updatedAt ? isoTimestamp(data.settings.updatedAt) : null,
      },
      memories,
      versions,
      links,
      accessEvents,
    },
  };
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
    PRAGMA secure_delete = ON;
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
    CREATE TABLE IF NOT EXISTS memory_embeddings (
      memory_id TEXT NOT NULL REFERENCES learner_memories(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      dimension INTEGER NOT NULL,
      vector BLOB NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(memory_id, model)
    );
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
  const embedText = typeof options.embedText === 'function' ? options.embedText : null;
  const semanticModel = typeof options.semanticModel === 'string' && options.semanticModel.trim()
    ? options.semanticModel.trim().slice(0, 120)
    : MEMORY_SEMANTIC_DEFAULT_MODEL;
  const semanticMinSimilarity = Number.isFinite(options.semanticMinSimilarity)
    ? Math.min(1, Math.max(-1, Number(options.semanticMinSimilarity)))
    : MEMORY_SEMANTIC_DEFAULT_MIN_SIMILARITY;
  let db = null;
  let databaseUnavailable = false;

  function enabled() {
    return isV2FeatureEnabled('memory', { YAYA_MEMORY_V2_ENABLED: getEnv('YAYA_MEMORY_V2_ENABLED') });
  }

  function semanticEnabled() {
    return isV2FeatureEnabled('memorySemantic', {
      YAYA_MEMORY_SEMANTIC_V2_ENABLED: getEnv('YAYA_MEMORY_SEMANTIC_V2_ENABLED'),
    });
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

  function checkpointWal(database) {
    try {
      const row = database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      return Number(row?.busy) === 0 ? 'truncated' : 'busy';
    } catch {
      return 'failed';
    }
  }

  // Best-effort removal of deleted page images from the live database/WAL files.
  // VACUUM runs only for whole-learner deletion to avoid rebuilding the DB per row.
  // This is not a guarantee for filesystem snapshots, backups or SSD remanence.
  function privacyCompaction(database, { vacuum }) {
    const walCheckpointBefore = checkpointWal(database);
    let vacuumed = false;
    let walCheckpointAfter = 'not_run';
    if (vacuum) {
      try {
        database.exec('VACUUM');
        vacuumed = true;
        walCheckpointAfter = checkpointWal(database);
      } catch {
        vacuumed = false;
        walCheckpointAfter = 'not_run';
      }
    }
    return { secureDelete: true, walCheckpointBefore, vacuumed, walCheckpointAfter };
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

  async function recallSemantic(input, recallOptions = {}) {
    const checked = validateMemoryRecallRequest(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '记忆召回请求不正确。', checked.errors));
    if (!semanticEnabled()) return recall(input);
    if (!enabled()) return recall(input);
    const fallback = (reason, extra = {}) => {
      const result = recall(input);
      if (result.status === 200) {
        result.body = {
          ...result.body,
          providerCalls: extra.providerCalls ?? result.body.providerCalls ?? 0,
          semantic: {
            enabled: true,
            used: false,
            model: semanticModel,
            candidateCount: extra.candidateCount ?? 0,
            embeddedCount: extra.embeddedCount ?? 0,
            matchedCount: 0,
            reason,
          },
        };
      }
      return result;
    };
    if (!embedText) return fallback('no_embedder');
    try {
      const database = openDatabase();
      const timestamp = nowDate().toISOString();
      const settings = readSettings(database, checked.value.learnerId);
      const disabled = new Set(settings.disabledTypes);
      const wantedTypes = checked.value.types || LEARNER_MEMORY_TYPES;
      const allowedTypes = wantedTypes.filter((type) => !disabled.has(type));
      if (!allowedTypes.length) return fallback('below_threshold');
      const limit = checked.value.limit ?? MEMORY_V2_DEFAULT_RECALL_LIMIT;
      const maxChars = checked.value.maxChars ?? MEMORY_V2_DEFAULT_MAX_CHARS;
      const placeholders = allowedTypes.map(() => '?').join(',');
      const rows = database.prepare(`
        SELECT * FROM learner_memories
        WHERE learner_id = ? AND status = 'confirmed' AND type IN (${placeholders})
          AND (expires_at IS NULL OR expires_at > ?)
        ORDER BY updated_at DESC, id LIMIT ?
      `).all(checked.value.learnerId, ...allowedTypes, timestamp, MEMORY_SEMANTIC_MAX_CANDIDATES);
      const candidates = rows.map((row) => ({ row, memory: mappedMemory(row) }));
      const lexical = [];
      for (const candidate of candidates) {
        const match = scoreMemoryMatch({
          content: candidate.memory.content,
          structuredData: candidate.memory.structuredData,
          confidence: candidate.memory.confidence,
          importance: candidate.memory.importance,
          topicKey: candidate.row.topic_key || undefined,
        }, checked.value.query);
        if (match) lexical.push({ memory: candidate.memory, match });
      }
      lexical.sort((left, right) => right.match.score - left.match.score
        || right.memory.importance - left.memory.importance
        || right.memory.confidence - left.memory.confidence
        || right.memory.updatedAt.localeCompare(left.memory.updatedAt)
        || right.memory.id.localeCompare(left.memory.id));

      let providerCalls = 0;
      let queryVector;
      try {
        providerCalls += 1;
        queryVector = await embedText(checked.value.query, recallOptions.signal);
      } catch {
        return fallback('embedding_unavailable', { providerCalls, candidateCount: candidates.length });
      }
      if (!validSemanticVector(queryVector)) {
        return fallback('embedding_unavailable', { providerCalls, candidateCount: candidates.length });
      }

      let embeddedCount = 0;
      const vectors = new Map();
      for (const candidate of candidates) {
        const { memory } = candidate;
        const contentHash = createHash('sha256').update(memory.content, 'utf8').digest('hex');
        const cached = database.prepare(
          'SELECT content_hash, dimension, vector FROM memory_embeddings WHERE memory_id = ? AND model = ?',
        ).get(memory.id, semanticModel);
        let vector = null;
        if (cached && String(cached.content_hash) === contentHash) {
          const decoded = blobVector(cached.vector);
          if (decoded && decoded.length === Number(cached.dimension)) vector = decoded;
        }
        if (!vector && embeddedCount < MEMORY_SEMANTIC_MAX_NEW_EMBEDDINGS) {
          embeddedCount += 1;
          providerCalls += 1;
          try {
            const next = await embedText(memory.content, recallOptions.signal);
            if (validSemanticVector(next)) {
              vector = next;
              database.prepare(`
                INSERT INTO memory_embeddings(memory_id, model, content_hash, dimension, vector, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(memory_id, model) DO UPDATE SET
                  content_hash=excluded.content_hash, dimension=excluded.dimension,
                  vector=excluded.vector, updated_at=excluded.updated_at
              `).run(memory.id, semanticModel, contentHash, next.length, vectorBlob(next), timestamp);
            }
          } catch {
            // One failed embedding must not discard other candidates or lexical matches.
          }
        }
        if (vector) vectors.set(memory.id, vector);
      }

      const semanticMatches = [];
      for (const candidate of candidates) {
        const vector = vectors.get(candidate.memory.id);
        if (!vector) continue;
        const similarity = cosineSimilarity(queryVector, vector);
        if (similarity === null || similarity < semanticMinSimilarity) continue;
        semanticMatches.push({ memory: candidate.memory, similarity });
      }
      semanticMatches.sort((left, right) => right.similarity - left.similarity
        || right.memory.importance - left.memory.importance
        || right.memory.confidence - left.memory.confidence
        || right.memory.updatedAt.localeCompare(left.memory.updatedAt)
        || right.memory.id.localeCompare(left.memory.id));

      const lexicalRank = new Map(lexical.map((entry, index) => [entry.memory.id, index + 1]));
      const semanticRank = new Map(semanticMatches.map((entry, index) => [entry.memory.id, index + 1]));
      const lexicalById = new Map(lexical.map((entry) => [entry.memory.id, entry]));
      const semanticById = new Map(semanticMatches.map((entry) => [entry.memory.id, entry]));
      const merged = [];
      for (const id of new Set([...lexicalById.keys(), ...semanticById.keys()])) {
        const memory = (lexicalById.get(id) || semanticById.get(id)).memory;
        const leftRank = lexicalRank.get(id);
        const rightRank = semanticRank.get(id);
        const score = (leftRank ? 1 / (60 + leftRank) : 0) + (rightRank ? 1 / (60 + rightRank) : 0);
        const matchedBy = [...new Set([
          ...(lexicalById.get(id)?.match.matchedBy || []),
          ...(rightRank ? ['semantic'] : []),
        ])];
        merged.push({ memory, match: { score, matchedBy: matchedBy.length ? matchedBy : ['semantic'] } });
      }
      merged.sort((left, right) => right.match.score - left.match.score
        || right.memory.importance - left.memory.importance
        || right.memory.confidence - left.memory.confidence
        || right.memory.updatedAt.localeCompare(left.memory.updatedAt)
        || right.memory.id.localeCompare(left.memory.id));

      const items = [];
      let usedChars = 0;
      let truncatedByBudget = false;
      for (const { memory, match } of merged) {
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
      transaction((tx) => {
        for (const [rank, item] of items.entries()) {
          tx.prepare('UPDATE learner_memories SET last_accessed_at = ? WHERE id = ?').run(timestamp, item.id);
          tx.prepare(`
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
      });
      return response(200, {
        learnerId: checked.value.learnerId,
        limit,
        maxChars,
        disabledTypes: settings.disabledTypes,
        providerCalls,
        items,
        count: items.length,
        reason: items.length ? 'ok' : 'no_match',
        usedChars,
        estimatedPromptTokens: Math.ceil(usedChars / 4),
        truncatedByBudget,
        semantic: {
          enabled: true,
          used: semanticMatches.length > 0,
          model: semanticModel,
          candidateCount: candidates.length,
          embeddedCount,
          matchedCount: semanticMatches.length,
          reason: semanticMatches.length > 0 ? 'ok' : 'below_threshold',
        },
      });
    } catch {
      return fallback('embedding_unavailable');
    }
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
    return guarded(() => {
      const result = transaction((database) => {
        const row = memoryRow(database, checked.value.id);
        if (!row || row.learner_id !== checked.value.learnerId) {
          return response(404, errorBody('memory_not_found', '没有找到这条记忆。'));
        }
        database.prepare('DELETE FROM learner_memories WHERE id = ?').run(row.id);
        return response(200, { learnerId: checked.value.learnerId, id: String(row.id), deleted: true });
      });
      if (result.status !== 200) return result;
      result.body.privacyCompaction = privacyCompaction(openDatabase(), { vacuum: false });
      return result;
    });
  }

  function clearLearner(input) {
    if (!isRecord(input) || typeof input.learnerId !== 'string' || !input.learnerId.trim()
      || input.learnerId.length > 80 || /[\u0000-\u001f\u007f]/.test(input.learnerId)) {
      return response(400, errorBody('invalid_request', '清空记忆请求不正确。', ['learnerId_invalid']));
    }
    const learnerId = input.learnerId;
    return guarded(() => {
      const result = transaction((database) => {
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
      });
      if (result.status !== 200) return result;
      result.body.privacyCompaction = privacyCompaction(openDatabase(), { vacuum: true });
      return result;
    });
  }

  function exportBackup(input) {
    const checked = validateMemorySummaryInput(input);
    if (!checked.ok) return response(400, errorBody('invalid_request', '导出长期记忆请求不正确。', checked.errors));
    return guarded(() => {
      const database = openDatabase();
      const learnerId = checked.value.learnerId;
      const settings = readSettings(database, learnerId);
      const rows = database.prepare(`
        SELECT * FROM learner_memories WHERE learner_id = ? ORDER BY created_at, id
      `).all(learnerId);
      const memories = rows.map((row) => ({
        id: String(row.id),
        type: String(row.type),
        content: String(row.content),
        normalizedContent: String(row.normalized_content),
        structuredData: parseJson(row.structured_data_json, {}),
        sourceSessionId: row.source_session_id ? String(row.source_session_id) : null,
        sourceEvidenceIds: stringArray(row.source_evidence_ids_json),
        sourceKind: String(row.source_kind || 'parent'),
        topicKey: row.topic_key ? String(row.topic_key) : null,
        dedupeKey: String(row.dedupe_key),
        confidence: Number(row.confidence),
        importance: Number(row.importance),
        status: String(row.status),
        version: Number(row.version),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        lastAccessedAt: row.last_accessed_at ? String(row.last_accessed_at) : null,
        expiresAt: row.expires_at ? String(row.expires_at) : null,
      }));
      const versions = database.prepare(`
        SELECT v.memory_id, v.version, v.snapshot_json, v.change_reason, v.created_at
        FROM memory_versions v JOIN learner_memories m ON m.id = v.memory_id
        WHERE m.learner_id = ? ORDER BY v.memory_id, v.version
      `).all(learnerId).map((row) => {
        const snapshot = parseJson(row.snapshot_json, null);
        if (!isRecord(snapshot)) throw new Error('memory_export_snapshot_corrupt');
        return {
          memoryId: String(row.memory_id),
          version: Number(row.version),
          snapshot,
          changeReason: String(row.change_reason),
          createdAt: String(row.created_at),
        };
      });
      const links = database.prepare(`
        SELECT l.memory_id, l.ref_type, l.ref_id, l.created_at
        FROM memory_links l JOIN learner_memories m ON m.id = l.memory_id
        WHERE m.learner_id = ? ORDER BY l.memory_id, l.ref_type, l.ref_id
      `).all(learnerId).map((row) => ({
        memoryId: String(row.memory_id),
        refType: String(row.ref_type),
        refId: String(row.ref_id),
        createdAt: String(row.created_at),
      }));
      const accessEvents = database.prepare(`
        SELECT memory_id, session_id, query_digest, rank, at
        FROM memory_access_events WHERE learner_id = ? ORDER BY id
      `).all(learnerId).map((row) => ({
        memoryId: String(row.memory_id),
        sessionId: row.session_id ? String(row.session_id) : null,
        queryDigest: String(row.query_digest),
        rank: Number(row.rank),
        at: String(row.at),
      }));
      const data = {
        learnerId,
        settings: {
          disabledTypes: settings.disabledTypes,
          updatedAt: settings.updatedAt,
        },
        memories,
        versions,
        links,
        accessEvents,
      };
      const body = {
        format: MEMORY_V2_BACKUP_FORMAT,
        formatVersion: MEMORY_V2_BACKUP_FORMAT_VERSION,
        exportedAt: nowDate().toISOString(),
        schemaVersion: MEMORY_V2_SCHEMA_VERSION,
        policyVersion: MEMORY_V2_POLICY_VERSION,
        data,
        integrity: {
          algorithm: 'sha256',
          digest: backupDigest(data),
        },
        counts: {
          memories: memories.length,
          versions: versions.length,
          links: links.length,
          accessEvents: accessEvents.length,
        },
      };
      if (jsonByteLength(body) > MEMORY_V2_MAX_BACKUP_BYTES) {
        return response(413, errorBody(
          'backup_too_large',
          '这位学习者的长期记忆备份超过单次导出上限；未生成文件。',
          [`maxBytes:${MEMORY_V2_MAX_BACKUP_BYTES}`],
        ));
      }
      return response(200, body);
    });
  }

  function importBackup(input) {
    const checked = validateBackupImportRequest(input);
    if (!checked.ok) {
      return response(
        checked.tooLarge ? 413 : 400,
        errorBody(
          checked.tooLarge ? 'backup_too_large' : 'backup_invalid',
          checked.tooLarge ? '长期记忆备份文件过大，未导入。' : '长期记忆备份内容不正确，未导入。',
          checked.errors.slice(0, 20),
        ),
      );
    }
    const data = checked.value;
    return guarded(() => {
      const result = transaction((database) => {
      const timestamp = nowDate().toISOString();
      database.prepare('DELETE FROM learner_memories WHERE learner_id = ?').run(data.learnerId);
      database.prepare('DELETE FROM learner_memory_settings WHERE learner_id = ?').run(data.learnerId);
      if (data.settings.updatedAt !== null) {
        writeSettings(database, data.learnerId, data.settings.disabledTypes, data.settings.updatedAt);
      }
      const insertMemory = database.prepare(`
        INSERT INTO learner_memories(
          id, learner_id, type, content, normalized_content, structured_data_json,
          source_session_id, source_evidence_ids_json, source_kind, topic_key, dedupe_key,
          confidence, importance, status, version, created_at, updated_at, last_accessed_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const memory of data.memories) {
        insertMemory.run(
          memory.id,
          data.learnerId,
          memory.type,
          memory.content,
          memory.normalizedContent,
          JSON.stringify(memory.structuredData || {}),
          memory.sourceSessionId,
          JSON.stringify(memory.sourceEvidenceIds || []),
          memory.sourceKind,
          memory.topicKey,
          memory.dedupeKey,
          memory.confidence,
          memory.importance,
          memory.status,
          memory.version,
          memory.createdAt,
          memory.updatedAt,
          memory.lastAccessedAt,
          memory.expiresAt,
        );
      }
      const insertVersion = database.prepare(`
        INSERT INTO memory_versions(memory_id, version, snapshot_json, change_reason, created_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const version of data.versions) {
        insertVersion.run(
          version.memoryId,
          version.version,
          JSON.stringify(version.snapshot),
          version.changeReason,
          version.createdAt,
        );
      }
      const insertLink = database.prepare(`
        INSERT INTO memory_links(memory_id, ref_type, ref_id, created_at) VALUES (?, ?, ?, ?)
      `);
      for (const link of data.links) {
        insertLink.run(link.memoryId, link.refType, link.refId, link.createdAt);
      }
      const insertEvent = database.prepare(`
        INSERT INTO memory_access_events(learner_id, memory_id, session_id, query_digest, rank, at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const event of data.accessEvents) {
        insertEvent.run(data.learnerId, event.memoryId, event.sessionId, event.queryDigest, event.rank, event.at);
      }
      return response(200, {
        learnerId: data.learnerId,
        imported: true,
        mode: 'replace',
        importedAt: timestamp,
        counts: {
          memories: data.memories.length,
          versions: data.versions.length,
          links: data.links.length,
          accessEvents: data.accessEvents.length,
          settingsRestored: data.settings.updatedAt !== null,
        },
      });
      });
      if (result.status !== 200) return result;
      result.body.privacyCompaction = privacyCompaction(openDatabase(), { vacuum: true });
      return result;
    });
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
    recallSemantic,
    update,
    remove,
    clearLearner,
    exportBackup,
    importBackup,
    setSettings,
    close,
  };
}

async function sendResult(res, operation) {
  try {
    const result = await operation();
    if (!res.headersSent) res.status(result.status).json(result.body);
  } catch {
    if (!res.headersSent) {
      res.status(503).json(errorBody('memory_unavailable', '长期记忆暂时不可用；本轮不会注入或写入记忆。'));
    }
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
      sendResult(res, () => service.recallSemantic(req.body));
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
    exportBackup(req, res) {
      sendResult(res, () => service.exportBackup({ learnerId: req.query?.learnerId }));
    },
    importBackup(req, res) {
      sendResult(res, () => service.importBackup(req.body));
    },
    setSettings(req, res) {
      const body = isRecord(req.body) ? req.body : {};
      sendResult(res, () => service.setSettings({ ...body, learnerId: req.params.learnerId }));
    },
  };
}
