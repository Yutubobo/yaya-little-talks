import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import {
  applyTutorEvidenceProposal,
  buildTutorV2Context,
} from '../src/lib/tutorV2Client.ts';

function proposal(overrides = {}) {
  return {
    id: 'turn:word:apple:attempt',
    conceptId: 'word:apple',
    kind: 'attempt',
    evidenceType: 'choice',
    outcome: 'correct',
    countsAsCorrectEvidence: true,
    independent: true,
    supported: false,
    confidence: 0.72,
    at: '2026-12-25T02:00:00.000Z',
    source: 'tutor_v2',
    ...overrides,
  };
}

test('V2 evidence adapter keeps exposure separate from correct evidence and mastery', () => {
  const exposure = applyTutorEvidenceProposal(emptyEvidenceLedger(), proposal({
    id: 'turn:word:apple:exposure',
    kind: 'exposure', evidenceType: 'explanation', outcome: 'exposed', countsAsCorrectEvidence: false,
    independent: false, confidence: 0.9,
  }));
  assert.equal(exposure.applied, true);
  assert.equal(exposure.event.kind, 'exposure');
  assert.equal(exposure.event.context, 'guided_words');
  assert.equal(exposure.event.targetId, 'apple');
  const afterExposure = deriveKnowledgeStates(exposure.ledger);
  const state1 = afterExposure.find((state) => state.conceptId === 'word:apple');
  assert.equal(state1.status, 'introduced');
  assert.equal(state1.masteryEstimate, 0);
  assert.equal(state1.comprehensionEvidenceCount, 0);

  const correct = applyTutorEvidenceProposal(exposure.ledger, proposal());
  assert.equal(correct.applied, true);
  assert.equal(correct.event.kind, 'selection');
  assert.equal(correct.event.outcome, 'hit');
  assert.equal(correct.event.independent, true);
  const afterCorrect = deriveKnowledgeStates(correct.ledger).find((state) => state.conceptId === 'word:apple');
  assert.equal(afterCorrect.comprehensionEvidenceCount, 1);
  assert.ok(afterCorrect.masteryEstimate > 0 && afterCorrect.masteryEstimate < 0.5);
  assert.notEqual(afterCorrect.status, 'likely_mastered');
});

test('a supported retry is recorded as a selection hit but does not become strong independent comprehension', () => {
  const first = applyTutorEvidenceProposal(emptyEvidenceLedger(), proposal());
  const supported = applyTutorEvidenceProposal(first.ledger, proposal({
    id: 'turn:word:apple:attempt-supported',
    independent: false, supported: true, confidence: 0.5,
  }));
  assert.equal(supported.applied, true);
  assert.equal(supported.event.independent, false);
  assert.equal(supported.event.supported, true);
  const state = deriveKnowledgeStates(supported.ledger).find((item) => item.conceptId === 'word:apple');
  assert.equal(state.comprehensionEvidenceCount, 1);
  // evidenceCount counts derived learning events (participation + comprehension per selection), not raw attempts.
  assert.equal(state.evidenceCount, 4);
});

test('attempts and sentence/reading exposures map into the existing LearningEvidence kinds', () => {
  const attempt = applyTutorEvidenceProposal(emptyEvidenceLedger(), proposal({
    conceptId: 'sentence:hello-yaya', evidenceType: 'repeat', outcome: 'partial', countsAsCorrectEvidence: false,
    independent: false, supported: false, confidence: 0.3,
  }));
  assert.equal(attempt.applied, true);
  assert.equal(attempt.event.kind, 'speech_target');
  assert.equal(attempt.event.context, 'live');
  assert.equal(attempt.event.targetId, 'hello-yaya');
  assert.equal(attempt.event.match, 'partial_target');

  const reading = applyTutorEvidenceProposal(emptyEvidenceLedger(), proposal({
    conceptId: 'reading:cat:1', kind: 'exposure', evidenceType: 'explanation', outcome: 'exposed',
    countsAsCorrectEvidence: false, independent: false, confidence: 0.9,
  }));
  assert.equal(reading.applied, true);
  assert.equal(reading.event.kind, 'exposure');
  assert.equal(reading.event.context, 'guided_reading');
  assert.equal(reading.event.targetId, 'cat:1');

  const external = applyTutorEvidenceProposal(emptyEvidenceLedger(), proposal({ conceptId: 'knowledge:abc123' }));
  assert.equal(external.applied, false);
  assert.equal(external.reason, 'unsupported_concept');
  assert.equal(external.ledger.events.length, 0);
});

test('buildTutorV2Context sends a bounded ConceptGraph/knowledge-state snapshot and prioritizes active concepts', () => {
  const conceptGraph = {
    version: 'yaya-concept-graph-v1',
    courseId: 'demo-course',
    courseRevision: 1,
    concepts: [
      { conceptId: 'word:apple', kind: 'word', title: 'Apple', labels: { en: 'apple', zh: '苹果' }, legacyIds: [], sourceRefs: [], version: 1 },
      { conceptId: 'word:banana', kind: 'word', title: 'Banana', labels: { en: 'banana' }, legacyIds: [], sourceRefs: [], version: 1 },
      { conceptId: 'sentence:hello', kind: 'sentence', title: 'Hello!', labels: {}, legacyIds: [], sourceRefs: [], version: 1 },
    ],
    relations: [],
    goals: [],
  };
  const knowledgeStates = [{
    conceptId: 'word:banana', masteryEstimate: 0.3, confidence: 0.4, evidenceCount: 2,
    comprehensionEvidenceCount: 1, productionEvidenceCount: 0, transferEvidenceCount: 0,
    evidenceIds: ['e1'], lastEvidenceAt: null, nextReviewAt: '2026-12-30T00:00:00.000Z', status: 'developing',
    version: 1, updatedAt: '2026-12-24T00:00:00.000Z', policyVersion: 'v1',
  }];
  const context = buildTutorV2Context({ conceptGraph, knowledgeStates, ageMonths: 36.4, activeConceptId: 'word:apple', limit: 2 });
  assert.equal(context.courseId, 'demo-course');
  assert.equal(context.conceptId, 'word:apple');
  assert.equal(context.ageMonths, 36);
  assert.equal(context.concepts.length, 2);
  assert.deepEqual(context.concepts.map((concept) => concept.conceptId), ['word:apple', 'word:banana']);
  assert.deepEqual(context.concepts[0].labels, { en: 'apple', zh: '苹果' });
  assert.equal(context.knowledgeStates.length, 1);
  assert.equal(context.knowledgeStates[0].status, 'developing');
  assert.equal(context.knowledgeStates[0].nextReviewAt, '2026-12-30T00:00:00.000Z');
  assert.equal('evidenceIds' in context.knowledgeStates[0], false);
});
