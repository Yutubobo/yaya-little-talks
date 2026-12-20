import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { completeClassroomActivity, createClassroomProgress } from '../src/lib/classroom.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { MASTERY_POLICY, deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import {
  DEFAULT_SESSION_MINUTES,
  LESSON_ACTION_LABELS,
  LESSON_EVIDENCE_LABELS,
  LESSON_PLAN_VERSION,
  MAX_LESSON_STEPS,
  MAX_SESSION_MINUTES,
  buildLessonPlan,
} from '../src/lib/lessonPlan.ts';
import {
  TEACHING_ORCHESTRATOR_VERSION,
  conceptsForActivityRef,
  decideNextTeachingAction,
  proposeTeachingCandidates,
} from '../src/lib/teachingOrchestrator.ts';

const pkg = createBuiltinCoursePackage();
const refs = flattenCourseActivities(pkg);
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const EXECUTABLE_ACTIONS = new Set(['demonstrate', 'ask', 'guide', 'play', 'review', 'change_strategy', 'advance']);
const EVIDENCE_TYPES = new Set(['exposure', 'participation', 'comprehension', 'production', 'transfer']);
const STEP_FIELDS = [
  'stepId', 'order', 'activityKey', 'unitTitle', 'lessonTitle', 'activityTitle', 'action', 'strategyId',
  'conceptIds', 'objectiveId', 'objective', 'expectedEvidence', 'difficulty', 'rationale', 'evidenceIds', 'readiness',
];
const PLAN_FIELDS = [
  'version', 'schemaVersion', 'planId', 'courseId', 'courseRevision', 'ageMonths', 'generatedAt', 'timeBudgetMs',
  'status', 'focusConceptIds', 'pendingReviewConceptIds', 'pendingDueConceptIds', 'steps', 'completionCriteria', 'policyVersion', 'decisionVersion',
];

function eligible(ref, ageMonths = 23) {
  return ageMonths >= ref.minMonths && ageMonths <= ref.maxMonths;
}

function refByKeyFor(course, key) {
  return flattenCourseActivities(course).find((ref) => ref.key === key) || null;
}

function planInput(overrides = {}) {
  return {
    course: pkg,
    progress: createClassroomProgress(pkg),
    knowledgeStates: [],
    ageMonths: 23,
    sessionMinutes: 8,
    nowMs: NOW,
    ...overrides,
  };
}

function makeState(conceptId, extra = {}) {
  return {
    conceptId,
    masteryEstimate: 0.4,
    confidence: 0.55,
    evidenceCount: 4,
    comprehensionEvidenceCount: 2,
    productionEvidenceCount: 0,
    transferEvidenceCount: 0,
    evidenceIds: [`evidence-${conceptId}`],
    lastEvidenceAt: '2026-12-18T08:00:00.000Z',
    nextReviewAt: null,
    status: 'developing',
    version: 1,
    updatedAt: '2026-12-18T08:00:00.000Z',
    policyVersion: MASTERY_POLICY.version,
    ...extra,
  };
}

function guidedWordsRef(optionId, ageMonths = 23) {
  return refs.find((ref) => ref.activity.type === 'guided_words'
    && eligible(ref, ageMonths)
    && ref.activity.targets.some((target) => target.optionId === optionId))
    || null;
}

// 用真实证据账本派生出两个 needs_review 概念：word:milk 与 word:toy。
function needsReviewStates() {
  const milkRef = guidedWordsRef('milk');
  const toyRef = guidedWordsRef('toy');
  assert.ok(milkRef && toyRef);
  let ledger = emptyEvidenceLedger();
  for (const [ref, targetId, hour] of [[milkRef, 'milk', '08'], [toyRef, 'toy', '09']]) {
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: ref.key, targetId,
      outcome: 'hit', independent: true, supported: false, revealed: false,
    }, new Date(`2026-12-19T${hour}:00:00.000Z`)).ledger;
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: ref.key, targetId,
      outcome: 'miss', independent: false, supported: false, revealed: false,
    }, new Date(`2026-12-19T${hour}:05:00.000Z`)).ledger;
  }
  return deriveKnowledgeStates(ledger);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function assertStepLegal(step, input) {
  const ref = refByKeyFor(input.course, step.activityKey);
  assert.ok(ref, `step 引用的活动必须属于当前课程包: ${step.activityKey}`);
  assert.ok(input.ageMonths >= ref.minMonths && input.ageMonths <= ref.maxMonths, `活动必须适龄: ${step.activityKey}`);
  if (input.requestedMode) assert.equal(ref.activity.type, input.requestedMode, '步骤必须落在家长所选模式内');
  assert.equal(step.unitTitle, ref.unitTitle);
  assert.equal(step.lessonTitle, ref.lessonTitle);
  assert.equal(step.activityTitle, ref.activity.title);
  assert.deepEqual(step.conceptIds, conceptsForActivityRef(ref));
  assert.ok(step.conceptIds.length > 0);
  const courseConcepts = new Set(flattenCourseActivities(input.course).flatMap((item) => conceptsForActivityRef(item)));
  assert.ok(step.conceptIds.every((conceptId) => courseConcepts.has(conceptId)), 'concept 必须来自当前课程包');
  assert.ok(EXECUTABLE_ACTIONS.has(step.action), `步骤不能是 finish/pause: ${step.action}`);
  assert.ok(typeof step.strategyId === 'string' && step.strategyId.length > 0);
  assert.ok(typeof step.objectiveId === 'string' && step.objectiveId.startsWith('objective:'));
  assert.ok(typeof step.objective === 'string' && step.objective.length > 8);
  assert.ok(Array.isArray(step.expectedEvidence) && step.expectedEvidence.length > 0);
  assert.ok(step.expectedEvidence.every((type) => EVIDENCE_TYPES.has(type)));
  assert.ok(['easier', 'same', 'harder'].includes(step.difficulty));
  assert.ok(typeof step.rationale === 'string' && step.rationale.length > 8);
  assert.ok(Array.isArray(step.evidenceIds) && step.evidenceIds.every((id) => typeof id === 'string'));
  assert.ok(step.readiness === 'start_now' || step.readiness === 'after_previous_step');
}

