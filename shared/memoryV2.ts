/**
 * Phase 4 learner-memory API contracts and deterministic, model-free rules.
 *
 * This module knows nothing about mastery. It only transports structured
 * memories, validates bounded inputs, scores lexical recall, and proposes
 * candidates from the Phase 3 Tutor V2 evidence proposal. No raw child
 * utterance, transcript, or media is an input to candidate extraction.
 */
import {
  LEARNER_MEMORY_TYPES,
  validateMemoryCandidate,
} from './contracts/memory.ts';
import type {
  LearnerMemory,
  LearnerMemoryStatus,
  LearnerMemoryType,
  MemoryCandidate,
} from './contracts/memory.ts';

export const MEMORY_V2_SCHEMA_VERSION = '1';
export const MEMORY_V2_POLICY_VERSION = 'yaya-memory-v2-rules-v1';
export const MEMORY_V2_DEFAULT_RECALL_LIMIT = 3;
export const MEMORY_V2_MAX_RECALL_LIMIT = 5;
export const MEMORY_V2_DEFAULT_MAX_CHARS = 600;
export const MEMORY_V2_MIN_MAX_CHARS = 120;
export const MEMORY_V2_MAX_MAX_CHARS = 1200;
export const MEMORY_V2_MAX_BATCH = 10;
export const MEMORY_V2_BACKUP_FORMAT = 'yaya-memory-export';
export const MEMORY_V2_BACKUP_FORMAT_VERSION = 1;
export const MEMORY_V2_MAX_BACKUP_BYTES = 1_000_000;

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const TEXT_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/;
const DEDUPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/;
const STRUCTURED_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const FORBIDDEN_STRUCTURED_KEY = /(transcript|utterance|audio|video|raw_?text|conversation|message)/i;
const MEMORY_ID_PATTERN = /^mem_[A-Za-z0-9-]{8,80}$/;

export type MemoryListStatus = 'active' | 'candidate' | 'confirmed' | 'superseded' | 'all';
export type MemoryRecallReason = 'ok' | 'no_match' | 'all_types_disabled';

export interface MemoryCandidateSeed extends MemoryCandidate {
  sourceSessionId?: string;
  expiresAt?: string;
  topicKey?: string;
  dedupeKey?: string;
}

export interface MemoryCandidateSubmitRequest {
  learnerId: string;
  sessionId?: string;
  sourceSessionId?: string;
  candidates: MemoryCandidateSeed[];
}

export type MemoryCandidateOutcomeKind =
  | 'created'
  | 'merged'
  | 'duplicate'
  | 'conflict'
  | 'type_disabled'
  | 'skipped_expired';

export interface MemoryCandidateOutcome {
  index: number;
  type: LearnerMemoryType;
  outcome: MemoryCandidateOutcomeKind;
  memoryId?: string;
  status?: 'candidate' | 'confirmed';
  confidence?: number;
  conflictWith?: string[];
  reason?: string;
}

export interface MemoryCandidateSubmitResult {
  learnerId: string;
  outcomes: MemoryCandidateOutcome[];
  counts: Record<MemoryCandidateOutcomeKind, number>;
}

export interface MemoryRecallRequest {
  learnerId: string;
  query: string;
  sessionId?: string;
  types?: LearnerMemoryType[];
  limit?: number;
  maxChars?: number;
}

export type MemoryMatchKind = 'lexical' | 'structured' | 'semantic';

export interface MemoryRecallItem extends LearnerMemory {
  score: number;
  matchedBy: MemoryMatchKind[];
}

export interface MemoryRecallResponse {
  learnerId: string;
  items: MemoryRecallItem[];
  count: number;
  reason: MemoryRecallReason;
  limit: number;
  maxChars: number;
  usedChars: number;
  estimatedPromptTokens: number;
  providerCalls: number;
  disabledTypes: LearnerMemoryType[];
  truncatedByBudget: boolean;
  semantic?: {
    enabled: boolean;
    used: boolean;
    model?: string;
    candidateCount: number;
    embeddedCount: number;
    matchedCount: number;
    reason?: 'ok' | 'not_enabled' | 'no_embedder' | 'embedding_unavailable' | 'below_threshold';
  };
}

