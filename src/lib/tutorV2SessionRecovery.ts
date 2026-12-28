/**
 * Tab-scoped Tutor V2 session capability recovery.
 *
 * The server still verifies the hashed per-session binding key; this helper
 * only keeps the browser's sessionId + bearer capability across a same-tab
 * refresh in sessionStorage. It never uses localStorage, IndexedDB, backups,
 * logs or server state, and stores no child input/transcript. Closing the tab
 * clears the record by browser lifecycle; a lost key still means a new session.
 */
export const TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY = 'yaya-tutor-v2-session-recovery-v1';
export const TUTOR_V2_SESSION_RECOVERY_VERSION = 1 as const;

const SESSION_ID_PATTERN = /^tutor-v2-[A-Za-z0-9_-]{8,110}$/;
const SESSION_BINDING_KEY_PATTERN = /^tutor-bind-[A-Za-z0-9_-]{8,110}$/;
const MAX_RECORD_CHARS = 1024;

export interface TutorV2SessionRecoveryRecord {
  version: typeof TUTOR_V2_SESSION_RECOVERY_VERSION;
  sessionId: string;
  bindingKey: string;
  savedAt: number;
}

export interface TutorV2SessionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Returns the real tab-scoped Web Storage, or null in SSR / denied storage. */
export function getBrowserTutorV2SessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function readTutorV2SessionRecovery(
  storage: Pick<TutorV2SessionStorageLike, 'getItem'> | null | undefined,
): TutorV2SessionRecoveryRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RECORD_CHARS) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.version !== TUTOR_V2_SESSION_RECOVERY_VERSION) return null;
    if (typeof record.sessionId !== 'string' || !SESSION_ID_PATTERN.test(record.sessionId)) return null;
    if (typeof record.bindingKey !== 'string' || !SESSION_BINDING_KEY_PATTERN.test(record.bindingKey)) return null;
    if (typeof record.savedAt !== 'number' || !Number.isFinite(record.savedAt) || record.savedAt <= 0) return null;
    return {
      version: TUTOR_V2_SESSION_RECOVERY_VERSION,
      sessionId: record.sessionId,
      bindingKey: record.bindingKey,
      savedAt: record.savedAt,
    };
  } catch {
    return null;
  }
}

export function writeTutorV2SessionRecovery(
  storage: Pick<TutorV2SessionStorageLike, 'setItem'> | null | undefined,
  sessionId: string,
  bindingKey: string,
  now = Date.now(),
): boolean {
  if (!storage) return false;
  if (!SESSION_ID_PATTERN.test(sessionId) || !SESSION_BINDING_KEY_PATTERN.test(bindingKey)) return false;
  if (!Number.isFinite(now) || now <= 0) return false;
  try {
    storage.setItem(TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY, JSON.stringify({
      version: TUTOR_V2_SESSION_RECOVERY_VERSION,
      sessionId,
      bindingKey,
      savedAt: Math.floor(now),
    }));
    return true;
  } catch {
    return false;
  }
}

export function clearTutorV2SessionRecovery(
  storage: Pick<TutorV2SessionStorageLike, 'removeItem'> | null | undefined,
): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