// 统一核对公开契约：字段、规则一致性、候选对齐、不重复、合法性。
function assertPlanEnvelope(plan, input) {
  for (const field of PLAN_FIELDS) assert.ok(field in plan, `plan.${field} 缺失`);
  assert.equal(plan.version, 1);
  assert.equal(plan.schemaVersion, LESSON_PLAN_VERSION);
  assert.equal(plan.courseId, input.course.id);
  assert.equal(plan.courseRevision, input.course.revision);
  assert.equal(plan.ageMonths, input.ageMonths);
  assert.match(plan.planId, /^lp1-[0-9a-z]+-[0-9a-z]{14}$/);
  assert.ok(Number.isInteger(plan.timeBudgetMs) && plan.timeBudgetMs >= 0);
  assert.ok(plan.timeBudgetMs <= MAX_SESSION_MINUTES * 60_000);
  if (typeof input.nowMs === 'number') assert.equal(plan.generatedAt, new Date(input.nowMs).toISOString());
  assert.ok(!Number.isNaN(Date.parse(plan.generatedAt)));
  assert.ok(['planned', 'wrap_up', 'no_content'].includes(plan.status));
  assert.ok(Array.isArray(plan.completionCriteria) && plan.completionCriteria.length > 0);
  assert.ok(plan.completionCriteria.every((criterion) => typeof criterion === 'string' && criterion.length > 10));
  assert.equal(new Set(plan.completionCriteria).size, plan.completionCriteria.length);
  assert.equal(plan.policyVersion, MASTERY_POLICY.version);
  assert.equal(plan.decisionVersion, TEACHING_ORCHESTRATOR_VERSION);
  assert.ok(Array.isArray(plan.focusConceptIds) && plan.focusConceptIds.every((id) => typeof id === 'string'));
  assert.ok(Array.isArray(plan.pendingReviewConceptIds) && plan.pendingReviewConceptIds.every((id) => typeof id === 'string'));
  assert.ok(plan.pendingReviewConceptIds.every((id) => !plan.focusConceptIds.includes(id)));
  assert.equal(new Set(plan.focusConceptIds).size, plan.focusConceptIds.length);
  assert.equal(new Set(plan.pendingReviewConceptIds).size, plan.pendingReviewConceptIds.length);

  const ruleInput = {
    course: input.course,
    progress: input.progress,
    knowledgeStates: input.knowledgeStates,
    ageMonths: input.ageMonths,
    remainingMs: plan.timeBudgetMs,
    nowMs: Date.parse(plan.generatedAt),
    ...(input.requestedMode ? { requestedMode: input.requestedMode } : {}),
  };
  const expected = decideNextTeachingAction(ruleInput);
  assert.equal(plan.policyVersion, expected.policyVersion);
  assert.equal(plan.decisionVersion, expected.decisionVersion);
  if (expected.action === 'finish') assert.equal(plan.status, 'wrap_up');
  else if (expected.action === 'pause') assert.equal(plan.status, 'no_content');
  else assert.equal(plan.status, 'planned');

  assert.equal(plan.steps.length > 0, plan.status === 'planned');
  if (plan.status !== 'planned') {
    assert.deepEqual(plan.steps, []);
    assert.deepEqual(plan.focusConceptIds, []);
    return;
  }

  assert.ok(plan.steps.length >= 1 && plan.steps.length <= MAX_LESSON_STEPS);
  const candidates = proposeTeachingCandidates(ruleInput);
  assert.ok(plan.steps.length <= candidates.length);
  assert.deepEqual(
    plan.steps.map((step) => step.activityKey),
    candidates.slice(0, plan.steps.length).map((candidate) => candidate.decision.activityKey),
    '计划步骤必须按顺序来自规则首选与 proposeTeachingCandidates 的合法候选',
  );
  assert.equal(new Set(plan.steps.map((step) => step.activityKey)).size, plan.steps.length, '步骤活动不能重复');
  assert.equal(new Set(plan.steps.map((step) => `${step.activityKey}|${step.action}`)).size, plan.steps.length, '步骤动作不能重复');
  assert.deepEqual(plan.focusConceptIds, [...new Set(plan.steps.flatMap((step) => step.conceptIds))]);

  plan.steps.forEach((step, index) => {
    assert.equal(step.order, index + 1);
    assert.equal(step.stepId, `${plan.planId}:step-${index + 1}`);
    assert.equal(step.readiness, index === 0 ? 'start_now' : 'after_previous_step');
    for (const field of STEP_FIELDS) assert.ok(field in step, `step.${field} 缺失`);
    const decision = candidates[index].decision;
    assert.equal(step.activityKey, decision.activityKey);
    assert.equal(step.action, decision.action);
    assert.equal(step.strategyId, decision.strategyId);
    assert.equal(step.objectiveId, decision.objectiveId);
    assert.deepEqual(step.expectedEvidence, decision.expectedEvidence);
    assert.equal(step.difficulty, decision.difficulty);
    assert.equal(step.rationale, decision.rationale);
    assert.deepEqual(step.conceptIds, decision.conceptIds);
    assert.deepEqual(step.evidenceIds, decision.evidenceIds);
    assertStepLegal(step, input);
  });
  assert.equal(plan.steps[0].activityKey, expected.activityKey);
  assert.equal(plan.steps[0].action, expected.action);
  assert.equal(plan.steps[0].strategyId, expected.strategyId);
}

