import test from 'node:test';
import assert from 'node:assert/strict';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import { deriveTutorStrategyV2, TUTOR_STRATEGY_V2_POLICY_VERSION } from '../shared/tutorStrategyV2.ts';

const NOW = new Date('2026-12-25T06:00:00.000Z');

function signal(overrides = {}) {
  return {
    intent: 'answer',
    action: 'hint',
    baseDifficulty: 'challenge',
    ageMonths: 36,
    evidence: { kind: 'attempt', outcome: 'incorrect', independent: false, supported: false },
    attemptNumber: 1,
    ...overrides,
  };
}

test('strategy V2 derives bounded, explainable error labels and difficulty advice without mastery', () => {
  const incorrect = deriveTutorStrategyV2(signal());
  assert.equal(incorrect.policyVersion, TUTOR_STRATEGY_V2_POLICY_VERSION);
  assert.equal(incorrect.mode, 'advisory_shadow');
  assert.equal(incorrect.errorType, 'incorrect_response');
  assert.equal(incorrect.nextStrategy, 'scaffold_down');
  assert.equal(incorrect.recommendedDifficulty, 'easy');
  assert.equal(incorrect.baseDifficulty, 'challenge');
  assert.equal(incorrect.difficultyAdjusted, true);
  assert.equal(incorrect.providerCalls, 0);
  assert.equal(incorrect.notMastery, true);
  assert.ok(incorrect.rationale.some((line) => line.includes('降低一步支架')));

  const partial = deriveTutorStrategyV2(signal({
    evidence: { kind: 'attempt', outcome: 'partial', independent: false, supported: false },
  }));
  assert.equal(partial.errorType, 'partial_response');
  assert.equal(partial.nextStrategy, 'scaffold_down');
  assert.equal(partial.recommendedDifficulty, 'easy');

  const supported = deriveTutorStrategyV2(signal({
    baseDifficulty: 'normal',
    evidence: { kind: 'attempt', outcome: 'correct', independent: false, supported: true },
  }));
  assert.equal(supported.errorType, 'correct_supported');
  assert.equal(supported.nextStrategy, 'supported_retry');
  assert.equal(supported.recommendedDifficulty, 'easy');
  assert.ok(supported.rationale.some((line) => line.includes('不是独立掌握证据')));

  const independent = deriveTutorStrategyV2(signal({
    baseDifficulty: 'normal',
    action: 'encourage',
    evidence: { kind: 'attempt', outcome: 'correct', independent: true, supported: false },
  }));
  assert.equal(independent.errorType, 'correct_independent');
  assert.equal(independent.nextStrategy, 'independent_extension');
  assert.equal(independent.recommendedDifficulty, 'normal', 'single independent success never auto-promotes');
  assert.equal(independent.difficultyAdjusted, false);
  assert.ok(independent.rationale.some((line) => line.includes('不凭单次成功自动升难度')));

  const independentAtTop = deriveTutorStrategyV2(signal({
    baseDifficulty: 'challenge',
    action: 'encourage',
    evidence: { kind: 'attempt', outcome: 'correct', independent: true, supported: false },
  }));
  assert.equal(independentAtTop.nextStrategy, 'maintain');
  assert.equal(independentAtTop.recommendedDifficulty, 'challenge');
});

