import { getTeachingStrategy } from './teachingStrategies.ts';
import type { TeachingChoiceMode, TeachingDecisionSelection } from './teachingOrchestrator.ts';

export const SESSION_REPLAN_USAGE_STORAGE_KEY = 'yaya-replan-usage-v1';
export const SESSION_REPLAN_USAGE_VERSION = 1 as const;
export const MAX_REPLAN_USAGE_ENTRIES = 60;
/** 策略重复预算只在最近 30 分钟内累计；避免一次试用永久封锁同一策略。 */
export const REPLAN_USAGE_WINDOW_MS = 30 * 60_000;

export interface ReplanUsageEntry {
  id: string;
  strategyId: string;
  activityKey: string;
  decisionId: string | null;
  appliedAt: string;
  selection?: TeachingDecisionSelection;
}

function sanitizeSelection(raw: unknown): TeachingDecisionSelection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const mode = value.mode;
  if (mode !== 'rule-only' && mode !== 'model' && mode !== 'fallback') return null;
  if (!Array.isArray(value.candidateIds) || value.candidateIds.length < 1 || value.candidateIds.length > 4) return null;
  const candidateIds = value.candidateIds.filter((item): item is string => typeof item === 'string' && /^c[1-4]$/.test(item));
  if (candidateIds.length !== value.candidateIds.length || new Set(candidateIds).size !== candidateIds.length) return null;
  const chosenCandidateId = typeof value.chosenCandidateId === 'string' && candidateIds.includes(value.chosenCandidateId)
    ? value.chosenCandidateId
    : '';
  if (!chosenCandidateId) return null;
  const selection: TeachingDecisionSelection = {
    mode: mode as TeachingChoiceMode,
    candidateIds,
    chosenCandidateId,
  };
  for (const key of ['promptVersion', 'model', 'fallbackReason'] as const) {
    if (typeof value[key] === 'string' && value[key].trim()) selection[key] = value[key].trim().slice(0, 120);
  }
  return selection;
}

export interface ReplanUsageStore {
  version: typeof SESSION_REPLAN_USAGE_VERSION;
  entries: ReplanUsageEntry[];
}

export type ReplanUsageStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function emptyReplanUsageStore(): ReplanUsageStore {
  return { version: SESSION_REPLAN_USAGE_VERSION, entries: [] };
}

function validDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * 记录一次真正应用的策略；决定 maxRepeats 预算是否还有余量。
 * 幂等：相同 decisionId（非 null）+ strategyId 不重复累计；无 decisionId 时每次作为独立应用。
 */
export function recordReplanUsage(
  store: ReplanUsageStore,
  usage: { strategyId: string; activityKey: string; decisionId?: string | null; selection?: TeachingDecisionSelection | null },
  now = new Date(),
): { store: ReplanUsageStore; entry: ReplanUsageEntry; changed: boolean } | null {
  if (!store || store.version !== SESSION_REPLAN_USAGE_VERSION || !Array.isArray(store.entries)) return null;
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return null;
  if (!usage || typeof usage !== 'object') return null;
  const strategy = getTeachingStrategy(usage.strategyId);
  if (!strategy || !strategy.supported) return null;
  const activityKey = cleanText(usage.activityKey, 260);
  if (!activityKey) return null;
  const decisionId = usage.decisionId === undefined || usage.decisionId === null
    ? null
    : cleanText(usage.decisionId, 100);
  if (usage.decisionId !== undefined && usage.decisionId !== null && !decisionId) return null;
  const selection = usage.selection === undefined || usage.selection === null ? undefined : sanitizeSelection(usage.selection);
  if (usage.selection !== undefined && usage.selection !== null && !selection) return null;

  if (decisionId) {
    const existing = store.entries.find((entry) => entry.strategyId === strategy.strategyId
      && entry.decisionId === decisionId && entry.activityKey === activityKey);
    if (existing) return { store, entry: existing, changed: false };
  }

  const ts = now.getTime();
  const usedIds = new Set(store.entries.map((entry) => entry.id));
  let seq = 1;
  let id = `ru-${ts.toString(36)}-${seq}`;
  while (usedIds.has(id)) {
    seq += 1;
    id = `ru-${ts.toString(36)}-${seq}`;
  }
  const entry: ReplanUsageEntry = {
    id,
    strategyId: strategy.strategyId,
    activityKey,
    decisionId,
    appliedAt: now.toISOString(),
    ...(selection ? { selection } : {}),
  };
  const entries = [...store.entries, entry].slice(-MAX_REPLAN_USAGE_ENTRIES);
  return { store: { version: SESSION_REPLAN_USAGE_VERSION, entries }, entry, changed: true };
}