test('新学生：首步严格采用规则首选，后续只从合法候选补充为 1–4 条不重复步骤', () => {
  const input = planInput();
  const plan = buildLessonPlan(input);
  assertPlanEnvelope(plan, input);

  const directInput = {
    course: pkg, progress: input.progress, knowledgeStates: [], ageMonths: 23, remainingMs: 8 * 60_000, nowMs: NOW,
  };
  const primary = decideNextTeachingAction(directInput);
  const candidates = proposeTeachingCandidates(directInput);
  assert.equal(primary.action, 'demonstrate');
  assert.equal(primary.strategyId, 'introduce-live');
  assert.equal(plan.status, 'planned');
  assert.equal(plan.steps[0].activityKey, primary.activityKey);
  assert.equal(plan.steps[0].action, 'demonstrate');
  assert.equal(plan.steps[0].strategyId, 'introduce-live');
  assert.equal(plan.steps[0].objectiveId, primary.objectiveId);
  assert.deepEqual(plan.steps[0].expectedEvidence, ['exposure']);
  assert.match(plan.steps[0].objective, /不把这次接触当作理解/);
  assert.ok(candidates.length > 1, '新学生应能从候选补充出多于一步的计划');
  assert.deepEqual(plan.steps.map((step) => step.activityKey), candidates.map((candidate) => candidate.decision.activityKey));
  assert.ok(plan.steps.length >= 2 && plan.steps.length <= MAX_LESSON_STEPS);
  assert.deepEqual(plan.steps.map((step) => step.activityTitle), ['实时对话', '听词点图', '引导共读：Baby Babble']);
  assert.deepEqual(plan.steps.map((step) => step.action), ['demonstrate', 'play', 'ask']);
  assert.equal(plan.steps[0].readiness, 'start_now');
  assert.ok(plan.steps.slice(1).every((step) => step.readiness === 'after_previous_step'));
  assert.equal(new Set(plan.steps.map((step) => step.stepId)).size, plan.steps.length);
  // 新学生第一步只要求实时曝光（实时课没有三选一独立理解/参与通道），第二步才要求独立理解。
  assert.match(plan.completionCriteria.join('\n'), /不构成理解或掌握证据/);
  assert.match(plan.completionCriteria.join('\n'), /独立理解证据/);
});

test('needs_review 优先：所有步骤都只能是复习，绝不为凑步骤输出自然推进或绕过候选边界', () => {
  const states = needsReviewStates();
  const milk = states.find((state) => state.conceptId === 'word:milk');
  const toy = states.find((state) => state.conceptId === 'word:toy');
  assert.equal(milk?.status, 'needs_review');
  assert.equal(toy?.status, 'needs_review');

  const input = planInput({ knowledgeStates: states });
  const plan = buildLessonPlan(input);
  assertPlanEnvelope(plan, input);
  const direct = decideNextTeachingAction({
    course: pkg, progress: input.progress, knowledgeStates: states, ageMonths: 23, remainingMs: 480_000, nowMs: NOW,
  });
  assert.equal(direct.action, 'review');
  assert.equal(direct.strategyId, 'review-needs');
  assert.equal(plan.status, 'planned');
  assert.equal(plan.steps[0].activityKey, direct.activityKey);
  assert.equal(plan.steps.length, 2, '两个 needs_review 概念各对应一个合法复习候选');
  assert.ok(plan.steps.every((step) => step.action === 'review' && step.strategyId === 'review-needs'));
  assert.ok(plan.steps.every((step) => refByKeyFor(pkg, step.activityKey).activity.type === 'guided_words'));
  assert.ok(!plan.steps.some((step) => ['introduce-live', 'guided-word-introduce', 'guided-word-practice', 'guided-reading'].includes(step.strategyId)));
  assert.ok(plan.steps.some((step) => step.conceptIds.includes('word:milk')));
  assert.ok(plan.steps.some((step) => step.conceptIds.includes('word:toy')));
  assert.deepEqual(new Set(plan.steps.map((step) => step.activityKey)), new Set([guidedWordsRef('milk').key, guidedWordsRef('toy').key]));
  assert.ok(plan.focusConceptIds.includes('word:milk'));
  assert.ok(plan.focusConceptIds.includes('word:toy'));
  assert.deepEqual(plan.pendingReviewConceptIds, []);
  assert.ok(plan.steps.every((step) => step.evidenceIds.length > 0), '复习步骤应能追溯到已有证据');
  assert.ok(plan.steps.every((step) => step.evidenceIds.some((id) => id.endsWith(':comprehension'))));

  const criteria = plan.completionCriteria.join('\n');
  assert.match(criteria, /需要再复习优先（needs_review）/);
  assert.match(criteria, /不允许用自然活动或模型选择绕过/);
  assert.match(criteria, /未取得则 milk 继续保持 needs_review 优先/);
  assert.match(criteria, /未取得则 toy 继续保持 needs_review 优先/);
  assert.match(plan.steps[0].objective, /先复习 milk/);
  assert.match(plan.steps[1].objective, /先复习 toy/);

  // 家长指定 guided_words 时，候选也只能是复习候选。
  const guidedInput = planInput({ knowledgeStates: states, requestedMode: 'guided_words' });
  const guidedPlan = buildLessonPlan(guidedInput);
  assertPlanEnvelope(guidedPlan, guidedInput);
  assert.equal(guidedPlan.steps.length, 2);
  assert.ok(guidedPlan.steps.every((step) => step.action === 'review' && step.strategyId === 'review-needs'));
});

test('家长模式与 needs_review 边界：模式内没有复习活动时如实标注 pendingReview，不偷偷塞入复习或换模式', () => {
  const states = needsReviewStates();
  const input = planInput({ knowledgeStates: states, requestedMode: 'live_dialogue' });
  const plan = buildLessonPlan(input);
  assertPlanEnvelope(plan, input);
  assert.equal(plan.status, 'planned');
  assert.equal(plan.steps.length, 1, '家长选定模式时只保留该模式的规则首选，不自动补其他模式');
  assert.equal(plan.steps[0].activityKey, refs.find((ref) => ref.activity.type === 'live_dialogue' && eligible(ref, 23)).key);
  assert.equal(plan.steps[0].action, 'demonstrate');
  assert.equal(plan.steps[0].strategyId, 'introduce-live');
  assert.ok(plan.steps.every((step) => refByKeyFor(pkg, step.activityKey).activity.type === 'live_dialogue'));
  assert.deepEqual(plan.pendingReviewConceptIds.sort(), ['word:milk', 'word:toy']);
  assert.ok(!plan.focusConceptIds.includes('word:milk'));
  assert.ok(!plan.focusConceptIds.includes('word:toy'));
  const criteria = plan.completionCriteria.join('\n');
  assert.match(criteria, /仍有需要再复习的概念未被本计划覆盖：word:milk、word:toy/);
  assert.match(criteria, /不会绕过家长所选模式偷偷加回/);
  assert.match(criteria, /本计划不把它们视为已复习/);
});

