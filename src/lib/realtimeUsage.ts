import { normalizeRealtimeUsage, type RealtimeUsageV2 } from '../../shared/realtimeUsageV2.ts';

/** Browser-local, default-off Realtime usage capture. No network upload. */
export const REALTIME_USAGE_STORAGE_KEY = 'yaya-realtime-usage-v1';
const MAX_RECORDS = 100;
const MAX_ID_LENGTH = 160;

export interface RealtimeUsageRecord extends RealtimeUsageV2 {
  at: string;
  responseId: string;
}

export interface RealtimeUsageSummary {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens: number;
  reasoningTokens: number;
  textInputTokens: number;
  audioInputTokens: number;
  textOutputTokens: number;
  audioOutputTokens: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function safeResponseId(value: unknown): string {
  return typeof value === 'string' && value.trim() && value.length <= MAX_ID_LENGTH ? value.trim() : 'response';
}

export function loadRealtimeUsageRecords(storage: StorageLike = window.localStorage): RealtimeUsageRecord[] {
  try {
    const parsed = JSON.parse(storage.getItem(REALTIME_USAGE_STORAGE_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    const records: RealtimeUsageRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const raw = item as Record<string, unknown>;
      const usage = normalizeRealtimeUsage(raw);
      if (!usage) continue;
      const at = typeof raw.at === 'string' && raw.at.length <= 64 ? raw.at : '';
      if (!at) continue;
      records.push({ ...usage, at, responseId: safeResponseId(raw.responseId) });
    }
    return records.slice(-MAX_RECORDS);
  } catch {
    return [];
  }
}

/** Store only normalized token counts, time and response id; never text/audio/transcripts. */
export function recordRealtimeUsageWithStorage(
  storage: StorageLike,
  responseId: string,
  usage: unknown,
  now: Date = new Date(),
): boolean {
  const normalized = normalizeRealtimeUsage(usage);
  if (!normalized) return false;
  const cleanId = safeResponseId(responseId);
  const existing = loadRealtimeUsageRecords(storage);
  if (existing.some((item) => item.responseId === cleanId)) return false;
  const next = [...existing, { ...normalized, at: now.toISOString(), responseId: cleanId }].slice(-MAX_RECORDS);
  try {
    storage.setItem(REALTIME_USAGE_STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function recordRealtimeUsage(responseId: string, usage: unknown, now: Date = new Date()): boolean {
  try {
    return recordRealtimeUsageWithStorage(window.localStorage, responseId, usage, now);
  } catch {
    return false;
  }
}

export function clearRealtimeUsageRecords(storage: StorageLike = window.localStorage): void {
  try {
    storage.removeItem(REALTIME_USAGE_STORAGE_KEY);
  } catch {
    // best effort; the next read fails closed to an empty list
  }
}

export function summarizeRealtimeUsageRecords(records: readonly RealtimeUsageRecord[]): RealtimeUsageSummary {
  const total: RealtimeUsageSummary = {
    calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedPromptTokens: 0, reasoningTokens: 0,
    textInputTokens: 0, audioInputTokens: 0, textOutputTokens: 0, audioOutputTokens: 0,
  };
  for (const record of records) {
    total.calls += 1;
    total.promptTokens += record.promptTokens;
    total.completionTokens += record.completionTokens;
    total.totalTokens += record.totalTokens;
    total.cachedPromptTokens += record.cachedPromptTokens;
    total.reasoningTokens += record.reasoningTokens;
    total.textInputTokens += record.textInputTokens;
    total.audioInputTokens += record.audioInputTokens;
    total.textOutputTokens += record.textOutputTokens;
    total.audioOutputTokens += record.audioOutputTokens;
  }
  return total;
}
