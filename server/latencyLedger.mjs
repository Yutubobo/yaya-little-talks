// Bounded, content-free server-side latency accounting for the two local
// handlers with a real measured timer: knowledge/search and tutor V2 turns.
// It never stores queries/text/IDs and is not client, voice, provider or GPU latency.
export const LATENCY_ROUTES = Object.freeze(['knowledge_search', 'tutor_v2_turn']);
export const LATENCY_STAGE_KEYS = Object.freeze(['lexicalMs', 'embeddingMs', 'vectorSqlMs', 'rerankMs', 'totalMs']);
const ALLOWED_ROUTES = new Set(LATENCY_ROUTES);
const STAGE_KEYS = LATENCY_STAGE_KEYS;
const DEFAULT_MAX_SAMPLES = 400;
const MAX_DURATION_MS = 10 * 60 * 1000;

export function roundLatencyMs(value) {
  return Math.round(value * 1000) / 1000;
}

export function nearestRankLatencyMs(sorted, ratio) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return roundLatencyMs(sorted[index]);
}

export function emptyLatencyRouteWindow() {
  return { samples: 0, errorCount: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null };
}

export function latencyStageWindow(samples, key) {
  const durations = samples
    .map((sample) => sample.stages?.[key])
    .filter((value) => typeof value === 'number')
    .sort((left, right) => left - right);
  if (!durations.length) return { samples: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null };
  return {
    samples: durations.length,
    p50Ms: nearestRankLatencyMs(durations, 0.5),
    p95Ms: nearestRankLatencyMs(durations, 0.95),
    maxMs: roundLatencyMs(durations[durations.length - 1]),
    meanMs: roundLatencyMs(durations.reduce((sum, value) => sum + value, 0) / durations.length),
  };
}

export function createLatencyLedger(options = {}) {
  const maxSamples = Number.isInteger(options.maxSamples) && options.maxSamples > 0
    ? Math.min(options.maxSamples, 5000)
    : DEFAULT_MAX_SAMPLES;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const samples = [];
  const totalsByRoute = new Map();
  let totalSamples = 0;
  let droppedSamples = 0;
  let lastAt = null;

  function record(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
    if (!ALLOWED_ROUTES.has(input.route)) return false;
    if (typeof input.durationMs !== 'number' || !Number.isFinite(input.durationMs)
      || input.durationMs < 0 || input.durationMs > MAX_DURATION_MS) return false;
    if (!Number.isInteger(input.status) || input.status < 100 || input.status > 599) return false;
    const current = now();
    const at = current instanceof Date && !Number.isNaN(current.getTime())
      ? current.toISOString()
      : new Date().toISOString();
    const isError = input.status >= 500;
    let stages = null;
    if (input.route === 'knowledge_search' && input.stages && typeof input.stages === 'object' && !Array.isArray(input.stages)) {
      const picked = {};
      for (const key of STAGE_KEYS) {
        const value = input.stages[key];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_DURATION_MS) {
          picked[key] = roundLatencyMs(value);
        }
      }
      if (Object.keys(picked).length > 0) stages = picked;
    }
    samples.push({ route: input.route, durationMs: input.durationMs, error: isError, at, ...(stages ? { stages } : {}) });
    totalSamples += 1;
    const routeTotal = totalsByRoute.get(input.route) || { samples: 0, errorCount: 0 };
    routeTotal.samples += 1;
    if (isError) routeTotal.errorCount += 1;
    totalsByRoute.set(input.route, routeTotal);
    if (samples.length > maxSamples) {
      droppedSamples += samples.length - maxSamples;
      samples.splice(0, samples.length - maxSamples);
    }
    lastAt = at;
    return true;
  }

  function summary() {
    const byRoute = {};
    for (const route of ALLOWED_ROUTES) {
      const routeSamples = samples.filter((sample) => sample.route === route);
      if (!routeSamples.length) {
        byRoute[route] = emptyLatencyRouteWindow();
        continue;
      }
      const durations = routeSamples.map((sample) => sample.durationMs).sort((a, b) => a - b);
      byRoute[route] = {
        samples: durations.length,
        errorCount: routeSamples.filter((sample) => sample.error).length,
        p50Ms: nearestRankLatencyMs(durations, 0.5),
        p95Ms: nearestRankLatencyMs(durations, 0.95),
        maxMs: roundLatencyMs(durations[durations.length - 1]),
        meanMs: roundLatencyMs(durations.reduce((sum, value) => sum + value, 0) / durations.length),
      };
    }
    const knowledgeSamples = samples.filter((sample) => sample.route === 'knowledge_search');
    const stages = {
      knowledge_search: Object.fromEntries(STAGE_KEYS.map((key) => [
        key.replace(/Ms$/, ''),
        latencyStageWindow(knowledgeSamples, key),
      ])),
    };
    return {
      source: 'server_latency',
      unit: 'ms',
      measured: true,
      note: 'Wall-clock handler durations measured inside this Node process for knowledge_search and tutor_v2_turn only; optional knowledge_search stages are copied from the local RAG service real timing_ms when present and are never estimated. No queries, text, IDs or prompts are stored. Bounded in-memory window, resets on restart; not client/voice/provider/GPU/VRAM latency or a bill.',
      stages,
      totals: {
        samples: totalSamples,
        droppedSamples,
        byRoute: Object.fromEntries([...totalsByRoute.entries()].map(([route, value]) => [route, { ...value }])),
      },
      window: {
        maxSamples,
        sampleCount: samples.length,
        droppedSamples,
        lastAt,
        byRoute,
      },
    };
  }

  function clear() {
    samples.length = 0;
    totalsByRoute.clear();
    totalSamples = 0;
    droppedSamples = 0;
    lastAt = null;
  }

  return { record, summary, clear };
}