test('所有适龄活动体验完：不宣布结束或掌握，而是生成一条 review-all-experienced 短复习', () => {
  let progress = createClassroomProgress(pkg);
  const eligibleRefs = refs.filter((ref) => eligible(ref, 23));
  eligibleRefs.forEach((ref, index) => {
    progress = completeClassroomActivity(progress, pkg, ref.key, new Date(Date.UTC(2026, 11, 19, 1, index)), 23);
  });
  assert.ok(eligibleRefs.length > 0);
  assert.ok(eligibleRefs.every((ref) => progress.activities[ref.key]?.status === 'completed'));
  assert.equal(progress.activeKey, null);

  const input = planInput({ progress });
  const plan = buildLessonPlan(input);
  assertPlanEnvelope(plan, input);
  const direct = decideNextTeachingAction({
    course: pkg, progress, knowledgeStates: [], ageMonths: 23, remainingMs: 480_000, nowMs: NOW,
  });
  assert.equal(direct.action, 'review');
  assert.equal(direct.strategyId, 'review-all-experienced');
  assert.equal(plan.status, 'planned');
  assert.equal(plan.steps.length, 1, '全部体验完只给短复习，不编造额外活动');
  assert.equal(plan.steps[0].activityKey, direct.activityKey);
  assert.equal(plan.steps[0].action, 'review');
  assert.equal(plan.steps[0].strategyId, 'review-all-experienced');
  assert.deepEqual(plan.steps[0].expectedEvidence, ['exposure']);
  assert.match(plan.steps[0].rationale, /证据不足时仍保持不确定/);
  const criteria = plan.completionCriteria.join('\n');
  assert.match(criteria, /所有活动都已体验/);
  assert.match(criteria, /不把“体验完”当作掌握或课程结束/);
  assert.match(criteria, /不因“都体验过”升级为掌握/);
  assert.match(criteria, /不宣布掌握/);
});

test('时间预算：sessionMinutes 决定 timeBudgetMs，剩余不足 1 分钟与规则一致返回 wrap_up', () => {
  const defaultInput = planInput();
  delete defaultInput.sessionMinutes;
  const defaultPlan = buildLessonPlan(defaultInput);
  assertPlanEnvelope(defaultPlan, defaultInput);
  assert.equal(defaultPlan.timeBudgetMs, DEFAULT_SESSION_MINUTES * 60_000);
  assert.equal(defaultPlan.timeBudgetMs, 480_000);
  assert.equal(defaultPlan.status, 'planned');

  for (const [sessionMinutes, expectedBudget] of [[4, 240_000], [8, 480_000], [12, 720_000]]) {
    const input = planInput({ sessionMinutes });
    const plan = buildLessonPlan(input);
    assertPlanEnvelope(plan, input);
    assert.equal(plan.timeBudgetMs, expectedBudget);
    assert.equal(plan.status, 'planned');
  }

  const shortInput = planInput({ sessionMinutes: 0.5 });
  const shortPlan = buildLessonPlan(shortInput);
  assertPlanEnvelope(shortPlan, shortInput);
  assert.equal(shortPlan.status, 'wrap_up');
  assert.equal(shortPlan.timeBudgetMs, 30_000);
  assert.equal(shortPlan.steps.length, 0);
  assert.equal(shortPlan.focusConceptIds.length, 0);
  assert.equal(shortPlan.generatedAt, new Date(NOW).toISOString());
  assert.match(shortPlan.completionCriteria.join('\n'), /不足 1 分钟，按规则温和收尾，不开启新的教学目标/);
  assert.match(shortPlan.completionCriteria.join('\n'), /收尾不是学习达标/);
  const finishing = decideNextTeachingAction({
    course: pkg, progress: shortInput.progress, knowledgeStates: [], ageMonths: 23, remainingMs: 30_000, nowMs: NOW,
  });
  assert.equal(finishing.action, 'finish');
  assert.equal(shortPlan.decisionVersion, finishing.decisionVersion);

  // 恰好 1 分钟仍可开始（规则是 < 60000 才 finish）。
  const exactlyOne = planInput({ sessionMinutes: 1 });
  const onePlan = buildLessonPlan(exactlyOne);
  assertPlanEnvelope(onePlan, exactlyOne);
  assert.equal(onePlan.timeBudgetMs, 60_000);
  assert.equal(onePlan.status, 'planned');
  assert.ok(onePlan.steps.length >= 1);

  // 显式 remainingMs 可收紧预算；比 sessionMinutes 更宽时仍被 sessionMinutes 封顶。
  const remainingShortInput = planInput({ remainingMs: 30_000 });
  const remainingShort = buildLessonPlan(remainingShortInput);
  assertPlanEnvelope(remainingShort, remainingShortInput);
  assert.equal(remainingShort.status, 'wrap_up');
  assert.equal(remainingShort.timeBudgetMs, 30_000);
  assert.equal(remainingShort.steps.length, 0);

  const remainingEdge = planInput({ remainingMs: 60_000 });
  const remainingEdgePlan = buildLessonPlan(remainingEdge);
  assertPlanEnvelope(remainingEdgePlan, remainingEdge);
  assert.equal(remainingEdgePlan.timeBudgetMs, 60_000);
  assert.equal(remainingEdgePlan.status, 'planned');

  const cappedInput = planInput({ sessionMinutes: 4, remainingMs: 999_000 });
  const capped = buildLessonPlan(cappedInput);
  assertPlanEnvelope(capped, cappedInput);
  assert.equal(capped.timeBudgetMs, 240_000);
  // 只传 remainingMs 时直接采用它（同样限制在 0–120 分钟），不会被缺省的 8 分钟误封顶。
  const remainingOnlyInput = planInput();
  delete remainingOnlyInput.sessionMinutes;
  remainingOnlyInput.remainingMs = 12 * 60_000;
  const remainingOnly = buildLessonPlan(remainingOnlyInput);
  assertPlanEnvelope(remainingOnly, remainingOnlyInput);
  assert.equal(remainingOnly.timeBudgetMs, 720_000);
  assert.equal(remainingOnly.status, 'planned');

  // 非法/越界 sessionMinutes：NaN 回落缺省，负数收到 0（wrap_up），过大封顶 120 分钟。
  const nanPlan = buildLessonPlan(planInput({ sessionMinutes: Number.NaN }));
  assert.equal(nanPlan.timeBudgetMs, 480_000);
  assert.equal(nanPlan.status, 'planned');
  const negativePlan = buildLessonPlan(planInput({ sessionMinutes: -5 }));
  assert.equal(negativePlan.timeBudgetMs, 0);
  assert.equal(negativePlan.status, 'wrap_up');
  const hugePlan = buildLessonPlan(planInput({ sessionMinutes: 999 }));
  assert.equal(hugePlan.timeBudgetMs, MAX_SESSION_MINUTES * 60_000);
  assert.equal(hugePlan.status, 'planned');
  const nanRemainingPlan = buildLessonPlan(planInput({ remainingMs: Number.NaN }));
  assert.equal(nanRemainingPlan.timeBudgetMs, 480_000);

  // 时间边界优先于“无适龄内容”，与规则顺序一致。
  const lowAndEmptyInput = planInput({ ageMonths: 40, sessionMinutes: 0.5 });
  const lowAndEmpty = buildLessonPlan(lowAndEmptyInput);
  assertPlanEnvelope(lowAndEmpty, lowAndEmptyInput);
  assert.equal(lowAndEmpty.status, 'wrap_up');
});

