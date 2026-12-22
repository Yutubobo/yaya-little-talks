import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { buildConceptGraph } from '../src/lib/conceptGraph.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import { buildLessonPlan } from '../src/lib/lessonPlan.ts';
import { decideNextTeachingAction } from '../src/lib/teachingOrchestrator.ts';
import { buildAssessmentResult, buildLearningReport } from '../src/lib/learningReport.ts';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const pkg = createBuiltinCoursePackage();
const graph = buildConceptGraph(pkg);
const playGoal = graph.goals.find((goal) => goal.goalId === 'goal:unit-23-play');

function append(ledger, draft, at) {
  const result = appendEvidence(ledger, draft, new Date(at));
  assert.ok(result);
  return result.ledger;
}

function guidedHit(ledger, at, activityKey, targetId = 'apple', independent = true) {
  return append(ledger, {
    kind: 'selection', context: 'guided_words', activityKey, targetId,
    outcome: 'hit', independent, supported: !independent, revealed: false,
  }, at);
}

function seededLedger() {
  let ledger = emptyEvidenceLedger();
  // 规则已达标（跨活动、跨日期 3 次独立理解）的 apple
  ledger = guidedHit(ledger, '2026-12-18T01:00:00.000Z', 'unit-23-meals::l1::words-a', 'apple');
  ledger = guidedHit(ledger, '2026-12-18T02:00:00.000Z', 'unit-23-meals::l2::words-b', 'apple');
  ledger = guidedHit(ledger, '2026-12-19T01:00:00.000Z', 'unit-23-meals::l2::words-b', 'apple');
  // water 最近一次未命中 → needs_review
  ledger = guidedHit(ledger, '2026-12-18T01:00:00.000Z', 'unit-23-meals::l1::words-a', 'water');
  ledger = guidedHit(ledger, '2026-12-19T01:00:00.000Z', 'unit-23-meals::l2::words-b', 'water');
  ledger = append(ledger, {
    kind: 'selection', context: 'guided_words', activityKey: 'unit-23-meals::l2::words-b', targetId: 'water',
    outcome: 'miss', independent: false, supported: false, revealed: false,
  }, '2026-12-20T01:00:00.000Z');
  // 窗口内曝光 + 窗口外旧曝光（报告阶段计数只取窗口）
  ledger = append(ledger, { kind: 'exposure', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk' }, '2026-12-19T03:00:00.000Z');
  ledger = append(ledger, { kind: 'exposure', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk' }, '2026-12-01T03:00:00.000Z');
  return ledger;
}

test('V1.0 B3 AssessmentResult/LearningReport：证据引用、薄弱点、复习排期、阶段计数与下一步（纯规则只读）', () => {
  const ledger = seededLedger();
  const states = deriveKnowledgeStates(ledger);
  const progress = createClassroomProgress(pkg);
  const plan = buildLessonPlan({
    course: pkg, progress, knowledgeStates: states, ageMonths: 23, nowMs: NOW.getTime(), sessionMinutes: 8,
    ...(playGoal ? { preferredGoalId: playGoal.goalId, preferredGoalConceptIds: playGoal.conceptIds } : {}),
  });
  const sessions = [
    { startedAt: '2026-12-19T01:00:00.000Z', durationMs: 300_000, turns: 3, childUtterances: 2 },
    { startedAt: '2026-12-01T01:00:00.000Z', durationMs: 120_000, turns: 1, childUtterances: 0 },
  ];
  const beforeLedger = JSON.stringify(ledger);
  const assessment = buildAssessmentResult(ledger, NOW);
  const report = buildLearningReport({
    ledger, sessions, nextLessonPlan: plan, now: NOW, windowDays: 7,
    goal: playGoal ? { goalId: playGoal.goalId, title: playGoal.title, conceptIds: playGoal.conceptIds } : null,
  });
  assert.equal(JSON.stringify(ledger), beforeLedger, '报告/评估必须只读，不修改证据账本');

  const apple = assessment.concepts.find((concept) => concept.conceptId === 'word:apple');
  const water = assessment.concepts.find((concept) => concept.conceptId === 'word:water');
  assert.equal(apple.status, 'likely_mastered');
  assert.equal(apple.comprehensionEvidenceCount, 3);
  assert.ok(apple.evidenceIds.length >= 3);
  assert.ok(apple.evidenceIds.every((id) => ledger.events.some((event) => event.id === id)), '对外 evidenceIds 为原始证据 ID，不是派生学习事件 ID');
  assert.ok(assessment.evidenceIds.every((id) => ledger.events.some((event) => event.id === id)));
  assert.equal(water.status, 'needs_review');
  assert.deepEqual(assessment.counts, { unknown: 0, introduced: 1, developing: 0, likely_mastered: 1, needs_review: 1 });
  assert.equal(assessment.policyVersion, 'yaya-learning-policy-v1');

  assert.equal(report.period.sessionCount, 1, '窗口外旧会话不计入 7 天阶段');
  assert.equal(report.period.sessionMinutes, 5);
  assert.equal(report.period.exposureCount, 1, '窗口外旧曝光不计入阶段');
  assert.equal(report.period.childUtterances, 2);
  assert.ok(report.period.activeDays >= 2);
  assert.ok(report.weakPoints.some((item) => item.conceptId === 'word:water' && item.status === 'needs_review' && item.evidenceIds.length >= 3));
  assert.ok(report.weakPoints.every((item) => item.status === 'needs_review' || item.status === 'developing'));
  const appleReview = report.reviews.find((item) => item.conceptId === 'word:apple');
  assert.ok(appleReview && appleReview.nextReviewAt && appleReview.due === false);
  assert.equal(report.dueReviewCount, 0, '当前种子证据尚未到复习期');
  assert.equal(report.nextSteps.length, Math.min(3, plan.steps.length));
  assert.deepEqual(report.nextSteps.map((step) => step.stepId), plan.steps.slice(0, 3).map((step) => step.stepId));
  assert.equal(report.goal?.goalId, 'goal:unit-23-play');
  assert.ok(report.evidenceIds.every((id) => ledger.events.some((event) => event.id === id)));
  assert.ok(report.caveats.some((text) => text.includes('不是医学/发展诊断')));
});

test('V1.0 B3 学习报告：无证据时不贴薄弱/掌握标签；没有下一步计划时明确说明', () => {
  const report = buildLearningReport({ ledger: emptyEvidenceLedger(), sessions: [], now: NOW, windowDays: 7 });
  assert.deepEqual(report.assessment.counts, { unknown: 0, introduced: 0, developing: 0, likely_mastered: 0, needs_review: 0 });
  assert.deepEqual(report.weakPoints, []);
  assert.deepEqual(report.reviews, []);
  assert.deepEqual(report.nextSteps, []);
  assert.equal(report.dueReviewCount, 0);
  assert.ok(report.caveats.some((text) => text.includes('没有可用的下一课计划')));
});

test('V1.0 B3 家长学习目标只调整自然顺序：目标活动优先，但 needs_review 仍优先且不越过模式/年龄边界', () => {
  assert.ok(playGoal, '内置课程应有 unit-23-play 目标');
  const progress = createClassroomProgress(pkg);
  const baseInput = {
    course: pkg, progress, knowledgeStates: [], ageMonths: 23, nowMs: NOW.getTime(), remainingMs: 8 * 60_000,
  };
  const baseline = decideNextTeachingAction(baseInput);
  assert.ok(baseline.activityKey?.includes('unit-23-meals'), '无目标时跟随当前单元（meals）');
  const chosen = decideNextTeachingAction({ ...baseInput, preferredGoalId: playGoal.goalId, preferredGoalConceptIds: playGoal.conceptIds });
  assert.ok(chosen.activityKey?.includes('unit-23-play'), '目标活动自然顺序优先');
  assert.equal(chosen.strategyId, baseline.strategyId, '仍是自然顺序而不是越权策略');
  const pinned = decideNextTeachingAction({
    ...baseInput, requestedMode: 'guided_words', preferredActivityKey: 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words',
    preferredGoalId: playGoal.goalId, preferredGoalConceptIds: playGoal.conceptIds,
  });
  assert.equal(pinned.activityKey, 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words', '家长显式选活动仍优先于目标自然顺序');

  const reviewStates = deriveKnowledgeStates(seededLedger());
  const reviewChosen = decideNextTeachingAction({
    ...baseInput, knowledgeStates: reviewStates,
    preferredGoalId: playGoal.goalId, preferredGoalConceptIds: playGoal.conceptIds,
  });
  assert.equal(reviewChosen.strategyId, 'review-needs', 'needs_review 优先于家长目标');
  assert.ok(reviewChosen.activityKey?.includes('unit-23-meals'), '先复习 water 所在 meals 活动');
});
