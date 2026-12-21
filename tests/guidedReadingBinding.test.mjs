import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { buildLessonPlan } from '../src/lib/lessonPlan.ts';
import { lessonPlanRefForActivity } from '../src/lib/lessonPlanHistory.ts';
import { conceptsForActivityRef, decideNextTeachingAction, proposeTeachingCandidates } from '../src/lib/teachingOrchestrator.ts';
import { MASTERY_POLICY } from '../src/lib/learningEvidence.ts';

const pkg = createBuiltinCoursePackage();
const refs = flattenCourseActivities(pkg);
const readingRefs = refs.filter((ref) => ref.activity.type === 'guided_reading');
const wordsRef = refs.find((ref) => ref.activity.type === 'guided_words');
const progress = createClassroomProgress(pkg);
const NOW_MS = Date.parse('2026-12-21T12:00:00.000Z');

function input(overrides = {}) {
  return {
    course: pkg,
    progress,
    knowledgeStates: [],
    ageMonths: 23,
    nowMs: NOW_MS,
    ...overrides,
  };
}

test('preferredActivityKey：家长选定的绘本活动在模式池内优先，不匹配/无效时回到规则顺序', () => {
  assert.ok(readingRefs.length >= 2, '内置课程应有多个引导共读活动');
  const baseline = decideNextTeachingAction(input({ requestedMode: 'guided_reading' }));
  assert.equal(baseline.activityKey, readingRefs[0].key);
  const preferred = readingRefs.find((ref) => ref.key !== baseline.activityKey);
  assert.ok(preferred);

  const chosen = decideNextTeachingAction(input({ requestedMode: 'guided_reading', preferredActivityKey: preferred.key }));
  assert.equal(chosen.activityKey, preferred.key);
  assert.ok(['ask', 'review'].includes(chosen.action));
  assert.equal(chosen.strategyId, 'guided-reading');
  assert.deepEqual(chosen.expectedEvidence, ['comprehension']);
  assert.ok(chosen.conceptIds.length > 0);
  assert.deepEqual(chosen.safetyFlags, []);

  const invalid = decideNextTeachingAction(input({ requestedMode: 'guided_reading', preferredActivityKey: 'no-such-activity' }));
  assert.equal(invalid.activityKey, baseline.activityKey, '无效 preferred 不得改变规则首选');

  // preferred 在 guided_words 池里不存在：不能被跨模式采纳。
  assert.ok(wordsRef);
  const wrongMode = decideNextTeachingAction(input({ requestedMode: 'guided_reading', preferredActivityKey: wordsRef.key }));
  assert.equal(wrongMode.activityKey, baseline.activityKey);
  assert.equal(readingRefs.some((ref) => ref.key === wrongMode.activityKey), true);

  // 未指定模式时也允许家长选定活动；仍只能是有效适龄活动。
  const anyMode = decideNextTeachingAction(input({ preferredActivityKey: preferred.key }));
  assert.equal(anyMode.activityKey, preferred.key);
});

test('buildLessonPlan 与候选：选定绘本活动成为第一步并可绑定 planRef；所有步骤仍在 guided_reading 池内', () => {
  const preferred = readingRefs.at(-1);
  const planInput = input({
    requestedMode: 'guided_reading',
    preferredActivityKey: preferred.key,
    sessionMinutes: 8,
    remainingMs: 8 * 60_000,
  });
  const plan = buildLessonPlan(planInput);
  assert.equal(plan.status, 'planned');
  assert.ok(plan.steps.length >= 1);
  assert.equal(plan.steps[0].activityKey, preferred.key);
  assert.equal(plan.steps[0].order, 1);
  assert.equal(plan.steps[0].strategyId, 'guided-reading');
  assert.equal(plan.steps[0].objectiveId, `objective:${preferred.key}`);
  assert.ok(plan.steps.every((step) => readingRefs.some((ref) => ref.key === step.activityKey)));

  const planRef = lessonPlanRefForActivity(plan, preferred.key);
  assert.ok(planRef);
  assert.equal(planRef.planId, plan.planId);
  assert.equal(planRef.order, 1);
  assert.equal(planRef.stepId, plan.steps[0].stepId);

  const candidates = proposeTeachingCandidates(planInput);
  assert.ok(candidates.length >= 1);
  assert.equal(candidates[0].decision.activityKey, preferred.key);
  assert.ok(candidates.every((candidate) => readingRefs.some((ref) => ref.key === candidate.decision.activityKey)),
    '模型或规则候选都不得越过 guided_reading 模式池');
});

