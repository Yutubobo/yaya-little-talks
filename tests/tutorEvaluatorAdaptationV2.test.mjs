import test from 'node:test';
import assert from 'node:assert/strict';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';
import {
  TUTOR_EVALUATOR_V2_POLICY_VERSION,
  TUTOR_EVALUATOR_V2_PROMPT_VERSION,
} from '../shared/tutorEvaluatorV2.ts';

const NOW = new Date('2026-12-27T10:00:00.000Z');
const READING = {
  conceptId: 'reading:plants-sunlight',
  title: 'Plants need sunlight and water.',
  kind: 'reading',
  labels: { en: 'Plants need sunlight and water.', zh: '植物需要阳光和水。' },
};
const ANSWER = 'they make their own food using light';

function makeRequest(text, turnId) {
  return {
    learnerId: 'adaptation-learner',
    sessionId: 'adaptation-session',
    turnId,
    input: { type: 'text', text },
    mode: 'interactive',
    context: { concepts: [READING], ageMonths: 36 },
  };
}

async function turn(request, options = {}) {
  const checked = validateTutorV2Request(request);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  return runTutorV2Turn({
    request: checked.value,
    previous: options.previous ?? null,
    retrieve: async () => ({ status: 200, body: { results: [] } }),
    knowledgeEnabled: false,
    now: NOW,
    ...(options.turn ?? {}),
  });
}

function evaluationInfo({ outcome, feedbackAction, errorType, applied = true }) {
  return {
    info: {
      policyVersion: TUTOR_EVALUATOR_V2_POLICY_VERSION,
      promptVersion: TUTOR_EVALUATOR_V2_PROMPT_VERSION,
      model: 'fixture-evaluator',
      mode: applied ? 'model' : 'rule_fallback',
      ruleOutcome: 'incorrect',
      attempted: true,
      generated: true,
      fallbackUsed: !applied,
      ...(applied ? {} : { fallbackReason: 'low_confidence' }),
      providerCalls: 1,
      applied,
      verdict: outcome,
      confidence: applied ? 0.92 : 0.4,
      errorType,
      feedbackAction,
    },
    applied,
    ...(applied ? { outcome } : {}),
  };
}

test('model feedbackAction maps to deterministic Tutor actions and error-type copy without changing evidence semantics', async () => {
  const taught = await turn(makeRequest('教我 Plants need sunlight and water.', 'adapt-teach'), {
    turn: { turnId: 'adapt-teach' },
  });
  assert.equal(taught.state.pending.expectedEvidenceType, 'recall');

  const cases = [
    {
      outcome: 'incorrect', feedbackAction: 'demonstrate', errorType: 'misconception',
      action: 'demonstrate', strategyId: 'answer-evaluator-demonstrate', nextStep: 'ask', phrase: /small example/i,
    },
    {
      outcome: 'incorrect', feedbackAction: 'simplify', errorType: 'procedure_error',
      action: 'hint', strategyId: 'answer-evaluator-simplify', nextStep: 'ask', phrase: /make it easier/i,
    },
    {
      outcome: 'partial', feedbackAction: 'hint', errorType: 'incomplete',
      action: 'hint', strategyId: 'answer-evaluator-hint', nextStep: 'ask', phrase: /missing part/i,
    },
    {
      outcome: 'incorrect', feedbackAction: 'retry', errorType: 'language_confusion',
      action: 'ask', strategyId: 'answer-evaluator-retry', nextStep: 'ask', phrase: /both languages/i,
    },
    {
      outcome: 'incorrect', feedbackAction: 'review', errorType: 'off_topic',
      action: 'review', strategyId: 'answer-evaluator-review', nextStep: 'review', phrase: /quick review/i,
    },
  ];
  for (const [index, item] of cases.entries()) {
    const turnId = `adapt-${index}`;
    const result = await turn(makeRequest(ANSWER, turnId), {
      previous: taught.state,
      turn: {
        turnId,
        evaluateOpenAnswer: async () => evaluationInfo(item),
      },
    });
    assert.equal(result.response.action, item.action, item.strategyId);
    assert.equal(result.response.decision.strategyId, item.strategyId);
    assert.equal(result.response.nextStep, item.nextStep, item.strategyId);
    assert.equal(result.response.difficulty, 'easy');
    assert.match(result.response.responseText, item.phrase);
    assert.match(result.response.translation, /[\u3400-\u9fff]/);
    assert.equal(result.response.evidenceProposal.outcome, item.outcome);
    assert.equal(result.response.evidenceProposal.countsAsCorrectEvidence, false);
    assert.equal(result.response.evidenceProposal.independent, false);
    assert.equal(result.state.pending.conceptId, READING.conceptId);
    assert.equal(result.state.pending.attempts, 1);
    assert.equal(result.response.evaluationV2.applied, true);
    assert.equal(result.response.evaluationV2.feedbackAction, item.feedbackAction);
    assert.equal(result.response.evaluationV2.errorType, item.errorType);
    assert.equal(result.response.decision.token.providerCalls, 1);
    assert.match(result.response.decision.why.join(' '), /反馈动作.*已映射/);
  }

  const praise = await turn(makeRequest(ANSWER, 'adapt-praise'), {
    previous: taught.state,
    turn: {
      turnId: 'adapt-praise',
      evaluateOpenAnswer: async () => evaluationInfo({
        outcome: 'incorrect', feedbackAction: 'praise', errorType: 'recall_failure',
      }),
    },
  });
  assert.equal(praise.response.action, 'hint');
  assert.equal(praise.response.decision.strategyId, 'answer-incorrect-hint', 'praise is not an applicable feedback action for an incorrect rule-unmatched answer');
  assert.equal(praise.response.evaluationV2.feedbackAction, 'praise');
  assert.equal(praise.response.decision.token.providerCalls, 1);
});

test('fallback evaluator metadata is never used for action adaptation', async () => {
  const taught = await turn(makeRequest('教我 Plants need sunlight and water.', 'fallback-teach'), {
    turn: { turnId: 'fallback-teach' },
  });
  const result = await turn(makeRequest(ANSWER, 'fallback-answer'), {
    previous: taught.state,
    turn: {
      turnId: 'fallback-answer',
      evaluateOpenAnswer: async () => evaluationInfo({
        outcome: 'incorrect', feedbackAction: 'demonstrate', errorType: 'misconception', applied: false,
      }),
    },
  });
  assert.equal(result.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(result.response.action, 'hint');
  assert.equal(result.response.decision.strategyId, 'answer-incorrect-hint');
  assert.notEqual(result.response.decision.strategyId, 'answer-evaluator-demonstrate');
  assert.equal(result.response.evaluationV2.applied, false);
  assert.equal(result.response.evaluationV2.fallbackReason, 'low_confidence');
  assert.equal(result.response.evaluationV2.feedbackAction, 'demonstrate');
  assert.equal(result.response.decision.why.join(' ').includes('已映射'), false);
  assert.equal(result.state.pending.attempts, 1);
});
