// In-memory, bounded and content-free provider usage accounting for the Node
// server's authenticated admin overview. It never stores prompts/completions,
// user IDs, session IDs or estimated tokens.
import { normalizeProviderUsage } from '../shared/providerUsage.mjs';

export const PROVIDER_USAGE_ROUTES = Object.freeze([
  'plan', 'talk', 'chat', 'teaching_choice', 'tutor_v2_generative', 'tutor_v2_evaluator', 'memory_semantic', 'vision', 'tts',
  'voice_analysis', 'voice_create', 'voice_status', 'voice_preview',
]);
const ALLOWED_ROUTES = new Set(PROVIDER_USAGE_ROUTES);
const DEFAULT_MAX_SAMPLES = 400;

function emptyTotals() {
  return {
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedPromptTokens: 0,
    reasoningTokens: 0,
  };
}

function addUsage(target, usage) {
  target.calls += 1;
  target.promptTokens += usage.promptTokens;
  target.completionTokens += usage.completionTokens;
  target.totalTokens += usage.totalTokens;
  target.cachedPromptTokens += usage.cachedPromptTokens;
  target.reasoningTokens += usage.reasoningTokens;
}

export function createProviderUsageLedger(options = {}) {
  const maxSamples = Number.isInteger(options.maxSamples) && options.maxSamples > 0
    ? Math.min(options.maxSamples, 5000)
    : DEFAULT_MAX_SAMPLES;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const samples = [];
  const total = emptyTotals();
  const byRoute = new Map();
  let droppedSamples = 0;
  let lastAt = null;

  function record(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
    if (!ALLOWED_ROUTES.has(input.route)) return false;
    const usage = normalizeProviderUsage(input.usage);
    if (!usage) return false;
    const current = now();
    const at = current instanceof Date && !Number.isNaN(current.getTime())
      ? current.toISOString()
      : new Date().toISOString();
    const snapshot = {
      route: input.route,
      at,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      cachedPromptTokens: usage.cachedPromptTokens,
      reasoningTokens: usage.reasoningTokens,
    };
    samples.push(snapshot);
    if (samples.length > maxSamples) {
      samples.splice(0, samples.length - maxSamples);
      droppedSamples += 1;
    }
    addUsage(total, usage);
    const routeTotals = byRoute.get(input.route) || emptyTotals();
    addUsage(routeTotals, usage);
    byRoute.set(input.route, routeTotals);
    lastAt = at;
    return true;
  }

  function summary() {
    return {
      source: 'provider_usage',
      estimated: false,
      note: 'Successful local/serverless text-tutor (including optional Tutor V2 generative replies), vision, TTS or admin voice-lab provider responses that included token usage only; no prompts, utterances, images, audio, IDs or estimated tokens are stored. Fallback/error/no-usage calls are not counted.',
      total: { ...total },
      byRoute: Object.fromEntries([...byRoute.entries()].map(([route, value]) => [route, { ...value }])),
      window: { maxSamples, sampleCount: samples.length, droppedSamples, lastAt },
    };
  }

  function clear() {
    samples.length = 0;
    byRoute.clear();
    Object.assign(total, emptyTotals());
    droppedSamples = 0;
    lastAt = null;
  }

  return { record, summary, clear };
}
