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
  proposeTeachingCandidates,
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

test('多候选只出现在规则允许的分歧里，且复习优先策略不可被候选绕过', () => {
  const toyRef = refs.find((ref) => ref.activity.type === 'guided_words' && ref.activity.targets.some((target) => target.optionId === 'toy'));
  let ledger = emptyEvidenceLedger();
  for (const [ref, targetId, time] of [[wordsRef, 'milk', '08:00'], [toyRef, 'toy', '08:10']]) {
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: ref.key, targetId,
      outcome: 'hit', independent: true, supported: false, revealed: false,
    }, new Date(`2026-12-19T${time}:00.000Z`)).ledger;
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: ref.key, targetId,
      outcome: 'miss', independent: false, supported: false, revealed: false,
    }, new Date(`2026-12-19T${time}:05.000Z`)).ledger;
  }
  const states = deriveKnowledgeStates(ledger);
  const progress = createClassroomProgress(pkg);
  const candidates = proposeTeachingCandidates({ course: pkg, progress, knowledgeStates: states, ageMonths: 23, requestedMode: 'guided_words' });
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates.map((candidate) => candidate.candidateId), ['c1', 'c2']);
  assert.ok(candidates.every((candidate) => candidate.decision.action === 'review'));
  assert.ok(candidates.every((candidate) => candidate.decision.strategyId === 'review-needs'));
  assert.notEqual(candidates[0].decision.activityKey, candidates[1].decision.activityKey);
  assert.ok(candidates.some((candidate) => candidate.decision.conceptIds.includes('word:milk')));
  assert.ok(candidates.some((candidate) => candidate.decision.conceptIds.includes('word:toy')));

  const fresh = proposeTeachingCandidates({ course: pkg, progress, knowledgeStates: [], ageMonths: 23, requestedMode: 'guided_words' });
  assert.equal(fresh.length, 1, '没有真实分歧时不无谓调用模型');
  assert.equal(fresh[0].decision.strategyId, 'guided-word-introduce');
  const liveWithReview = proposeTeachingCandidates({ course: pkg, progress, knowledgeStates: states, ageMonths: 23, requestedMode: 'live_dialogue' });
  assert.equal(liveWithReview.length, 1, '复习候选不能越过家长选择的实时模式');
  assert.equal(liveWithReview[0].decision.action, 'demonstrate');
});

test('决策日志保留模型选择来源、候选集合与回退原因，并可过滤损坏选择', () => {
  const now = new Date('2026-12-20T12:30:00.000Z');
  const decision = decideNextTeachingAction({ course: pkg, progress: createClassroomProgress(pkg), knowledgeStates: needsReviewStates(), ageMonths: 23 });
  const selection = { mode: 'model', candidateIds: ['c1', 'c2'], chosenCandidateId: 'c2', promptVersion: 'p1', model: 'planner-test' };
  const appended = appendTeachingDecision(emptyTeachingDecisionLog(), decision, now, selection);
  assert.ok(appended);
  assert.deepEqual(appended.entry.selection, selection);
  const migrated = migrateTeachingDecisionLog(JSON.stringify(appended.log));
  assert.deepEqual(migrated, appended.log);
  const bad = migrateTeachingDecisionLog({
    version: 1,
    nextSeq: 2,
    entries: [{ ...appended.entry, selection: { mode: 'model', candidateIds: ['c1'], chosenCandidateId: 'c9' } }],
  });
  assert.equal(bad.entries.length, 1);
  assert.equal(bad.entries[0].selection, undefined);
});

function dueState(conceptId, nextReviewAt, status = 'developing') {
  return {
    conceptId,
    masteryEstimate: 0.4,
    confidence: 0.55,
    evidenceCount: 3,
    comprehensionEvidenceCount: 2,
    productionEvidenceCount: 0,
    transferEvidenceCount: 0,
    evidenceIds: [`evidence-${conceptId}`],
    lastEvidenceAt: '2026-12-18T08:00:00.000Z',
    nextReviewAt,
    status,
    version: 1,
    updatedAt: '2026-12-18T08:00:00.000Z',
    policyVersion: 'yaya-learning-policy-v1',
  };
}

test('独立复习排期到期时，规则总控先安排 review-due；未到期时不打扰自然推进', () => {
  const states = [dueState('word:milk', '2026-12-20T08:00:00.000Z')];
  const progress = createClassroomProgress(pkg);
  const beforeDue = decideNextTeachingAction({
    course: pkg, progress, knowledgeStates: states, ageMonths: 23, requestedMode: 'guided_words',
    nowMs: Date.parse('2026-12-20T07:59:59.000Z'),
  });
  assert.equal(beforeDue.action, 'guide');
  assert.equal(beforeDue.strategyId, 'guided-word-practice');

  const due = decideNextTeachingAction({
    course: pkg, progress, knowledgeStates: states, ageMonths: 23, requestedMode: 'guided_words',
    nowMs: Date.parse('2026-12-20T08:00:00.000Z'),
  });
  assert.equal(due.action, 'review');
  assert.equal(due.strategyId, 'review-due');
  assert.equal(due.activityKey, wordsRef.key);
  assert.equal(due.conceptIds.includes('word:milk'), true);
  assert.equal(due.evidenceIds.includes('evidence-word:milk'), true);
  assert.match(due.rationale, /复习窗口已到/);
  assert.match(due.rationale, /不直接宣布掌握/);

  const needsReviewStillFirst = decideNextTeachingAction({
    course: pkg, progress,
    knowledgeStates: [dueState('word:milk', '2026-12-20T08:00:00.000Z', 'needs_review')],
    ageMonths: 23, requestedMode: 'guided_words', nowMs: Date.parse('2026-12-20T09:00:00.000Z'),
  });
  assert.equal(needsReviewStillFirst.strategyId, 'review-needs');
});

test('到期复习可形成多个合法复习候选，仍不接受跳过复习的候选', () => {
  const states = [
    dueState('word:milk', '2026-12-20T08:00:00.000Z'),
    dueState('word:toy', '2026-12-20T08:30:00.000Z'),
  ];
  const candidates = proposeTeachingCandidates({
    course: pkg, progress: createClassroomProgress(pkg), knowledgeStates: states,
    ageMonths: 23, requestedMode: 'guided_words', nowMs: Date.parse('2026-12-20T09:00:00.000Z'),
  });
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every((candidate) => candidate.decision.strategyId === 'review-due'));
  assert.ok(candidates.every((candidate) => candidate.decision.action === 'review'));
  assert.ok(candidates.some((candidate) => candidate.decision.conceptIds.includes('word:toy')));
  assert.equal(new Set(candidates.map((candidate) => candidate.decision.activityKey)).size, 2);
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
