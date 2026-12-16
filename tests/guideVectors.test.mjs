import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { GUIDE_LIBRARY } from '../shared/guideLibrary.mjs';
import {
  cosineSimilarity,
  createVectorGuideSearch,
  normalizeVectorTable,
  rankVectorCandidates,
  VECTOR_SCORE_THRESHOLD,
  VECTOR_TIMEOUT_MS,
  VECTOR_TOP_K,
} from '../shared/guideSearch.mjs';

const ALL_QUESTION_TYPES = ['naming', 'comparing', 'action', 'imagination', 'feeling'];
const DOG_VECTOR = [1, 0, 0];
const FAR_VECTOR = [0, 0, 1];

function tableWith(overrides = {}) {
  return normalizeVectorTable(GUIDE_LIBRARY.map((entry) => ({
    id: entry.id,
    vector: overrides[entry.id] ?? FAR_VECTOR,
  })));
}

function dogOnlyRows() {
  return GUIDE_LIBRARY.map((entry) => ({
    id: entry.id,
    vector: entry.object === 'dog' ? DOG_VECTOR : FAR_VECTOR,
  }));
}

function dogOnlyTable() {
  return normalizeVectorTable(dogOnlyRows());
}

function getEnv(name) {
  return { DASHSCOPE_API_KEY: 'sk-test-only', DASHSCOPE_WORKSPACE_ID: 'llm-test' }[name];
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function visionResponse(english) {
  return jsonResponse({
    choices: [{
      message: {
        content: JSON.stringify({
          status: 'ok',
          english,
          chinese: '小狗',
          example: 'A big dog.',
          exampleChinese: '一只大狗。',
        }),
      },
    }],
  });
}

function embeddingResponse(vector) {
  return jsonResponse({ output: { embeddings: [{ embedding: vector }] } });
}

test('cosine similarity returns the expected value and rejects degenerate input', () => {
  assert.equal(cosineSimilarity([1, 0, 0], [1, 0, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
  const expected = (1 * 4 + 2 * 5 + 3 * 6) / (Math.sqrt(14) * Math.sqrt(77));
  assert.ok(Math.abs(cosineSimilarity([1, 2, 3], [4, 5, 6]) - expected) < 1e-12);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
  assert.equal(cosineSimilarity([1, Number.NaN], [1, 1]), 0);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity(null, [1]), 0);
});

test('vector table normalization rejects missing, malformed, and mismatched rows', () => {
  assert.equal(normalizeVectorTable(null), null);
  assert.equal(normalizeVectorTable([]), null);
  assert.equal(normalizeVectorTable([{ id: 'dog-1-naming-1' }]), null);
  assert.equal(normalizeVectorTable([{ id: 'dog-1-naming-1', vector: [] }]), null);
  assert.equal(normalizeVectorTable([{ id: 'dog-1-naming-1', vector: [1, Number.NaN] }]), null);
  assert.equal(normalizeVectorTable([{ id: '  ', vector: [1, 0] }]), null);
  assert.equal(normalizeVectorTable([
    { id: 'dog-1-naming-1', vector: [1, 0] },
    { id: 'cat-1-naming-1', vector: [1, 0, 0] },
  ]), null);
  const table = normalizeVectorTable([{ id: 'dog-1-naming-1', vector: [1, 0] }]);
  assert.equal(table.dimension, 2);
  assert.deepEqual(table.vectors.get('dog-1-naming-1'), [1, 0]);
});

test('vector ranking keeps only candidates at or above the 0.45 threshold and caps at three', () => {
  assert.equal(VECTOR_SCORE_THRESHOLD, 0.45);
  assert.equal(VECTOR_TOP_K, 3);
  const table = tableWith({
    'dog-1-naming-1': DOG_VECTOR,
    'dog-1-action-1': [0.6, 1, 0],
    'dog-2-naming-1': [0.4, 1, 0],
    'dog-3-comparing-1': DOG_VECTOR,
    'cat-1-naming-1': DOG_VECTOR,
  });
  const ranked = rankVectorCandidates({
    queryVector: DOG_VECTOR,
    table,
    level: 3,
    allowedQuestionTypes: ALL_QUESTION_TYPES,
    topK: 5,
  });
  assert.equal(ranked.length, VECTOR_TOP_K);
  assert.deepEqual(ranked.map((candidate) => candidate.id), ['dog-1-naming-1', 'dog-3-comparing-1', 'cat-1-naming-1']);
  assert.ok(ranked.every((candidate) => candidate.score >= VECTOR_SCORE_THRESHOLD));

  const thresholded = rankVectorCandidates({
    queryVector: DOG_VECTOR,
    table: tableWith({ 'dog-1-action-1': [0.6, 1, 0], 'dog-2-naming-1': [0.4, 1, 0] }),
    level: 3,
    allowedQuestionTypes: ALL_QUESTION_TYPES,
    topK: 5,
  });
  assert.deepEqual(thresholded.map((candidate) => candidate.id), ['dog-1-action-1']);
  assert.ok(Math.abs(thresholded[0].score - 0.6 / Math.sqrt(1.36)) < 1e-12);

  const early = rankVectorCandidates({
    queryVector: DOG_VECTOR,
    table,
    level: 1,
    allowedQuestionTypes: ['naming'],
    topK: 5,
  });
  assert.deepEqual(early.map((candidate) => candidate.id), ['dog-1-naming-1', 'cat-1-naming-1']);
  assert.deepEqual(rankVectorCandidates({
    queryVector: DOG_VECTOR,
    table,
    level: 3,
    allowedQuestionTypes: [],
    topK: 5,
  }), []);
  assert.deepEqual(rankVectorCandidates({
    queryVector: [1, 0],
    table,
    level: 3,
    allowedQuestionTypes: ALL_QUESTION_TYPES,
    topK: 5,
  }), []);
});

test('vector search degrades to keyword results when the embedding call times out or fails', async () => {
  assert.equal(VECTOR_TIMEOUT_MS, 800);
  let timeoutCalls = 0;
  const slow = createVectorGuideSearch({
    table: dogOnlyTable(),
    embed: () => {
      timeoutCalls += 1;
      return new Promise(() => {});
    },
    timeoutMs: 20,
  });
  const startedAt = Date.now();
  const timedOut = await slow({ objectLabel: 'golden retriever', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 3 });
  assert.equal(timeoutCalls, 1);
  assert.deepEqual(timedOut, []);
  assert.ok(Date.now() - startedAt < 2000);

  let failureCalls = 0;
  const failing = createVectorGuideSearch({
    table: dogOnlyTable(),
    embed: async () => {
      failureCalls += 1;
      throw new Error('embedding unavailable');
    },
  });
  assert.deepEqual(await failing({ objectLabel: 'golden retriever', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 3 }), []);
  assert.equal(failureCalls, 1);
});

test('vector search falls back to keyword matching when no vector file is present', async () => {
  let calls = 0;
  const embed = async () => {
    calls += 1;
    return DOG_VECTOR;
  };
  const search = createVectorGuideSearch({ table: null, embed });
  const keywordHits = await search({ objectLabel: 'dog', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 3 });
  assert.ok(keywordHits.length > 0);
  assert.ok(keywordHits.every((candidate) => candidate.id.startsWith('dog-') && candidate.score === 1));
  assert.deepEqual(await search({ objectLabel: 'golden retriever', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 3 }), []);
  assert.equal(calls, 0);
});

test('keyword hits never spend an embedding call', async () => {
  let calls = 0;
  const search = createVectorGuideSearch({
    table: dogOnlyTable(),
    embed: async () => {
      calls += 1;
      return DOG_VECTOR;
    },
  });
  const candidates = await search({ objectLabel: 'dog', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 3 });
  assert.ok(candidates.every((candidate) => candidate.score === 1));
  assert.equal(calls, 0);
});

test('identify resolves a free-form label through vector search and keeps the age gate', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return String(url).includes('text-embedding') ? embeddingResponse(DOG_VECTOR) : visionResponse('golden retriever');
  };
  const handler = createHandler(getEnv, fetchImpl, { guideVectors: dogOnlyRows() });
  const response = await handler(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: 'data:image/jpeg;base64,AAAA', point: null, ageMonths: 23 }),
  }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.english, 'golden retriever');
  assert.equal(data.guide.id, 'dog-1-naming-1');
  assert.equal(data.guide.level, 1);
  assert.equal(data.guide.text, 'Look! A dog.');
  assert.equal(urls.filter((url) => url.includes('text-embedding')).length, 1);
});