test('strategy V2 handles exposure, missing evidence, no-response, repeated failure and age caps deterministically', () => {
  const exposure = deriveTutorStrategyV2(signal({
    intent: 'teach',
    action: 'demonstrate',
    ageMonths: 23,
    baseDifficulty: 'challenge',
    evidence: { kind: 'exposure', outcome: 'exposed', independent: false, supported: false },
  }));
  assert.equal(exposure.errorType, 'exposure_only');
  assert.equal(exposure.nextStrategy, 'exposure_continue');
  assert.equal(exposure.recommendedDifficulty, 'easy');
  assert.equal(exposure.difficultyAdjusted, true);
  assert.ok(exposure.rationale.some((line) => line.includes('年龄阶段规则')));
  assert.ok(exposure.rationale.some((line) => line.includes('不算答对')));

  const youngerIndependent = deriveTutorStrategyV2(signal({
    intent: 'review',
    action: 'encourage',
    ageMonths: 27,
    baseDifficulty: 'challenge',
    evidence: { kind: 'attempt', outcome: 'correct', independent: true, supported: false },
  }));
  assert.equal(youngerIndependent.recommendedDifficulty, 'normal');
  assert.equal(youngerIndependent.baseDifficulty, 'challenge');
  assert.equal(youngerIndependent.difficultyAdjusted, true);
  assert.equal(youngerIndependent.nextStrategy, 'independent_extension');

  const none = deriveTutorStrategyV2(signal({ evidence: null }));
  assert.equal(none.errorType, 'not_an_answer');
  assert.equal(none.nextStrategy, 'maintain');
  assert.equal(none.recommendedDifficulty, 'challenge');

  const noResponse = deriveTutorStrategyV2(signal({ noResponse: true }));
  assert.equal(noResponse.errorType, 'no_response');
  assert.equal(noResponse.nextStrategy, 'no_answer_wait');
  assert.ok(noResponse.rationale.some((line) => line.includes('不把沉默当作说错或掌握')));

  const repeated = deriveTutorStrategyV2(signal({ noResponse: true, attemptNumber: 2 }));
  assert.equal(repeated.errorType, 'repeated_incorrect');
  assert.equal(repeated.nextStrategy, 'gentle_pause');
  assert.equal(repeated.recommendedDifficulty, 'easy');
  assert.ok(repeated.rationale.some((line) => line.includes('温和收束')));

  const again = deriveTutorStrategyV2(signal());
  assert.deepEqual(again, deriveTutorStrategyV2(signal()));
  assert.equal(Object.isFrozen(again), false, 'plain serializable result, frozen by callers if desired');
});