test('没有适龄活动或所选模式不可用：no_content、steps 为空，不编造也不偷偷换模式', () => {
  const noContentInput = planInput({ ageMonths: 40 });
  const noContent = buildLessonPlan(noContentInput);
  assertPlanEnvelope(noContent, noContentInput);
  assert.equal(noContent.status, 'no_content');
  assert.deepEqual(noContent.steps, []);
  assert.deepEqual(noContent.focusConceptIds, []);
  assert.match(noContent.completionCriteria.join('\n'), /没有可执行的适龄活动/);
  assert.match(noContent.completionCriteria.join('\n'), /不编造活动、概念或动作/);
  assert.match(noContent.completionCriteria.join('\n'), /暂停不是学习达标/);
  const noEligible = decideNextTeachingAction({
    course: pkg, progress: noContentInput.progress, knowledgeStates: [], ageMonths: 40, remainingMs: 480_000, nowMs: NOW,
  });
  assert.equal(noEligible.action, 'pause');
  assert.equal(noEligible.activityKey, null);
  assert.equal(noContent.decisionVersion, noEligible.decisionVersion);

  // 仅剩 live 活动的课程包 + 家长指定 guided_words：规则 pause，计划不得回退到 live。
  const liveOnly = structuredClone(pkg);
  for (const unit of liveOnly.units) {
    for (const lesson of unit.lessons) lesson.activities = lesson.activities.filter((activity) => activity.type === 'live_dialogue');
  }
  liveOnly.units = liveOnly.units.filter((unit) => unit.lessons.some((lesson) => lesson.activities.length > 0));
  const modeInput = {
    course: liveOnly,
    progress: createClassroomProgress(liveOnly),
    knowledgeStates: [],
    ageMonths: 23,
    requestedMode: 'guided_words',
    sessionMinutes: 8,
    nowMs: NOW,
  };
  const modePlan = buildLessonPlan(modeInput);
  assertPlanEnvelope(modePlan, modeInput);
  assert.equal(modePlan.status, 'no_content');
  assert.deepEqual(modePlan.steps, []);
  const criteria = modePlan.completionCriteria.join('\n');
  assert.match(criteria, /所选模式（guided_words）在当前课程包里没有可用活动/);
  assert.match(criteria, /不偷偷回退到其他模式/);
  assert.match(criteria, /不编造替代内容/);
  const unavailable = decideNextTeachingAction({
    course: liveOnly, progress: modeInput.progress, knowledgeStates: [], ageMonths: 23,
    requestedMode: 'guided_words', remainingMs: 480_000, nowMs: NOW,
  });
  assert.equal(unavailable.action, 'pause');
  assert.equal(unavailable.strategyId, 'mode-unavailable');
  assert.equal(modePlan.steps.length, 0);
  assert.ok(!modePlan.completionCriteria.some((criterion) => /http|TODO|待补充/.test(criterion)));
});

test('确定性：相同输入与 nowMs 得到相同 plan；nowMs/sessionMinutes/进度改变会改变 planId', () => {
  const input = planInput();
  const first = buildLessonPlan(input);
  const second = buildLessonPlan({
    ...input,
    course: structuredClone(input.course),
    progress: structuredClone(input.progress),
    knowledgeStates: [...input.knowledgeStates],
  });
  assert.deepEqual(second, first);
  assert.equal(second.planId, first.planId);
  assert.equal(second.steps[0].stepId, first.steps[0].stepId);

  // knowledgeStates 顺序不影响计划（内部按 conceptId 归一化指纹，规则排序也是确定的）。
  const reviewStates = needsReviewStates();
  const ordered = buildLessonPlan(planInput({ knowledgeStates: reviewStates }));
  const reversed = buildLessonPlan(planInput({ knowledgeStates: [...reviewStates].reverse() }));
  assert.equal(reversed.planId, ordered.planId);
  assert.deepEqual(reversed.steps, ordered.steps);
  assert.deepEqual(reversed.completionCriteria, ordered.completionCriteria);

  // 改 nowMs：生成时间与 planId 变，步骤内容（除随 planId 的 stepId）不变。
  const later = buildLessonPlan({ ...input, nowMs: NOW + 1_234 });
  assert.notEqual(later.planId, first.planId);
  assert.equal(later.generatedAt, new Date(NOW + 1_234).toISOString());
  const stripIds = (plan) => plan.steps.map(({ stepId, ...rest }) => rest);
  assert.deepEqual(stripIds(later), stripIds(first));

  // 改 sessionMinutes：预算与 planId 变。
  const longer = buildLessonPlan({ ...input, sessionMinutes: 12 });
  assert.equal(longer.timeBudgetMs, 720_000);
  assert.notEqual(longer.planId, first.planId);

  // 改课堂进度：planId 变。
  const progressed = completeClassroomActivity(
    input.progress, pkg, first.steps[0].activityKey, new Date(NOW + 5000), 23,
  );
  const afterProgress = buildLessonPlan({ ...input, progress: progressed });
  assert.notEqual(afterProgress.planId, first.planId);

  // nowMs 缺省时使用 Date.now()；测试里用固定桩保证可复现。
  const originalNow = Date.now;
  const frozenNow = Date.parse('2026-12-21T01:02:03.004Z');
  Date.now = () => frozenNow;
  try {
    const implicitInput = planInput();
    delete implicitInput.nowMs;
    const implicit = buildLessonPlan(implicitInput);
    assert.equal(implicit.generatedAt, '2026-12-21T01:02:03.004Z');
    const explicit = buildLessonPlan({ ...implicitInput, nowMs: frozenNow });
    assert.deepEqual(implicit, explicit);
  } finally {
    Date.now = originalNow;
  }
});