export interface MemoryV2Summary {
  enabled: true;
  schemaVersion: string;
  policyVersion: string;
  learnerId: string;
  disabledTypes: LearnerMemoryType[];
  total: number;
  active: number;
  candidates: number;
  confirmed: number;
  superseded: number;
  byType: Record<LearnerMemoryType, number>;
  confirmedByType: Record<LearnerMemoryType, number>;
}

export interface MemoryV2ListResponse {
  learnerId: string;
  items: Array<LearnerMemory & { sourceKind: string; version: number }>;
  count: number;
  limit: number;
  status: MemoryListStatus;
  type?: LearnerMemoryType;
}

export interface MemoryVersionSnapshot {
  version: number;
  content: string;
  type: LearnerMemoryType;
  status: LearnerMemoryStatus;
  confidence: number;
  importance: number;
  structuredData?: Record<string, unknown>;
  sourceSessionId?: string;
  sourceEvidenceIds?: string[];
  expiresAt?: string;
  changeReason: string;
  createdAt: string;
}

export interface MemoryLink {
  refType: 'session' | 'evidence' | 'turn' | 'memory';
  refId: string;
  createdAt: string;
}

export interface MemoryV2DetailResponse {
  item: LearnerMemory & { sourceKind: string; version: number };
  versions: MemoryVersionSnapshot[];
  links: MemoryLink[];
  disabledTypes: LearnerMemoryType[];
  supersededBy?: string[];
}

export interface MemoryV2SettingsResponse {
  learnerId: string;
  disabledTypes: LearnerMemoryType[];
  updatedAt: string;
}

export interface MemoryV2DeleteResponse {
  learnerId: string;
  id: string;
  deleted: true;
  privacyCompaction?: MemoryV2PrivacyCompaction;
}

export interface MemoryV2ClearResponse {
  learnerId: string;
  cleared: true;
  deletedMemories: number;
  deletedVersions: number;
  deletedLinks: number;
  deletedAccessEvents: number;
  resetSettings: boolean;
  privacyCompaction?: MemoryV2PrivacyCompaction;
}

export interface MemoryV2PrivacyCompaction {
  secureDelete: true;
  walCheckpointBefore: 'truncated' | 'busy' | 'failed';
  vacuumed: boolean;
  walCheckpointAfter: 'truncated' | 'busy' | 'failed' | 'not_run';
}

export interface MemoryV2BackupMemory {
  id: string;
  type: LearnerMemoryType;
  content: string;
  normalizedContent: string;
  structuredData: Record<string, unknown>;
  sourceSessionId: string | null;
  sourceEvidenceIds: string[];
  sourceKind: 'parent' | 'tutor_v2_rule';
  topicKey: string | null;
  dedupeKey: string;
  confidence: number;
  importance: number;
  status: 'candidate' | 'confirmed' | 'superseded';
  version: number;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string | null;
  expiresAt: string | null;
}

export interface MemoryV2BackupVersion {
  memoryId: string;
  version: number;
  snapshot: MemoryVersionSnapshot;
  changeReason: string;
  createdAt: string;
}

export interface MemoryV2BackupLink {
  memoryId: string;
  refType: 'session' | 'evidence' | 'turn' | 'memory';
  refId: string;
  createdAt: string;
}

export interface MemoryV2BackupAccessEvent {
  memoryId: string;
  sessionId: string | null;
  queryDigest: string;
  rank: number;
  at: string;
}

export interface MemoryV2BackupData {
  learnerId: string;
  settings: {
    disabledTypes: LearnerMemoryType[];
    updatedAt: string | null;
  };
  memories: MemoryV2BackupMemory[];
  versions: MemoryV2BackupVersion[];
  links: MemoryV2BackupLink[];
  accessEvents: MemoryV2BackupAccessEvent[];
}

