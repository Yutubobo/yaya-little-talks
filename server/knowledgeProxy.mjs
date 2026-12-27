// Feature-flagged Node/Express adapter for the local Knowledge Search service.
// V1 guideProvider and rag/ are not used here.
import {
  KNOWLEDGE_SOURCE_TYPES,
  validateKnowledgeSearchRequest,
} from '../shared/contracts/knowledge.ts';
import { isV2FeatureEnabled } from '../shared/featureFlags.mjs';

const DEFAULT_TIMEOUT_MS = 1500;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 5000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', '::1']);
const MAX_STAGE_MS = 10 * 60 * 1000;
const STAGE_FIELDS = {
  lexicalMs: 'lexical_ms',
  embeddingMs: 'embedding_ms',
  vectorSqlMs: 'vector_sql_ms',
  rerankMs: 'rerank_ms',
  totalMs: 'total_ms',
};

function readConfig(getEnv) {
  const flag = { YAYA_KNOWLEDGE_V2_ENABLED: getEnv('YAYA_KNOWLEDGE_V2_ENABLED') };
  const enabled = isV2FeatureEnabled('knowledge', flag);
  const rawUrl = String(getEnv('YAYA_KNOWLEDGE_SERVICE_URL') || '').trim().replace(/\/+$/, '');
  const token = String(getEnv('YAYA_KNOWLEDGE_SERVICE_TOKEN') || '').trim();
  const rawTimeout = Number(getEnv('YAYA_KNOWLEDGE_TIMEOUT_MS') || DEFAULT_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(rawTimeout)))
    : DEFAULT_TIMEOUT_MS;
  return { enabled, rawUrl, token, timeoutMs };
}

function errorBody(code, message) {
  return { error: { code, message } };
}

function response(status, body) {
  return { status, body };
}

function configProblem(config) {
  if (!config.rawUrl || !config.token) {
    return errorBody('knowledge_not_configured', '本地知识检索服务尚未配置。');
  }
  let url;
  try {
    url = new URL(config.rawUrl);
  } catch {
    return errorBody('knowledge_not_configured', '本地知识检索服务地址不正确。');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname)) {
    return errorBody('knowledge_not_configured', '本地知识检索服务必须使用本机回环地址。');
  }
  return null;
}

function fallbackModeFor(poc) {
  const reasons = Array.isArray(poc.degradation_reasons) ? poc.degradation_reasons.map(String) : [];
  if (poc.status !== 'degraded' && !(poc.status === 'no_evidence' && reasons.length > 0)) return 'none';
  const vectorBroken = reasons.some((reason) => [
    'vector_timeout', 'embedding_unavailable', 'embedding_mismatch',
    'vector_unavailable', 'total_budget_exhausted',
  ].includes(reason));
  const lexicalBroken = reasons.includes('lexical_unavailable');
  const rerankFellBack = reasons.some((reason) => ['rerank_unavailable', 'rerank_budget_exhausted'].includes(reason));
  if (vectorBroken && !lexicalBroken) return 'fts_only';
  if (lexicalBroken && !vectorBroken) return 'vector_only';
  if (rerankFellBack && !vectorBroken && !lexicalBroken) return 'rerank_fallback';
  return 'none';
}

/** Copy only the local RAG service's measured stage timings; never invent missing stages. */
export function normalizeStageTimingsMs(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const stages = {};
  for (const [name, key] of Object.entries(STAGE_FIELDS)) {
    const raw = value[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > MAX_STAGE_MS) continue;
    stages[name] = Math.round(raw * 1000) / 1000;
  }
  return Object.keys(stages).length > 0 ? stages : null;
}

function mapResult(item) {
  if (!item || typeof item !== 'object') return null;
  if (typeof item.chunk_id !== 'string' || typeof item.quote !== 'string') return null;
  if (typeof item.source_id !== 'string' || typeof item.title !== 'string') return null;
  if (!KNOWLEDGE_SOURCE_TYPES.includes(item.source_type)) return null;
  if (!Array.isArray(item.heading_path) || item.heading_path.some((part) => typeof part !== 'string')) return null;
  const citation = item.citation && typeof item.citation === 'object' ? item.citation : null;
  if (!citation || citation.verified !== true) return null;
  const charStart = citation.char_start;
  const charEnd = citation.char_end;
  if (!Number.isInteger(charStart) || !Number.isInteger(charEnd)) return null;
  const matchedBy = [];
  if (item.lexical_rank !== null && item.lexical_rank !== undefined) matchedBy.push('fts');
  if (item.vector_rank !== null && item.vector_rank !== undefined) matchedBy.push('vector');
  const sourceCitation = {
    sourceId: item.source_id,
    sourceTitle: item.title,
    sourceType: item.source_type,
    headingPath: item.heading_path,
    chunkId: item.chunk_id,
    charStart,
    charEnd,
    excerpt: item.quote,
  };
  if (Number.isInteger(item.page_start)) sourceCitation.page = item.page_start;
  const conceptIds = Array.isArray(item.concept_ids)
    ? item.concept_ids.filter((value) => typeof value === 'string' && value.length > 0 && value.length <= 120).slice(0, 20)
    : [];
  return {
    chunkId: item.chunk_id,
    score: Number.isFinite(Number(item.rrf_score)) ? Number(item.rrf_score) : 0,
    text: item.quote,
    citation: sourceCitation,
    matchedBy,
    ...(conceptIds.length > 0 ? { conceptIds } : {}),
  };
}