test('plan 字段、planId 与可核验证据标准完整（独立理解、曝光不算、needs_review、不能由模型宣布掌握）', () => {
  const input = planInput();
  const plan = buildLessonPlan(input);
  assertPlanEnvelope(plan, input);
  for (const field of PLAN_FIELDS) assert.ok(field in plan);
  for (const field of STEP_FIELDS) assert.ok(field in plan.steps[0]);
  assert.equal(plan.schemaVersion, LESSON_PLAN_VERSION);
  assert.equal(plan.version, 1);
  assert.equal(plan.policyVersion, MASTERY_POLICY.version);
  assert.equal(plan.decisionVersion, TEACHING_ORCHESTRATOR_VERSION);
  assert.equal(plan.generatedAt, new Date(NOW).toISOString());
  assert.equal(plan.timeBudgetMs, 480_000);
  assert.match(plan.planId, /^lp1-[0-9a-z]+-[0-9a-z]{14}$/);
  assert.ok(plan.planId.includes(NOW.toString(36)));
  assert.equal(plan.steps[0].objectiveId, `objective:${plan.steps[0].activityKey}`);
  assert.ok(plan.steps.every((step) => typeof LESSON_ACTION_LABELS[step.action] === 'string' && LESSON_ACTION_LABELS[step.action].length > 0));
  assert.ok(plan.steps.every((step) => step.expectedEvidence.every((type) => typeof LESSON_EVIDENCE_LABELS[type] === 'string')));
  assert.equal(LESSON_EVIDENCE_LABELS.comprehension, '独立理解');
  assert.equal(LESSON_EVIDENCE_LABELS.exposure, '曝光');
  assert.equal(LESSON_ACTION_LABELS.review, '复习');
  assert.equal(LESSON_ACTION_LABELS.finish, '收尾');
  for (const step of plan.steps) {
    assert.ok(step.objective.length > 8);
    assert.ok(step.rationale.length > 8);
    assert.ok(step.expectedEvidence.length > 0);
    assert.ok(step.evidenceIds.length === 0, '新学生还没有历史证据');
  }

  const criteria = plan.completionCriteria.join('\n');
  assert.match(criteria, /independent=true/);
  assert.match(criteria, /未 supported\/revealed/);
  assert.match(criteria, /曝光、参与、提示后命中或家长口头反馈不算/);
  assert.match(criteria, /只完成阅读不算/);
  assert.match(criteria, /不构成理解或掌握证据/);
  assert.match(criteria, /达成标准按证据而不是按钮/);
  assert.match(criteria, /前一步未达成时，不把后续步骤当作已经完成/);
  assert.match(criteria, /本计划不宣布掌握/);
  assert.match(criteria, /模型判断都不算掌握/);
  assert.match(criteria, /家长口头反馈或模型判断都不算掌握/);
  assert.match(criteria, new RegExp(`只有 ${MASTERY_POLICY.version}`));
  assert.match(criteria, new RegExp(`不少于 ${MASTERY_POLICY.minSuccessfulComprehensions} 次`));
  assert.match(criteria, new RegExp(`不少于 ${MASTERY_POLICY.minContexts} 个不同场景`));
  assert.match(criteria, new RegExp(`不少于 ${MASTERY_POLICY.minDays} 天`));
  assert.match(criteria, new RegExp(`置信度不低于 ${MASTERY_POLICY.minConfidence}`));
  assert.match(criteria, /likely_mastered/);
  assert.match(criteria, /停止条件/);
  assert.match(criteria, /decideNextTeachingAction/);
  assert.match(criteria, /不得为了凑步骤而跳过复习或强行推进/);
  // 证据标准不是泛泛的“完成活动/表现良好”。
  assert.ok(!/表现良好|掌握良好|全部学会|已经掌握|已掌握/.test(criteria.replace(/不宣布掌握|不把[^。]*掌握|可能为 likely_mastered/g, '')));
  assert.ok(plan.steps.some((step) => step.expectedEvidence.includes('comprehension')));
  assert.ok(plan.steps[0].expectedEvidence.includes('exposure'));
});