/**
 * 最近 windowMs 内的策略使用次数，格式可直接传给 evaluateSessionReplan({ repeatCounts })。
 * 不读当前时间：调用方传入 now；坏输入安全返回 {}。
 */
export function recentReplanRepeatCounts(
  store: unknown,
  now = new Date(),
  windowMs = REPLAN_USAGE_WINDOW_MS,
): Record<string, number> {
  const migrated = migrateReplanUsageStore(store);
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return {};
  const window = typeof windowMs === 'number' && Number.isFinite(windowMs) && windowMs > 0 ? windowMs : REPLAN_USAGE_WINDOW_MS;
  const earliest = now.getTime() - window;
  const counts: Record<string, number> = {};
  for (const entry of migrated.entries) {
    const at = Date.parse(entry.appliedAt);
    if (!Number.isFinite(at) || at < earliest || at > now.getTime() + 60_000) continue;
    counts[entry.strategyId] = (counts[entry.strategyId] || 0) + 1;
  }
  return counts;
}

export function migrateReplanUsageStore(input: unknown): ReplanUsageStore {
  let value = input;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return emptyReplanUsageStore(); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyReplanUsageStore();
  const raw = value as Record<string, unknown>;
  if (raw.version !== SESSION_REPLAN_USAGE_VERSION || !Array.isArray(raw.entries)) return emptyReplanUsageStore();
  const entries: ReplanUsageEntry[] = [];
  const seenIds = new Set<string>();
  for (const item of raw.entries.slice(-MAX_REPLAN_USAGE_ENTRIES)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const id = cleanText(entry.id, 100);
    const strategyId = cleanText(entry.strategyId, 80);
    const activityKey = cleanText(entry.activityKey, 260);
    const appliedAt = validDate(entry.appliedAt)?.toISOString() || '';
    const decisionId = entry.decisionId === null || entry.decisionId === undefined
      ? null
      : cleanText(entry.decisionId, 100);
    const selection = entry.selection === undefined || entry.selection === null ? undefined : sanitizeSelection(entry.selection);
    if (!id || seenIds.has(id) || !strategyId || !getTeachingStrategy(strategyId)?.supported || !activityKey || !appliedAt) continue;
    if (entry.decisionId !== null && entry.decisionId !== undefined && !decisionId) continue;
    seenIds.add(id);
    entries.push({
      id,
      strategyId,
      activityKey,
      decisionId: decisionId || null,
      appliedAt,
      ...(selection ? { selection } : {}),
    });
  }
  return { version: SESSION_REPLAN_USAGE_VERSION, entries: entries.slice(-MAX_REPLAN_USAGE_ENTRIES) };
}

function browserStorage(): ReplanUsageStorage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

export function loadReplanUsageStore(storage: ReplanUsageStorage | null = browserStorage()): ReplanUsageStore {
  if (!storage) return emptyReplanUsageStore();
  try {
    if (typeof storage.getItem !== 'function') return emptyReplanUsageStore();
    return migrateReplanUsageStore(storage.getItem(SESSION_REPLAN_USAGE_STORAGE_KEY));
  } catch { return emptyReplanUsageStore(); }
}

export function saveReplanUsageStore(
  store: ReplanUsageStore,
  storage: ReplanUsageStorage | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    if (typeof storage.setItem !== 'function') return false;
    if (!store || store.version !== SESSION_REPLAN_USAGE_VERSION || !Array.isArray(store.entries)) return false;
    const migrated = migrateReplanUsageStore(store);
    storage.setItem(SESSION_REPLAN_USAGE_STORAGE_KEY, JSON.stringify(migrated));
    return true;
  } catch { return false; }
}