export interface MemoryV2ExportEnvelope {
  format: typeof MEMORY_V2_BACKUP_FORMAT;
  formatVersion: typeof MEMORY_V2_BACKUP_FORMAT_VERSION;
  exportedAt: string;
  schemaVersion: string;
  policyVersion: string;
  data: MemoryV2BackupData;
  integrity: {
    algorithm: 'sha256';
    digest: string;
  };
  counts: {
    memories: number;
    versions: number;
    links: number;
    accessEvents: number;
  };
}

export interface MemoryV2ImportRequest {
  learnerId: string;
  mode: 'replace';
  backup: MemoryV2ExportEnvelope;
}

export interface MemoryV2ImportResponse {
  learnerId: string;
  imported: true;
  mode: 'replace';
  importedAt: string;
  counts: {
    memories: number;
    versions: number;
    links: number;
    accessEvents: number;
    settingsRestored: boolean;
  };
  privacyCompaction?: MemoryV2PrivacyCompaction;
}

export interface TutorV2MemoryRecallInfo {
  requested: boolean;
  used: boolean;
  reason: 'ok' | 'no_match' | 'memory_disabled' | 'disabled_by_context' | 'all_types_disabled' | 'not_needed_turn' | 'upstream_error';
  resultCount: number;
  estimatedPromptTokens: number;
  maxChars: number;
  items: MemoryRecallItem[];
}

export interface TutorV2MemoryExtractionInfo {
  requested: boolean;
  attempted: boolean;
  reason: 'ok' | 'memory_disabled' | 'disabled_by_context' | 'no_evidence' | 'upstream_error';
  accepted: number;
  merged: number;
  duplicate: number;
  conflict: number;
  skipped: number;
  memoryIds: string[];
}

export interface TutorV2MemoryInfo {
  recall: TutorV2MemoryRecallInfo;
  extraction: TutorV2MemoryExtractionInfo;
  providerCalls: number;
  shadowOnly: true;
}

export interface TutorMemoryExtractionInput {
  sessionId: string;
  evidenceProposal?: {
    id: string;
    conceptId: string;
    kind: 'exposure' | 'attempt';
    outcome: 'exposed' | 'correct' | 'partial' | 'incorrect';
    independent: boolean;
    supported: boolean;
    confidence: number;
  };
}

export interface MemoryPatchRequest {
  id: string;
  learnerId: string;
  content?: string;
  type?: LearnerMemoryType;
  structuredData?: Record<string, unknown> | null;
  confidence?: number;
  importance?: number;
  expiresAt?: string | null;
  status?: 'candidate' | 'confirmed';
  resolveConflict?: boolean;
}

export interface MemorySettingsRequest {
  learnerId: string;
  disabledTypes: LearnerMemoryType[];
}

export interface MemoryRecallBudget {
  limit: number;
  maxChars: number;
}

type ValidationOk<T> = { ok: true; value: T };
type ValidationResult<T> = ValidationOk<T> | { ok: false; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === 'string'
    && value.trim().length > 0
    && value.length <= max
    && !CONTROL_CHARS.test(value);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 40 || !value.trim()) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

function normalizeContent(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function validateStructuredValue(value: unknown, depth: number): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= 200 && !TEXT_CONTROL_CHARS.test(value);
  if (Array.isArray(value)) {
    if (value.length > 20 || depth > 1) return false;
    return value.every((item) => item === null
      || typeof item === 'boolean'
      || (typeof item === 'number' && Number.isFinite(item))
      || (typeof item === 'string' && item.length <= 200 && !TEXT_CONTROL_CHARS.test(item)));
  }
  if (!isRecord(value) || depth >= 2) return false;
  const keys = Object.keys(value);
  if (keys.length > 20) return false;
  for (const key of keys) {
    if (!STRUCTURED_KEY.test(key) || FORBIDDEN_STRUCTURED_KEY.test(key)) return false;
    if (!validateStructuredValue(value[key], depth + 1)) return false;
  }
  return true;
}

export function validateMemoryStructuredData(
  input: unknown,
): ValidationResult<Record<string, unknown>> {
  if (!isRecord(input) || !validateStructuredValue(input, 0)) {
    return { ok: false, errors: ['structuredData_invalid'] };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return { ok: false, errors: ['structuredData_invalid'] };
  }
  if (serialized.length > 2048) return { ok: false, errors: ['structuredData_too_large'] };
  return { ok: true, value: input };
}

