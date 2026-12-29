// Normalize real accounting fields returned by an upstream model provider.
// Missing/invalid usage is not estimated or invented: callers receive null.

const MAX_TOKENS = 100_000_000;

function tokenCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TOKENS
    ? value
    : null;
}

/**
 * Accept either OpenAI-compatible snake_case usage or an already normalized
 * snapshot. Only non-negative integer token counts are retained.
 */
export function normalizeProviderUsage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const promptTokens = tokenCount(value.promptTokens) ?? tokenCount(value.prompt_tokens) ?? tokenCount(value.input_tokens);
  const completionTokens = tokenCount(value.completionTokens) ?? tokenCount(value.completion_tokens) ?? tokenCount(value.output_tokens);
  if (promptTokens === null || completionTokens === null) return null;
  const declaredTotal = tokenCount(value.totalTokens) ?? tokenCount(value.total_tokens);
  const totalTokens = declaredTotal ?? promptTokens + completionTokens;
  if (totalTokens < promptTokens + completionTokens) return null;
  const promptDetails = value.prompt_tokens_details && typeof value.prompt_tokens_details === 'object'
    ? value.prompt_tokens_details
    : null;
  const completionDetails = value.completion_tokens_details && typeof value.completion_tokens_details === 'object'
    ? value.completion_tokens_details
    : null;
  const cachedPromptTokens = tokenCount(value.cachedPromptTokens)
    ?? tokenCount(value.cached_prompt_tokens)
    ?? tokenCount(promptDetails?.cached_tokens)
    ?? 0;
  const reasoningTokens = tokenCount(value.reasoningTokens)
    ?? tokenCount(value.reasoning_tokens)
    ?? tokenCount(completionDetails?.reasoning_tokens)
    ?? 0;
  return Object.freeze({
    source: 'provider_usage',
    promptTokens,
    completionTokens,
    totalTokens,
    cachedPromptTokens: Math.min(cachedPromptTokens, promptTokens),
    reasoningTokens: Math.min(reasoningTokens, completionTokens),
  });
}

/** Extract real provider-reported usage from a chat-completions response body. */
export function extractProviderUsage(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return normalizeProviderUsage(payload.usage);
}

/**
 * Embedding endpoints report only input usage (`total_tokens`, and on some
 * models an equal `input_tokens`/`prompt_tokens`). Completion is therefore
 * factually zero for these responses, not an estimate. Missing/invalid totals
 * return null; no character-based estimation is performed.
 */
export function normalizeEmbeddingProviderUsage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const totalTokens = tokenCount(value.total_tokens) ?? tokenCount(value.totalTokens);
  if (totalTokens === null) return null;
  const promptTokens = tokenCount(value.input_tokens)
    ?? tokenCount(value.prompt_tokens)
    ?? tokenCount(value.inputTokens)
    ?? tokenCount(value.promptTokens)
    ?? totalTokens;
  if (promptTokens === null || promptTokens > totalTokens) return null;
  const completionTokens = tokenCount(value.output_tokens)
    ?? tokenCount(value.completion_tokens)
    ?? tokenCount(value.outputTokens)
    ?? tokenCount(value.completionTokens)
    ?? (totalTokens - promptTokens);
  if (completionTokens === null || promptTokens + completionTokens > totalTokens) return null;
  return Object.freeze({
    source: 'provider_usage',
    promptTokens,
    completionTokens,
    totalTokens,
    cachedPromptTokens: 0,
    reasoningTokens: 0,
  });
}

export function extractEmbeddingProviderUsage(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return normalizeEmbeddingProviderUsage(payload.usage);
}
