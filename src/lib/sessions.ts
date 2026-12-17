export const SESSIONS_STORAGE_KEY = 'yaya-sessions-v1';
export const SESSIONS_VERSION = 1 as const;
export const MAX_SESSIONS = 180;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export const SESSION_MOVES = ['ack', 'model', 'recast', 'expand', 'action', 'next', 'wait', 'end'] as const;
export type SessionMove = typeof SESSION_MOVES[number];
export type SessionMode = 'realtime' | 'audio';
export type SessionMoveCounts = Record<SessionMove, number>;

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
    // 动作统计或模式写坏时只丢这两项，保留这条会话的时长与出声事实。
    ...(isMoveCounts(record.moveCounts) ? { moveCounts: { ...record.moveCounts } } : {}),
    ...(isSessionMode(record.mode) ? { mode: record.mode } : {}),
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
