import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { createClassroomProgress, findActivityRef } from '../src/lib/classroom.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { decideNextTeachingAction, conceptsForActivityRef } from '../src/lib/teachingOrchestrator.ts';
import { evaluateSessionReplan } from '../src/lib/sessionReplan.ts';
import { buildReplanTeachingCandidates, chooseReplanStrategy } from '../src/lib/replanChoice.ts';
import { prepareTeachingChoiceInput } from '../shared/teachingChoice.mjs';

const pkg = createBuiltinCoursePackage();
const refs = flattenCourseActivities(pkg);
const wordsRef = refs.find((ref) => ref.activity.type === 'guided_words' && ref.activity.targets.some((target) => target.optionId === 'milk'));
const baseDecision = decideNextTeachingAction({
  course: pkg,
  progress: createClassroomProgress(pkg),
  knowledgeStates: [],
  ageMonths: 23,
  requestedMode: 'guided_words',
});
const courseContext = {
  source: 'builtin',
  packageId: pkg.id,
  revision: pkg.revision,
  activityKey: wordsRef.key,
};

function advice(overrides = {}) {
  return evaluateSessionReplan({
    lastOutcome: { status: 'incomplete', activityKey: wordsRef.key },
    activityKey: wordsRef.key,
    activityType: 'guided_words',
    activityTitle: wordsRef.activity.title,
    ...overrides,
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('buildReplanTeachingCandidates：把合法策略候选转换为既有 TeachingCandidate，证据/概念/动作均真实可重验', () => {
  const built = buildReplanTeachingCandidates(advice(), baseDecision, wordsRef);
  assert.deepEqual(built.strategies, ['show_visual_example', 'repeat_same_prompt']);
  assert.equal(built.candidates.length, 2);
  for (const candidate of built.candidates) {
    assert.equal(candidate.decision.action, 'change_strategy');
    assert.equal(candidate.decision.activityKey, wordsRef.key);
    assert.equal(candidate.decision.difficulty, 'easier');
    assert.deepEqual(candidate.decision.expectedEvidence, ['comprehension']);
    assert.deepEqual(candidate.decision.conceptIds, conceptsForActivityRef(wordsRef));
    assert.deepEqual(candidate.decision.safetyFlags, []);
    assert.equal(candidate.decision.objectiveId, baseDecision.objectiveId);
    assert.equal(candidate.decision.policyVersion, baseDecision.policyVersion);
  }
  assert.deepEqual(built.candidates.map((candidate) => candidate.candidateId), ['c1', 'c2']);
  assert.deepEqual(built.candidates.map((candidate) => candidate.decision.strategyId), ['show_visual_example', 'repeat_same_prompt']);
  assert.match(built.candidates[0].decision.rationale, /给出可视化示范/);

  // 服务端独立重验能接受上述候选（含带下划线的重规划 strategyId）。
  const body = {
    ageMonths: 23,
    remainingMs: 480_000,
    courseContext,
    candidates: built.candidates.map((candidate) => ({ ...candidate.decision, candidateId: candidate.candidateId })),
  };
  const prepared = prepareTeachingChoiceInput(body);
  assert.deepEqual(prepared.candidates.map((candidate) => candidate.strategyId), ['show_visual_example', 'repeat_same_prompt']);
  assert.equal(prepared.candidates[0].action, 'change_strategy');
  assert.deepEqual(prepared.candidates[0].expectedEvidence, ['comprehension']);
  // 客户端不能伪造未支持/未注册的 change_strategy 策略让模型选择。
  const forged = {
    ...body,
    candidates: [{
      ...body.candidates[0],
      action: 'change_strategy',
      strategyId: 'shorten_sentence',
    }],
  };
  assert.throws(() => prepareTeachingChoiceInput(forged), /未注册或未支持的重规划策略/);
  const forgedUnknown = {
    ...body,
    candidates: [{
      ...body.candidates[0],
      action: 'change_strategy',
      strategyId: 'evil_strategy',
    }],
  };
  assert.throws(() => prepareTeachingChoiceInput(forgedUnknown), /未注册或未支持的重规划策略/);

  // 不支持/未匹配的候选不转换；非 change_strategy 不产生候选。
  const paused = evaluateSessionReplan({ lastOutcome: { status: 'interrupted' } });
  assert.deepEqual(buildReplanTeachingCandidates(paused, baseDecision, wordsRef), { candidates: [], strategies: [] });
  assert.deepEqual(buildReplanTeachingCandidates(null, baseDecision, wordsRef), { candidates: [], strategies: [] });
});

test('chooseReplanStrategy：未配置/单候选走规则；模型可选 c2；非法/网络失败回退 c1', async () => {
  const two = advice();
  let fetchCalls = 0;
  const unconfigured = await chooseReplanStrategy({
    advice: two, baseDecision, activityRef: wordsRef, courseContext, ageMonths: 23, configured: false,
    fetchImpl: async () => { fetchCalls += 1; return jsonResponse({ candidateId: 'c2', selectedBy: 'model' }); },
  });
  assert.ok(unconfigured);
  assert.equal(unconfigured.strategyId, 'show_visual_example');
  assert.equal(unconfigured.selection.mode, 'fallback');
  assert.equal(unconfigured.selection.fallbackReason, 'not_configured');
  assert.equal(fetchCalls, 0);

  let sentBody = null;
  const chosen = await chooseReplanStrategy({
    advice: two, baseDecision, activityRef: wordsRef, courseContext, ageMonths: 23, configured: true,
    fetchImpl: async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return jsonResponse({ candidateId: 'c2', selectedBy: 'model', promptVersion: 'replan-p1', model: 'planner-test' });
    },
  });
  assert.ok(chosen);
  assert.equal(chosen.strategyId, 'repeat_same_prompt');
  assert.deepEqual(chosen.candidateStrategyIds, ['show_visual_example', 'repeat_same_prompt']);
  assert.equal(chosen.selection.mode, 'model');
  assert.equal(chosen.selection.chosenCandidateId, 'c2');
  assert.equal(chosen.selection.model, 'planner-test');
  assert.equal(sentBody.candidates.length, 2);
  assert.deepEqual(sentBody.candidates.map((candidate) => candidate.strategyId), ['show_visual_example', 'repeat_same_prompt']);
  assert.doesNotThrow(() => prepareTeachingChoiceInput(sentBody));

  for (const [kind, fetchImpl, expectedReason] of [
    ['invalid', async () => jsonResponse({ candidateId: 'c9', selectedBy: 'model' }), 'invalid_choice_response'],
    ['network', async () => { throw new Error('network down'); }, 'network_error'],
  ]) {
    const result = await chooseReplanStrategy({
      advice: two, baseDecision, activityRef: wordsRef, courseContext, ageMonths: 23, configured: true, fetchImpl,
    });
    assert.ok(result, kind);
    assert.equal(result.strategyId, 'show_visual_example', `${kind} 回退规则首选`);
    assert.equal(result.selection.mode, 'fallback');
    assert.equal(result.selection.fallbackReason, expectedReason);
  }
});

test('chooseReplanStrategy：预算收敛为单候选时不调用模型；无活动/无候选安全返回 null', async () => {
  const one = evaluateSessionReplan({
    lastOutcome: { status: 'incomplete', activityKey: wordsRef.key },
    activityKey: wordsRef.key,
    activityType: 'guided_words',
    repeatCounts: { show_visual_example: 1 },
  });
  assert.deepEqual(one.candidateStrategyIds, ['repeat_same_prompt']);
  let calls = 0;
  const result = await chooseReplanStrategy({
    advice: one, baseDecision, activityRef: wordsRef, courseContext, ageMonths: 23, configured: true,
    fetchImpl: async () => { calls += 1; return jsonResponse({ candidateId: 'c1', selectedBy: 'model' }); },
  });
  assert.ok(result);
  assert.equal(calls, 0, '单候选不再调用模型');
  assert.equal(result.strategyId, 'repeat_same_prompt');
  assert.equal(result.selection.mode, 'rule-only');
  assert.deepEqual(result.selection.candidateIds, ['c1']);

  assert.equal(await chooseReplanStrategy({
    advice: evaluateSessionReplan({}), baseDecision, activityRef: wordsRef, courseContext, ageMonths: 23, configured: true,
  }), null);

  // 防错配/防伪造：activityKey 不匹配或 planned strategy 不得转换（即使调用方绕过引擎直接传入）。
  const mismatch = { ...advice(), activityKey: 'another-activity' };
  assert.deepEqual(buildReplanTeachingCandidates(mismatch, baseDecision, wordsRef), { candidates: [], strategies: [] });
  const forgedAdvice = advice();
  forgedAdvice.candidates = [{
    strategyId: 'guided_choice_2_options',
    label: '二选一',
    expectedEvidence: ['comprehension'],
    maxRepeats: 1,
    reason: 'forged',
  }];
  forgedAdvice.strategyId = 'guided_choice_2_options';
  assert.deepEqual(buildReplanTeachingCandidates(forgedAdvice, baseDecision, wordsRef), { candidates: [], strategies: [] });

  // 实时课只剩 repeat_same_prompt（shorten_sentence 仍是 planned）：单候选规则直出，不调用模型。
  const liveRef = findActivityRef(pkg, 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-live');
  assert.ok(liveRef);
  const liveBase = decideNextTeachingAction({
    course: pkg, progress: createClassroomProgress(pkg), knowledgeStates: [], ageMonths: 23, requestedMode: 'live_dialogue',
  });
  const liveAdvice = evaluateSessionReplan({
    lastOutcome: { status: 'incomplete', activityKey: liveRef.key }, activityKey: liveRef.key,
    activityType: 'live_dialogue', activityTitle: liveRef.activity.title,
  });
  assert.deepEqual(liveAdvice.candidateStrategyIds, ['repeat_same_prompt']);
  let liveCalls = 0;
  const liveChoice = await chooseReplanStrategy({
    advice: liveAdvice, baseDecision: liveBase, activityRef: liveRef,
    courseContext: { ...courseContext, activityKey: liveRef.key }, ageMonths: 23, configured: true,
    fetchImpl: async () => { liveCalls += 1; return jsonResponse({ candidateId: 'c1', selectedBy: 'model' }); },
  });
  assert.ok(liveChoice);
  assert.equal(liveCalls, 0);
  assert.equal(liveChoice.strategyId, 'repeat_same_prompt');
  assert.equal(liveChoice.selection.mode, 'rule-only');
  assert.deepEqual(buildReplanTeachingCandidates(liveAdvice, liveBase, liveRef).candidates[0].decision.expectedEvidence, ['production']);
});