function request(text, sessionId = 'strategy-session', context = {}) {
  return {
    learnerId: 'learner-strategy',
    sessionId,
    input: { type: 'text', text },
    context: {
      concepts: [
        { conceptId: 'word:apple', title: 'apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
      ],
      knowledgeStates: [{
        conceptId: 'word:apple',
        status: 'likely_mastered',
        masteryEstimate: 0.82,
        evidenceCount: 4,
      }],
      ageMonths: 36,
      ...context,
    },
  };
}

function serviceWith(env) {
  return createTutorV2Service((name) => ({
    YAYA_TUTOR_V2_ENABLED: '1',
    ...env,
  }[name]), { now: () => NOW });
}

test('Tutor V2 service emits strategyV2 only with its separate default-off flag and never changes the core turn', async () => {
  const off = serviceWith({});
  const on = serviceWith({ YAYA_TUTOR_STRATEGY_V2_ENABLED: '1' });
  const offTeach = await off.turn(request('教我 apple'));
  const onTeach = await on.turn(request('教我 apple'));
  assert.equal(offTeach.status, 200);
  assert.equal(onTeach.status, 200);
  assert.equal('strategyV2' in offTeach.body, false);
  assert.equal('strategyV2' in onTeach.body, true);
  assert.equal(onTeach.body.action, offTeach.body.action);
  assert.equal(onTeach.body.responseText, offTeach.body.responseText);
  assert.equal(onTeach.body.difficulty, offTeach.body.difficulty);
  assert.deepEqual(onTeach.body.evidenceProposal, offTeach.body.evidenceProposal);
  assert.deepEqual(onTeach.body.decision, offTeach.body.decision);
  const { strategyV2: teachStrategy, ...onTeachCore } = onTeach.body;
  assert.deepEqual(onTeachCore, offTeach.body);
  assert.equal(teachStrategy.errorType, 'exposure_only');
  assert.equal(teachStrategy.recommendedDifficulty, 'challenge');
  assert.equal(teachStrategy.providerCalls, 0);
  assert.equal(teachStrategy.notMastery, true);

  const offAnswer = await off.turn(request('apple'));
  const onAnswer = await on.turn(request('apple'));
  const { strategyV2: answerStrategy, ...onAnswerCore } = onAnswer.body;
  assert.equal('strategyV2' in offAnswer.body, false);
  assert.deepEqual(onAnswerCore, offAnswer.body);
  assert.equal(answerStrategy.errorType, 'correct_independent');
  assert.equal(answerStrategy.recommendedDifficulty, 'challenge');
  assert.equal(answerStrategy.nextStrategy, 'maintain');
});

test('Tutor V2 service preserves the authoritative hint/encourage choices while strategy advice lowers difficulty or pauses', async () => {
  const service = serviceWith({ YAYA_TUTOR_STRATEGY_V2_ENABLED: '1' });
  await service.turn(request('教我 apple', 'incorrect-session'));
  const wrong = await service.turn(request('banana', 'incorrect-session'));
  assert.equal(wrong.body.action, 'hint');
  assert.equal(wrong.body.difficulty, 'challenge');
  assert.equal(wrong.body.strategyV2.errorType, 'incorrect_response');
  assert.equal(wrong.body.strategyV2.recommendedDifficulty, 'easy');
  assert.equal(wrong.body.strategyV2.nextStrategy, 'scaffold_down');

  const noAnswerSession = serviceWith({ YAYA_TUTOR_STRATEGY_V2_ENABLED: '1' });
  await noAnswerSession.turn(request('教我 apple', 'no-answer-session'));
  const firstSilence = await noAnswerSession.turn(request('不知道', 'no-answer-session'));
  assert.equal(firstSilence.body.action, 'hint');
  assert.equal(firstSilence.body.strategyV2.errorType, 'no_response');
  assert.equal(firstSilence.body.strategyV2.nextStrategy, 'no_answer_wait');
  const secondSilence = await noAnswerSession.turn(request('不知道', 'no-answer-session'));
  assert.equal(secondSilence.body.action, 'hint', 'core rules now scaffold a smaller step; advisory strategy remains read-only');
  assert.equal(secondSilence.body.decision.strategyId, 'answer-scaffold-after-retries');
  assert.equal(secondSilence.body.strategyV2.errorType, 'repeated_incorrect');
  assert.equal(secondSilence.body.strategyV2.nextStrategy, 'gentle_pause');

  const young = serviceWith({ YAYA_TUTOR_STRATEGY_V2_ENABLED: '1' });
  const youngTeach = await young.turn(request('教我 apple', 'young-session', { ageMonths: 23 }));
  assert.equal(youngTeach.body.difficulty, 'challenge', 'advisory does not rewrite existing core difficulty');
  assert.equal(youngTeach.body.strategyV2.baseDifficulty, 'challenge');
  assert.equal(youngTeach.body.strategyV2.recommendedDifficulty, 'easy');
});

test('strategyV2 flag alone does not enable Tutor V2 and the advisory payload carries no raw child input', async () => {
  const disabled = serviceWith({ YAYA_TUTOR_V2_ENABLED: '0', YAYA_TUTOR_STRATEGY_V2_ENABLED: '1' });
  const result = await disabled.turn(request('教我 apple'));
  assert.equal(result.status, 503);
  assert.equal(result.body.error.code, 'tutor_disabled');

  const enabled = serviceWith({ YAYA_TUTOR_STRATEGY_V2_ENABLED: '1' });
  await enabled.turn(request('教我 apple', 'privacy-session'));
  const raw = 'banana-raw-utterance-should-not-enter-strategy';
  const answer = await enabled.turn(request(raw, 'privacy-session'));
  assert.equal(answer.status, 200);
  assert.equal(JSON.stringify(answer.body.strategyV2).includes(raw), false);
  assert.equal(JSON.stringify(answer.body.state).includes(raw), false);
  assert.equal(answer.body.strategyV2.providerCalls, 0);
  assert.equal(answer.body.strategyV2.notMastery, true);
});
