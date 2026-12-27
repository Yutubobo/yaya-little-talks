import test from 'node:test';
import assert from 'node:assert/strict';
import { createKnowledgeSearchHandler, createKnowledgeSearchService, normalizeStageTimingsMs } from '../server/knowledgeProxy.mjs';

const env = (overrides = {}) => (name) => ({
  YAYA_KNOWLEDGE_V2_ENABLED: '1',
  YAYA_KNOWLEDGE_SERVICE_URL: 'http://127.0.0.1:8765',
  YAYA_KNOWLEDGE_SERVICE_TOKEN: 'local-secret',
  ...overrides,
}[name]);

const pocResult = {
  chunk_id: 'c_demo',
  source_id: 'pdf:sha256:demo',
  source_type: 'pdf',
  title: '演示资料',
  page_start: 2,
  page_end: 2,
  heading_path: ['第一章'],
  quote: 'Hello from the book.',
  quote_hash: 'sha256:demo',
  rrf_score: 0.031,
  vector_similarity: 0.8,
  bm25_score: 1.5,
  lexical_rank: 1,
  vector_rank: 2,
  citation: { verified: true, char_start: 10, char_end: 31, page_start: 2, page_end: 2 },
};

const pocPayload = (overrides = {}) => ({
  status: 'ok',
  generation_id: 'gen-demo',
  results: [pocResult],
  timing_ms: { total_ms: 5 },
  ...overrides,
});

function makeFetch(payload, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    if (payload instanceof Error) throw payload;
    if (payload.abort) {
      await new Promise((_resolve, reject) => {
        const rejectAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init.signal.aborted) rejectAbort();
        else init.signal.addEventListener('abort', rejectAbort, { once: true });
      });
    }
    return new Response(JSON.stringify(payload), { status: payload.httpStatus ?? 200, headers: { 'content-type': 'application/json' } });
  };
}

test('knowledge proxy maps validated request and citation into the V2 contract', async () => {
  const calls = [];
  let tick = 100;
  const service = createKnowledgeSearchService(env(), {
    fetchImpl: makeFetch(pocPayload(), calls),
    now: () => (tick += 0.5),
  });
  const result = await service.search({ query: '  hello   book ', topK: 3, language: 'en', ageMonths: 30, collectionIds: ['food'], rerank: false });
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:8765/search');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['X-Yaya-Knowledge-Token'], 'local-secret');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    query: 'hello book',
    top_k: 3,
    language: 'en',
    age_months: 30,
    collection_ids: ['food'],
  });
  assert.equal(result.body.generationId, 'gen-demo');
  assert.equal(result.body.fallbackMode, 'none');
  assert.ok(result.body.latencyMs >= 0);
  assert.deepEqual(result.body.stageTimingsMs, { totalMs: 5 });
  assert.deepEqual(result.body.results[0], {
    chunkId: 'c_demo',
    score: 0.031,
    text: 'Hello from the book.',
    matchedBy: ['fts', 'vector'],
    citation: {
      sourceId: 'pdf:sha256:demo',
      sourceTitle: '演示资料',
      sourceType: 'pdf',
      page: 2,
      headingPath: ['第一章'],
      chunkId: 'c_demo',
      charStart: 10,
      charEnd: 31,
      excerpt: 'Hello from the book.',
    },
  });
});

test('knowledge proxy keeps valid conceptIds metadata from verified RAG results', async () => {
  const calls = [];
  const service = createKnowledgeSearchService(env(), {
    fetchImpl: makeFetch(pocPayload({
      results: [{ ...pocResult, concept_ids: ['math.fraction.intro', 'math.fraction.compare'] }],
    }), calls),
  });
  const result = await service.search({ query: 'hello', conceptIds: ['math.fraction.intro'] });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.results[0].conceptIds, ['math.fraction.intro', 'math.fraction.compare']);
  assert.deepEqual(JSON.parse(calls[0].init.body).concept_ids, ['math.fraction.intro']);
  const invalid = await service.search({ query: 'hello', conceptIds: ['bad\u0000id'] });
  assert.equal(invalid.status, 400);
});

test('knowledge proxy copies only real local RAG stage timings and omits invalid or missing stages', async () => {
  assert.deepEqual(normalizeStageTimingsMs({ lexical_ms: 1.23456, embedding_ms: 2, vector_sql_ms: 3, rerank_ms: 4, total_ms: 10 }), {
    lexicalMs: 1.235, embeddingMs: 2, vectorSqlMs: 3, rerankMs: 4, totalMs: 10,
  });
  assert.deepEqual(normalizeStageTimingsMs({ lexical_ms: -1, embedding_ms: '2', rerank_ms: null, total_ms: Number.NaN }), null);
  assert.equal(normalizeStageTimingsMs(null), null);

  const withStages = createKnowledgeSearchService(env(), {
    fetchImpl: async () => Response.json(pocPayload({
      timing_ms: { lexical_ms: 1.5, embedding_ms: 2.5, vector_sql_ms: 0.25, rerank_ms: 4, total_ms: 8.25 },
    })),
  });
  const staged = await withStages.search({ query: 'hello' });
  assert.deepEqual(staged.body.stageTimingsMs, { lexicalMs: 1.5, embeddingMs: 2.5, vectorSqlMs: 0.25, rerankMs: 4, totalMs: 8.25 });

  const noStages = createKnowledgeSearchService(env(), {
    fetchImpl: async () => Response.json(pocPayload({ timing_ms: { lexical_ms: -1, embedding_ms: null } })),
  });
  const without = await noStages.search({ query: 'hello' });
  assert.equal('stageTimingsMs' in without.body, false);

  const samples = [];
  const handler = createKnowledgeSearchHandler(() => ({}), {
    service: { search: async () => staged },
    onResult: (sample) => samples.push(sample),
  });
  await handler({ body: { query: 'hello' } }, { status() { return this; }, json() { return this; } });
  assert.deepEqual(samples[0].stages, staged.body.stageTimingsMs);
});

