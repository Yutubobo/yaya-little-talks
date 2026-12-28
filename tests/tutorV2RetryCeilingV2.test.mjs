import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUTOR_V2_MAX_UNSUCCESSFUL_ATTEMPTS,
  runTutorV2Turn,
  validateTutorV2Request,
} from '../shared/tutorV2.ts';
import { applyTutorEvidenceProposal } from '../src/lib/tutorV2Client.ts';
import { emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';

const NOW = new Date('2026-12-28T00:00:00.000Z');
const CONCEPTS = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
  { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
  { conceptId: 'word:orange', title: 'Orange', kind: 'word', labels: { en: 'orange', zh: '橙子' } },
];

function request(text, turnId, options = {}) {
  return {
    learnerId: 'retry-ceiling-learner',
    sessionId: options.sessionId ?? 'retry-ceiling-session',
    turnId,
    input: { type: 'text', text },
    mode: 'interactive',
    context: { concepts: options.concepts ?? CONCEPTS, ageMonths: 36 },
  };
}

async function run(text, turnId, previous = null) {
  const checked = validateTutorV2Request(request(text, turnId));
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  return runTutorV2Turn({
    request: checked.value,
    previous,
    retrieve: async () => ({ status: 200, body: { results: [] } }),
    knowledgeEnabled: false,
    now: NOW,
  });
}

test('the default rule path pauses gently after the bounded retry ceiling and keeps only real attempt evidence', async () => {
  assert.equal(TUTOR_V2_MAX_UNSUCCESSFUL_ATTEMPTS, 3);
  const taught = await run('教我 apple', 'ceiling-1');
  const firstWrong = await run('banana', 'ceiling-2', taught.state);
  const secondWrong = await run('orange', 'ceiling-3', firstWrong.state);
  assert.equal(firstWrong.response.decision.strategyId, 'answer-incorrect-hint');
  assert.equal(secondWrong.response.decision.strategyId, 'answer-scaffold-after-retries');
  assert.equal(secondWrong.state.pending.attempts, 2);
  assert.equal(secondWrong.state.pending.acceptedTerms.includes('ap'), true);

  const thirdWrong = await run('banana', 'ceiling-4', secondWrong.state);
  assert.equal(thirdWrong.response.intent, 'answer');
  assert.equal(thirdWrong.response.action, 'encourage');
  assert.equal(thirdWrong.response.decision.strategyId, 'answer-gentle-pause-after-retries');
  assert.equal(thirdWrong.response.difficulty, 'easy');
  assert.equal(thirdWrong.response.nextStep, 'review');
  assert.match(thirdWrong.response.responseText, /Let's pause "Apple" for now/i);
  assert.match(thirdWrong.response.responseText, /try it again later/i);
  assert.doesNotMatch(thirdWrong.response.responseText, /listen|say it|first part|try once more/i);
  assert.equal(thirdWrong.state.pending, null);
  assert.equal(thirdWrong.state.phase, 'complete');
  assert.equal(thirdWrong.state.lastAction, 'encourage');
  assert.equal(thirdWrong.state.lastIntent, 'answer');
  assert.ok(thirdWrong.response.phaseTrace.includes('complete'));
  assert.equal(thirdWrong.response.evidenceProposal.kind, 'attempt');
  assert.equal(thirdWrong.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(thirdWrong.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(thirdWrong.response.evidenceProposal.independent, false);
  assert.equal(thirdWrong.response.evidenceProposal.supported, false);
  assert.equal(thirdWrong.response.decision.token.providerCalls, 0);

  let ledger = emptyEvidenceLedger();
  for (const turn of [taught, firstWrong, secondWrong, thirdWrong]) {
    const applied = applyTutorEvidenceProposal(ledger, turn.response.evidenceProposal);
    assert.equal(applied.applied, true, applied.reason);
    ledger = applied.ledger;
  }
  assert.equal(ledger.events.length, 4);
  assert.deepEqual(ledger.events.map((event) => event.kind), ['exposure', 'selection', 'selection', 'selection']);
  assert.equal(ledger.events.filter((event) => event.kind === 'selection' && event.outcome === 'hit').length, 0);
  assert.equal(ledger.events.filter((event) => event.kind === 'selection' && event.independent).length, 0);

  // No pending answer remains, so a later bare word is a new learning request,
  // not another scored attempt on the paused target.
  const later = await run('orange', 'ceiling-5', thirdWrong.state);
  assert.equal(later.response.intent, 'teach');
  assert.equal(later.response.action, 'demonstrate');
  assert.equal(later.response.evidenceProposal.kind, 'exposure');
  assert.equal(later.response.evidenceProposal.outcome, 'exposed');
  assert.equal(later.state.pending.conceptId, 'word:orange');
  assert.equal(later.state.pending.attempts, 0);

  const restarted = await run('教我 apple', 'ceiling-6', thirdWrong.state);
  assert.equal(restarted.response.intent, 'teach');
  assert.equal(restarted.state.pending.conceptId, 'word:apple');
  assert.equal(restarted.state.pending.attempts, 0);
});

test('the retry ceiling also stops repeated partial answers even when strategy execution flags are on', async () => {
  const env = (name) => ({
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1',
  }[name]);
  const service = createTutorV2Service(env, { now: () => NOW });
  const sessionId = 'retry-ceiling-strategy-session';
  const concepts = [{
    conceptId: 'knowledge:plants', title: 'Plants need water and sunlight', kind: 'knowledge',
    labels: { en: 'Plants need water and sunlight', zh: '植物需要水和阳光' },
  }];
  const taught = await service.turn(request('教我 Plants need water and sunlight', 'partial-ceiling-1', { concepts, sessionId }));
  assert.equal(taught.status, 200);
  assert.equal(taught.body.state.pending.expectedEvidenceType, 'repeat');
  assert.equal(taught.body.state.pending.attempts, 0);

  const first = await service.turn(request('Plants need', 'partial-ceiling-2', { concepts, sessionId }));
  const second = await service.turn(request('Plants need', 'partial-ceiling-3', { concepts, sessionId }));
  assert.equal(first.body.evidenceProposal.outcome, 'partial');
  assert.equal(second.body.evidenceProposal.outcome, 'partial');
  assert.equal(second.body.state.pending.attempts, 2);
  assert.ok(second.body.strategyExecution, 'optional execution applies before the ceiling');

  const third = await service.turn(request('Plants need', 'partial-ceiling-4', { concepts, sessionId }));
  assert.equal(third.status, 200);
  assert.equal(third.body.evidenceProposal.outcome, 'partial');
  assert.equal(third.body.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(third.body.action, 'encourage');
  assert.equal(third.body.decision.strategyId, 'answer-gentle-pause-after-retries');
  assert.equal(third.body.nextStep, 'review');
  assert.equal(third.body.state.pending, null);
  assert.equal(third.body.state.phase, 'complete');
  assert.match(third.body.responseText, /Let's pause "Plants need water and sunlight" for now/i);
  assert.equal(third.body.strategyV2.nextStrategy, 'scaffold_down');
  assert.equal('strategyExecution' in third.body, false, 'an advisory scaffold must not reopen a paused target');
  assert.equal(third.body.decision.token.providerCalls, 0);
});
