export const EVIDENCE_STORAGE_KEY = 'yaya-evidence-v1';
export const EVIDENCE_VERSION = 1 as const;
/** 核心学习证据（selection/speech_target，驱动 KnowledgeState/FSRS）上限。 */
export const MAX_EVIDENCE_EVENTS = 600;
/** 低信息曝光最多保留的条数；不挤占核心学习证据。 */
export const MAX_EXPOSURE_EVIDENCE_EVENTS = 200;
/** 发声参与信号（只计入参与量，不直接产生理解/表达）上限；不得挤掉核心学习证据。 */
export const MAX_VOCALIZATION_EVIDENCE_EVENTS = 100;
/** 总上限 = 核心 600 + 曝光 200 + 发声 100 = 900；追加新事件永远会保留（最新）。 */
export const MAX_TOTAL_EVIDENCE_EVENTS = MAX_EVIDENCE_EVENTS + MAX_EXPOSURE_EVIDENCE_EVENTS + MAX_VOCALIZATION_EVIDENCE_EVENTS;

export type EvidenceContext = 'live' | 'guided_words' | 'guided_reading' | 'free_reading' | 'object_reading';
export type EvidenceKind = 'exposure' | 'vocalization' | 'selection' | 'speech_target';
export type SpeechTargetMatch = 'target_phrase_heard' | 'partial_target' | 'other_speech';

interface EvidenceBase {
  id: string;
  at: string;
  kind: EvidenceKind;
  context: EvidenceContext;
  activityKey: string | null;
  targetId: string | null;
}

export interface ExposureEvidence extends EvidenceBase {
  kind: 'exposure';
}

export interface VocalizationEvidence extends EvidenceBase {
  kind: 'vocalization';
}

export interface SelectionEvidence extends EvidenceBase {
  kind: 'selection';
  outcome: 'hit' | 'miss';
  independent: boolean;
  supported: boolean;
  revealed: boolean;
}

export interface SpeechTargetEvidence extends EvidenceBase {
  kind: 'speech_target';
  match: SpeechTargetMatch;
}

export type EvidenceEvent = ExposureEvidence | VocalizationEvidence | SelectionEvidence | SpeechTargetEvidence;

export interface EvidenceLedger {
  version: typeof EVIDENCE_VERSION;
  nextSeq: number;
  events: EvidenceEvent[];
}

export type EvidenceDraft =
  | { kind: 'exposure'; context: EvidenceContext; activityKey?: string | null; targetId?: string | null }
  | { kind: 'vocalization'; context: EvidenceContext; activityKey?: string | null; targetId?: string | null }
  | {
    kind: 'selection';
    context: EvidenceContext;
    activityKey?: string | null;
    targetId?: string | null;
    outcome: 'hit' | 'miss';
    independent: boolean;
    supported: boolean;
    revealed: boolean;
  }
  | { kind: 'speech_target'; context: EvidenceContext; activityKey?: string | null; targetId?: string | null; match: SpeechTargetMatch };

export interface EvidenceSummary {
  exposures: number;
  vocalizations: number;
  selections: number;
  selectionHits: number;
  independentSelectionHits: number;
  supportedSelectionHits: number;
  revealedSelections: number;
  speechSamples: number;
  targetSpeechHits: number;
  partialSpeechHits: number;
  otherSpeechSamples: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const MAX_SEQ = 100_000_000;
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'i', 'you', 'we', 'it', 'is', 'are', 'am', 'to', 'of', 'in', 'on', 'at', 'and', 'or',
  'my', 'your', 'me', 'please', 'what', 'do', 'does', 'can', 'this', 'that', 'here', 'there', 'lets', "let's",
]);
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/g;

