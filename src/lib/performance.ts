export const PERFORMANCE_METRICS = [
  'media.permission',
  'media.get_user_media',
  'realtime.peer_connection',
  'realtime.ice_gathering',
  'realtime.sdp',
  'realtime.session_updated',
  'realtime.first_text',
  'realtime.first_audio_event',
  'realtime.first_audio_playback',
  'vision.capture',
  'vision.identify',
  'vision.teaching_dispatch',
  'vision.result_to_audio',
  'vision.result_to_playback',
  'tts.synthesis',
  'tts.playback',
  'talk.decision',
  'talk.fallback',
] as const;

export type PerformanceMetric = typeof PERFORMANCE_METRICS[number];
export type PerformanceStatus = 'ok' | 'error';

export interface PerformanceRecord {
  metric: PerformanceMetric;
  durationMs: number;
  status: PerformanceStatus;
  errorCode?: string;
  requestId: string;
  sessionId?: string;
  serverMs?: number;
  at: number;
}

export interface PerformanceSummary {
  samples: number;
  failures: number;
  errorRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
  serverSamples: number;
  serverP50Ms: number | null;
  serverP95Ms: number | null;
}

export const PERFORMANCE_STORAGE_KEY = 'yaya-performance-v1';
export const PERFORMANCE_RECORD_LIMIT = 240;

const metricSet = new Set<string>(PERFORMANCE_METRICS);
let recordsCache: PerformanceRecord[] | null = null;
let persistTimer: number | null = null;
let idleHandle: number | null = null;

function finiteDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 86_400_000;
}

function finiteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(value);
}

export function sanitizePerformanceRecord(value: unknown): PerformanceRecord | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  if (!metricSet.has(String(input.metric)) || !finiteDuration(input.durationMs) || !validId(input.requestId)) return null;
  if (input.status !== 'ok' && input.status !== 'error') return null;
  if (input.sessionId !== undefined && !validId(input.sessionId)) return null;
  if (input.serverMs !== undefined && !finiteDuration(input.serverMs)) return null;
  return {
    metric: input.metric as PerformanceMetric,
    durationMs: input.durationMs,
    status: input.status,
    ...(input.status === 'error' ? { errorCode: typeof input.errorCode === 'string' && /^[a-z0-9_]{1,40}$/.test(input.errorCode) ? input.errorCode : 'unknown' } : {}),
    requestId: input.requestId,
    ...(typeof input.sessionId === 'string' ? { sessionId: input.sessionId } : {}),
    ...(typeof input.serverMs === 'number' ? { serverMs: input.serverMs } : {}),
    at: finiteTimestamp(input.at) ? input.at : 0,
  };
}

export function boundedPerformanceRecords(values: unknown[], limit = PERFORMANCE_RECORD_LIMIT): PerformanceRecord[] {
  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, PERFORMANCE_RECORD_LIMIT) : PERFORMANCE_RECORD_LIMIT;
  return values.map(sanitizePerformanceRecord).filter((record): record is PerformanceRecord => record !== null).slice(-safeLimit);
}

function percentile(sorted: number[], ratio: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)];
}

function summarizeValues(values: number[]): Pick<PerformanceSummary, 'p50Ms' | 'p95Ms'> {
  const sorted = [...values].sort((a, b) => a - b);
  return { p50Ms: percentile(sorted, 0.5), p95Ms: percentile(sorted, 0.95) };
}

export function summarizePerformance(values: unknown[]): Record<PerformanceMetric, PerformanceSummary> {
  const records = boundedPerformanceRecords(values, Number.MAX_SAFE_INTEGER);
  return Object.fromEntries(PERFORMANCE_METRICS.map((metric) => {
    const matching = records.filter((record) => record.metric === metric);
    const durations = summarizeValues(matching.map((record) => record.durationMs));
    const server = summarizeValues(matching.flatMap((record) => typeof record.serverMs === 'number' ? [record.serverMs] : []));
    const failures = matching.filter((record) => record.status === 'error').length;
    return [metric, {
      samples: matching.length,
      failures,
      errorRate: matching.length ? failures / matching.length * 100 : 0,
      ...durations,
      serverSamples: matching.filter((record) => typeof record.serverMs === 'number').length,
      serverP50Ms: server.p50Ms,
      serverP95Ms: server.p95Ms,
    }];
  })) as Record<PerformanceMetric, PerformanceSummary>;
}