function mapPocResponse(poc, latencyMs) {
  if (!poc || typeof poc !== 'object' || !Array.isArray(poc.results) || typeof poc.generation_id !== 'string') {
    return response(502, errorBody('knowledge_bad_response', '本地知识服务返回了无法识别的结果。'));
  }
  if (poc.status === 'unavailable') {
    return response(503, errorBody('knowledge_unavailable', '知识检索暂不可用，请稍后再试。'));
  }
  const results = [];
  for (const item of poc.results) {
    const mapped = mapResult(item);
    if (!mapped) return response(502, errorBody('knowledge_bad_response', '本地知识服务返回了无法回查的引用。'));
    results.push(mapped);
  }
  const stageTimingsMs = normalizeStageTimingsMs(poc.timing_ms);
  return response(200, {
    results,
    generationId: poc.generation_id,
    latencyMs: Math.round(latencyMs * 10) / 10,
    fallbackMode: fallbackModeFor(poc),
    rerankApplied: Boolean(poc.rerank_applied),
    ...(stageTimingsMs ? { stageTimingsMs } : {}),
  });
}

export function createKnowledgeSearchService(getEnv, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || (() => Date.now());

  async function search(input, { signal } = {}) {
    const config = readConfig(getEnv);
    if (!config.enabled) return response(503, errorBody('knowledge_disabled', '知识检索尚未开启。'));
    const problem = configProblem(config);
    if (problem) return response(503, problem);
    const checked = validateKnowledgeSearchRequest(input);
    if (!checked.ok) {
      return response(400, { error: { code: 'invalid_request', message: '知识检索请求不正确。', details: checked.errors } });
    }
    const payload = {
      query: input.query.trim().split(/\s+/).join(' '),
      top_k: input.topK ?? 5,
    };
    if (input.language !== undefined) payload.language = input.language;
    if (input.ageMonths !== undefined) payload.age_months = input.ageMonths;
    if (input.rerank === true) payload.rerank = true;
    if (Array.isArray(input.collectionIds) && input.collectionIds.length > 0) {
      payload.collection_ids = input.collectionIds;
    }
    if (Array.isArray(input.conceptIds) && input.conceptIds.length > 0) {
      payload.concept_ids = [...new Set(input.conceptIds.map((item) => item.trim()))];
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    const abortFromCaller = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', abortFromCaller, { once: true });
    }
    const started = now();
    try {
      const endpoint = new URL('/search', new URL(config.rawUrl).origin).toString();
      const upstream = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Yaya-Knowledge-Token': config.token,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!upstream.ok) return response(503, errorBody('knowledge_unavailable', '知识检索暂不可用，请稍后再试。'));
      const data = await upstream.json().catch(() => null);
      return mapPocResponse(data, now() - started);
    } catch {
      return response(503, errorBody('knowledge_unavailable', '知识检索暂不可用，请稍后再试。'));
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abortFromCaller);
    }
  }

  return { search };
}

export function createKnowledgeSearchHandler(getEnv, options = {}) {
  const service = options.service || createKnowledgeSearchService(getEnv, options);
  const onResult = typeof options.onResult === 'function' ? options.onResult : null;
  return async function knowledgeSearchHandler(req, res) {
    const started = performance.now();
    try {
      const result = await service.search(req.body);
      if (onResult) {
        try {
          onResult({
            status: result.status,
            durationMs: Math.max(0, performance.now() - started),
            ...(result.body?.stageTimingsMs ? { stages: result.body.stageTimingsMs } : {}),
          });
        } catch {
          // Observability must never affect the knowledge response.
        }
      }
      res.status(result.status).json(result.body);
    } catch (error) {
      if (onResult) {
        try {
          onResult({ status: 500, durationMs: Math.max(0, performance.now() - started) });
        } catch {
          // Observability must never affect error propagation.
        }
      }
      throw error;
    }
  };
}
