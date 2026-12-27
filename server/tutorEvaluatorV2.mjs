// V2.5 Phase 4: optional, default-off model fallback Evaluator for open-ended
// Tutor V2 answers. One bounded call per eligible rule-unmatched turn; strict
// enum JSON validation and rule fallback are mandatory. It never writes mastery.
import { TALKER_MODEL } from '../shared/models.mjs';
import { extractDialogueContent } from '../shared/dialogue.mjs';
import { extractProviderUsage } from '../shared/providerUsage.mjs';
import {
  TUTOR_EVALUATOR_V2_TIMEOUT_MS,
  buildTutorEvaluatorRequest,
  isTutorEvaluatorEligible,
  parseTutorEvaluatorReply,
} from '../shared/tutorEvaluatorV2.ts';

function chatUrl(config) {
  return `https://${config.workspaceId}.${config.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
}

function fallback(base, reason, extra = {}) {
  return { ...base, fallbackUsed: true, fallbackReason: reason, ...extra };
}

export function createTutorEvaluatorV2(options = {}) {
  const config = options.config ?? {};
  const fetchImpl = options.fetchImpl ?? fetch;
  const model = typeof options.model === 'string' && options.model.trim()
    ? options.model.trim()
    : TALKER_MODEL;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.min(Math.max(1, Math.round(options.timeoutMs)), 60_000)
    : TUTOR_EVALUATOR_V2_TIMEOUT_MS;
  const onProviderUsage = typeof options.onProviderUsage === 'function' ? options.onProviderUsage : null;

  async function evaluate(input = {}) {
    const { signal } = input;
    const base = { model, attempted: false, providerCalls: 0, generated: false };
    if (!isTutorEvaluatorEligible(input)) return fallback(base, 'not_applicable');
    if (!config.apiKey || !config.workspaceId || !config.region) return fallback(base, 'not_configured');
    if (signal?.aborted) return fallback(base, 'cancelled');

    const controller = new AbortController();
    let timedOut = false;
    let timer = null;
    let onCallerAbort = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        const error = new Error('tutor_evaluator_timeout');
        error.name = 'TimeoutError';
        reject(error);
      }, timeoutMs);
    });
    const cancelPromise = new Promise((_, reject) => {
      if (!signal) return;
      onCallerAbort = () => {
        controller.abort();
        const error = new Error('tutor_evaluator_cancelled');
        error.name = 'AbortError';
        reject(error);
      };
      signal.addEventListener('abort', onCallerAbort, { once: true });
    });

    let httpResponse;
    try {
      const chatRequest = buildTutorEvaluatorRequest({ ...input, model });
      const fetchPromise = fetchImpl(chatUrl(config), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(chatRequest),
        signal: controller.signal,
      });
      httpResponse = await Promise.race([fetchPromise, timeoutPromise, cancelPromise]);
    } catch (error) {
      const reason = signal?.aborted
        ? 'cancelled'
        : timedOut
          ? 'timeout'
          : error?.name === 'AbortError'
            ? 'cancelled'
            : 'upstream_error';
      return fallback(base, reason, { attempted: true, providerCalls: 1 });
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onCallerAbort) signal.removeEventListener('abort', onCallerAbort);
    }

    if (!httpResponse.ok) return fallback(base, 'upstream_error', { attempted: true, providerCalls: 1 });
    let data;
    try {
      data = await httpResponse.json();
    } catch {
      return fallback(base, 'upstream_error', { attempted: true, providerCalls: 1 });
    }
    const usage = extractProviderUsage(data);
    if (usage && onProviderUsage) {
      try { onProviderUsage(usage); } catch { /* observability must never break the teaching path */ }
    }
    let content;
    try {
      content = extractDialogueContent(data);
    } catch {
      return fallback(base, 'invalid_output', { attempted: true, providerCalls: 1 });
    }
    const parsed = parseTutorEvaluatorReply(content);
    if (!parsed) return fallback(base, 'invalid_output', { attempted: true, providerCalls: 1 });
    return {
      ...base,
      attempted: true,
      providerCalls: 1,
      generated: true,
      fallbackUsed: false,
      ...parsed,
    };
  }

  return { evaluate };
}
