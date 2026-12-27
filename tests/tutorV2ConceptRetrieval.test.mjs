import test from 'node:test';
import assert from 'node:assert/strict';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';
import { buildTutorV2Context } from '../src/lib/tutorV2Client.ts';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const APPLE = { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } };

function request(text, context = {}) {
  return {
    learnerId: 'concept-filter-learner',
    sessionId: 'concept-filter-session',
    turnId: 'concept-filter-turn',
    input: { type: 'text', text },
    mode: 'interactive',
    context: { concepts: [APPLE], ageMonths: 36, ...context },
  };
}

function citation() {
  return {
    sourceId: 'obsidian:vault-demo:photosynthesis',
    sourceTitle: 'Approved Photosynthesis Note',
    sourceType: 'obsidian',
    headingPath: ['Energy'],
    chunkId: 'chunk-photosynthesis',
    charStart: 0,
    charEnd: 34,
    excerpt: 'Plants use sunlight to make food.',
  };
}

function responseWithCitation() {
  return {
    status: 200,
    body: {
      results: [{
        chunkId: 'chunk-photosynthesis',
        score: 0.7,
        text: citation().excerpt,
        matchedBy: ['fts'],
        conceptIds: ['science.photosynthesis'],
        citation: citation(),
      }],
      generationId: 'gen-concept-filter',
      latencyMs: 1,
    },
  };
}

test('Tutor V2 validates and normalizes optional context.conceptIds', () => {
  const valid = validateTutorV2Request(request('What is photosynthesis?', {
    conceptIds: [' science.photosynthesis ', 'science.photosynthesis', 'science.plants'],
  }));
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  assert.deepEqual(valid.value.context.conceptIds, ['science.photosynthesis', 'science.plants']);
  const noFilter = validateTutorV2Request(request('What is photosynthesis?'));
  assert.equal(noFilter.ok, true);
  assert.equal('conceptIds' in noFilter.value.context, false);

  for (const conceptIds of [
    'science.photosynthesis',
    [1],
    [''],
    ['   '],
    ['a'.repeat(121)],
    ['bad\u0000id'],
    Array.from({ length: 21 }, (_, index) => `concept.${index}`),
  ]) {
    const invalid = validateTutorV2Request(request('What is photosynthesis?', { conceptIds }));
    assert.equal(invalid.ok, false, JSON.stringify(conceptIds));
    assert.ok(invalid.errors.includes('context.conceptIds.invalid') || invalid.errors.includes('context.conceptIds_invalid'));
  }
});

test('Tutor V2 retrieval forwards the normalized conceptIds filter and still requires verified citations', async () => {
  const calls = [];
  const retrieve = async (input) => {
    calls.push(input);
    return responseWithCitation();
  };
  const checked = validateTutorV2Request(request('What is photosynthesis?', {
    conceptIds: [' science.photosynthesis ', 'science.photosynthesis', 'science.plants'],
  }));
  assert.equal(checked.ok, true);
  const result = await runTutorV2Turn({
    request: checked.value,
    retrieve,
    knowledgeEnabled: true,
    now: NOW,
    turnId: 'concept-filter-hit',
  });
  assert.equal(result.response.intent, 'teach');
  assert.equal(result.response.action, 'explain');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].conceptIds, ['science.photosynthesis', 'science.plants']);
  assert.equal(result.response.decision.retrieval.used, true);
  assert.equal(result.response.decision.retrieval.resultCount, 1);
  assert.equal(result.response.sourceRefs.length, 1);
  assert.equal(result.response.sourceRefs[0].sourceTitle, 'Approved Photosynthesis Note');
  assert.equal(result.response.responseText.includes('Plants use sunlight to make food.'), true);

  const unfilteredCalls = [];
  await runTutorV2Turn({
    request: validateTutorV2Request(request('What is photosynthesis?')).value,
    retrieve: async (input) => { unfilteredCalls.push(input); return responseWithCitation(); },
    knowledgeEnabled: true,
    now: NOW,
    turnId: 'concept-filter-absent',
  });
  assert.equal('conceptIds' in unfilteredCalls[0], false);

  const negative = await runTutorV2Turn({
    request: checked.value,
    retrieve: async () => ({
      status: 200,
      body: { results: [], generationId: 'gen-negative', latencyMs: 1 },
    }),
    knowledgeEnabled: true,
    now: NOW,
    turnId: 'concept-filter-negative',
  });
  assert.equal(negative.response.action, 'clarify');
  assert.equal(negative.response.decision.retrieval.reason, 'no_evidence');
  assert.equal(negative.response.sourceRefs.length, 0);
  assert.equal(negative.response.responseText.includes('approved notes'), true);
});

test('client context builder passes only bounded valid conceptIds', () => {
  const conceptGraph = {
    courseId: 'demo-course',
    concepts: [
      { conceptId: 'word:apple', kind: 'word', title: 'Apple', labels: { en: 'apple', zh: '苹果' }, legacyIds: [], sourceRefs: [], version: 1 },
    ],
    relations: [],
    goals: [],
  };
  const built = buildTutorV2Context({
    conceptGraph,
    knowledgeStates: [],
    ageMonths: 36,
    conceptIds: [' science.photosynthesis ', 'science.photosynthesis', '', '   ', 'a'.repeat(121), 'science.plants'],
  });
  assert.deepEqual(built.conceptIds, ['science.photosynthesis', 'science.plants']);
  assert.equal('conceptIds' in buildTutorV2Context({ conceptGraph, knowledgeStates: [], ageMonths: 36 }), false);
});