test('到期复习（review-due）经由 nowMs 生效：先复习、不推进，未到期时不打扰自然推进', () => {
  const states = [makeState('word:milk', { status: 'developing', evidenceCount: 3, nextReviewAt: '2026-12-20T08:00:00.000Z' })];
  const dueAt = Date.parse('2026-12-20T09:00:00.000Z');
  const dueInput = planInput({ knowledgeStates: states, requestedMode: 'guided_words', nowMs: dueAt });
  const duePlan = buildLessonPlan(dueInput);
  assertPlanEnvelope(duePlan, dueInput);
  const direct = decideNextTeachingAction({
    course: pkg, progress: dueInput.progress, knowledgeStates: states, ageMonths: 23,
    remainingMs: 480_000, requestedMode: 'guided_words', nowMs: dueAt,
  });
  assert.equal(direct.action, 'review');
  assert.equal(direct.strategyId, 'review-due');
  assert.equal(duePlan.status, 'planned');
  assert.equal(duePlan.steps.length, 1);
  assert.equal(duePlan.steps[0].activityKey, direct.activityKey);
  assert.equal(duePlan.steps[0].action, 'review');
  assert.equal(duePlan.steps[0].strategyId, 'review-due');
  assert.match(duePlan.steps[0].objective, /先完成到期复习/);
  assert.match(duePlan.steps[0].objective, /回访 milk/);
  const dueCriteria = duePlan.completionCriteria.join('\n');
  assert.match(dueCriteria, /到期复习优先（review-due）/);
  assert.match(dueCriteria, /必须先完成 word:milk 的到期复习步骤/);
  assert.match(dueCriteria, /到期本身不代表遗忘或掌握/);
  assert.match(dueCriteria, /不因“到期”直接宣布掌握/);

  // 未到期：规则自然进入 guided_words 练习，计划中不出现 review-due。
  const beforeAt = Date.parse('2026-12-20T07:59:59.000Z');
  const beforeInput = { ...dueInput, nowMs: beforeAt };
  const before = buildLessonPlan(beforeInput);
  assertPlanEnvelope(before, beforeInput);
  assert.equal(before.status, 'planned');
  assert.ok(before.steps.every((step) => step.strategyId !== 'review-due' && step.action !== 'review'));
  assert.equal(before.steps[0].action, 'guide');
  assert.equal(before.steps[0].strategyId, 'guided-word-practice');
  assert.equal(before.steps[0].activityKey, guidedWordsRef('milk').key);
  assert.ok(before.steps.every((step) => refByKeyFor(pkg, step.activityKey).activity.type === 'guided_words'));
  assert.notEqual(before.planId, duePlan.planId);
});

test('复习候选超过 4 条时截断为 4 条；未覆盖的 needs_review 如实列为 pending，不冒充已复习', () => {
  const bookRefs = refs.filter((ref) => ref.activity.type === 'guided_reading' && eligible(ref, 23));
  assert.ok(bookRefs.length >= MAX_LESSON_STEPS);
  const states = bookRefs.slice(0, MAX_LESSON_STEPS).map((ref, index) => makeState(conceptsForActivityRef(ref)[0], {
    status: 'needs_review', evidenceCount: 10 - index, nextReviewAt: null,
  }));
  states.push(makeState('word:milk', { status: 'needs_review', evidenceCount: 6, nextReviewAt: null }));
  states.push(makeState('word:toy', { status: 'needs_review', evidenceCount: 5, nextReviewAt: null }));

  const input = planInput({ knowledgeStates: states });
  const plan = buildLessonPlan(input);
  assertPlanEnvelope(plan, input);
  assert.equal(plan.status, 'planned');
  assert.equal(plan.steps.length, MAX_LESSON_STEPS);
  assert.equal(plan.steps.length, 4);
  assert.ok(plan.steps.every((step) => step.action === 'review' && step.strategyId === 'review-needs'));
  assert.ok(plan.steps.every((step) => refByKeyFor(pkg, step.activityKey).activity.type === 'guided_reading'));
  assert.equal(new Set(plan.steps.map((step) => step.activityKey)).size, plan.steps.length);
  assert.deepEqual(plan.pendingReviewConceptIds, ['word:milk', 'word:toy']);
  assert.ok(plan.pendingReviewConceptIds.every((id) => !plan.focusConceptIds.includes(id)));
  const criteria = plan.completionCriteria.join('\n');
  assert.match(criteria, /超出 4 步上限/);
  assert.match(criteria, /word:milk、word:toy/);
  assert.match(criteria, /不把它们视为已复习/);
});

test('多个月龄：所有步骤的活动与概念都来自当前课程包、适龄，且 focusConceptIds 是步骤概念的并集', () => {
  const courseConcepts = new Set(refs.flatMap((ref) => conceptsForActivityRef(ref)));
  for (const ageMonths of [23, 24, 25, 26, 27, 29, 30, 36]) {
    const input = planInput({ ageMonths });
    const plan = buildLessonPlan(input);
    assertPlanEnvelope(plan, input);
    assert.equal(plan.status, 'planned', `${ageMonths} 月龄应有适龄活动`);
    assert.ok(plan.steps.length >= 1 && plan.steps.length <= MAX_LESSON_STEPS);
    for (const step of plan.steps) {
      const ref = refByKeyFor(pkg, step.activityKey);
      assert.ok(ref, `活动必须属于当前课程包: ${step.activityKey}`);
      assert.equal(step.unitTitle, ref.unitTitle);
      assert.equal(step.lessonTitle, ref.lessonTitle);
      assert.equal(step.activityTitle, ref.activity.title);
      assert.ok(ageMonths >= ref.minMonths && ageMonths <= ref.maxMonths, `${step.activityKey} 不适龄 ${ageMonths}`);
      assert.deepEqual(step.conceptIds, conceptsForActivityRef(ref));
      assert.ok(step.conceptIds.every((conceptId) => courseConcepts.has(conceptId)));
    }
    assert.deepEqual(plan.focusConceptIds, [...new Set(plan.steps.flatMap((step) => step.conceptIds))]);
    assert.ok(plan.focusConceptIds.every((conceptId) => courseConcepts.has(conceptId)));
  }
  for (const ageMonths of [22, 40]) {
    const input = planInput({ ageMonths });
    const plan = buildLessonPlan(input);
    assertPlanEnvelope(plan, input);
    assert.equal(plan.status, 'no_content', `${ageMonths} 月龄没有适龄活动`);
    assert.deepEqual(plan.steps, []);
    assert.deepEqual(plan.focusConceptIds, []);
  }
});

test('家长指定模式：只在该模式内补步骤；proposeTeachingCandidates 无分歧时只排规则首选一步', () => {
  const expected = {
    live_dialogue: { action: 'demonstrate', strategyId: 'introduce-live' },
    guided_words: { action: 'play', strategyId: 'guided-word-introduce' },
    guided_reading: { action: 'ask', strategyId: 'guided-reading' },
  };
  for (const [requestedMode, expectedStep] of Object.entries(expected)) {
    const input = planInput({ requestedMode });
    const plan = buildLessonPlan(input);
    assertPlanEnvelope(plan, input);
    assert.equal(plan.status, 'planned');
    assert.equal(plan.steps.length, 1);
    assert.equal(plan.steps[0].action, expectedStep.action);
    assert.equal(plan.steps[0].strategyId, expectedStep.strategyId);
    assert.equal(refByKeyFor(pkg, plan.steps[0].activityKey).activity.type, requestedMode);
    assert.equal(plan.steps[0].readiness, 'start_now');
  }
});

