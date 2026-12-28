import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUTOR_V2_MAX_CONCEPT_PREREQUISITES,
  TUTOR_V2_MASTERY_ADVANCE_MIN,
  runTutorV2Turn,
  validateTutorV2Request,
} from '../shared/tutorV2.ts';
import { buildTutorV2Context } from '../src/lib/tutorV2Client.ts';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { buildConceptGraph, directPrerequisiteIds } from '../src/lib/conceptGraph.ts';

const NOW = new Date('2026-12-28T00:30:00.000Z');
const FUTURE = '2026-12-30T00:00:00.000Z';
const PAST = '2026-12-27T00:00:00.000Z';

const APPLE = { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } };
const BANANA = { conceptId: 'word:banana', title: 'Banana', kind: 'word', prerequisiteIds: ['word:pear'] };
const ORANGE = { conceptId: 'word:orange', title: 'Orange', kind: 'word', prerequisiteIds: ['word:apple'] };
const GRAPE = { conceptId: 'word:grape', title: 'Grape', kind: 'word' };
const PEAR = { conceptId: 'word:pear', title: 'Pear', kind: 'word' };

function makeRequest(text, concepts, knowledgeStates, turnId) {
  return {
    learnerId: 'prerequisite-learner',
    sessionId: 'prerequisite-session',
    turnId,
    input: { type: 'text', text },
    mode: 'interactive',
    context: { concepts, knowledgeStates, ageMonths: 36 },
  };
}

function state(conceptId, status, masteryEstimate, evidenceCount, nextReviewAt = FUTURE) {
  return { conceptId, status, masteryEstimate, evidenceCount, nextReviewAt };
}

async function run(text, concepts, knowledgeStates, turnId) {
  const checked = validateTutorV2Request(makeRequest(text, concepts, knowledgeStates, turnId));
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  return runTutorV2Turn({
    request: checked.value,
    previous: null,
    retrieve: async () => ({ status: 200, body: { results: [] } }),
    knowledgeEnabled: false,
    now: NOW,
  });
}

test('concept prerequisiteIds are optional additive metadata with strict bounded validation', () => {
  assert.equal(TUTOR_V2_MAX_CONCEPT_PREREQUISITES, 8);
  const valid = validateTutorV2Request({
    learnerId: 'learner', sessionId: 'session', input: { type: 'text', text: '教我 apple' },
    context: { concepts: [{ ...APPLE, prerequisiteIds: ['word:pear', 'word:pear'] }] },
  });
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  assert.deepEqual(valid.value.context.concepts[0].prerequisiteIds, ['word:pear']);
  assert.equal('prerequisiteIds' in valid.value.context.concepts[0], true);

  const omitted = validateTutorV2Request({
    learnerId: 'learner', sessionId: 'session', input: { type: 'text', text: '教我 apple' },
    context: { concepts: [APPLE] },
  });
  assert.equal(omitted.ok, true);
  assert.equal('prerequisiteIds' in omitted.value.context.concepts[0], false, 'old clients remain compatible');

  const invalidValues = [
    null, 'word:pear', [7], [''], ['x'.repeat(161)], ['word\u0000pear'], ['word:apple'],
    Array.from({ length: TUTOR_V2_MAX_CONCEPT_PREREQUISITES + 1 }, (_, index) => `word:dep-${index}`),
  ];
  for (const prerequisiteIds of invalidValues) {
    const invalid = validateTutorV2Request({
      learnerId: 'learner', sessionId: 'session', input: { type: 'text', text: '教我 apple' },
      context: { concepts: [{ ...APPLE, prerequisiteIds }] },
    });
    assert.equal(invalid.ok, false, JSON.stringify(prerequisiteIds));
    assert.ok(invalid.errors.includes('context.concepts[0].prerequisiteIds_invalid'), JSON.stringify(invalid.errors));
  }
});