test('knowledge proxy reports feature/config failures without calling upstream', async () => {
  const calls = [];
  const disabled = createKnowledgeSearchService((name) => (name === 'YAYA_KNOWLEDGE_V2_ENABLED' ? '' : env()(name)), {
    fetchImpl: makeFetch(pocPayload(), calls),
  });
  assert.equal((await disabled.search({ query: 'hello' })).body.error.code, 'knowledge_disabled');
  for (const overrides of [
    { YAYA_KNOWLEDGE_SERVICE_URL: '' },
    { YAYA_KNOWLEDGE_SERVICE_TOKEN: '' },
    { YAYA_KNOWLEDGE_SERVICE_URL: 'https://example.com' },
    { YAYA_KNOWLEDGE_SERVICE_URL: 'not-a-url' },
  ]) {
    const service = createKnowledgeSearchService(env(overrides), { fetchImpl: makeFetch(pocPayload(), calls) });
    const result = await service.search({ query: 'hello' });
    assert.equal(result.status, 503);
    assert.equal(result.body.error.code, 'knowledge_not_configured');
  }
  assert.equal(calls.length, 0);
});

test('knowledge proxy rejects invalid filters and forwards conceptIds to the local RAG service', async () => {
  const calls = [];
  const service = createKnowledgeSearchService(env(), { fetchImpl: makeFetch(pocPayload(), calls) });
  assert.equal((await service.search({ query: '' })).status, 400);
  assert.equal((await service.search({ query: 'hello', topK: 11 })).status, 400);
  assert.equal((await service.search({ query: 'hello', collectionIds: ['bad id'] })).status, 400);
  assert.equal(calls.length, 0);
  const filtered = await service.search({ query: 'hello', conceptIds: ['math.fraction.intro'] });
  assert.equal(filtered.status, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body).concept_ids, ['math.fraction.intro']);
  assert.equal('concept_ids' in JSON.parse(calls[0].init.body), true);
});

test('knowledge proxy forwards optional rerank and reports whether it was applied', async () => {
  const calls = [];
  const service = createKnowledgeSearchService(env(), {
    fetchImpl: makeFetch(pocPayload({ rerank_applied: true, results: [{ ...pocResult, rerank_score: 1.2 }] }), calls),
  });
  const result = await service.search({ query: 'hello', rerank: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.rerankApplied, true);
  assert.equal(JSON.parse(calls[0].init.body).rerank, true);

  const fallback = createKnowledgeSearchService(env(), {
    fetchImpl: makeFetch(pocPayload({ status: 'degraded', degradation_reasons: ['rerank_unavailable'], rerank_applied: false }), []),
  });
  const fallbackResult = await fallback.search({ query: 'hello', rerank: true });
  assert.equal(fallbackResult.status, 200);
  assert.equal(fallbackResult.body.fallbackMode, 'rerank_fallback');
  assert.equal(fallbackResult.body.rerankApplied, false);
});

test('knowledge proxy maps degradation/unavailable/upstream failures fail-closed', async () => {
  const degraded = createKnowledgeSearchService(env(), {
    fetchImpl: makeFetch(pocPayload({ status: 'degraded', degradation_reasons: ['vector_timeout'] }), []),
  });
  const degradedResult = await degraded.search({ query: 'hello' });
  assert.equal(degradedResult.status, 200);
  assert.equal(degradedResult.body.fallbackMode, 'fts_only');

  const noEvidence = createKnowledgeSearchService(env(), {
    fetchImpl: makeFetch(pocPayload({ status: 'no_evidence', results: [] }), []),
  });
  const noEvidenceResult = await noEvidence.search({ query: 'hello' });
  assert.equal(noEvidenceResult.status, 200);
  assert.deepEqual(noEvidenceResult.body.results, []);

  for (const payload of [
    pocPayload({ status: 'unavailable' }),
    { httpStatus: 500 },
    new Error('offline'),
    pocPayload({ results: [{ ...pocResult, citation: { ...pocResult.citation, verified: false } }] }),
    pocPayload({ results: [{ ...pocResult, source_type: 'invalid' }] }),
  ]) {
    const service = createKnowledgeSearchService(env(), { fetchImpl: makeFetch(payload, []) });
    const result = await service.search({ query: 'hello' });
    assert.ok([502, 503].includes(result.status), JSON.stringify(result));
    assert.ok(result.body.error.code);
  }
});

test('knowledge proxy propagates caller cancellation as unavailable', async () => {
  const service = createKnowledgeSearchService(env(), { fetchImpl: makeFetch({ abort: true }, []) });
  const controller = new AbortController();
  controller.abort();
  const result = await service.search({ query: 'hello' }, { signal: controller.signal });
  assert.equal(result.status, 503);
  assert.equal(result.body.error.code, 'knowledge_unavailable');
});