test('纯函数：冻结输入也能构建，且不修改 course/progress/knowledgeStates/调用参数', () => {
  const states = needsReviewStates();
  const progress = createClassroomProgress(pkg);
  const input = {
    course: pkg,
    progress,
    knowledgeStates: states,
    ageMonths: 23,
    sessionMinutes: 8,
    nowMs: NOW,
    requestedMode: undefined,
  };
  const snapshot = structuredClone({
    course: pkg, progress, knowledgeStates: states, ageMonths: 23, sessionMinutes: 8, nowMs: NOW,
  });
  deepFreeze(input);

  const plan = buildLessonPlan(input);
  assert.equal(plan.status, 'planned');
  assert.ok(plan.steps.length > 0);
  assert.deepEqual({
    course: input.course,
    progress: input.progress,
    knowledgeStates: input.knowledgeStates,
    ageMonths: input.ageMonths,
    sessionMinutes: input.sessionMinutes,
    nowMs: input.nowMs,
  }, snapshot);

  // 返回的数组/对象不是输入数组的别名，修改计划不会污染输入。
  plan.steps[0].conceptIds.push('word:injected');
  plan.steps[0].evidenceIds.push('injected');
  plan.completionCriteria.push('injected');
  plan.focusConceptIds.push('injected');
  assert.ok(!input.knowledgeStates.some((state) => state.conceptId === 'word:injected'));
  assert.ok(!input.knowledgeStates.some((state) => state.evidenceIds.includes('injected')));
  assert.equal(JSON.stringify(input.course), JSON.stringify(snapshot.course));
  assert.equal(JSON.stringify(input.progress), JSON.stringify(snapshot.progress));

  // 再次调用仍得到与第一次相同（忽略刚手工改过的计划）的计划。
  const again = buildLessonPlan(input);
  assert.equal(again.planId, plan.planId);
  assert.equal(again.status, 'planned');
  assert.ok(!again.steps[0].conceptIds.includes('word:injected'));
});

test('只走本地规则：构建计划不调用 fetch / 网络或模型', () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => {
    calls += 1;
    return Promise.reject(new Error('buildLessonPlan 不应发起网络请求'));
  };
  try {
    const plan = buildLessonPlan(planInput({ knowledgeStates: needsReviewStates() }));
    assert.equal(plan.status, 'planned');
    assert.ok(plan.steps.length >= 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
});

test('期望证据必须能由活动类型真实产出：实时首步不能要求不存在的参与/理解证据', () => {
  const channels = {
    live_dialogue: ['exposure', 'production'],
    guided_words: ['exposure', 'participation', 'comprehension', 'transfer'],
    guided_reading: ['exposure', 'participation', 'comprehension', 'transfer'],
  };
  const plan = buildLessonPlan(planInput());
  for (const step of plan.steps) {
    const ref = refs.find((item) => item.key === step.activityKey);
    assert.ok(ref, `步骤活动必须存在：${step.activityKey}`);
    assert.ok(step.expectedEvidence.length > 0);
    assert.ok(step.expectedEvidence.every((type) => channels[ref.activity.type].includes(type)), `${ref.activity.type} 产不出 ${step.expectedEvidence}`);
  }
  assert.equal(plan.steps[0].strategyId, 'introduce-live');
  assert.deepEqual(plan.steps[0].expectedEvidence, ['exposure']);
  const criteria = plan.completionCriteria.join('\n');
  assert.match(criteria, /步骤 1「实时对话」.*至少 1 次曝光/);
  assert.doesNotMatch(criteria, /步骤 1「实时对话」.*独立理解证据/);
  assert.doesNotMatch(criteria, /步骤 1「实时对话」.*参与/);
});

test('全部体验完后的实时短复习只要求曝光，不再错误要求独立理解', () => {
  let progress = createClassroomProgress(pkg);
  const eligibleRefs = refs.filter((ref) => eligible(ref, 23));
  eligibleRefs.forEach((ref, index) => {
    progress = completeClassroomActivity(progress, pkg, ref.key, new Date(Date.UTC(2026, 11, 19, 1, index)), 23);
  });
  const plan = buildLessonPlan(planInput({ progress }));
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].strategyId, 'review-all-experienced');
  assert.deepEqual(plan.steps[0].expectedEvidence, ['exposure']);
  assert.match(plan.completionCriteria.join('\n'), /实时课没有独立理解点选通道/);
  assert.match(plan.completionCriteria.join('\n'), /不因“都体验过”升级为掌握/);
});

test('当前模式无法覆盖的到期概念进入 pendingDueConceptIds 并写入完成标准，不冒充已复习', () => {
  const missingConcepts = ['word:missing-a', 'word:missing-b', 'word:missing-c'];
  const knowledgeStates = missingConcepts.map((conceptId, index) => ({
    conceptId,
    masteryEstimate: 0.4,
    confidence: 0.55,
    evidenceCount: 3,
    comprehensionEvidenceCount: 2,
    productionEvidenceCount: 0,
    transferEvidenceCount: 0,
    evidenceIds: [`due-${index}`],
    lastEvidenceAt: '2026-12-18T08:00:00.000Z',
    nextReviewAt: '2026-12-19T08:00:00.000Z',
    status: 'developing',
    version: 1,
    updatedAt: '2026-12-18T08:00:00.000Z',
    policyVersion: 'yaya-learning-policy-v1',
  }));
  const plan = buildLessonPlan(planInput({ knowledgeStates, requestedMode: 'guided_words' }));
  assert.equal(plan.status, 'planned');
  assert.ok(plan.steps.length >= 1);
  const covered = new Set(plan.steps.flatMap((step) => step.conceptIds));
  assert.deepEqual(plan.pendingDueConceptIds, missingConcepts);
  assert.ok(plan.pendingDueConceptIds.every((conceptId) => !covered.has(conceptId)));
  assert.deepEqual(plan.pendingReviewConceptIds, []);
  assert.match(plan.completionCriteria.join('\n'), /已到期的复习概念未被本计划覆盖/);
  assert.match(plan.completionCriteria.join('\n'), /word:missing-a/);
});
