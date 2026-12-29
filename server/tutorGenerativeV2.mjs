// Phase 1A of V2.5: optional, default-off generative expression adapter for
// Tutor V2. One bounded provider call; schema validation and rule fallback are
// mandatory. It never changes the deterministic teaching decision or mastery.
import { TALKER_MODEL } from '../shared/models.mjs';
import { extractDialogueContent } from '../shared/dialogue.mjs';
import { extractProviderUsage } from '../shared/providerUsage.mjs';
import {
  TUTOR_GENERATIVE_V2_TIMEOUT_MS,
  buildTutorGenerativeRequest,
  isTutorGenerativeEligible,
  parseTutorGenerativeReply,
} from '../shared/tutorGenerativeV2.ts';

function chatUrl(config) {
  return `https://${config.workspaceId}.${config.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
}

function fallback(base, reason, extra = {}) {
  return { ...base, fallbackUsed: true, fallbackReason: reason, ...extra };
}

export function createTutorGenerativeV2(options = {}) {
  const config = options.config ?? {};
  const fetchImpl = options.fetchImpl ?? fetch;
  const model = typeof options.model === 'string' && options.model.trim()
    ? options.model.trim()
    : TALKER_MODEL;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.min(Math.max(1, Math.round(options.timeoutMs)), 60_000)
    : TUTOR_GENERATIVE_V2_TIMEOUT_MS;
  const onProviderUsage = typeof options.onProviderUsage === 'function' ? options.onProviderUsage : null;

  async function generate(input = {}) {
    const { request, response, signal, contextBundle } = input;
    const base = {
      model,
      attempted: false,
      providerCalls: 0,
      generated: false,
    };
    if (!isTutorGenerativeEligible(response)) return fallback(base, 'not_applicable');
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
        const error = new Error('tutor_generation_timeout');
        error.name = 'TimeoutError';
        reject(error);
      }, timeoutMs);
    });
    const cancelPromise = new Promise((_, reject) => {
      if (!signal) return;
      onCallerAbort = () => {
        controller.abort();
        const error = new Error('tutor_generation_cancelled');
        error.name = 'AbortError';
        reject(error);
      };
      signal.addEventListener('abort', onCallerAbort, { once: true });
    });

    let httpResponse;
    try {
      const chatRequest = buildTutorGenerativeRequest({ request, response, model, contextBundle });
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
    const parsed = parseTutorGenerativeReply(content, {
      expectedVerdict: response.answerEvaluationV2?.verdict ?? null,
    });
    if (!parsed) return fallback(base, 'invalid_output', { attempted: true, providerCalls: 1 });
    return {
      ...base,
      attempted: true,
      providerCalls: 1,
      generated: true,
      fallbackUsed: false,
      responseText: parsed.responseText,
      translation: parsed.translation,
    };
  }

  return { generate };
}
