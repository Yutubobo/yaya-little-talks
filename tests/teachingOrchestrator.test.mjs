import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { completeClassroomActivity, createClassroomProgress } from '../src/lib/classroom.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import {
  TEACHING_DECISION_STORAGE_KEY,
  TEACHING_ORCHESTRATOR_VERSION,
  appendTeachingDecision,
  decideNextTeachingAction,
  emptyTeachingDecisionLog,
  loadTeachingDecisionLog,
  migrateTeachingDecisionLog,
  saveTeachingDecisionLog,
} from '../src/lib/teachingOrchestrator.ts';

const pkg = createBuiltinCoursePackage();
const refs = flattenCourseActivities(pkg);
const liveRef = refs.find((ref) => ref.activity.type === 'live_dialogue');
const wordsRef = refs.find((ref) => ref.activity.type === 'guided_words');

function needsReviewStates() {
  let ledger = emptyEvidenceLedger();
  ledger = appendEvidence(ledger, {
    kind: 'selection', context: 'guided_words', activityKey: wordsRef.key, targetId: 'milk',
    outcome: 'hit', independent: true, supported: false, revealed: false,
  }, new Date('2026-12-19T08:00:00.000Z')).ledger;
  ledger = appendEvidence(ledger, {
    kind: 'selection', context: 'guided_words', activityKey: wordsRef.key, targetId: 'milk',
    outcome: 'miss', independent: false, supported: false, revealed: false,
  }, new Date('2026-12-19T08:05:00.000Z')).ledger;
  return deriveKnowledgeStates(ledger);
}

test('新学生由规则总控先示范实时活动；进入听词点图则选择适龄的同类入门活动', () => {
  const progress = createClassroomProgress(pkg);
  const decision = decideNextTeachingAction({ course: pkg, progress, knowledgeStates: [], ageMonths: 23 });
  assert.equal(decision.action, 'demonstrate');
  assert.equal(decision.activityKey, liveRef.key);
  assert.equal(decision.strategyId, 'introduce-live');
  assert.equal(decision.decisionVersion, TEACHING_ORCHESTRATOR_VERSION);
  assert.deepEqual(decision.safetyFlags, []);
  assert.ok(decision.rationale.includes('实时示范'));

  const guided = decideNextTeachingAction({ course: pkg, progress, knowledgeStates: [], ageMonths: 23, requestedMode: 'guided_words' });
  assert.equal(guided.action, 'play');
  assert.equal(guided.activityKey, wordsRef.key);
  assert.equal(guided.difficulty, 'easier');
  assert.deepEqual(guided.expectedEvidence, ['comprehension']);
  assert.equal(guided.policyVersion, 'yaya-learning-policy-v1');
});

test('需要再复习的概念优先于当前活动；决策可追溯到具体 KnowledgeState 证据 ID', () => {
  const states = needsReviewStates();
  const milk = states.find((state) => state.conceptId === 'word:milk');
  assert.equal(milk.status, 'needs_review');
  const progress = createClassroomProgress(pkg);
  const decision = decideNextTeachingAction({ course: pkg, progress, knowledgeStates: states, ageMonths: 23 });
  assert.equal(decision.action, 'review');
  assert.equal(decision.strategyId, 'review-needs');
  assert.equal(decision.activityKey, wordsRef.key);
  assert.ok(decision.conceptIds.includes('word:milk'));
  assert.ok(decision.evidenceIds.length >= 2);
  assert.ok(milk.evidenceIds.every((id) => decision.evidenceIds.includes(id)));
  assert.equal(decision.difficulty, 'easier');
  assert.match(decision.rationale, /复习/);
});

test('时间不足时收尾，没有所选模式活动时暂停且不偷偷回退其他内容', () => {
  const progress = createClassroomProgress(pkg);
  const finishing = decideNextTeachingAction({ course: pkg, progress, knowledgeStates: [], ageMonths: 23, remainingMs: 30_000 });
  assert.equal(finishing.action, 'finish');
  assert.equal(finishing.activityKey, null);
  assert.deepEqual(finishing.safetyFlags, ['time_budget_low']);

  const liveOnly = structuredClone(pkg);
  for (const unit of liveOnly.units) for (const lesson of unit.lessons) {
    lesson.activities = lesson.activities.filter((activity) => activity.type === 'live_dialogue');
  }
  liveOnly.units = liveOnly.units.filter((unit) => unit.lessons.some((lesson) => lesson.activities.length > 0));
  const unavailable = decideNextTeachingAction({ course: liveOnly, progress, knowledgeStates: [], ageMonths: 23, requestedMode: 'guided_words' });
  assert.equal(unavailable.action, 'pause');
  assert.equal(unavailable.activityKey, null);
  assert.ok(unavailable.safetyFlags.includes('mode_unavailable'));

  const noEligible = decideNextTeachingAction({ course: pkg, progress, knowledgeStates: [], ageMonths: 40 });
  assert.equal(noEligible.action, 'pause');
  assert.ok(noEligible.safetyFlags.includes('no_eligible_activity'));
});

test('全部活动走过且没有待复习证据时，总控建议短复习而不是宣布掌握或结束课程', () => {
  let progress = createClassroomProgress(pkg);
  for (const [index, ref] of refs.filter((item) => item.maxMonths >= 23).entries()) {
    progress = completeClassroomActivity(progress, pkg, ref.key, new Date(Date.UTC(2026, 11, 19, 1, index)), 23);
  }
  const decision = decideNextTeachingAction({ course: pkg, progress, knowledgeStates: [], ageMonths: 23 });
  assert.equal(decision.action, 'review');
  assert.equal(decision.strategyId, 'review-all-experienced');
  assert.ok(decision.activityKey);
  assert.match(decision.rationale, /证据不足时仍保持不确定/);
});

test('教学决策日志保留可追溯条件、可持久化并过滤损坏记录', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const decision = decideNextTeachingAction({
    course: pkg, progress: createClassroomProgress(pkg), knowledgeStates: needsReviewStates(), ageMonths: 23,
  });
  const first = appendTeachingDecision(emptyTeachingDecisionLog(), decision, now);
  assert.ok(first);
  assert.equal(first.entry.decision.action, 'review');
  assert.equal(first.entry.decision.decisionVersion, TEACHING_ORCHESTRATOR_VERSION);
  assert.ok(first.entry.decision.evidenceIds.length > 0);
  assert.equal(appendTeachingDecision(first.log, { ...decision, action: 'hack' }, now), null);

  const storage = { values: new Map(), getItem(key) { return this.values.get(key) ?? null; }, setItem(key, value) { this.values.set(key, value); } };
  assert.equal(saveTeachingDecisionLog(first.log, storage), true);
  assert.deepEqual(loadTeachingDecisionLog(storage), first.log);
  assert.equal(storage.values.has(TEACHING_DECISION_STORAGE_KEY), true);
  const migrated = migrateTeachingDecisionLog(JSON.stringify({
    version: 1,
    entries: [
      { id: 'bad', recordedAt: 'bad', decision },
      { id: 'ok', recordedAt: now.toISOString(), decision: { ...decision, action: 'unknown', evidenceIds: ['e1'] } },
    ],
  }));
  assert.equal(migrated.entries.length, 0);
  assert.deepEqual(migrateTeachingDecisionLog('{broken'), emptyTeachingDecisionLog());
  assert.equal(saveTeachingDecisionLog(first.log, null), false);
});