function normalizedEnglish(value: string): string {
  return ` ${value.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
}

function englishWords(value: string): string[] {
  return value.toLowerCase().replace(/[’]/g, "'").match(/[a-z]+(?:'[a-z]+)?/g) || [];
}

// 仅做保守的文字重合判断：说明“转写里是否出现了目标句的词/中文片段”，不判断说得对不对或发音好坏。
export function classifySpeechAgainstTarget(
  transcript: string,
  target: { en: string; zh?: string },
): SpeechTargetMatch {
  const heard = typeof transcript === 'string' ? transcript.trim().toLowerCase() : '';
  if (!heard) return 'other_speech';
  const englishTarget = normalizedEnglish(target.en || '');
  const words = englishWords(target.en || '');
  const meaningful = words.filter((word) => !STOP_WORDS.has(word) && word.length >= 2);
  if (englishTarget.trim().length > 1 && normalizedEnglish(heard).includes(englishTarget.trim())) return 'target_phrase_heard';
  if (meaningful.length && meaningful.every((word) => normalizedEnglish(heard).includes(` ${word} `))) return 'target_phrase_heard';
  if (meaningful.some((word) => normalizedEnglish(heard).includes(` ${word} `))) return 'partial_target';

  const chineseTarget = (target.zh || '').replace(/[\s，。！？、；：,.!?;:'"“”‘’（）()…—-]/g, '');
  const characters = chineseTarget.match(HAN)?.join('') || '';
  const heardHan = heard.match(HAN)?.join('') || '';
  if (characters.length >= 2 && heardHan) {
    if (heardHan.includes(characters)) return 'target_phrase_heard';
    for (let index = 0; index < characters.length - 1; index += 1) {
      if (heardHan.includes(characters.slice(index, index + 2))) return 'partial_target';
    }
  }
  return 'other_speech';
}

export function emptyEvidenceLedger(): EvidenceLedger {
  return { version: EVIDENCE_VERSION, nextSeq: 1, events: [] };
}

/**
 * 证据截断必须“先丢曝光、保学习证据”：exposure 只代表接触，不应把
 * comprehension/production/selection 等高信息证据挤出账本、抹掉 KnowledgeState/FSRS。
 * 核心学习证据（selection/speech_target）保留最新最多 600 条；曝光最多最新 200；vocalization
 * 最多最新 100；三类分开计数（总上限 900）。新追加的事件一定在账本里；发声/曝光不会挤掉
 * 核心学习证据。若核心证据本身超过 600，只能保留最新的；分页/归档不在 V1.0。
 */
export function compactEvidenceEvents(events: EvidenceEvent[]): EvidenceEvent[] {
  const core = events.filter((event) => event.kind === 'selection' || event.kind === 'speech_target').slice(-MAX_EVIDENCE_EVENTS);
  const vocalizations = events.filter((event) => event.kind === 'vocalization').slice(-MAX_VOCALIZATION_EVIDENCE_EVENTS);
  const exposures = events.filter((event) => event.kind === 'exposure').slice(-MAX_EXPOSURE_EVIDENCE_EVENTS);
  const kept = new Set<EvidenceEvent>([...core, ...vocalizations, ...exposures]);
  return events.filter((event) => kept.has(event));
}

/**
 * Append one evidence event. A caller may pass an optional stable eventId
 * (bounded to the same 80 characters as persisted ids) so a retried write is
 * idempotent at the ledger level; an already-present eventId appends nothing.
 */
export function appendEvidence(
  ledger: EvidenceLedger,
  draft: EvidenceDraft,
  now = new Date(),
  eventId?: string,
): { ledger: EvidenceLedger; event: EvidenceEvent } | null {
  if (Number.isNaN(now.getTime())) return null;
  const stableId = typeof eventId === 'string' ? eventId.trim().slice(0, 80) : '';
  if (stableId && ledger.events.some((event) => event.id === stableId)) return null;
  const seq = Math.max(1, Math.min(MAX_SEQ, Math.floor(ledger.nextSeq) || 1));
  const base: EvidenceBase = {
    id: stableId || `evt-${now.getTime().toString(36)}-${seq.toString(36)}`,
    at: now.toISOString(),
    kind: draft.kind,
    context: draft.context,
    activityKey: draft.activityKey ? draft.activityKey.slice(0, 260) : null,
    targetId: draft.targetId ? draft.targetId.slice(0, 100) : null,
  };
  let event: EvidenceEvent;
  if (draft.kind === 'selection') {
    event = {
      ...base,
      kind: 'selection',
      outcome: draft.outcome === 'hit' ? 'hit' : 'miss',
      independent: draft.independent === true,
      supported: draft.supported === true,
      revealed: draft.revealed === true,
    };
  } else if (draft.kind === 'speech_target') {
    event = {
      ...base,
      kind: 'speech_target',
      match: ['target_phrase_heard', 'partial_target', 'other_speech'].includes(draft.match) ? draft.match : 'other_speech',
    };
  } else {
    event = { ...base, kind: draft.kind };
  }
  return {
    ledger: {
      version: EVIDENCE_VERSION,
      nextSeq: seq >= MAX_SEQ ? MAX_SEQ : seq + 1,
    events: compactEvidenceEvents([...ledger.events, event]),
    },
    event,
  };
}

export function evidenceSummary(ledger: EvidenceLedger): EvidenceSummary {
  const summary: EvidenceSummary = {
    exposures: 0,
    vocalizations: 0,
    selections: 0,
    selectionHits: 0,
    independentSelectionHits: 0,
    supportedSelectionHits: 0,
    revealedSelections: 0,
    speechSamples: 0,
    targetSpeechHits: 0,
    partialSpeechHits: 0,
    otherSpeechSamples: 0,
  };
  for (const event of ledger.events) {
    if (event.kind === 'exposure') summary.exposures += 1;
    else if (event.kind === 'vocalization') summary.vocalizations += 1;
    else if (event.kind === 'selection') {
      summary.selections += 1;
      if (event.outcome === 'hit') summary.selectionHits += 1;
      if (event.independent) summary.independentSelectionHits += 1;
      else if (event.supported) summary.supportedSelectionHits += 1;
      if (event.revealed) summary.revealedSelections += 1;
    } else if (event.kind === 'speech_target') {
      summary.speechSamples += 1;
      if (event.match === 'target_phrase_heard') summary.targetSpeechHits += 1;
      else if (event.match === 'partial_target') summary.partialSpeechHits += 1;
      else summary.otherSpeechSamples += 1;
    }
  }
  return summary;
}

export interface LegacyExposureRecord {
  sentenceId: string;
  exposureCount: number;
  lastHeardAt?: string | null;
}

// 旧 curriculum 曝光只迁移为“接触过”的历史 exposure，不伪造理解、表达或掌握证据；按稳定 ID 幂等。
export function migrateLegacyExposures(
  ledger: EvidenceLedger,
  records: readonly LegacyExposureRecord[],
  now = new Date(),
): { ledger: EvidenceLedger; added: number } {
  if (!Array.isArray(records) || Number.isNaN(now.getTime())) return { ledger, added: 0 };
  const existingIds = new Set(ledger.events.map((event) => event.id));
  const additions: EvidenceEvent[] = [];
  for (const record of records) {
    if (!record || typeof record.sentenceId !== 'string' || !record.sentenceId.trim() || !(record.exposureCount > 0)) continue;
    const targetId = record.sentenceId.trim().slice(0, 100);
    const id = `legacy-exposure:${targetId}`;
    if (existingIds.has(id)) continue;
    const heardAt = record.lastHeardAt && Number.isFinite(Date.parse(record.lastHeardAt)) ? new Date(record.lastHeardAt) : now;
    existingIds.add(id);
    additions.push({
      id,
      at: heardAt.toISOString(),
      kind: 'exposure',
      context: 'live',
      activityKey: null,
      targetId,
    });
  }
  if (!additions.length) return { ledger, added: 0 };
  const events = compactEvidenceEvents([...ledger.events, ...additions].sort((a, b) => a.at.localeCompare(b.at)));
  return {
    ledger: { ...ledger, events },
    added: additions.length,
  };
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(MAX_SEQ, Math.floor(value))) : 0;
}

function sanitizeEvent(value: unknown): EvidenceEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const kind = raw.kind;
  const context = raw.context;
  const id = typeof raw.id === 'string' ? raw.id.slice(0, 80) : '';
  const at = typeof raw.at === 'string' ? new Date(raw.at) : null;
  if (!id || !at || Number.isNaN(at.getTime()) || !['live', 'guided_words', 'guided_reading', 'free_reading', 'object_reading'].includes(String(context))) return null;
  if (!['exposure', 'vocalization', 'selection', 'speech_target'].includes(String(kind))) return null;
  const base: EvidenceBase = {
    id,
    at: at.toISOString(),
    kind: kind as EvidenceKind,
    context: context as EvidenceContext,
    activityKey: typeof raw.activityKey === 'string' ? raw.activityKey.slice(0, 260) : null,
    targetId: typeof raw.targetId === 'string' ? raw.targetId.slice(0, 100) : null,
  };
  if (kind === 'selection') {
    return {
      ...base,
      kind: 'selection',
      outcome: raw.outcome === 'hit' ? 'hit' : 'miss',
      independent: raw.independent === true,
      supported: raw.supported === true,
      revealed: raw.revealed === true,
    };
  }
  if (kind === 'speech_target') {
    return {
      ...base,
      kind: 'speech_target',
      match: raw.match === 'target_phrase_heard' || raw.match === 'partial_target' ? raw.match : 'other_speech',
    };
  }
  return { ...base, kind: kind as 'exposure' | 'vocalization' };
}

export function migrateEvidenceLedger(input: unknown): EvidenceLedger {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return emptyEvidenceLedger();
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyEvidenceLedger();
  const raw = value as Record<string, unknown>;
  if (raw.version !== EVIDENCE_VERSION || !Array.isArray(raw.events)) return emptyEvidenceLedger();
  const events = compactEvidenceEvents(raw.events.map(sanitizeEvent).filter((event): event is EvidenceEvent => Boolean(event)));
  return {
    version: EVIDENCE_VERSION,
    nextSeq: Math.max(1, count(raw.nextSeq) || events.length + 1),
    events,
  };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadEvidenceLedger(storage: StorageLike | null = browserStorage()): EvidenceLedger {
  if (!storage) return emptyEvidenceLedger();
  try {
    return migrateEvidenceLedger(storage.getItem(EVIDENCE_STORAGE_KEY));
  } catch {
    return emptyEvidenceLedger();
  }
}

export function saveEvidenceLedger(ledger: EvidenceLedger, storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(EVIDENCE_STORAGE_KEY, JSON.stringify(migrateEvidenceLedger(ledger)));
    return true;
  } catch {
    return false;
  }
}