function validateIdList(
  value: unknown,
  field: string,
  pattern: RegExp,
  maxItems: number,
): ValidationResult<string[]> {
  if (value === undefined) return { ok: true, value: [] };
  if (!Array.isArray(value) || value.length > maxItems) {
    return { ok: false, errors: [`${field}_invalid`] };
  }
  const unique: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !pattern.test(item)) return { ok: false, errors: [`${field}_invalid`] };
    if (!unique.includes(item)) unique.push(item);
  }
  return { ok: true, value: unique };
}

export function validateMemoryCandidateSeed(
  input: unknown,
): ValidationResult<MemoryCandidateSeed> {
  const base = validateMemoryCandidate(input);
  if (!base.ok) return { ok: false, errors: base.errors };
  const raw = input as Record<string, unknown>;
  const errors: string[] = [];
  if (typeof raw.content !== 'string' || CONTROL_CHARS.test(raw.content)
    || !normalizeContent(raw.content) || normalizeContent(raw.content).length > 1000) {
    errors.push('content_invalid');
  }
  let structuredData: Record<string, unknown> | undefined;
  if (raw.structuredData !== undefined) {
    const checked = validateMemoryStructuredData(raw.structuredData);
    if (!checked.ok) errors.push(...checked.errors);
    else structuredData = checked.value;
  }
  const evidence = validateIdList(raw.sourceEvidenceIds, 'sourceEvidenceIds', ID_PATTERN, 50);
  if (!evidence.ok) errors.push(...evidence.errors);
  const evidenceIds = evidence.ok ? evidence.value : [];
  if (raw.sourceSessionId !== undefined && !isBoundedString(raw.sourceSessionId, 120)) errors.push('sourceSessionId_invalid');
  if (raw.topicKey !== undefined && !isBoundedString(raw.topicKey, 160)) errors.push('topicKey_invalid');
  if (raw.dedupeKey !== undefined && (typeof raw.dedupeKey !== 'string' || !DEDUPE_PATTERN.test(raw.dedupeKey))) errors.push('dedupeKey_invalid');
  if (raw.expiresAt !== undefined && !isIsoDate(raw.expiresAt)) errors.push('expiresAt_invalid');
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  const content = normalizeContent(raw.content as string);
  return {
    ok: true,
    value: {
      type: raw.type as LearnerMemoryType,
      content,
      confidence: raw.confidence as number,
      importance: raw.importance as number,
      ...(structuredData !== undefined ? { structuredData } : {}),
      ...(evidenceIds.length ? { sourceEvidenceIds: evidenceIds } : {}),
      ...(typeof raw.sourceSessionId === 'string' ? { sourceSessionId: raw.sourceSessionId } : {}),
      ...(typeof raw.topicKey === 'string' ? { topicKey: raw.topicKey.trim() } : {}),
      ...(typeof raw.dedupeKey === 'string' ? { dedupeKey: raw.dedupeKey } : {}),
      ...(typeof raw.expiresAt === 'string' ? { expiresAt: new Date(raw.expiresAt).toISOString() } : {}),
    },
  };
}