function needsReviewState(conceptId) {
  return {
    conceptId,
    masteryEstimate: 0.2,
    confidence: 0.5,
    evidenceCount: 2,
    comprehensionEvidenceCount: 1,
    productionEvidenceCount: 0,
    transferEvidenceCount: 0,
    evidenceIds: ['evt-test-1', 'evt-test-2'],
    lastEvidenceAt: '2026-12-19T08:00:00.000Z',
    nextReviewAt: null,
    status: 'needs_review',
    version: 1,
    updatedAt: '2026-12-19T08:00:00.000Z',
    policyVersion: MASTERY_POLICY.version,
  };
}

test('preferred + needs_review：同书按复习步骤记录；异书明确家长顺序例外且保留未覆盖复习清单，不声称 must-first', () => {
  // 同书：选定绘本覆盖待复习概念 —— 仍按 review-needs 记录，不把复习静默吞掉。
  const sameRef = readingRefs[0];
  const sameConcept = conceptsForActivityRef(sameRef)[0];
  const sameState = needsReviewState(sameConcept);
  const sameDecision = decideNextTeachingAction(input({
    requestedMode: 'guided_reading', preferredActivityKey: sameRef.key, knowledgeStates: [sameState],
  }));
  assert.equal(sameDecision.activityKey, sameRef.key);
  assert.equal(sameDecision.strategyId, 'review-needs');
  assert.equal(sameDecision.action, 'review');
  const samePlan = buildLessonPlan(input({
    requestedMode: 'guided_reading', preferredActivityKey: sameRef.key, knowledgeStates: [sameState],
    sessionMinutes: 8, remainingMs: 8 * 60_000,
  }));
  assert.equal(samePlan.steps[0].strategyId, 'review-needs');
  assert.ok(samePlan.steps[0].conceptIds.includes(sameConcept));
  assert.ok(samePlan.completionCriteria.some((line) => line.includes('家长已选定先进行')));
  assert.ok(!samePlan.completionCriteria.some((line) => line.includes('必须先完成') && line.includes('在此之前不推进新内容')),
    '家长选书例外不得与 must-first 文案自相矛盾');

  // 异书：选定绘本未覆盖另一本书的待复习概念 —— 家长顺序例外，但把未覆盖概念明确保留为待复习。
  const reviewConcept = conceptsForActivityRef(sameRef)[0];
  const otherRef = readingRefs.find((ref) => !conceptsForActivityRef(ref).includes(reviewConcept));
  assert.ok(otherRef, '应存在不覆盖该概念的另一个共读活动');
  const otherState = needsReviewState(reviewConcept);
  const otherDecision = decideNextTeachingAction(input({
    requestedMode: 'guided_reading', preferredActivityKey: otherRef.key, knowledgeStates: [otherState],
  }));
  assert.equal(otherDecision.activityKey, otherRef.key);
  assert.notEqual(otherDecision.strategyId, 'review-needs');
  const otherPlan = buildLessonPlan(input({
    requestedMode: 'guided_reading', preferredActivityKey: otherRef.key, knowledgeStates: [otherState],
    sessionMinutes: 8, remainingMs: 8 * 60_000,
  }));
  const override = otherPlan.completionCriteria.find((line) => line.includes('家长已选定先进行'));
  assert.ok(override);
  assert.match(override, /未覆盖且不视为已复习的待复习\/到期概念/);
  assert.ok(override.includes(reviewConcept));
  assert.ok(!otherPlan.completionCriteria.some((line) => line.includes('必须先完成') && line.includes('在此之前不推进新内容')),
    '异书选书例外不得仍声称必须先复习其他书');

  // planId 指纹必须包含 preferred：同 nowMs/同输入仅选书不同，不得复用同一 planId。
  const planA = buildLessonPlan(input({ requestedMode: 'guided_reading', preferredActivityKey: readingRefs[0].key, sessionMinutes: 8, remainingMs: 480_000 }));
  const planB = buildLessonPlan(input({ requestedMode: 'guided_reading', preferredActivityKey: readingRefs.at(-1).key, sessionMinutes: 8, remainingMs: 480_000 }));
  assert.notEqual(planA.planId, planB.planId);
  assert.notEqual(planA.steps[0].activityKey, planB.steps[0].activityKey);
});
