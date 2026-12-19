export const SESSIONS_STORAGE_KEY = 'yaya-sessions-v1';
export const SESSIONS_VERSION = 1 as const;
export const MAX_SESSIONS = 180;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export const SESSION_MOVES = ['ack', 'model', 'recast', 'expand', 'action', 'next', 'wait', 'end'] as const;
export type SessionMove = typeof SESSION_MOVES[number];
export type SessionMode = 'realtime' | 'audio';
export type SessionMoveCounts = Record<SessionMove, number>;
export const SPEAK_EVENT_KINDS = ['target', 'other', 'vocalized'] as const;
export type SpeakEventKind = typeof SPEAK_EVENT_KINDS[number];

export interface SpeakEvent {
  id: string;
  at: string;
  kind: SpeakEventKind;
  wordIds: string[];
}

export function createMoveCounts(): SessionMoveCounts {
  return { ack: 0, model: 0, recast: 0, expand: 0, action: 0, next: 0, wait: 0, end: 0 };
}

export interface SessionRecord {
  startedAt: string;
  durationMs: number;
  turns: number;
  childUtterances: number;
  // 旧记录没有这两项，读取时保持缺失，不补零冒充新数据。
  moveCounts?: SessionMoveCounts;
  mode?: SessionMode;
  // 只保存夸奖 id，可跨轮次计数；不保存孩子原话或完整对话。
  usedPraiseIds?: string[];
  // 新记录才有词级数据；旧记录保持缺失，不能倒推出孩子说过哪些词。
  words?: string[];
  firstSpoken?: string[];
  speakEvents?: SpeakEvent[];
}

interface SessionStore {
  version: typeof SESSIONS_VERSION;
  sessions: SessionRecord[];
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  const match = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value);
  return match && Number.isFinite(Date.parse(value));
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isMoveCounts(value: unknown): value is SessionMoveCounts {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const counts = value as Record<string, unknown>;
  return SESSION_MOVES.every((move) => isNonNegativeInteger(counts[move]));
}

function isSessionMode(value: unknown): value is SessionMode {
  return value === 'realtime' || value === 'audio';
}

function isPraiseIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string' && /^[a-z0-9-]+$/.test(id));
}

function isWordIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 500
    && value.every((id) => typeof id === 'string' && id.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id));
}

function isSpeakEvent(value: unknown): value is SpeakEvent {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  return typeof event.id === 'string' && event.id.length <= 100 && /^[a-z0-9-]+$/.test(event.id)
    && isIsoTimestamp(event.at)
    && SPEAK_EVENT_KINDS.includes(event.kind as SpeakEventKind)
    && isWordIds(event.wordIds);
}

function isSpeakEvents(value: unknown): value is SpeakEvent[] {
  return Array.isArray(value) && value.length <= 500 && value.every(isSpeakEvent);
}

export function isSessionRecord(value: unknown): value is SessionRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return isIsoTimestamp(record.startedAt)
    && typeof record.durationMs === 'number'
    && Number.isFinite(record.durationMs)
    && record.durationMs >= 0
    && isNonNegativeInteger(record.turns)
    && isNonNegativeInteger(record.childUtterances);
}

function copySession(record: SessionRecord): SessionRecord {
  return {
    startedAt: record.startedAt,
    durationMs: record.durationMs,
    turns: record.turns,
    childUtterances: record.childUtterances,
    // 可选统计写坏时只丢对应字段，保留这条会话的时长与出声事实。
    ...(isMoveCounts(record.moveCounts) ? { moveCounts: { ...record.moveCounts } } : {}),
    ...(isSessionMode(record.mode) ? { mode: record.mode } : {}),
    ...(isPraiseIds(record.usedPraiseIds) ? { usedPraiseIds: [...record.usedPraiseIds] } : {}),
    ...(isWordIds(record.words) ? { words: [...record.words] } : {}),
    ...(isWordIds(record.firstSpoken) ? { firstSpoken: [...record.firstSpoken] } : {}),
    ...(isSpeakEvents(record.speakEvents) ? {
      speakEvents: record.speakEvents.map((event) => ({ ...event, wordIds: [...event.wordIds] })),
    } : {}),
  };
}

function storedSessionValues(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value === null || typeof value !== 'object') return [];
  const store = value as Record<string, unknown>;
  return store.version === SESSIONS_VERSION && Array.isArray(store.sessions) ? store.sessions : [];
}

export function loadSessions(storage: StorageLike | null = browserStorage()): SessionRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SESSIONS_STORAGE_KEY);
    if (raw === null) return [];
    return storedSessionValues(JSON.parse(raw) as unknown)
      .filter(isSessionRecord)
      .map(copySession)
      .slice(-MAX_SESSIONS);
  } catch {
    return [];
  }
}

export function saveSessions(
  sessions: readonly SessionRecord[],
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage || !Array.isArray(sessions) || !sessions.every(isSessionRecord)) return false;
  const store: SessionStore = {
    version: SESSIONS_VERSION,
    sessions: sessions.map(copySession).slice(-MAX_SESSIONS),
  };
  try {
    storage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

export function appendSession(
  record: SessionRecord,
  storage: StorageLike | null = browserStorage(),
): SessionRecord[] {
  const current = loadSessions(storage);
  if (!isSessionRecord(record)) return current;
  const next = [...current, copySession(record)].slice(-MAX_SESSIONS);
  saveSessions(next, storage);
  return next;
}

export const load = loadSessions;
export const save = saveSessions;
export const append = appendSession;
