import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { buildConceptGraph } from '../src/lib/conceptGraph.ts';
import { buildTutorV2Context } from '../src/lib/tutorV2Client.ts';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';

const NOW = new Date('2026-12-30T13:00:00.000Z');
const graph = buildConceptGraph(createBuiltinCoursePackage());
const context = buildTutorV2Context({ conceptGraph: graph, knowledgeStates: [], ageMonths: 36 });

function makeRequest(text, turnId) {
  return {
    learnerId: 'built-in-flow-learner',
    sessionId: 'built-in-flow-session',
    turnId,
    input: { type: 'text', text },
    mode: 'interactive',
    context,
  };
}

async function run(text, turnId, previous = null) {
  const checked = validateTutorV2Request(makeRequest(text, turnId));
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  return runTutorV2Turn({
    request: checked.value,
    previous,
    retrieve: async () => ({ status: 503, body: { error: { code: 'knowledge_disabled' } } }),
    knowledgeEnabled: false,
    now: NOW,
    turnId,
  });
}

test('real built-in curriculum: teach cat, wrong answer, then supported correct answer through AnswerEvaluation', async () => {
  const taught = await run('教我 cat', 'built-in-1');
  assert.equal(taught.response.intent, 'teach');
  assert.equal(taught.response.action, 'demonstrate');
  assert.equal(taught.response.decision.strategyId, 'teach-graph-word');
  assert.deepEqual(taught.response.targetConceptIds, ['word:cat']);
  assert.equal(taught.response.evidenceProposal.kind, 'exposure');
  assert.equal('answerEvaluationV2' in taught.response, false, 'demonstration is not an answer evaluation');
  assert.equal(taught.state.pending.conceptId, 'word:cat');
  assert.equal(taught.state.pending.expectedEvidenceType, 'repeat');

  const wrong = await run('banana', 'built-in-2', taught.state);
  assert.equal(wrong.response.intent, 'answer');
  assert.equal(wrong.response.action, 'hint');
  assert.equal(wrong.response.decision.strategyId, 'answer-incorrect-hint');
  assert.equal(wrong.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(wrong.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(wrong.response.evidenceProposal.independent, false);
  assert.equal(wrong.state.pending.attempts, 1);
  assert.deepEqual(wrong.response.answerEvaluationV2, {
    policyVersion: 'yaya-tutor-answer-evaluation-v2-v1',
    verdict: 'incorrect',
    confidence: null,
    source: 'deterministic_rule',
    feedbackAction: 'hint',
    evidenceEligible: true,
    reasonCode: 'answer-incorrect-hint',
  });

  const corrected = await run('cat', 'built-in-3', wrong.state);
  assert.equal(corrected.response.intent, 'answer');
  assert.equal(corrected.response.action, 'encourage');
  assert.equal(corrected.response.decision.strategyId, 'answer-correct-supported');
  assert.equal(corrected.response.evidenceProposal.outcome, 'correct');
  assert.equal(corrected.response.evidenceProposal.supported, true);
  assert.equal(corrected.response.evidenceProposal.independent, false);
  assert.equal(corrected.response.evidenceProposal.countsAsCorrectEvidence, true);
  assert.equal(corrected.state.pending, null);
  assert.equal(corrected.response.answerEvaluationV2.verdict, 'correct');
  assert.equal(corrected.response.answerEvaluationV2.source, 'deterministic_rule');
  assert.equal(corrected.response.answerEvaluationV2.feedbackAction, 'praise');
  assert.equal(corrected.response.answerEvaluationV2.evidenceEligible, true);
  assert.equal(corrected.response.answerEvaluationV2.confidence, null);
});

test('real built-in curriculum: three errors pause gently, and 我不会 remains an incorrect attempt rather than opt-out', async () => {
  const taught = await run('教我 cat', 'pause-1');
  const first = await run('banana', 'pause-2', taught.state);
  const second = await run('orange', 'pause-3', first.state);
  assert.equal(first.response.decision.strategyId, 'answer-incorrect-hint');
  assert.equal(second.response.decision.strategyId, 'answer-scaffold-after-retries');
  assert.equal(second.state.pending.attempts, 2);

  const third = await run('banana', 'pause-4', second.state);
  assert.equal(third.response.intent, 'answer');
  assert.equal(third.response.action, 'encourage');
  assert.equal(third.response.decision.strategyId, 'answer-gentle-pause-after-retries');
  assert.equal(third.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(third.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(third.state.pending, null);
  assert.equal(third.state.phase, 'complete');
  assert.equal(third.response.answerEvaluationV2.verdict, 'incorrect');
  assert.equal(third.response.answerEvaluationV2.feedbackAction, 'pause');
  assert.equal(third.response.answerEvaluationV2.evidenceEligible, true);

  const taughtAgain = await run('教我 cat', 'dont-know-1');
  const dontKnow = await run('我不会', 'dont-know-2', taughtAgain.state);
  assert.equal(dontKnow.response.intent, 'answer');
  assert.equal(dontKnow.response.action, 'hint');
  assert.equal(dontKnow.response.decision.strategyId, 'answer-incorrect-hint');
  assert.equal(dontKnow.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(dontKnow.state.pending.attempts, 1);
  assert.equal(dontKnow.response.answerEvaluationV2.verdict, 'incorrect');
  assert.notEqual(dontKnow.response.answerEvaluationV2.verdict, 'opt_out');
  assert.equal(dontKnow.response.answerEvaluationV2.evidenceEligible, true);
});