export function validateMemoryCandidateSubmitRequest(input: unknown): ValidationResult<MemoryCandidateSubmitRequest> {
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  const errors: string[] = [];
  if (!isBoundedString(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (input.sessionId !== undefined && !isBoundedString(input.sessionId, 120)) errors.push('sessionId_invalid');
  if (input.sourceSessionId !== undefined && !isBoundedString(input.sourceSessionId, 120)) errors.push('sourceSessionId_invalid');
  if (!Array.isArray(input.candidates) || input.candidates.length < 1 || input.candidates.length > MEMORY_V2_MAX_BATCH) {
    errors.push('candidates_invalid');
  }
  if (errors.length) return { ok: false, errors };
  const candidates: MemoryCandidateSeed[] = [];
  for (const [index, item] of (input.candidates as unknown[]).entries()) {
    const checked = validateMemoryCandidateSeed(item);
    if (!checked.ok) {
      errors.push(...checked.errors.map((error) => `candidates[${index}].${error}`));
      continue;
    }
    const fallbackSource = typeof input.sourceSessionId === 'string'
      ? input.sourceSessionId
      : typeof input.sessionId === 'string' ? input.sessionId : undefined;
    const sourceSessionId = checked.value.sourceSessionId ?? fallbackSource;
    candidates.push({
      ...checked.value,
      ...(sourceSessionId ? { sourceSessionId } : {}),
    });
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      learnerId: input.learnerId as string,
      ...(typeof input.sessionId === 'string' ? { sessionId: input.sessionId } : {}),
      ...(typeof input.sourceSessionId === 'string' ? { sourceSessionId: input.sourceSessionId } : {}),
      candidates,
    },
  };
}

export function validateMemoryRecallRequest(input: unknown): ValidationResult<MemoryRecallRequest> {
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  const errors: string[] = [];
  if (!isBoundedString(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (input.sessionId !== undefined && !isBoundedString(input.sessionId, 120)) errors.push('sessionId_invalid');
  let query = '';
  if (typeof input.query !== 'string' || CONTROL_CHARS.test(input.query)) {
    errors.push('query_invalid');
  } else {
    query = normalizeContent(input.query);
    if (!query || query.length > 500) errors.push('query_invalid');
  }
  let types: LearnerMemoryType[] | undefined;
  if (input.types !== undefined) {
    if (!Array.isArray(input.types) || input.types.length < 1 || input.types.length > LEARNER_MEMORY_TYPES.length) {
      errors.push('types_invalid');
    } else {
      const seen: LearnerMemoryType[] = [];
      for (const type of input.types) {
        if (!LEARNER_MEMORY_TYPES.includes(type as LearnerMemoryType)) errors.push('types_invalid');
        else if (!seen.includes(type as LearnerMemoryType)) seen.push(type as LearnerMemoryType);
      }
      types = seen;
    }
  }
  if (input.limit !== undefined
    && (!Number.isInteger(input.limit) || (input.limit as number) < 1 || (input.limit as number) > MEMORY_V2_MAX_RECALL_LIMIT)) {
    errors.push('limit_invalid');
  }
  if (input.maxChars !== undefined
    && (!Number.isInteger(input.maxChars) || (input.maxChars as number) < MEMORY_V2_MIN_MAX_CHARS || (input.maxChars as number) > MEMORY_V2_MAX_MAX_CHARS)) {
    errors.push('maxChars_invalid');
  }
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    value: {
      learnerId: input.learnerId as string,
      query,
      ...(typeof input.sessionId === 'string' ? { sessionId: input.sessionId } : {}),
      ...(types ? { types } : {}),
      ...(input.limit !== undefined ? { limit: input.limit as number } : {}),
      ...(input.maxChars !== undefined ? { maxChars: input.maxChars as number } : {}),
    },
  };
}

export function validateMemorySummaryInput(input: unknown): ValidationResult<{ learnerId: string }> {
  if (!isRecord(input) || !isBoundedString(input.learnerId, 80)) {
    return { ok: false, errors: ['learnerId_invalid'] };
  }
  return { ok: true, value: { learnerId: input.learnerId } };
}

export function validateMemoryListInput(input: unknown): ValidationResult<{
  learnerId: string;
  type?: LearnerMemoryType;
  status: MemoryListStatus;
  limit: number;
}> {
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  const errors: string[] = [];
  if (!isBoundedString(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (input.type !== undefined && !LEARNER_MEMORY_TYPES.includes(input.type as LearnerMemoryType)) errors.push('type_invalid');
  const statuses: MemoryListStatus[] = ['active', 'candidate', 'confirmed', 'superseded', 'all'];
  const status = input.status === undefined ? 'active' : input.status;
  if (!statuses.includes(status as MemoryListStatus)) errors.push('status_invalid');
  let limit = 50;
  if (input.limit !== undefined) {
    const raw = typeof input.limit === 'string' && input.limit.trim() !== '' ? Number(input.limit) : input.limit;
    if (!Number.isInteger(raw) || (raw as number) < 1 || (raw as number) > 100) errors.push('limit_invalid');
    else limit = raw as number;
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      learnerId: input.learnerId as string,
      ...(input.type !== undefined ? { type: input.type as LearnerMemoryType } : {}),
      status: status as MemoryListStatus,
      limit,
    },
  };
}

export function validateMemoryGetInput(input: unknown): ValidationResult<{ learnerId: string; id: string }> {
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  const errors: string[] = [];
  if (!isBoundedString(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (typeof input.id !== 'string' || !MEMORY_ID_PATTERN.test(input.id)) errors.push('id_invalid');
  return errors.length ? { ok: false, errors } : { ok: true, value: { learnerId: input.learnerId as string, id: input.id as string } };
}

export function validateMemoryPatchRequest(input: unknown): ValidationResult<MemoryPatchRequest> {
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  const errors: string[] = [];
  if (!isBoundedString(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (typeof input.id !== 'string' || !MEMORY_ID_PATTERN.test(input.id)) errors.push('id_invalid');
  const allowed = new Set(['learnerId', 'id', 'content', 'type', 'structuredData', 'confidence', 'importance', 'expiresAt', 'status', 'resolveConflict']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) errors.push(`field_not_allowed:${key}`);
  }
  let hasEdit = false;
  let content: string | undefined;
  if (input.content !== undefined) {
    hasEdit = true;
    if (typeof input.content !== 'string' || CONTROL_CHARS.test(input.content)) errors.push('content_invalid');
    else {
      content = normalizeContent(input.content);
      if (!content || content.length > 1000) errors.push('content_invalid');
    }
  }
  if (input.type !== undefined) {
    hasEdit = true;
    if (!LEARNER_MEMORY_TYPES.includes(input.type as LearnerMemoryType)) errors.push('type_invalid');
  }
  let structuredData: Record<string, unknown> | null | undefined;
  if (input.structuredData !== undefined) {
    hasEdit = true;
    if (input.structuredData === null) structuredData = null;
    else {
      const checked = validateMemoryStructuredData(input.structuredData);
      if (!checked.ok) errors.push(...checked.errors);
      else structuredData = checked.value;
    }
  }
  for (const field of ['confidence', 'importance'] as const) {
    if (input[field] !== undefined) {
      hasEdit = true;
      if (typeof input[field] !== 'number' || !Number.isFinite(input[field]) || (input[field] as number) < 0 || (input[field] as number) > 1) errors.push(`${field}_invalid`);
    }
  }
  let expiresAt: string | null | undefined;
  if (input.expiresAt !== undefined) {
    hasEdit = true;
    if (input.expiresAt === null) expiresAt = null;
    else if (!isIsoDate(input.expiresAt)) errors.push('expiresAt_invalid');
    else expiresAt = new Date(input.expiresAt).toISOString();
  }
  if (input.status !== undefined) {
    hasEdit = true;
    if (!['candidate', 'confirmed'].includes(String(input.status))) errors.push('status_invalid');
  }
  if (input.resolveConflict !== undefined) {
    if (typeof input.resolveConflict !== 'boolean') errors.push('resolveConflict_invalid');
    else if (input.resolveConflict) hasEdit = true;
  }
  if (!hasEdit) errors.push('no_editable_field');
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    value: {
      id: input.id as string,
      learnerId: input.learnerId as string,
      ...(content !== undefined ? { content } : {}),
      ...(input.type !== undefined ? { type: input.type as LearnerMemoryType } : {}),
      ...(structuredData !== undefined ? { structuredData } : {}),
      ...(input.confidence !== undefined ? { confidence: input.confidence as number } : {}),
      ...(input.importance !== undefined ? { importance: input.importance as number } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(input.status !== undefined ? { status: input.status as 'candidate' | 'confirmed' } : {}),
      ...(input.resolveConflict !== undefined ? { resolveConflict: input.resolveConflict as boolean } : {}),
    },
  };
}

export function validateMemorySettingsRequest(input: unknown): ValidationResult<MemorySettingsRequest> {
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  const errors: string[] = [];
  if (!isBoundedString(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (!Array.isArray(input.disabledTypes) || input.disabledTypes.length > LEARNER_MEMORY_TYPES.length) {
    errors.push('disabledTypes_invalid');
  } else {
    const seen: string[] = [];
    for (const type of input.disabledTypes) {
      if (!LEARNER_MEMORY_TYPES.includes(type as LearnerMemoryType) || seen.includes(String(type))) errors.push('disabledTypes_invalid');
      else seen.push(String(type));
    }
  }
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    value: {
      learnerId: input.learnerId as string,
      disabledTypes: [...new Set(input.disabledTypes as LearnerMemoryType[])],
    },
  };
}

const STOP_TOKENS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for', 'from', 'how', 'i', 'in', 'is',
  'it', 'me', 'my', 'of', 'on', 'or', 'please', 'that', 'the', 'this', 'to', 'we', 'what', 'when', 'where',
  'which', 'who', 'why', 'with', 'you', 'your', 'hello', 'hi', 'thanks', 'thank', 'yes', 'no',
  '的', '了', '我', '你', '您', '他', '她', '它', '们', '是', '在', '有', '和', '与', '也', '就', '都', '要', '会',
  '能', '可', '请', '吧', '吗', '呢', '啊', '呀', '这', '那', '个', '一', '不', '很', '太', '么', '什', '怎',
  '什么', '怎么', '怎样', '可以', '一下', '我们', '你们', '帮我', '请问', '这个', '那个', '一个', '今天', '一下儿',
]);
const HAN_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff]/;
const HAN_RUN = /[\u3400-\u4dbf\u4e00-\u9fff]+/g;
const ASCII_TOKEN = /[a-z0-9]+/g;

function tokenWeight(token: string): number {
  return token.length === 1 && HAN_CHAR.test(token) ? 0.35 : 1;
}

export function memoryTokens(text: string): Set<string> {
  const normalized = String(text || '').normalize('NFKC').toLowerCase();
  const tokens = new Set<string>();
  for (const word of normalized.match(ASCII_TOKEN) ?? []) {
    if (word.length >= 2 && !STOP_TOKENS.has(word)) tokens.add(word);
  }
  for (const run of normalized.match(HAN_RUN) ?? []) {
    if (run.length <= 4) tokens.add(run);
    if (run.length === 1) tokens.add(run);
    for (let index = 0; index < run.length; index += 1) {
      const single = run[index];
      if (!STOP_TOKENS.has(single)) tokens.add(single);
      if (index < run.length - 1) {
        const pair = run.slice(index, index + 2);
        if (!STOP_TOKENS.has(pair)) tokens.add(pair);
      }
    }
  }
  for (const stop of STOP_TOKENS) tokens.delete(stop);
  return tokens;
}

function collectStructuredText(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (typeof value === 'number' || typeof value === 'boolean') out.push(String(value));
  else if (Array.isArray(value)) for (const item of value) collectStructuredText(item, out);
  else if (isRecord(value)) for (const item of Object.values(value)) collectStructuredText(item, out);
}

export interface MemoryScore {
  score: number;
  matchedBy: MemoryMatchKind[];
}

/**
 * Deterministic lexical scoring. There is deliberately no embedding or model
 * call here: only tokens present in the query and the stored memory can match.
 */
export function scoreMemoryMatch(
  memory: Pick<LearnerMemory, 'content' | 'structuredData' | 'confidence' | 'importance'> & { topicKey?: string },
  query: string,
): MemoryScore | null {
  const queryTokens = memoryTokens(query);
  if (!queryTokens.size) return null;
  const contentTokens = memoryTokens(memory.content);
  const structuredParts: string[] = [];
  if (memory.structuredData) collectStructuredText(memory.structuredData, structuredParts);
  if (memory.topicKey) structuredParts.push(memory.topicKey);
  const structuredTokens = memoryTokens(structuredParts.join(' '));
  let lexicalWeight = 0;
  let structuredWeight = 0;
  let queryWeight = 0;
  for (const token of queryTokens) {
    const weight = tokenWeight(token);
    queryWeight += weight;
    if (contentTokens.has(token)) lexicalWeight += weight;
    else if (structuredTokens.has(token)) structuredWeight += weight;
  }
  if (lexicalWeight + structuredWeight <= 0) return null;
  const coverage = (lexicalWeight + structuredWeight * 0.8) / Math.max(1, Math.min(queryWeight, 4));
  if (coverage < 0.25) return null;
  const matchedBy: MemoryMatchKind[] = [];
  if (lexicalWeight > 0) matchedBy.push('lexical');
  if (structuredWeight > 0) matchedBy.push('structured');
  const score = Math.min(1, coverage * 0.82
    + memory.confidence * 0.07
    + memory.importance * 0.06
    + (structuredWeight > 0 ? 0.05 : 0));
  return { score: Math.round(score * 1000) / 1000, matchedBy };
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Rule-only memory candidates from a structured Tutor V2 result. Episodic
 * memories record what the structured turn says happened; procedural memories
 * only note that supported retry coincided with a correct response, always as
 * a candidate. We intentionally do not infer profile traits or semantic
 * mastery from a single turn.
 */
export function extractTutorMemoryCandidates(input: TutorMemoryExtractionInput): MemoryCandidateSeed[] {
  const proposal = input.evidenceProposal;
  if (!proposal) return [];
  if (!isBoundedString(input.sessionId, 120) || !isBoundedString(proposal.id, 160)
    || !isBoundedString(proposal.conceptId, 160)) return [];
  if (!['exposure', 'attempt'].includes(proposal.kind)
    || !['exposed', 'correct', 'partial', 'incorrect'].includes(proposal.outcome)) return [];
  const conceptId = proposal.conceptId.trim();
  const outcomeText = proposal.outcome === 'correct'
    ? (proposal.independent ? '独立正确' : proposal.supported ? '提示后正确（非独立）' : '正确')
    : proposal.outcome === 'partial' ? '部分匹配'
      : proposal.outcome === 'incorrect' ? '未匹配' : '已接触';
  const kindText = proposal.kind === 'exposure' ? '接触' : '尝试';
  const episodic: MemoryCandidateSeed = {
    type: 'episodic',
    content: `V2 学习事件：${conceptId} 的${kindText}结果为${outcomeText}。`,
    structuredData: {
      ruleId: 'tutor_v2_episode_v1',
      conceptId,
      evidenceKind: proposal.kind,
      outcome: proposal.outcome,
      independent: proposal.independent === true,
      supported: proposal.supported === true,
      evidenceConfidence: Math.max(0, Math.min(1, Number(proposal.confidence) || 0)),
      notMastery: true,
    },
    sourceSessionId: input.sessionId,
    sourceEvidenceIds: [proposal.id],
    confidence: proposal.kind === 'exposure' ? 0.9 : 0.82,
    importance: proposal.kind === 'exposure' ? 0.18 : proposal.outcome === 'correct' ? 0.42 : 0.46,
    dedupeKey: `tutor_v2:episodic:${stableHash(`${input.sessionId}\u0000${proposal.id}`)}`,
  };
  const candidates: MemoryCandidateSeed[] = [episodic];
  if (proposal.kind === 'attempt' && proposal.outcome === 'correct' && proposal.supported && !proposal.independent) {
    candidates.push({
      type: 'procedural',
      content: `教学策略候选：对 ${conceptId} 尝试“先提示、再重试”，本轮出现提示后正确回应；仅作候选，需家长确认与多轮验证。`,
      structuredData: {
        ruleId: 'tutor_v2_hint_retry_v1',
        conceptId,
        evidenceId: proposal.id,
        strategy: 'hint_then_retry',
        notMastery: true,
      },
      sourceSessionId: input.sessionId,
      sourceEvidenceIds: [proposal.id],
      confidence: 0.55,
      importance: 0.5,
      topicKey: `tutor_v2:hint_retry:${stableHash(conceptId)}`,
      dedupeKey: `tutor_v2:procedural:${stableHash(conceptId)}`,
    });
  }
  return candidates;
}

export function formatMemoryError(code: string, message: string, details?: string[]) {
  return { error: { code, message, ...(details ? { details } : {}) } };
}