test('buildTutorV2Context forwards bounded direct ConceptGraph prerequisites and the request remains valid', () => {
  const graph = buildConceptGraph(createBuiltinCoursePackage());
  const context = buildTutorV2Context({ conceptGraph: graph, knowledgeStates: [], ageMonths: 36, limit: 60 });
  const withPrerequisites = context.concepts.filter((concept) => directPrerequisiteIds(graph, concept.conceptId).length > 0);
  assert.ok(withPrerequisites.length > 0, 'the built-in graph has forwardable prerequisite edges');
  for (const concept of context.concepts) {
    const expected = directPrerequisiteIds(graph, concept.conceptId)
      .filter((prerequisiteId) => prerequisiteId !== concept.conceptId)
      .slice(0, TUTOR_V2_MAX_CONCEPT_PREREQUISITES);
    if (expected.length) assert.deepEqual(concept.prerequisiteIds, expected, concept.conceptId);
    else assert.equal('prerequisiteIds' in concept, false, concept.conceptId);
  }
  const request = {
    learnerId: 'context-learner', sessionId: 'context-session', input: { type: 'text', text: '教我 apple' }, context,
  };
  const checked = validateTutorV2Request(request);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  assert.ok(JSON.stringify(request).length < 64 * 1024, 'built-in expanded context stays below the request body limit');
});

test('mastery progression prefers a satisfied successor, skips blocked concepts, and falls back to clarifying', async () => {
  assert.equal(TUTOR_V2_MASTERY_ADVANCE_MIN, 0.85);
  const masteredApple = state('word:apple', 'likely_mastered', 0.9, 10);

  const preferred = await run('教我 apple', [APPLE, BANANA, ORANGE, GRAPE], [masteredApple], 'prereq-1');
  assert.equal(preferred.response.decision.strategyId, 'teach-mastered-advance');
  assert.deepEqual(preferred.response.targetConceptIds, ['word:orange'], 'direct satisfied successor wins first');
  assert.equal(preferred.response.action, 'ask');
  assert.equal(preferred.response.difficulty, 'challenge');
  assert.equal(preferred.state.pending.conceptId, 'word:orange');
  assert.equal(preferred.response.evidenceProposal.kind, 'exposure');
  assert.equal(preferred.response.evidenceProposal.outcome, 'exposed');

  const skipBlocked = await run('教我 apple', [APPLE, BANANA, GRAPE], [masteredApple], 'prereq-2');
  assert.equal(skipBlocked.response.decision.strategyId, 'teach-mastered-advance');
  assert.deepEqual(skipBlocked.response.targetConceptIds, ['word:grape'], 'banana is skipped because pear is not mastered');
  assert.equal(skipBlocked.state.pending.conceptId, 'word:grape');

  const none = await run('教我 apple', [APPLE, BANANA], [masteredApple], 'prereq-3');
  assert.equal(none.response.action, 'clarify');
  assert.equal(none.response.decision.strategyId, 'teach-mastered-no-next');
  assert.deepEqual(none.response.targetConceptIds, []);
  assert.equal(none.state.pending, null);
  assert.equal('evidenceProposal' in none.response, false);
  assert.match(none.response.responseText, /what would you like to learn next/i);

  const unmetChosen = await run(
    '教我 apple',
    [APPLE, BANANA, PEAR],
    [masteredApple, state('word:pear', 'developing', 0.5, 2)],
    'prereq-4',
  );
  assert.deepEqual(unmetChosen.response.targetConceptIds, ['word:pear'], 'an unmet prerequisite can be the next target');
  assert.equal(unmetChosen.state.pending.conceptId, 'word:pear');
  assert.equal(unmetChosen.response.decision.strategyId, 'teach-mastered-advance');

  const lowMasteryPrerequisite = await run(
    '教我 apple',
    [APPLE, BANANA, PEAR],
    [masteredApple, state('word:pear', 'likely_mastered', 0.84, 8)],
    'prereq-5',
  );
  assert.equal(lowMasteryPrerequisite.response.decision.strategyId, 'teach-mastered-no-next');
  assert.equal(lowMasteryPrerequisite.state.pending, null);

  const duePrerequisite = await run(
    '教我 apple',
    [APPLE, BANANA, PEAR],
    [masteredApple, state('word:pear', 'likely_mastered', 0.9, 10, PAST)],
    'prereq-6',
  );
  assert.deepEqual(duePrerequisite.response.targetConceptIds, ['word:pear'], 'a due prerequisite is not silently treated as satisfied');
  assert.equal(duePrerequisite.state.pending.conceptId, 'word:pear');
});
