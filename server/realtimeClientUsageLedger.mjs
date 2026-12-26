// Optional, default-off, Node-local aggregation of client-reported Realtime
// response usage. These reports are unverified client claims: they are kept
// separate from provider-verified usage and are never a bill or complete
// session ledger. Only normalized token counts and server receipt time are kept.
import { validateRealtimeUsageReport } from '../shared/realtimeUsageV2.ts';

const DEFAULT_MAX_SAMPLES = 400;

function emptyTotals() {
  return {
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedPromptTokens: 0,
    reasoningTokens: 0,
    textInputTokens: 0,
    audioInputTokens: 0,
    textOutputTokens: 0,
    audioOutputTokens: 0,
  };
}

function addUsage(target, usage) {
  target.calls += 1;
  target.promptTokens += usage.promptTokens;
  target.completionTokens += usage.completionTokens;
  target.totalTokens += usage.totalTokens;
  target.cachedPromptTokens += usage.cachedPromptTokens;
  target.reasoningTokens += usage.reasoningTokens;
  target.textInputTokens += usage.textInputTokens;
  target.audioInputTokens += usage.audioInputTokens;
  target.textOutputTokens += usage.textOutputTokens;
  target.audioOutputTokens += usage.audioOutputTokens;
}

export function createRealtimeClientUsageLedger(options = {}) {
  const maxSamples = Number.isInteger(options.maxSamples) && options.maxSamples > 0
    ? Math.min(options.maxSamples, 5000)
    : DEFAULT_MAX_SAMPLES;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const samples = [];
  const total = emptyTotals();
  let droppedSamples = 0;
  let lastAt = null;

  function record(input) {
    const usage = validateRealtimeUsageReport(input);
    if (!usage) return false;
    const current = now();
    const at = current instanceof Date && !Number.isNaN(current.getTime())
      ? current.toISOString()
      : new Date().toISOString();
    samples.push({ at, ...usage });
    if (samples.length > maxSamples) {
      droppedSamples += samples.length - maxSamples;
      samples.splice(0, samples.length - maxSamples);
    }
    addUsage(total, usage);
    lastAt = at;
    return true;
  }

  function summary() {
    return {
      source: 'realtime_client_reported_usage',
      reportedBy: 'browser_client',
      verified: false,
      serverVerified: false,
      estimated: false,
      billable: false,
      note: 'Unverified Realtime token counts submitted by a same-origin browser client after local response.usage capture. The server does not confirm them with the provider; reports may be duplicated, omitted or forged. Server receipt time only; no text, audio, transcripts, response IDs or prompts are stored. Bounded in-memory Node-process window; resets on restart and is not a bill or complete session ledger.',
      total: { ...total },
      window: { maxSamples, sampleCount: samples.length, droppedSamples, lastAt },
    };
  }

  function clear() {
    samples.length = 0;
    Object.assign(total, emptyTotals());
    droppedSamples = 0;
    lastAt = null;
  }

  return { record, summary, clear };
}
