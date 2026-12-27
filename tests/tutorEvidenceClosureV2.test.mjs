import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyEvidenceLedger, migrateEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import { applyTutorEvidenceProposal } from '../src/lib/tutorV2Client.ts';
import { applyTutorV2MainlineEvidence } from '../src/lib/tutorEvidenceClosure.ts';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';

const AT = '2026-12-25T02:00:00.000Z';

function proposal(overrides = {}) {
  return {
    id: 'turn-a:word:cat:attempt',
    conceptId: 'word:cat',
    kind: 'attempt',
    evidenceType: 'repeat',
    outcome: 'correct',
    countsAsCorrectEvidence: true,
    independent: true,
    supported: false,
    confidence: 0.72,
    at: AT,
    source: 'tutor_v2',
    ...overrides,
  };
}

function turnWith(evidenceProposal, overrides = {}) {
  return {
    turnId: 'turn-a',
    state: { sessionId: 'session-a', learnerId: 'local-learner' },
    evidenceProposal,
    ...overrides,
  };
}

test('rule evidence proposal application is idempotent and derives FSRS/Mastery only through the existing evidence rules', () => {
  const first = applyTutorEvidenceProposal(emptyEvidenceLedger(), proposal());
  assert.equal(first.applied, true);
  assert.match(first.event.id, /^tutor-v2-[0-9a-f]{16}$/);
  assert.equal(first.event.id.length <= 80, true);
  assert.equal(first.event.at, AT);
  assert.equal(first.event.kind, 'selection');
  assert.equal(first.event.context, 'guided_words');
  assert.equal(first.event.targetId, 'cat');
  assert.equal(first.event.outcome, 'hit');
  assert.equal(first.event.independent, true);
  assert.equal(first.event.supported, false);
  assert.equal('mastery' in first.event, false);
  assert.equal('masteryEstimate' in first.event, false);

  const fromFreshLedger = applyTutorEvidenceProposal(emptyEvidenceLedger(), proposal());
  assert.equal(fromFreshLedger.event.id, first.event.id, 'the same proposal id maps to the same evidence event id');

  const states = deriveKnowledgeStates(first.ledger);
  const state1 = states.find((state) => state.conceptId === 'word:cat');
  assert.equal(state1.comprehensionEvidenceCount, 1);
  assert.ok(state1.masteryEstimate > 0 && state1.masteryEstimate < 0.5);
  assert.notEqual(state1.status, 'likely_mastered');
  assert.equal(typeof state1.nextReviewAt, 'string');
  assert.equal(Number.isFinite(Date.parse(state1.nextReviewAt)), true);

  const reloaded = migrateEvidenceLedger(JSON.stringify(first.ledger));
  assert.equal(reloaded.events.length, 1);
  assert.equal(reloaded.events[0].id, first.event.id);

  const second = applyTutorEvidenceProposal(reloaded, proposal());
  assert.equal(second.applied, false);
  assert.equal(second.reason, 'duplicate');
  assert.equal(second.event, undefined);
  assert.equal(second.ledger.events.length, 1);
  assert.deepEqual(deriveKnowledgeStates(second.ledger), states);
  assert.equal(reloaded.events[0].id, first.event.id);
});

test('exposure-only proposals stay exposure and unsupported or malformed proposals never touch the ledger', () => {
  const exposure = applyTutorEvidenceProposal(emptyEvidenceLedger(), proposal({
    id: 'turn-b:word:cat:exposure',
    kind: 'exposure',
    evidenceType: 'explanation',
    outcome: 'exposed',
    countsAsCorrectEvidence: false,
    independent: false,
    confidence: 0.9,
  }));
  assert.equal(exposure.applied, true);
  assert.equal(exposure.event.kind, 'exposure');
  assert.equal(exposure.event.context, 'guided_words');
  assert.equal(exposure.event.targetId, 'cat');
  const state = deriveKnowledgeStates(exposure.ledger).find((item) => item.conceptId === 'word:cat');
  assert.equal(state.status, 'introduced');
  assert.equal(state.masteryEstimate, 0);
  assert.equal(state.comprehensionEvidenceCount, 0);
  assert.equal(state.nextReviewAt, null);

  const external = applyTutorEvidenceProposal(exposure.ledger, proposal({
    id: 'turn-c:knowledge:demo:attempt',
    conceptId: 'knowledge:demo',
  }));
  assert.equal(external.applied, false);
  assert.equal(external.reason, 'unsupported_concept');
  assert.equal(external.ledger.events.length, 1);
  assert.equal(external.ledger, exposure.ledger);

  const malformedId = applyTutorEvidenceProposal(exposure.ledger, { ...proposal(), id: '' });
  assert.equal(malformedId.applied, false);
  assert.equal(malformedId.reason, 'invalid_proposal');
  assert.equal(malformedId.ledger.events.length, 1);

  const malformedConcept = applyTutorEvidenceProposal(exposure.ledger, { ...proposal(), id: 'turn-d', conceptId: 42 });
  assert.equal(malformedConcept.applied, false);
  assert.equal(malformedConcept.reason, 'invalid_proposal');
  assert.equal(malformedConcept.ledger.events.length, 1);

  const unknownOutcome = applyTutorEvidenceProposal(exposure.ledger, { ...proposal(), id: 'turn-e', outcome: 'mastered' });
  assert.equal(unknownOutcome.applied, false);
  assert.equal(unknownOutcome.reason, 'invalid_proposal');
  assert.equal(unknownOutcome.ledger.events.length, 1);
});