export interface TalkFallbackStats {
  decisions: number;
  fallbacks: number;
}

// 一场会话的降级率只看这场时间窗里的决策记录；超出本机采样上限的旧会话没有数据。
export function talkFallbackStats(values: readonly PerformanceRecord[], startedAt: number, durationMs: number): TalkFallbackStats {
  const end = startedAt + Math.max(0, durationMs);
  let decisions = 0;
  let fallbacks = 0;
  for (const record of values) {
    if (record.at < startedAt || record.at > end) continue;
    if (record.metric === 'talk.decision') decisions += 1;
    else if (record.metric === 'talk.fallback') fallbacks += 1;
  }
  return { decisions, fallbacks };
}

export function createPerformanceRequestId(): string {
  const suffix = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `req_${suffix}`;
}

export function performanceErrorCode(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'permission_denied';
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return 'device_unavailable';
    if (error.name === 'NotReadableError') return 'device_busy';
    if (error.name === 'AbortError') return 'aborted';
    if (error.name === 'TimeoutError') return 'timeout';
  }
  if (error instanceof Error && error.name === 'TimeoutError') return 'timeout';
  return 'unknown';
}

export function httpPerformanceErrorCode(status: number): string {
  if (status === 401 || status === 403) return 'permission_denied';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'http_5xx';
  if (status >= 400) return 'http_4xx';
  return 'unknown';
}

export function serverTimingDuration(response: Response): number | undefined {
  const value = response.headers.get('Server-Timing');
  const match = value?.match(/(?:^|,)\s*app;dur=([0-9]+(?:\.[0-9]+)?)/);
  if (!match) return undefined;
  const duration = Number(match[1]);
  return finiteDuration(duration) ? duration : undefined;
}

function loadRecords(): PerformanceRecord[] {
  if (recordsCache) return recordsCache;
  recordsCache = [];
  if (typeof window === 'undefined') return recordsCache;
  try {
    const stored = window.localStorage.getItem(PERFORMANCE_STORAGE_KEY);
    if (stored) recordsCache = boundedPerformanceRecords(JSON.parse(stored) as unknown[]);
  } catch {
    recordsCache = [];
  }
  return recordsCache;
}

function cancelScheduledPersistence() {
  if (typeof window === 'undefined') return;
  if (persistTimer !== null) window.clearTimeout(persistTimer);
  if (idleHandle !== null && 'cancelIdleCallback' in window) window.cancelIdleCallback(idleHandle);
  persistTimer = null;
  idleHandle = null;
}

export function flushPerformanceRecords() {
  cancelScheduledPersistence();
  if (typeof window === 'undefined' || !recordsCache) return;
  try {
    window.localStorage.setItem(PERFORMANCE_STORAGE_KEY, JSON.stringify(recordsCache));
  } catch {
    return;
  }
}

function schedulePersistence() {
  if (typeof window === 'undefined') return;
  if (persistTimer !== null) window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    if ('requestIdleCallback' in window) {
      idleHandle = window.requestIdleCallback(() => {
        idleHandle = null;
        flushPerformanceRecords();
      }, { timeout: 2000 });
    } else {
      flushPerformanceRecords();
    }
  }, 750);
}

export function recordPerformance(input: Omit<PerformanceRecord, 'at'>) {
  const record = sanitizePerformanceRecord({ ...input, at: Date.now() });
  if (!record) return;
  const records = loadRecords();
  records.push(record);
  if (records.length > PERFORMANCE_RECORD_LIMIT) records.splice(0, records.length - PERFORMANCE_RECORD_LIMIT);
  schedulePersistence();
}

export function getPerformanceRecords(): PerformanceRecord[] {
  return [...loadRecords()];
}

export function clearPerformanceRecords() {
  recordsCache = [];
  cancelScheduledPersistence();
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PERFORMANCE_STORAGE_KEY);
  } catch {
    return;
  }
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', flushPerformanceRecords);
