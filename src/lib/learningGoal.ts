/**
 * 家长本阶段学习目标（V1.0 B3）：
 * - 只保存一个家长显式选择的目标（来自当前课程概念图的 LearningGoal）。
 * - 只影响“自然顺序”的活动选择；需要再复习/到期复习优先、模式/月龄边界、服务端候选重验不变。
 * - 不是学习证据，不写 KnowledgeState；清空学习记录保留它；备份可选包含它。
 */

export const PARENT_GOAL_STORAGE_KEY = 'yaya-parent-goal-v1';
export const PARENT_GOAL_VERSION = 1 as const;

export interface ParentGoalSelection {
  version: typeof PARENT_GOAL_VERSION;
  goalId: string;
  selectedAt: string;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function migrateParentGoalSelection(input: unknown): ParentGoalSelection | null {
  let value = input;
  if (typeof value === 'string') {
    try { value = JSON.parse(value) as unknown; } catch { return null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== PARENT_GOAL_VERSION) return null;
  if (typeof raw.goalId !== 'string' || !raw.goalId.trim() || raw.goalId.length > 160) return null;
  if (typeof raw.selectedAt !== 'string' || !Number.isFinite(Date.parse(raw.selectedAt))) return null;
  return { version: PARENT_GOAL_VERSION, goalId: raw.goalId.trim(), selectedAt: new Date(raw.selectedAt).toISOString() };
}

export function loadParentGoalSelection(storage: StorageLike | null = browserStorage()): ParentGoalSelection | null {
  if (!storage) return null;
  try {
    return migrateParentGoalSelection(storage.getItem(PARENT_GOAL_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveParentGoalSelection(
  goalId: string | null,
  storage: StorageLike | null = browserStorage(),
  now = new Date(),
): boolean {
  if (!storage) return false;
  try {
    if (!goalId) {
      if (typeof storage.removeItem === 'function') storage.removeItem(PARENT_GOAL_STORAGE_KEY);
      else storage.setItem(PARENT_GOAL_STORAGE_KEY, '');
      return true;
    }
    const normalized = goalId.trim().slice(0, 160);
    if (!normalized) return false;
    storage.setItem(PARENT_GOAL_STORAGE_KEY, JSON.stringify({
      version: PARENT_GOAL_VERSION,
      goalId: normalized,
      selectedAt: now.toISOString(),
    } satisfies ParentGoalSelection));
    return true;
  } catch {
    return false;
  }
}
