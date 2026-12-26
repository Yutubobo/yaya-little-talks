/**
 * Phase 6 Realtime usage: normalize token accounting from the provider's
 * response.done `response.usage` event. Missing/malformed usage is never
 * estimated or invented. This is a client-observed snapshot, not server
 * billing or a complete per-session ledger.
 */
export const REALTIME_USAGE_V2_POLICY_VERSION = 'yaya-realtime-usage-v2-client-v1';

export interface RealtimeUsageV2 {
  source: 'realtime_response_usage';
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

export const REALTIME_USAGE_REPORT_FIELDS = Object.freeze([
  'promptTokens',
  'completionTokens',
  'totalTokens',
  'cachedPromptTokens',
  'reasoningTokens',
  'textInputTokens',
  'audioInputTokens',
  'textOutputTokens',
  'audioOutputTokens',
] as const);

export type RealtimeUsageReport = Omit<RealtimeUsageV2, 'source'>;

const REALTIME_USAGE_REPORT_FIELD_SET = new Set<string>(REALTIME_USAGE_REPORT_FIELDS);
const MAX_TOKENS = 100_000_000;

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TOKENS ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function bounded(value: unknown, limit: number): number {
  return Math.min(tokenCount(value) ?? 0, limit);
}

export function normalizeRealtimeUsage(value: unknown): RealtimeUsageV2 | null {
  const raw = record(value);
  if (!raw) return null;
  const promptTokens = tokenCount(raw.promptTokens) ?? tokenCount(raw.prompt_tokens) ?? tokenCount(raw.input_tokens);
  const completionTokens = tokenCount(raw.completionTokens) ?? tokenCount(raw.completion_tokens) ?? tokenCount(raw.output_tokens);
  if (promptTokens === null || completionTokens === null) return null;
  const declaredTotal = tokenCount(raw.totalTokens) ?? tokenCount(raw.total_tokens);
  const totalTokens = declaredTotal ?? promptTokens + completionTokens;
  if (totalTokens < promptTokens + completionTokens) return null;
  const inputDetails = record(raw.input_token_details) ?? record(raw.prompt_tokens_details);
  const outputDetails = record(raw.output_token_details) ?? record(raw.completion_tokens_details);
  const cachedPromptTokens = bounded(
    raw.cachedPromptTokens ?? raw.cached_prompt_tokens ?? inputDetails?.cached_tokens,
    promptTokens,
  );
  const reasoningTokens = bounded(
    raw.reasoningTokens ?? raw.reasoning_tokens ?? outputDetails?.reasoning_tokens,
    completionTokens,
  );
  return Object.freeze({
    source: 'realtime_response_usage',
    promptTokens,
    completionTokens,
    totalTokens,
    cachedPromptTokens,
    reasoningTokens,
    textInputTokens: bounded(raw.textInputTokens ?? inputDetails?.text_tokens, promptTokens),
    audioInputTokens: bounded(raw.audioInputTokens ?? inputDetails?.audio_tokens, promptTokens),
    textOutputTokens: bounded(raw.textOutputTokens ?? outputDetails?.text_tokens, completionTokens),
    audioOutputTokens: bounded(raw.audioOutputTokens ?? outputDetails?.audio_tokens, completionTokens),
  });
}

export function extractRealtimeResponseUsage(message: unknown): RealtimeUsageV2 | null {
  const event = record(message);
  if (!event) return null;
  const response = record(event.response);
  return normalizeRealtimeUsage(response?.usage ?? event.usage);
}

/** Reduce provider/client usage to the fixed, content-free token-count payload. */
export function buildRealtimeUsageReport(value: unknown): RealtimeUsageReport | null {
  const normalized = normalizeRealtimeUsage(value);
  if (!normalized) return null;
  return Object.freeze({
    promptTokens: normalized.promptTokens,
    completionTokens: normalized.completionTokens,
    totalTokens: normalized.totalTokens,
    cachedPromptTokens: normalized.cachedPromptTokens,
    reasoningTokens: normalized.reasoningTokens,
    textInputTokens: normalized.textInputTokens,
    audioInputTokens: normalized.audioInputTokens,
    textOutputTokens: normalized.textOutputTokens,
    audioOutputTokens: normalized.audioOutputTokens,
  });
}

/**
 * Server-side allowlist for already-canonical report payloads. Unknown or
 * narrative fields fail closed; the server never trusts a caller's source or
 * verification label.
 */
export function validateRealtimeUsageReport(value: unknown): RealtimeUsageReport | null {
  const raw = record(value);
  if (!raw || Object.keys(raw).some((key) => !REALTIME_USAGE_REPORT_FIELD_SET.has(key))) return null;
  return buildRealtimeUsageReport(raw);
}