test('a real rule-first teach/wrong/retry loop becomes exposure and attempt evidence without inflating mastery', async () => {
  const concepts = [{
    conceptId: 'word:apple',
    title: 'Apple',
    kind: 'word',
    labels: { en: 'apple', zh: '苹果' },
  }];
  const run = async (text, previous, turnId) => {
    const checked = validateTutorV2Request({
      learnerId: 'local-learner',
      sessionId: 'closure-session',
      input: { type: 'text', text },
      mode: 'interactive',
      context: { courseId: 'demo-course', concepts },
    });
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    return runTutorV2Turn({
      request: checked.value,
      previous,
      knowledgeEnabled: false,
      retrieve: async () => ({ status: 503, body: {} }),
      now: new Date(Date.UTC(2026, 11, 25, 2, 0, Number(turnId.slice(-1)))),
      turnId,
    });
  };
  const apply = (ledger, turn) => applyTutorV2MainlineEvidence({
    enabled: true,
    ledger,
    turn: turn.response,
    sessionId: 'closure-session',
    learnerId: 'local-learner',
  });

  const taught = await run('教我 apple', null, 'closure-turn-1');
  assert.equal(taught.response.evidenceProposal.kind, 'exposure');
  const applied1 = apply(emptyEvidenceLedger(), taught);
  assert.equal(applied1.applied, true);
  assert.equal(applied1.ledger.events.length, 1);
  assert.equal(applied1.ledger.events[0].kind, 'exposure');
  assert.equal(applied1.ledger.events[0].at, '2026-12-25T02:00:01.000Z');

  const wrong = await run('banana', taught.state, 'closure-turn-2');
  assert.equal(wrong.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(wrong.response.evidenceProposal.countsAsCorrectEvidence, false);
  const applied2 = apply(applied1.ledger, wrong);
  assert.equal(applied2.applied, true);
  assert.equal(applied2.ledger.events.length, 2);
  assert.equal(applied2.ledger.events[1].kind, 'selection');
  assert.equal(applied2.ledger.events[1].outcome, 'miss');

  const retried = await run('apple', wrong.state, 'closure-turn-3');
  assert.equal(retried.response.evidenceProposal.outcome, 'correct');
  assert.equal(retried.response.evidenceProposal.supported, true);
  assert.equal(retried.response.evidenceProposal.independent, false);
  const applied3 = apply(applied2.ledger, retried);
  assert.equal(applied3.applied, true);
  assert.equal(applied3.ledger.events.length, 3);
  assert.equal(applied3.ledger.events[2].kind, 'selection');
  assert.equal(applied3.ledger.events[2].outcome, 'hit');
  assert.equal(applied3.ledger.events[2].independent, false);
  assert.equal(applied3.ledger.events[2].supported, true);

  const states = deriveKnowledgeStates(applied3.ledger);
  const state = states.find((item) => item.conceptId === 'word:apple');
  assert.equal(applied3.ledger.events.some((event) => event.kind === 'selection' && event.independent), false);
  assert.equal(state.comprehensionEvidenceCount, 0);
  assert.equal(state.masteryEstimate, 0);
  assert.equal(state.status, 'developing');
  assert.equal(typeof state.nextReviewAt, 'string');
  assert.equal(Number.isFinite(Date.parse(state.nextReviewAt)), true);

  const replay = apply(applied3.ledger, retried);
  assert.equal(replay.applied, false);
  assert.equal(replay.reason, 'duplicate');
  assert.equal(replay.ledger.events.length, 3);
  assert.deepEqual(deriveKnowledgeStates(replay.ledger), states);
});

test('mainline evidence closure requires the explicit flag plus matching learner/session and never throws on malformed turns', () => {
  const ledger = emptyEvidenceLedger();
  const turn = turnWith(proposal());
  const base = { enabled: true, ledger, turn, sessionId: 'session-a', learnerId: 'local-learner' };

  const disabled = applyTutorV2MainlineEvidence({ ...base, enabled: false });
  assert.equal(disabled.applied, false);
  assert.equal(disabled.reason, 'disabled');
  assert.equal(disabled.ledger.events.length, 0);
  assert.equal(disabled.ledger, ledger);

  assert.equal(applyTutorV2MainlineEvidence({ ...base, turn: null }).reason, 'no_proposal');
  assert.equal(applyTutorV2MainlineEvidence({ ...base, turn: turnWith(undefined) }).reason, 'no_proposal');
  assert.equal(applyTutorV2MainlineEvidence({ ...base, sessionId: 'other-session' }).reason, 'session_mismatch');
  assert.equal(applyTutorV2MainlineEvidence({ ...base, learnerId: 'other-learner' }).reason, 'session_mismatch');
  assert.equal(applyTutorV2MainlineEvidence({ ...base, turn: { ...turn, state: null } }).reason, 'session_mismatch');

  const malformed = applyTutorV2MainlineEvidence({ ...base, turn: turnWith({ nonsense: true }) });
  assert.equal(malformed.applied, false);
  assert.equal(malformed.reason, 'invalid_proposal');
  assert.equal(malformed.ledger.events.length, 0);

  const applied = applyTutorV2MainlineEvidence(base);
  assert.equal(applied.applied, true);
  assert.equal(applied.reason, 'applied');
  assert.equal(applied.ledger.events.length, 1);

  const duplicate = applyTutorV2MainlineEvidence({ ...base, ledger: applied.ledger });
  assert.equal(duplicate.applied, false);
  assert.equal(duplicate.reason, 'duplicate');
  assert.equal(duplicate.ledger.events.length, 1);
});
