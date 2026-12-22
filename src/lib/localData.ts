/**
 * V1.0 本机数据管理：
 * - 学习记录清空：只清学习/证据/进度/决策/计划/会话/安全提醒/今日句卡；保留设置、课程包与来源记录、授权、口令。
 * - 全部本机数据清除：删除所有 yaya-* localStorage 键（含设置、课程、授权、口令、同步 flag），并删除 archive outbox IndexedDB。
 */

export const LEARNING_RECORD_STORAGE_KEYS = [
  'yaya-learning-v1',
  'yaya-evidence-v1',
  'yaya-classroom-v1',
  'yaya-curriculum-v1',
  'yaya-guided-lessons-v1',
  'yaya-sessions-v1',
  'yaya-daily-plan-v1',
  'yaya-teaching-decisions-v1',
  'yaya-lesson-plans-v1',
  'yaya-lesson-plan-runs-v1',
  'yaya-replan-usage-v1',
  'yaya-safety-v1',
] as const;

export const APP_STORAGE_PREFIX = 'yaya-';
export const ARCHIVE_OUTBOX_DATABASE = 'yaya-archive-sync-v1';

export interface RemovableStorage {
  length: number;
  key(index: number): string | null;
  getItem?(key: string): string | null;
  removeItem(key: string): void;
}

export function clearLearningRecordStorage(storage: RemovableStorage): string[] {
  const removed: string[] = [];
  for (const key of LEARNING_RECORD_STORAGE_KEYS) {
    try {
      if (storage.getItem?.(key) !== null && storage.getItem?.(key) !== undefined) {
        storage.removeItem(key);
        removed.push(key);
      }
    } catch {
      // 单个键失败不影响其他键；调用方仍可看到未清列表通过后续提示。
    }
  }
  return removed;
}

export function clearAllAppStorage(storage: RemovableStorage): string[] {
  const removed: string[] = [];
  try {
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key && key.startsWith(APP_STORAGE_PREFIX)) {
        storage.removeItem(key);
        removed.push(key);
      }
    }
  } catch {
    // Storage 访问被禁用时由调用方提示；best-effort。
  }
  return removed;
}

/** 删除 V2 云档案 outbox IndexedDB（V1.0 默认不启用；全量清除时也清理）。 */
export async function deleteArchiveOutboxDatabase(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  return await new Promise<boolean>((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(ARCHIVE_OUTBOX_DATABASE);
      request.onsuccess = () => resolve(true);
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}
