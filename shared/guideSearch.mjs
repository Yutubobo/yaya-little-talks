// 引导句向量兜底检索：关键词未命中时，对物体标签现算向量再做暴力余弦。
// 本模块保持纯 JS（不引 node:fs），向量表和向量接口都由入口注入，Cloudflare Worker 也能直接用。
import { COURSE_OBJECTS, GUIDE_LIBRARY, guideSearch } from './guideLibrary.mjs';
import { extractEmbeddingProviderUsage } from './providerUsage.mjs';

export const VECTOR_TOP_K = 3;
export const VECTOR_SCORE_THRESHOLD = 0.45;
export const VECTOR_TIMEOUT_MS = 800;

const CATEGORY_BY_OBJECT = new Map(COURSE_OBJECTS.map((object) => [object.key, object.category]));

export function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftSquare = 0;
  let rightSquare = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
    dot += a * b;
    leftSquare += a * a;
    rightSquare += b * b;
  }
  if (leftSquare === 0 || rightSquare === 0) return 0;
  return dot / Math.sqrt(leftSquare * rightSquare);
}

// 向量文件每条只存 id 和向量；缺文件、形状不对或维度不一致都视为不可用，检索退回关键词匹配。
export function normalizeVectorTable(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const vectors = new Map();
  let dimension = 0;
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || !item.id.trim()) return null;
    if (!Array.isArray(item.vector) || item.vector.length === 0 || !item.vector.every(Number.isFinite)) return null;
    if (dimension === 0) dimension = item.vector.length;
    else if (item.vector.length !== dimension) return null;
    vectors.set(item.id, item.vector);
  }
  return { dimension, vectors };
}

export function rankVectorCandidates({ queryVector, table, level, allowedQuestionTypes, topK = VECTOR_TOP_K }) {
  if (!table || !Array.isArray(queryVector) || queryVector.length !== table.dimension) return [];
  if (!Number.isInteger(level) || level < 1 || level > 3) return [];
  if (!Array.isArray(allowedQuestionTypes) || allowedQuestionTypes.length === 0) return [];
  const allowed = new Set(allowedQuestionTypes);
  const limit = Number.isInteger(topK) && topK > 0 ? Math.min(topK, VECTOR_TOP_K) : VECTOR_TOP_K;
  const ranked = [];
  GUIDE_LIBRARY.forEach((entry, index) => {
    const vector = table.vectors.get(entry.id);
    if (!vector || entry.level > level || !allowed.has(entry.question_type)) return;
    const score = cosineSimilarity(queryVector, vector);
    if (score < VECTOR_SCORE_THRESHOLD) return;
    ranked.push({
      index,
      score,
      candidate: {
        id: entry.id,
        object_category: CATEGORY_BY_OBJECT.get(entry.object) ?? 'object',
        level: entry.level,
        question_type: entry.question_type,
        text: entry.text,
        zh_anchor: entry.zh_anchor ?? null,
        tags: entry.tags,
        score,
      },
    });
  });
  ranked.sort((left, right) => right.score - left.score || left.index - right.index);
  return ranked.slice(0, limit).map((item) => item.candidate);
}

function withTimeout(run, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('引导句向量检索超时。'));
    }, timeoutMs);
  });
  const task = Promise.resolve().then(() => run(controller.signal));
  task.catch(() => {});
  return Promise.race([task, expired]).finally(() => clearTimeout(timer));
}

// 先走关键词匹配；未命中且有向量表时才算查询向量。超时或接口报错一律退回关键词结果（类别兜底），不阻塞识物口播。
export function createVectorGuideSearch({ table = null, embed = null, timeoutMs = VECTOR_TIMEOUT_MS, search = guideSearch } = {}) {
  return async function vectorGuideSearch({ objectLabel, level, allowedQuestionTypes, topK } = {}) {
    const keywordCandidates = search({ objectLabel, level, allowedQuestionTypes, topK });
    if (keywordCandidates.length > 0 || !table || typeof embed !== 'function') return keywordCandidates;
    const label = typeof objectLabel === 'string' ? objectLabel.trim().slice(0, 60) : '';
    if (!label) return keywordCandidates;
    let queryVector;
    try {
      queryVector = await withTimeout((signal) => embed(label, signal), timeoutMs);
    } catch {
      return keywordCandidates;
    }
    const candidates = rankVectorCandidates({ queryVector, table, level, allowedQuestionTypes, topK });
    return candidates.length > 0 ? candidates : keywordCandidates;
  };
}

export function createBailianEmbedder({ fetchImpl = fetch, apiKey, url, model, dimension, onUsage = null }) {
  return async function embed(text, signal) {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: { texts: [text] }, parameters: { dimension } }),
      signal,
    });
    if (!response.ok) throw new Error('引导句向量接口返回错误。');
    const data = await response.json();
    if (typeof onUsage === 'function') {
      const usage = extractEmbeddingProviderUsage(data);
      if (usage) {
        try { onUsage(usage); } catch { /* usage accounting must never affect the vector */ }
      }
    }
    const vector = data?.output?.embeddings?.[0]?.embedding;
    if (!Array.isArray(vector) || vector.length === 0 || !vector.every(Number.isFinite)) {
      throw new Error('引导句向量接口没有返回向量。');
    }
    return vector;
  };
}
