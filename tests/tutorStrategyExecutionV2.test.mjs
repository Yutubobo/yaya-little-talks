import test from 'node:test';
import assert from 'node:assert/strict';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import { deriveTutorStrategyV2 } from '../shared/tutorStrategyV2.ts';
import {
  planTutorStrategyExecutionV2,
  TUTOR_STRATEGY_EXECUTION_V2_POLICY_VERSION,
} from '../shared/tutorStrategyExecutionV2.ts';

const NOW = new Date('2026-12-25T07:00:00.000Z');

function strategyFor(overrides = {}) {
  return deriveTutorStrategyV2({
    intent: 'answer',
    action: 'hint',
    baseDifficulty: 'challenge',
    ageMonths: 36,
    evidence: { kind: 'attempt', outcome: 'incorrect', independent: false, supported: false },
    attemptNumber: 1,
    ...overrides,
  });
}

function base(overrides = {}) {
  return {
    action: 'hint',
    difficulty: 'challenge',
    responseText: 'base response',
    translation: '基础回应',
    nextStep: 'ask',
    ...overrides,
  };
}

function request(text, sessionId = 'execution-session', context = {}) {
  return {
    learnerId: 'learner-execution',
    sessionId,
    input: { type: 'text', text },
    context: {
      concepts: [
        { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
        { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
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

function serviceWith(env = {}, options = {}) {
  return createTutorV2Service((name) => ({
    YAYA_TUTOR_V2_ENABLED: '1',
    ...env,
  }[name]), { now: () => NOW, ...options });
}

test('strategy execution is deterministic, one-way and only applies conservative scaffolds', () => {
  const wrong = planTutorStrategyExecutionV2({
    strategy: strategyFor(),
    base: base(),
    targetTitle: 'Apple',
    retryAvailable: false,
  });
  assert.equal(wrong.execution.policyVersion, TUTOR_STRATEGY_EXECUTION_V2_POLICY_VERSION);
  assert.equal(wrong.execution.mode, 'executed');
  assert.equal(wrong.execution.applied, true);
  assert.deepEqual(wrong.execution.changes, ['difficulty', 'template']);
  assert.equal(wrong.difficulty, 'easy');
  assert.equal(wrong.action, 'hint');
  assert.equal(wrong.nextStep, 'ask');
  assert.match(wrong.responseText, /Let's make it easier/);
  assert.match(wrong.responseText, /Apple/);
  assert.notEqual(wrong.responseText, base().responseText);
  assert.equal(wrong.execution.baseDifficulty, 'challenge');
  assert.equal(wrong.execution.executedDifficulty, 'easy');
  assert.equal(wrong.execution.providerCalls, 0);
  assert.equal(wrong.execution.notMastery, true);
  assert.deepEqual(wrong, planTutorStrategyExecutionV2({
    strategy: strategyFor(),
    base: base(),
    targetTitle: 'Apple',
    retryAvailable: false,
  }));

  const partial = planTutorStrategyExecutionV2({
    strategy: strategyFor({ evidence: { kind: 'attempt', outcome: 'partial', independent: false, supported: false } }),
    base: base(),
    targetTitle: 'Apple',
    retryAvailable: false,
  });
  assert.match(partial.responseText, /You're close/);

  const noAnswer = planTutorStrategyExecutionV2({
    strategy: strategyFor({ noResponse: true }),
    base: base(),
    targetTitle: 'Apple',
    retryAvailable: false,
  });
  assert.match(noAnswer.responseText, /Take your time/);
  assert.equal(noAnswer.execution.nextStrategy, 'no_answer_wait');

  const supported = planTutorStrategyExecutionV2({
    strategy: strategyFor({
      baseDifficulty: 'normal',
      action: 'encourage',
      evidence: { kind: 'attempt', outcome: 'correct', independent: false, supported: true },
      attemptNumber: 2,
    }),
    base: base({ action: 'encourage', difficulty: 'normal', responseText: 'base praise', nextStep: 'review' }),
    targetTitle: 'Apple',
    retryAvailable: true,
  });
  assert.equal(supported.difficulty, 'easy');
  assert.equal(supported.action, 'hint');
  assert.equal(supported.nextStep, 'ask');
  assert.equal(supported.requestSupportedRetry, true);
  assert.equal(supported.execution.retryScheduled, true);
  assert.deepEqual(supported.execution.changes, ['difficulty', 'action', 'template', 'supported_retry']);
  assert.match(supported.responseText, /try it once more by yourself/);
  assert.match(supported.execution.rationale.join(' '), /不追认为独立正确/);

  const unsupportedWithoutPending = planTutorStrategyExecutionV2({
    strategy: strategyFor({
      baseDifficulty: 'normal',
      action: 'encourage',
      evidence: { kind: 'attempt', outcome: 'correct', independent: false, supported: true },
      attemptNumber: 2,
    }),
    base: base({ action: 'encourage', difficulty: 'normal', responseText: 'base praise', nextStep: 'review' }),
    targetTitle: 'Apple',
    retryAvailable: false,
  });
  assert.equal(unsupportedWithoutPending.action, 'encourage');
  assert.equal(unsupportedWithoutPending.nextStep, 'review');
  assert.equal(unsupportedWithoutPending.requestSupportedRetry, false);
  assert.equal(unsupportedWithoutPending.responseText, 'base praise');
  assert.deepEqual(unsupportedWithoutPending.execution.changes, ['difficulty']);

  const independent = planTutorStrategyExecutionV2({
    strategy: strategyFor({
      baseDifficulty: 'normal',
      action: 'encourage',
      evidence: { kind: 'attempt', outcome: 'correct', independent: true, supported: false },
      attemptNumber: 1,
    }),
    base: base({ action: 'encourage', difficulty: 'normal', responseText: 'independent praise' }),
    targetTitle: 'Apple',
    retryAvailable: false,
  });
  assert.equal(independent.execution.applied, false);
  assert.deepEqual(independent.execution.changes, []);
  assert.equal(independent.difficulty, 'normal');
  assert.equal(independent.action, 'encourage');
  assert.equal(independent.responseText, 'independent praise');
  assert.match(independent.execution.rationale.join(' '), /不自动升难度/);

  const independentStrategy = strategyFor({
    baseDifficulty: 'normal',
    action: 'encourage',
    evidence: { kind: 'attempt', outcome: 'correct', independent: true, supported: false },
  });
  const inconsistentPromotion = planTutorStrategyExecutionV2({
    strategy: {
      ...independentStrategy,
      recommendedDifficulty: 'challenge',
      nextStrategy: 'maintain',
    },
    base: base({ action: 'encourage', difficulty: 'normal', responseText: 'independent praise' }),
    targetTitle: 'Apple',
    retryAvailable: false,
  });
  assert.equal(inconsistentPromotion.difficulty, 'normal');
  assert.equal(inconsistentPromotion.execution.applied, false);
  assert.match(inconsistentPromotion.execution.rationale.join(' '), /不自动升难度/);
});

test('strategy execution shortens easy exposure demos but never rewrites cited explanations', () => {
  const exposureStrategy = strategyFor({
    intent: 'teach',
    action: 'demonstrate',
    baseDifficulty: 'challenge',
    ageMonths: 23,
    evidence: { kind: 'exposure', outcome: 'exposed', independent: false, supported: false },
  });
  const demo = planTutorStrategyExecutionV2({
    strategy: exposureStrategy,
    base: base({ action: 'demonstrate', responseText: 'base demo' }),
    targetTitle: 'Apple',
    retryAvailable: false,
  });
  assert.equal(demo.difficulty, 'easy');
  assert.equal(demo.responseText, 'Listen: "Apple". Now say "Apple".');
  assert.deepEqual(demo.execution.changes, ['difficulty', 'template']);

  const explain = planTutorStrategyExecutionV2({
    strategy: exposureStrategy,
    base: base({ action: 'explain', responseText: 'Here is a short idea: An apple is a fruit.' }),
    targetTitle: 'apple',
    retryAvailable: false,
  });
  assert.equal(explain.difficulty, 'easy');
  assert.equal(explain.responseText, 'Here is a short idea: An apple is a fruit.');
  assert.deepEqual(explain.execution.changes, ['difficulty']);
  assert.match(explain.execution.rationale.join(' '), /保留原文引用/);
});

test('execution is default off and needs tutor, advisory strategy and execution all enabled', async () => {
  const baseline = await serviceWith().turn(request('教我 apple', 'flag-off', { ageMonths: 23 }));
  assert.equal(baseline.status, 200);
  assert.equal('strategyV2' in baseline.body, false);
  assert.equal('strategyExecution' in baseline.body, false);
  assert.equal(baseline.body.difficulty, 'challenge');

  const advisory = serviceWith({ YAYA_TUTOR_STRATEGY_V2_ENABLED: '1' })
    .turn(request('教我 apple', 'flag-advisory', { ageMonths: 23 }));
  const advisoryResult = await advisory;
  assert.equal(advisoryResult.status, 200);
  assert.equal('strategyExecution' in advisoryResult.body, false);
  assert.equal(advisoryResult.body.strategyV2.recommendedDifficulty, 'easy');
  assert.equal(advisoryResult.body.difficulty, 'challenge', 'advisory-only remains read-only');

  const executionOnly = await serviceWith({ YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1' })
    .turn(request('教我 apple', 'flag-execution-only', { ageMonths: 23 }));
  assert.equal('strategyV2' in executionOnly.body, false);
  assert.equal('strategyExecution' in executionOnly.body, false);
  assert.equal(executionOnly.body.difficulty, 'challenge', 'execution flag without strategy stays inert');

  const executed = await serviceWith({
    YAYA_TUTOR_STRATEGY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1',
  }).turn(request('教我 apple', 'flag-executed', { ageMonths: 23 }));
  assert.equal(executed.status, 200);
  assert.equal(executed.body.strategyV2.recommendedDifficulty, 'easy');
  assert.equal(executed.body.strategyV2.baseDifficulty, 'challenge');
  assert.equal(executed.body.difficulty, 'easy');
  assert.equal(executed.body.state.lastDifficulty, 'easy');
  assert.equal(executed.body.strategyExecution.mode, 'executed');
  assert.equal(executed.body.strategyExecution.applied, true);
  assert.equal(executed.body.strategyExecution.executedDifficulty, 'easy');
  assert.equal(executed.body.strategyExecution.executedAction, 'demonstrate');
  assert.deepEqual(executed.body.strategyExecution.changes, ['difficulty', 'template']);
  assert.equal(executed.body.responseText, 'Listen: "Apple". Now say "Apple".');
  assert.notEqual(executed.body.responseText, advisoryResult.body.responseText);
  assert.equal(executed.body.action, advisoryResult.body.action);
  assert.equal(executed.body.intent, advisoryResult.body.intent);
  assert.equal(executed.body.evidenceProposal.kind, 'exposure');
  assert.equal(executed.body.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(executed.body.evidenceProposal.independent, false);
  assert.equal(executed.body.decision.token.providerCalls, 0);
  assert.equal(executed.body.strategyExecution.providerCalls, 0);
  assert.equal(executed.body.strategyExecution.notMastery, true);

  const disabled = await serviceWith({
    YAYA_TUTOR_V2_ENABLED: '0',
    YAYA_TUTOR_STRATEGY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1',
  }).turn(request('教我 apple', 'flag-tutor-disabled'));
  assert.equal(disabled.status, 503);
  assert.equal(disabled.body.error.code, 'tutor_disabled');
});

test('adaptive execution walks wrong -> supported retry -> gentle pause without promoting supported success', async () => {
  const service = serviceWith({
    YAYA_TUTOR_STRATEGY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1',
  });
  const session = 'adaptive-flow';

  const teach = await service.turn(request('教我 apple', session, { ageMonths: 23 }));
  assert.equal(teach.body.action, 'demonstrate');
  assert.equal(teach.body.difficulty, 'easy');
  assert.match(teach.body.responseText, /Listen: "Apple"\. Now say "Apple"\./);
  assert.equal(teach.body.strategyExecution.applied, true);

  const rawWrong = 'banana-raw-utterance-xyz';
  const wrong = await service.turn(request(rawWrong, session, { ageMonths: 23 }));
  assert.equal(wrong.status, 200);
  assert.equal(wrong.body.action, 'hint');
  assert.equal(wrong.body.difficulty, 'easy');
  assert.equal(wrong.body.state.lastDifficulty, 'easy');
  assert.equal(wrong.body.state.pending.attempts, 1);
  assert.equal(wrong.body.evidenceProposal.kind, 'attempt');
  assert.equal(wrong.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(wrong.body.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(wrong.body.evidenceProposal.independent, false);
  assert.equal(wrong.body.strategyV2.baseDifficulty, 'challenge');
  assert.equal(wrong.body.strategyV2.recommendedDifficulty, 'easy');
  assert.deepEqual(wrong.body.strategyExecution.changes, ['difficulty', 'template']);
  assert.match(wrong.body.responseText, /Let's make it easier/);
  assert.equal(JSON.stringify(wrong.body.state).includes(rawWrong), false);
  assert.equal(JSON.stringify(wrong.body.strategyExecution).includes(rawWrong), false);

  const correct = await service.turn(request('apple', session, { ageMonths: 23 }));
  assert.equal(correct.status, 200);
  assert.equal(correct.body.evidenceProposal.outcome, 'correct');
  assert.equal(correct.body.evidenceProposal.supported, true);
  assert.equal(correct.body.evidenceProposal.independent, false);
  assert.equal(correct.body.evidenceProposal.countsAsCorrectEvidence, true);
  assert.equal(correct.body.strategyV2.errorType, 'correct_supported');
  assert.equal(correct.body.strategyV2.nextStrategy, 'supported_retry');
  assert.equal(correct.body.action, 'hint');
  assert.equal(correct.body.nextStep, 'ask');
  assert.equal(correct.body.state.lastAction, 'hint');
  assert.equal(correct.body.state.pending.attempts, 2);
  assert.equal(correct.body.state.pending.conceptId, 'word:apple');
  assert.equal(correct.body.expectedEvidence.evidenceType, 'repeat');
  assert.equal(correct.body.strategyExecution.retryScheduled, true);
  assert.equal(correct.body.strategyExecution.applied, true);
  assert.deepEqual(correct.body.strategyExecution.changes, ['difficulty', 'action', 'template', 'supported_retry']);
  assert.match(correct.body.responseText, /try it once more by yourself/);
  assert.match(correct.body.strategyExecution.rationale.join(' '), /仍保持 supported/);
  assert.equal(correct.body.state.lastDifficulty, 'easy');

  const secondWrong = await service.turn(request('banana', session, { ageMonths: 23 }));
  assert.equal(secondWrong.status, 200);
  assert.equal(secondWrong.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(secondWrong.body.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(secondWrong.body.action, 'encourage');
  assert.equal(secondWrong.body.state.pending, null);
  assert.equal(secondWrong.body.state.phase, 'complete');
  assert.equal(secondWrong.body.strategyV2.errorType, 'repeated_incorrect');
  assert.equal(secondWrong.body.strategyV2.nextStrategy, 'gentle_pause');
  assert.equal(secondWrong.body.strategyExecution.retryScheduled, false);
  assert.match(secondWrong.body.responseText, /Let's pause "Apple" for now/);
  assert.equal(secondWrong.body.state.lastDifficulty, 'easy');
  assert.equal(secondWrong.body.decision.strategyId, 'answer-gentle-pause-after-retries');
});

test('supported retry is bounded to one and repeated prompted success never becomes independent', async () => {
  const service = serviceWith({
    YAYA_TUTOR_STRATEGY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1',
  });
  const session = 'bounded-supported-retry';
  await service.turn(request('教我 apple', session, { ageMonths: 23 }));
  await service.turn(request('banana', session, { ageMonths: 23 }));
  const firstSupported = await service.turn(request('apple', session, { ageMonths: 23 }));
  assert.equal(firstSupported.body.strategyV2.nextStrategy, 'supported_retry');
  assert.equal(firstSupported.body.strategyExecution.retryScheduled, true);
  assert.equal(firstSupported.body.state.pending.attempts, 2);

  const secondSupported = await service.turn(request('apple', session, { ageMonths: 23 }));
  assert.equal(secondSupported.status, 200);
  assert.equal(secondSupported.body.evidenceProposal.outcome, 'correct');
  assert.equal(secondSupported.body.evidenceProposal.supported, true);
  assert.equal(secondSupported.body.evidenceProposal.independent, false);
  assert.equal(secondSupported.body.evidenceProposal.countsAsCorrectEvidence, true);
  assert.equal(secondSupported.body.action, 'encourage');
  assert.equal(secondSupported.body.nextStep, 'review');
  assert.equal(secondSupported.body.state.pending, null);
  assert.equal(secondSupported.body.strategyExecution.retryScheduled, false);
  assert.deepEqual(secondSupported.body.strategyExecution.changes, ['difficulty']);
  assert.equal(secondSupported.body.strategyExecution.rationale.join(' ').includes('额度已用尽'), true);
  assert.equal(secondSupported.body.responseText.includes('try it once more'), false);
});

test('execution preserves advisory-only evidence proposals, mastery snapshots and zero-provider-call boundaries', async () => {
  const env = {
    YAYA_TUTOR_STRATEGY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1',
  };
  const advisory = serviceWith({ YAYA_TUTOR_STRATEGY_V2_ENABLED: '1' });
  const executed = serviceWith(env);
  const session = 'compare-session';

  const advisoryTeach = await advisory.turn(request('教我 apple', session, { ageMonths: 23 }));
  const executedTeach = await executed.turn(request('教我 apple', session, { ageMonths: 23 }));
  assert.deepEqual(executedTeach.body.evidenceProposal, advisoryTeach.body.evidenceProposal);
  assert.deepEqual(executedTeach.body.masteryBefore, advisoryTeach.body.masteryBefore);
  assert.deepEqual(executedTeach.body.decision.retrieval, advisoryTeach.body.decision.retrieval);
  assert.equal(executedTeach.body.decision.token.providerCalls, 0);

  const advisoryWrong = await advisory.turn(request('banana', session, { ageMonths: 23 }));
  const executedWrong = await executed.turn(request('banana', session, { ageMonths: 23 }));
  assert.deepEqual(executedWrong.body.evidenceProposal, advisoryWrong.body.evidenceProposal);
  assert.deepEqual(executedWrong.body.masteryBefore, advisoryWrong.body.masteryBefore);
  assert.equal(JSON.stringify(executedWrong.body.state).includes('"transcript"'), false);
  assert.equal(JSON.stringify(executedWrong.body.strategyExecution).includes('"utterance"'), false);
  assert.equal(JSON.stringify(executedWrong.body.strategyExecution).includes('"audio"'), false);
  assert.equal(executedWrong.body.providerUsage, undefined);
});

test('executed tutor responses preserve cited text and expose no raw child input', async () => {
  const citation = {
    sourceId: 'obsidian:vault-demo:plants',
    sourceTitle: 'Approved Plants Note',
    sourceType: 'obsidian',
    headingPath: ['Plants'],
    chunkId: 'chunk-plants',
    charStart: 0,
    charEnd: 33,
    excerpt: 'Plants need water and sunlight.',
  };
  const knowledgeService = {
    search: async () => ({
      status: 200,
      body: {
        results: [{
          chunkId: citation.chunkId,
          score: 0.8,
          text: citation.excerpt,
          matchedBy: ['fts'],
          citation,
        }],
        generationId: 'gen-execution',
        latencyMs: 1,
        fallbackMode: 'none',
      },
    }),
  };
  const service = serviceWith({
    YAYA_TUTOR_STRATEGY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1',
    YAYA_KNOWLEDGE_V2_ENABLED: '1',
  }, { knowledgeService });
  const result = await service.turn(request('What is photosynthesis?', 'cited-session', { ageMonths: 23 }));
  assert.equal(result.status, 200);
  assert.equal(result.body.action, 'explain');
  assert.equal(result.body.strategyV2.errorType, 'exposure_only');
  assert.equal(result.body.strategyV2.recommendedDifficulty, 'easy');
  assert.equal(result.body.strategyExecution.applied, false);
  assert.equal(result.body.strategyExecution.rationale.join(' ').includes('保留原文引用'), true);
  assert.equal(result.body.responseText.includes('Plants need water and sunlight.'), true);
  assert.deepEqual(result.body.sourceRefs, [citation]);
  assert.equal(JSON.stringify(result.body.strategyExecution).includes('photosynthesis'), false, 'execution metadata carries no raw user input');
});