test('identify keeps keyword matching when no vector file exists', async () => {
  const fetchImpl = async (url) => {
    assert.equal(String(url).includes('text-embedding'), false);
    return visionResponse('dog');
  };
  const handler = createHandler(getEnv, fetchImpl);
  const response = await handler(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: 'data:image/jpeg;base64,AAAA', point: null, ageMonths: 23 }),
  }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.guide.id, 'dog-1-naming-1');
});

test('talk sends vector-matched candidates to the talker prompt', async () => {
  let talkRequest = null;
  const fetchImpl = async (url, init) => {
    if (String(url).includes('text-embedding')) return embeddingResponse(DOG_VECTOR);
    talkRequest = JSON.parse(init.body);
    return jsonResponse({
      choices: [{ message: { content: JSON.stringify({ en: 'Touch the dog.', zh: '摸摸小狗。', state: 'model' }) } }],
    });
  };
  const handler = createHandler(getEnv, fetchImpl, { guideVectors: dogOnlyRows() });
  const response = await handler(new Request('https://example.com/functions/v1/app/talk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      plan: { scenario: '公园', sentences: [{ en: 'Touch the dog.', zh: '摸摸小狗。', isNew: true }], coreWords: [] },
      history: [],
      childUtterance: '',
      state: 'model',
      objectLabel: 'golden retriever',
      ageMonths: 23,
      scaffold: { level: 2, consecutive_no_response: 0, consecutive_english_responses: 0 },
    }),
  }));
  assert.equal(response.status, 200);
  const system = talkRequest.messages[0].content;
  assert.match(system, /1\. Look! A dog\.（level 1，naming）/);
  assert.match(system, /当前可用难度：level 1/);
});
