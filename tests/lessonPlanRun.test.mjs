import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';
import { buildLessonPlan } from '../src/lib/lessonPlan.ts';
import {
  appendTeachingDecision,
  decideNextTeachingAction,
  emptyTeachingDecisionLog,
  recordTeachingDecisionOutcome,
} from '../src/lib/teachingOrchestrator.ts';
import {
  LESSON_PLAN_RUN_STORAGE_KEY,
  LESSON_PLAN_RUN_VERSION,
  MAX_LESSON_PLAN_RUNS,
  STEP_RUN_OUTCOME_REASONS,
  STEP_RUN_REPLACED_REASON,
  applyLessonPlanOutcome,
  emptyLessonPlanRunStore,
  latestLessonPlanRuns,
  loadLessonPlanRunStore,
  migrateLessonPlanRunStore,
  recoverInterruptedLessonPlanRuns,
  saveLessonPlanRunStore,
  startLessonPlanStep,
} from '../src/lib/lessonPlanRun.ts';

const pkg = createBuiltinCoursePackage();
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const NOW_DATE = new Date(NOW);
const iso = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();

const RUN_FIELDS = [
  'version', 'id', 'planId', 'courseId', 'courseRevision', 'ageMonths', 'familyId', 'studentId', 'status',
  'createdAt', 'startedAt', 'endedAt', 'updatedAt', 'timeBudgetMs', 'policyVersion', 'decisionVersion', 'steps',
  'currentStepRunId',
];
const STEP_RUN_FIELDS = [
  'id', 'planRunId', 'stepId', 'order', 'activityKey', 'activityTitle', 'action', 'strategyId', 'status',
  'startedAt', 'endedAt', 'decisionId', 'outcomeId', 'outcomeStatus', 'resultSummary', 'evidenceIds', 'reason',
];

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function buildPlan(overrides = {}) {
  return buildLessonPlan({
    course: pkg,
    progress: createClassroomProgress(pkg),
    knowledgeStates: [],
    ageMonths: 23,
    sessionMinutes: 8,
    nowMs: NOW,
    ...overrides,
  });
}

// 全部夹具来自真实内置课程 + buildLessonPlan + 固定时钟；不使用 mock 的 LessonPlan/TeachingDecision。
const multiPlan = deepFreeze(buildPlan());
const singlePlan = deepFreeze(buildPlan({ requestedMode: 'guided_words' }));
const livePlan = deepFreeze(buildPlan({ requestedMode: 'live_dialogue', nowMs: NOW + 60_000 }));
const laterPlan = deepFreeze(buildPlan({ nowMs: NOW + 60_000 }));

function makeOutcome(status, extra = {}) {
  return {
    status,
    recordedAt: iso(10_000),
    activityKey: multiPlan.steps[0].activityKey,
    resultSummary: `结果：${status}`,
    evidenceCountDelta: 0,
    ...extra,
  };
}

function startStep(store, plan, stepIndex, decisionId, at = NOW_DATE, extraOptions = {}) {
  const options = { ...extraOptions };
  if (decisionId !== undefined) options.decisionId = decisionId;
  return startLessonPlanStep(store, plan, plan.steps[stepIndex].stepId, at, options);
}

function applyOutcome(store, decisionId, status, extra = {}, at = NOW_DATE) {
  return applyLessonPlanOutcome(store, decisionId, makeOutcome(status, extra), at);
}

function memoryStorage(initial = {}) {
  const entries = new Map(Object.entries(initial));
  const calls = [];
  return {
    calls,
    getItem(key) {
      calls.push(['getItem', key]);
      return entries.has(key) ? entries.get(key) : null;
    },
    setItem(key, value) {
      calls.push(['setItem', key, value]);
      entries.set(key, String(value));
    },
    peek(key) {
      return entries.has(key) ? entries.get(key) : null;
    },
  };
}

function throwingStorage() {
  return {
    getItem() { throw new Error('storage read blocked'); },
    setItem() { throw new Error('storage quota exceeded'); },
  };
}

function rawStep(overrides = {}) {
  return {
    id: 'lpr-m-1:step-1',
    planRunId: 'lpr-m-1',
    stepId: 'lp-m:step-1',
    order: 1,
    activityKey: 'unit:activity',
    activityTitle: '真实活动',
    action: 'guide',
    strategyId: 'guided-word-practice',
    status: 'pending',
    startedAt: null,
    endedAt: null,
    decisionId: null,
    outcomeId: null,
    outcomeStatus: null,
    resultSummary: null,
    evidenceIds: [],
    reason: null,
    ...overrides,
  };
}

function rawRun(overrides = {}) {
  return {
    id: 'lpr-m-1',
    planId: 'lp-m',
    courseId: 'course-m',
    courseRevision: 1,
    ageMonths: 23,
    familyId: null,
    studentId: null,
    status: 'active',
    createdAt: iso(0),
    startedAt: iso(0),
    endedAt: null,
    updatedAt: iso(0),
    timeBudgetMs: 480000,
    policyVersion: 'policy-m',
    decisionVersion: 'decision-m',
    steps: [rawStep()],
    currentStepRunId: null,
    ...overrides,
  };
}

// 真实 store：run1（multiPlan 全部完成→completed）、run2（laterPlan 第 2 步未达标→paused）、
// run3（livePlan 单步进行中→active running）。用于迁移/读写往返与状态共存检查。
function buildMixedStore() {
  let store = emptyLessonPlanRunStore();

  let started = startStep(store, multiPlan, 0, 'm-d1');
  store = started.store;
  store = applyOutcome(store, 'm-d1', 'completed', { recordedAt: iso(5000), resultSummary: '第一步完成', evidenceIds: ['ev-1'] }, new Date(NOW + 6000)).store;
  started = startStep(store, multiPlan, 1, 'm-d2', new Date(NOW + 7000));
  store = started.store;
  store = applyOutcome(store, 'm-d2', 'completed', { recordedAt: iso(8000), resultSummary: '第二步完成', evidenceIds: ['ev-1', 'ev-2'] }, new Date(NOW + 9000)).store;
  started = startStep(store, multiPlan, 2, 'm-d3', new Date(NOW + 10_000));
  store = started.store;
  store = applyOutcome(store, 'm-d3', 'completed', { recordedAt: iso(11_000), resultSummary: '第三步完成' }, new Date(NOW + 12_000)).store;

  started = startStep(store, laterPlan, 0, 'l-d1', new Date(NOW + 20_000));
  store = started.store;
  store = applyOutcome(store, 'l-d1', 'completed', { recordedAt: iso(21_000), resultSummary: '稍后计划第一步完成' }, new Date(NOW + 22_000)).store;
  started = startStep(store, laterPlan, 1, 'l-d2', new Date(NOW + 23_000));
  store = started.store;
  store = applyOutcome(store, 'l-d2', 'incomplete', { recordedAt: iso(24_000), resultSummary: '稍后计划第二步未达标', evidenceIds: ['ev-3'] }, new Date(NOW + 25_000)).store;

  started = startStep(store, livePlan, 0, 'v-d1', new Date(NOW + 30_000));
  store = started.store;
  return store;
}

test('常量/空 store 与真实 buildLessonPlan 夹具', () => {
  assert.equal(LESSON_PLAN_RUN_VERSION, 1);
  assert.equal(LESSON_PLAN_RUN_STORAGE_KEY, 'yaya-lesson-plan-runs-v1');
  assert.equal(MAX_LESSON_PLAN_RUNS, 30);
  assert.equal(STEP_RUN_REPLACED_REASON, '被新的教学活动替代');
  assert.deepEqual(STEP_RUN_OUTCOME_REASONS, {
    completed: null,
    incomplete: '未全部达标，可再练',
    interrupted: '活动中断，可重新开始',
  });

  const first = emptyLessonPlanRunStore();
  const second = emptyLessonPlanRunStore();
  assert.deepEqual(first, { version: 1, runs: [] });
  assert.notEqual(first, second);
  assert.notEqual(first.runs, second.runs);

  assert.equal(multiPlan.status, 'planned');
  assert.deepEqual(multiPlan.steps.map((step) => step.activityTitle), ['实时对话', '听词点图', '引导共读：Baby Babble']);
  assert.equal(multiPlan.steps.length, 3);
  assert.equal(laterPlan.steps.length, 3);
  assert.notEqual(laterPlan.planId, multiPlan.planId);
  assert.equal(singlePlan.status, 'planned');
  assert.equal(singlePlan.steps.length, 1);
  assert.equal(livePlan.steps.length, 1);
  assert.ok(Object.isFrozen(multiPlan), '夹具应被 deepFreeze，非法写入会立刻暴露');
});

test('start：首次开始真实 plan 的第一步 → 新建 run，字段完整、目标 running、其余 pending', () => {
  const empty = emptyLessonPlanRunStore();
  const before = JSON.stringify([empty, multiPlan]);
  const started = startLessonPlanStep(empty, multiPlan, multiPlan.steps[0].stepId, NOW_DATE);
  assert.ok(started);
  assert.equal(started.createdRun, true);
  assert.notEqual(started.store, empty);
  assert.equal(empty.runs.length, 0, '输入 store 不被修改');
  assert.equal(JSON.stringify([empty, multiPlan]), before);
  assert.equal(started.store.version, 1);
  assert.equal(started.store.runs.length, 1);
  assert.equal(started.store.runs[0], started.run);
  assert.equal(started.run.steps[0], started.step);

  const { run, step } = started;
  assert.deepEqual(Object.keys(run).sort(), [...RUN_FIELDS].sort());
  assert.equal(run.version, 1);
  assert.equal(run.id, `lpr-${NOW.toString(36)}-1`);
  assert.equal(run.planId, multiPlan.planId);
  assert.equal(run.courseId, pkg.id);
  assert.equal(run.courseRevision, pkg.revision);
  assert.equal(run.ageMonths, 23);
  assert.equal(run.familyId, null);
  assert.equal(run.studentId, null);
  assert.equal(run.status, 'active');
  assert.equal(run.createdAt, iso(0));
  assert.equal(run.startedAt, iso(0));
  assert.equal(run.endedAt, null);
  assert.equal(run.updatedAt, iso(0));
  assert.equal(run.timeBudgetMs, multiPlan.timeBudgetMs);
  assert.equal(run.policyVersion, multiPlan.policyVersion);
  assert.equal(run.decisionVersion, multiPlan.decisionVersion);
  assert.equal(run.steps.length, multiPlan.steps.length);
  assert.equal(run.currentStepRunId, step.id);
  assert.equal(run.currentStepRunId, run.steps[0].id);

  assert.deepEqual(Object.keys(step).sort(), [...STEP_RUN_FIELDS].sort());
  assert.equal(step.id, `${run.id}:step-1`);
  assert.equal(step.planRunId, run.id);
  assert.equal(step.stepId, multiPlan.steps[0].stepId);
  assert.equal(step.order, 1);
  assert.equal(step.activityKey, multiPlan.steps[0].activityKey);
  assert.equal(step.activityTitle, multiPlan.steps[0].activityTitle);
  assert.equal(step.action, multiPlan.steps[0].action);
  assert.equal(step.strategyId, multiPlan.steps[0].strategyId);
  assert.equal(step.status, 'running');
  assert.equal(step.startedAt, iso(0));
  assert.equal(step.endedAt, null);
  assert.equal(step.decisionId, null);
  assert.equal(step.outcomeId, null);
  assert.equal(step.outcomeStatus, null);
  assert.equal(step.resultSummary, null);
  assert.deepEqual(step.evidenceIds, []);
  assert.equal(step.reason, null);

  for (const [index, later] of run.steps.slice(1).entries()) {
    const planStep = multiPlan.steps[index + 1];
    assert.equal(later.id, `${run.id}:step-${index + 2}`);
    assert.equal(later.planRunId, run.id);
    assert.equal(later.stepId, planStep.stepId);
    assert.equal(later.order, planStep.order);
    assert.equal(later.activityKey, planStep.activityKey);
    assert.equal(later.activityTitle, planStep.activityTitle);
    assert.equal(later.action, planStep.action);
    assert.equal(later.strategyId, planStep.strategyId);
    assert.equal(later.status, 'pending');
    assert.equal(later.startedAt, null);
    assert.equal(later.endedAt, null);
    assert.equal(later.decisionId, null);
    assert.equal(later.outcomeId, null);
    assert.equal(later.outcomeStatus, null);
    assert.equal(later.resultSummary, null);
    assert.deepEqual(later.evidenceIds, []);
    assert.equal(later.reason, null);
  }

  // 确定性：同一空 store + 同一 plan + 同一 now → 完全相同的结果与 run id。
  const again = startLessonPlanStep(empty, multiPlan, multiPlan.steps[0].stepId, NOW_DATE);
  assert.deepEqual(again, started);
  assert.equal(again.run.id, run.id);
});

test('start：从中间步骤开始 → 首步 ready、目标 running、其余 pending；可从 plan.steps 任一项进入', () => {
  const started = startLessonPlanStep(emptyLessonPlanRunStore(), multiPlan, multiPlan.steps[2].stepId, NOW_DATE, { decisionId: 'd3' });
  assert.ok(started);
  assert.equal(started.createdRun, true);
  assert.deepEqual(started.run.steps.map((step) => step.status), ['ready', 'pending', 'running']);
  assert.equal(started.run.currentStepRunId, started.run.steps[2].id);
  assert.equal(started.step.decisionId, 'd3');
  assert.equal(started.step.startedAt, iso(0));
  assert.equal(started.run.steps[0].startedAt, null);
  assert.equal(started.run.steps[0].decisionId, null);
  assert.equal(started.run.steps[1].startedAt, null);
  assert.equal(started.run.steps[1].status, 'pending');
  assert.equal(started.run.status, 'active');
});

test('start：同一 now 下不同 plan 的新 run id 依次避让已有 id；同 plan 仍复用原 run', () => {
  const first = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1', NOW_DATE);
  assert.equal(first.run.id, `lpr-${NOW.toString(36)}-1`);
  const second = startStep(first.store, singlePlan, 0, 'd2', NOW_DATE);
  assert.equal(second.createdRun, true);
  assert.equal(second.run.id, `lpr-${NOW.toString(36)}-2`);
  assert.notEqual(second.run.id, first.run.id);
  assert.equal(second.store.runs.length, 2);
  assert.equal(second.store.runs[0], first.run, '不同 plan 的新 run 不修改已有 run');

  const backToFirstPlan = startStep(second.store, multiPlan, 1, 'd3', NOW_DATE);
  assert.equal(backToFirstPlan.createdRun, false);
  assert.equal(backToFirstPlan.run.id, first.run.id);
  assert.equal(backToFirstPlan.store.runs.length, 2);
  assert.equal(backToFirstPlan.store.runs[1], second.run, '未涉及的 run 保持原引用');
});

test('start：同 plan 复用 run；跨步骤 start 把上一 running 标 interrupted 且不动其他步骤', () => {
  const first = startLessonPlanStep(emptyLessonPlanRunStore(), multiPlan, multiPlan.steps[0].stepId, NOW_DATE, { decisionId: 'd1' });
  assert.ok(first);
  const firstSnapshot = JSON.stringify(first.store);

  const second = startLessonPlanStep(first.store, multiPlan, multiPlan.steps[1].stepId, new Date(NOW + 1000), { decisionId: 'd2' });
  assert.ok(second);
  assert.equal(second.createdRun, false);
  assert.equal(second.store.runs.length, 1);
  assert.equal(second.run.id, first.run.id);
  assert.equal(second.run.status, 'active');
  assert.equal(second.run.startedAt, iso(0), 'startedAt 首次设置后不重置');
  assert.equal(second.run.endedAt, null);
  assert.equal(second.run.updatedAt, iso(1000));
  assert.equal(second.run.currentStepRunId, second.step.id);
  assert.equal(second.store.runs[0], second.run);
  assert.equal(second.step.status, 'running');
  assert.equal(second.step.startedAt, iso(1000));
  assert.equal(second.step.decisionId, 'd2');

  const [s1, s2, s3] = second.run.steps;
  assert.equal(s1.status, 'interrupted');
  assert.equal(s1.startedAt, iso(0));
  assert.equal(s1.endedAt, iso(1000));
  assert.equal(s1.reason, STEP_RUN_REPLACED_REASON);
  assert.equal(s1.decisionId, 'd1', '被替代不抹掉原 decision 绑定');
  assert.equal(s1.outcomeId, null);
  assert.equal(s1.outcomeStatus, null);
  assert.equal(s1.reason, '被新的教学活动替代');
  assert.equal(s2, second.step);
  assert.equal(s3, first.run.steps[2], '未涉及的步骤保持原引用');
  assert.equal(s3.status, 'pending');
  assert.equal(JSON.stringify(first.store), firstSnapshot, '旧 store 不被修改');
  assert.equal(first.store.runs[0], first.run);

  // 再回到第一步：第二步（running）被替代，第一步重新 running。
  const third = startLessonPlanStep(second.store, multiPlan, multiPlan.steps[0].stepId, new Date(NOW + 2000), { decisionId: 'd3' });
  assert.equal(third.createdRun, false);
  assert.equal(third.store.runs.length, 1);
  assert.equal(third.run.currentStepRunId, third.run.steps[0].id);
  assert.deepEqual(third.run.steps.map((step) => step.status), ['running', 'interrupted', 'pending']);
  assert.equal(third.run.steps[1].reason, STEP_RUN_REPLACED_REASON);
  assert.equal(third.run.steps[1].endedAt, iso(2000));
  assert.equal(third.run.steps[0].decisionId, 'd3');
  assert.equal(third.run.steps[0].startedAt, iso(2000));
  assert.equal(third.run.startedAt, iso(0));
});

test('start：重复开始同一 running 步骤幂等（原引用、startedAt 不变）；decisionId 变化才算新尝试', () => {
  const first = startLessonPlanStep(emptyLessonPlanRunStore(), multiPlan, multiPlan.steps[0].stepId, NOW_DATE, { decisionId: 'd1' });
  assert.ok(first);
  const snapshot = JSON.stringify(first.store);

  const again = startLessonPlanStep(first.store, multiPlan, multiPlan.steps[0].stepId, NOW_DATE, { decisionId: 'd1' });
  assert.equal(again.createdRun, false);
  assert.equal(again.store, first.store);
  assert.equal(again.run, first.run);
  assert.equal(again.step, first.step);
  assert.equal(JSON.stringify(first.store), snapshot);

  const later = startLessonPlanStep(first.store, multiPlan, multiPlan.steps[0].stepId, new Date(NOW + 5000), { decisionId: 'd1' });
  assert.equal(later.store, first.store, '同一 decisionId 即使 now 不同也保持幂等');
  assert.equal(later.run, first.run);
  assert.equal(later.step, first.step);
  assert.equal(later.step.startedAt, iso(0));

  const noOptions = startLessonPlanStep(first.store, multiPlan, multiPlan.steps[0].stepId, new Date(NOW + 6000));
  assert.equal(noOptions.store, first.store);
  assert.equal(noOptions.step.decisionId, 'd1', '未提供 decisionId 时保留原绑定');
  assert.equal(noOptions.step.startedAt, iso(0));

  const redirected = startLessonPlanStep(first.store, multiPlan, multiPlan.steps[0].stepId, new Date(NOW + 7000), { decisionId: 'd2' });
  assert.notEqual(redirected.store, first.store);
  assert.equal(redirected.createdRun, false);
  assert.equal(redirected.store.runs.length, 1);
  assert.equal(redirected.run.id, first.run.id);
  assert.equal(redirected.step.startedAt, iso(7000));
  assert.equal(redirected.step.decisionId, 'd2');
  assert.equal(redirected.run.updatedAt, iso(7000));
  assert.equal(redirected.run.startedAt, iso(0));
  assert.equal(redirected.step.status, 'running');
  assert.equal(JSON.stringify(first.store), snapshot, '幂等分支不改旧 store');
});

test('start 重进已完成步骤：重新 running、清旧 outcome，其他步骤原引用不动', () => {
  const s0 = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  assert.ok(s0);
  const done1 = applyOutcome(s0.store, 'd1', 'completed', { recordedAt: iso(5000), resultSummary: '第一次完成', evidenceIds: ['ev-1', 'ev-2'] }, new Date(NOW + 6000));
  assert.equal(done1.run.status, 'active');
  assert.equal(done1.run.steps[1].status, 'ready');
  assert.deepEqual(done1.step.evidenceIds, ['ev-1', 'ev-2']);
  const snapshot = JSON.stringify(done1.store);

  const reentered = startLessonPlanStep(done1.store, multiPlan, multiPlan.steps[0].stepId, new Date(NOW + 7000), { decisionId: 'd2' });
  assert.ok(reentered);
  assert.equal(reentered.createdRun, false);
  assert.equal(reentered.store.runs.length, 1);
  assert.equal(reentered.run.id, done1.run.id);
  assert.equal(reentered.run.status, 'active');
  assert.equal(reentered.run.startedAt, iso(0));
  assert.equal(reentered.run.endedAt, null);
  assert.equal(reentered.run.updatedAt, iso(7000));
  assert.equal(reentered.run.currentStepRunId, reentered.step.id);
  const [s1, s2, s3] = reentered.run.steps;
  assert.equal(s1.status, 'running');
  assert.equal(s1.startedAt, iso(7000));
  assert.equal(s1.endedAt, null);
  assert.equal(s1.decisionId, 'd2');
  assert.equal(s1.outcomeId, null);
  assert.equal(s1.outcomeStatus, null);
  assert.equal(s1.resultSummary, null);
  assert.deepEqual(s1.evidenceIds, []);
  assert.equal(s1.reason, null);
  assert.equal(s2, done1.run.steps[1], '其他步骤原引用不动');
  assert.equal(s2.status, 'ready');
  assert.equal(s3, done1.run.steps[2]);
  assert.equal(s3.status, 'pending');
  assert.equal(JSON.stringify(done1.store), snapshot);

  // 未提供 decisionId 的重进：保留原 decisionId，但旧 outcome 仍然清空。
  const doneAgain = applyOutcome(reentered.store, 'd2', 'completed', { recordedAt: iso(8000), resultSummary: '第二次完成' }, new Date(NOW + 9000));
  const reenteredNoId = startLessonPlanStep(doneAgain.store, multiPlan, multiPlan.steps[0].stepId, new Date(NOW + 10_000));
  assert.equal(reenteredNoId.createdRun, false);
  assert.equal(reenteredNoId.step.decisionId, 'd2');
  assert.equal(reenteredNoId.step.status, 'running');
  assert.equal(reenteredNoId.step.outcomeStatus, null);
  assert.equal(reenteredNoId.step.endedAt, null);
  assert.equal(reenteredNoId.step.startedAt, iso(10_000));
});

test('apply completed：写完整 outcome 字段，下一步 ready、run active、currentStepRunId=null', () => {
  const started = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  assert.ok(started);
  const out = makeOutcome('completed', {
    recordedAt: iso(5000),
    resultSummary: '  第一步完成  ',
    evidenceIds: ['ev-1', 'ev-1', ' ev-2 '],
  });
  const applied = applyLessonPlanOutcome(started.store, 'd1', out, new Date(NOW + 6000));
  assert.ok(applied);
  assert.equal(applied.changed, true);
  assert.notEqual(applied.store, started.store);
  assert.equal(applied.store.runs.length, 1);
  assert.equal(applied.run.id, started.run.id);
  assert.equal(applied.store.runs[0], applied.run);

  const [s1, s2, s3] = applied.run.steps;
  assert.equal(applied.step, s1);
  assert.equal(s1.status, 'completed');
  assert.equal(s1.startedAt, iso(0));
  assert.equal(s1.endedAt, iso(5000));
  assert.equal(s1.outcomeId, 'd1:outcome');
  assert.equal(s1.outcomeStatus, 'completed');
  assert.equal(s1.resultSummary, '第一步完成');
  assert.deepEqual(s1.evidenceIds, ['ev-1', 'ev-2']);
  assert.equal(s1.reason, null);
  assert.equal(s1.decisionId, 'd1');
  assert.equal(s2.status, 'ready');
  assert.equal(s2.startedAt, null);
  assert.equal(s2.endedAt, null);
  assert.deepEqual(s2.evidenceIds, []);
  assert.equal(s3.status, 'pending');
  assert.equal(s3, started.run.steps[2], '未涉及步骤保持原引用');
  assert.equal(applied.run.status, 'active');
  assert.equal(applied.run.startedAt, iso(0));
  assert.equal(applied.run.endedAt, null);
  assert.equal(applied.run.updatedAt, iso(6000));
  assert.equal(applied.run.currentStepRunId, null);
  assert.equal(started.run.steps[0].status, 'running', '旧 store 不被修改');
  assert.equal(started.run.steps[1].status, 'pending');
  assert.equal(started.run.updatedAt, iso(0));
});

test('apply completed：全部步骤终态 → run completed；再次 start 同 plan 新建 run（旧 completed run 保留）', () => {
  let store = emptyLessonPlanRunStore();
  let started = startStep(store, multiPlan, 0, 'd1');
  store = started.store;
  const runId = started.run.id;
  let applied = applyOutcome(store, 'd1', 'completed', { recordedAt: iso(5000), resultSummary: '第一步完成' }, new Date(NOW + 6000));
  store = applied.store;
  assert.equal(applied.run.status, 'active');

  started = startStep(store, multiPlan, 1, 'd2', new Date(NOW + 7000));
  assert.equal(started.createdRun, false);
  assert.equal(started.step.status, 'running');
  store = started.store;
  applied = applyOutcome(store, 'd2', 'completed', { recordedAt: iso(8000), resultSummary: '第二步完成' }, new Date(NOW + 9000));
  store = applied.store;
  assert.equal(applied.run.status, 'active');
  assert.equal(applied.run.steps[2].status, 'ready');
  assert.equal(applied.run.currentStepRunId, null);

  started = startStep(store, multiPlan, 2, 'd3', new Date(NOW + 10_000));
  store = started.store;
  applied = applyOutcome(store, 'd3', 'completed', { recordedAt: iso(11_000), resultSummary: '第三步完成' }, new Date(NOW + 12_000));
  assert.equal(applied.changed, true);
  assert.equal(applied.step.status, 'completed');
  assert.equal(applied.run.status, 'completed');
  assert.equal(applied.run.endedAt, iso(11_000));
  assert.equal(applied.run.updatedAt, iso(12_000));
  assert.equal(applied.run.currentStepRunId, null);
  assert.equal(applied.run.startedAt, iso(0));
  assert.ok(applied.run.steps.every((step) => step.status === 'completed'));
  assert.equal(applied.store.runs.length, 1);
  store = applied.store;
  const completedSnapshot = JSON.stringify(applied.run);

  // completed run 不再复用：同一 plan 再次开始 → 追加新 run，旧 run 完全不变。
  const restarted = startStep(store, multiPlan, 0, 'd4', new Date(NOW + 20_000));
  assert.equal(restarted.createdRun, true);
  assert.equal(restarted.store.runs.length, 2);
  assert.equal(restarted.store.runs[0], applied.run);
  assert.equal(JSON.stringify(restarted.store.runs[0]), completedSnapshot);
  assert.notEqual(restarted.run.id, runId);
  assert.equal(restarted.run.status, 'active');
  assert.equal(restarted.run.startedAt, iso(20_000));
  assert.deepEqual(restarted.run.steps.map((step) => step.status), ['running', 'pending', 'pending']);
});

test('单步真实 plan：completed → 整个 run completed；同一 plan 再次 start 新建 run', () => {
  const first = startStep(emptyLessonPlanRunStore(), singlePlan, 0, 'd1');
  assert.equal(first.run.steps.length, 1);
  const applied = applyOutcome(first.store, 'd1', 'completed', { recordedAt: iso(5000), resultSummary: '单步完成' }, new Date(NOW + 6000));
  assert.equal(applied.run.status, 'completed');
  assert.equal(applied.run.endedAt, iso(5000));
  assert.equal(applied.run.currentStepRunId, null);
  assert.equal(applied.step.status, 'completed');
  assert.equal(applied.run.updatedAt, iso(6000));

  const second = startStep(applied.store, singlePlan, 0, 'd2', new Date(NOW + 7000));
  assert.equal(second.createdRun, true);
  assert.equal(second.store.runs.length, 2);
  assert.equal(second.store.runs[0], applied.run);
  assert.notEqual(second.run.id, first.run.id);
  assert.equal(second.run.status, 'active');
  assert.equal(second.run.steps[0].status, 'running');
  assert.equal(second.run.startedAt, iso(7000));
});

test('apply incomplete → blocked、run paused、下一步不 ready；同 decisionId 再练 upgraded → completed 并推进', () => {
  const started = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  assert.ok(started);
  const inc = makeOutcome('incomplete', { recordedAt: iso(5000), resultSummary: '还差一点', evidenceIds: ['ev-a', 'ev-b'] });
  const blocked = applyLessonPlanOutcome(started.store, 'd1', inc, new Date(NOW + 6000));
  assert.ok(blocked);
  assert.equal(blocked.changed, true);
  assert.equal(blocked.step.status, 'blocked');
  assert.equal(blocked.step.endedAt, iso(5000));
  assert.equal(blocked.step.outcomeId, 'd1:outcome');
  assert.equal(blocked.step.outcomeStatus, 'incomplete');
  assert.equal(blocked.step.resultSummary, '还差一点');
  assert.deepEqual(blocked.step.evidenceIds, ['ev-a', 'ev-b']);
  assert.equal(blocked.step.reason, STEP_RUN_OUTCOME_REASONS.incomplete);
  assert.equal(blocked.run.status, 'paused');
  assert.equal(blocked.run.endedAt, null);
  assert.equal(blocked.run.currentStepRunId, null);
  assert.equal(blocked.run.startedAt, iso(0));
  assert.equal(blocked.run.updatedAt, iso(6000));
  assert.deepEqual(blocked.run.steps.map((step) => step.status), ['blocked', 'pending', 'pending']);
  assert.equal(blocked.run.steps[1].status, 'pending', 'incomplete 不推进下一步');
  assert.equal(blocked.step.startedAt, iso(0));
  assert.equal(started.run.steps[0].status, 'running', '旧 store 不被修改');

  // 同一 outcome 重复 apply → 幂等返回原引用。
  const replay = applyLessonPlanOutcome(blocked.store, 'd1', inc, new Date(NOW + 6500));
  assert.equal(replay.changed, false);
  assert.equal(replay.store, blocked.store);
  assert.equal(replay.run, blocked.run);
  assert.equal(replay.step, blocked.step);

  // 再练完成（同一 decisionId 的 incomplete→completed 升级）→ completed，step2 ready。
  const up = makeOutcome('completed', { recordedAt: iso(8000), resultSummary: '再练全部达标', evidenceIds: ['ev-a', 'ev-b', 'ev-c'] });
  const upgraded = applyLessonPlanOutcome(blocked.store, 'd1', up, new Date(NOW + 9000));
  assert.equal(upgraded.changed, true);
  assert.notEqual(upgraded.store, blocked.store);
  assert.equal(upgraded.step.status, 'completed');
  assert.equal(upgraded.step.outcomeStatus, 'completed');
  assert.equal(upgraded.step.outcomeId, 'd1:outcome');
  assert.equal(upgraded.step.endedAt, iso(8000));
  assert.equal(upgraded.step.startedAt, iso(0));
  assert.equal(upgraded.step.resultSummary, '再练全部达标');
  assert.deepEqual(upgraded.step.evidenceIds, ['ev-a', 'ev-b', 'ev-c']);
  assert.equal(upgraded.step.reason, null);
  assert.equal(upgraded.run.status, 'active');
  assert.equal(upgraded.run.currentStepRunId, null);
  assert.equal(upgraded.run.endedAt, null);
  assert.equal(upgraded.run.updatedAt, iso(9000));
  assert.deepEqual(upgraded.run.steps.map((step) => step.status), ['completed', 'ready', 'pending']);
  assert.equal(blocked.run.steps[0].status, 'blocked', '旧 blocked store 不被修改');

  const again = applyLessonPlanOutcome(upgraded.store, 'd1', up, new Date(NOW + 9500));
  assert.equal(again.changed, false);
  assert.equal(again.store, upgraded.store);
  assert.equal(again.step, upgraded.step);
});

test('再练：incomplete 后重新 start 同一步（保留 decisionId）→ running；再回 completed 升级 → 下一步 ready', () => {
  const started = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  const blocked = applyOutcome(started.store, 'd1', 'incomplete', { recordedAt: iso(5000), resultSummary: '未达标' }, new Date(NOW + 6000));
  assert.equal(blocked.run.status, 'paused');

  const retry = startStep(blocked.store, multiPlan, 0, 'd1', new Date(NOW + 7000));
  assert.equal(retry.createdRun, false);
  assert.equal(retry.run.id, started.run.id);
  assert.equal(retry.run.status, 'active');
  assert.equal(retry.step.status, 'running');
  assert.equal(retry.step.startedAt, iso(7000));
  assert.equal(retry.step.endedAt, null);
  assert.equal(retry.step.decisionId, 'd1');
  assert.equal(retry.step.outcomeId, null);
  assert.equal(retry.step.outcomeStatus, null);
  assert.equal(retry.step.resultSummary, null);
  assert.deepEqual(retry.step.evidenceIds, []);
  assert.equal(retry.step.reason, null);
  assert.equal(retry.run.currentStepRunId, retry.step.id);
  assert.deepEqual(retry.run.steps.map((step) => step.status), ['running', 'pending', 'pending']);

  const done = applyOutcome(retry.store, 'd1', 'completed', { recordedAt: iso(8000), resultSummary: '再练通过', evidenceIds: ['ev-new'] }, new Date(NOW + 9000));
  assert.equal(done.changed, true);
  assert.equal(done.step.status, 'completed');
  assert.equal(done.step.outcomeStatus, 'completed');
  assert.deepEqual(done.step.evidenceIds, ['ev-new']);
  assert.equal(done.step.startedAt, iso(7000));
  assert.equal(done.step.endedAt, iso(8000));
  assert.equal(done.run.status, 'active');
  assert.deepEqual(done.run.steps.map((step) => step.status), ['completed', 'ready', 'pending']);
  assert.equal(done.run.currentStepRunId, null);
});

test('多步推进中的 incomplete：保留已完成步骤，下一步不提前 ready；升级后按 order 推进并最终结束', () => {
  let store = emptyLessonPlanRunStore();
  let started = startStep(store, multiPlan, 0, 'd1');
  store = started.store;
  let applied = applyOutcome(store, 'd1', 'completed', { recordedAt: iso(5000), resultSummary: '第一步完成' }, new Date(NOW + 6000));
  store = applied.store;
  assert.deepEqual(applied.run.steps.map((step) => step.status), ['completed', 'ready', 'pending']);

  started = startStep(store, multiPlan, 1, 'd2', new Date(NOW + 7000));
  store = started.store;
  applied = applyOutcome(store, 'd2', 'incomplete', { recordedAt: iso(8000), resultSummary: '第二步未达标' }, new Date(NOW + 9000));
  store = applied.store;
  assert.deepEqual(applied.run.steps.map((step) => step.status), ['completed', 'blocked', 'pending']);
  assert.equal(applied.run.status, 'paused');
  assert.equal(applied.step.startedAt, iso(7000));
  assert.equal(applied.run.steps[0].outcomeStatus, 'completed', '已完成步骤不被本次 incomplete 改写');
  assert.equal(applied.run.steps[2].status, 'pending', '下一步保持 pending，不提前 ready');

  applied = applyOutcome(store, 'd2', 'completed', { recordedAt: iso(10_000), resultSummary: '第二步再练达标' }, new Date(NOW + 11_000));
  store = applied.store;
  assert.deepEqual(applied.run.steps.map((step) => step.status), ['completed', 'completed', 'ready']);
  assert.equal(applied.run.status, 'active');
  assert.equal(applied.run.currentStepRunId, null);

  started = startStep(store, multiPlan, 2, 'd3', new Date(NOW + 12_000));
  store = started.store;
  applied = applyOutcome(store, 'd3', 'completed', { recordedAt: iso(13_000), resultSummary: '第三步完成' }, new Date(NOW + 14_000));
  assert.equal(applied.run.status, 'completed');
  assert.equal(applied.run.endedAt, iso(13_000));
  assert.equal(applied.run.currentStepRunId, null);
  assert.deepEqual(applied.run.steps.map((step) => step.status), ['completed', 'completed', 'completed']);
});

test('apply interrupted：step interrupted、run paused、current null；随后可重新开始同一步', () => {
  const started = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  const out = makeOutcome('interrupted', { recordedAt: iso(4000), resultSummary: '中途退出', evidenceIds: ['ev-x'] });
  const paused = applyLessonPlanOutcome(started.store, 'd1', out, new Date(NOW + 5000));
  assert.ok(paused);
  assert.equal(paused.changed, true);
  assert.equal(paused.step.status, 'interrupted');
  assert.equal(paused.step.endedAt, iso(4000));
  assert.equal(paused.step.outcomeStatus, 'interrupted');
  assert.equal(paused.step.outcomeId, 'd1:outcome');
  assert.equal(paused.step.resultSummary, '中途退出');
  assert.deepEqual(paused.step.evidenceIds, ['ev-x']);
  assert.equal(paused.step.reason, STEP_RUN_OUTCOME_REASONS.interrupted);
  assert.equal(paused.run.status, 'paused');
  assert.equal(paused.run.currentStepRunId, null);
  assert.equal(paused.run.endedAt, null);
  assert.equal(paused.run.updatedAt, iso(5000));
  assert.deepEqual(paused.run.steps.map((step) => step.status), ['interrupted', 'pending', 'pending']);

  const replay = applyLessonPlanOutcome(paused.store, 'd1', out, new Date(NOW + 6000));
  assert.equal(replay.changed, false);
  assert.equal(replay.store, paused.store);

  const restarted = startStep(paused.store, multiPlan, 0, 'd2', new Date(NOW + 7000));
  assert.equal(restarted.createdRun, false);
  assert.equal(restarted.run.id, started.run.id);
  assert.equal(restarted.run.status, 'active');
  assert.equal(restarted.step.status, 'running');
  assert.equal(restarted.step.startedAt, iso(7000));
  assert.equal(restarted.step.decisionId, 'd2');
  assert.equal(restarted.step.outcomeStatus, null);
  assert.equal(restarted.step.endedAt, null);
  assert.deepEqual(restarted.step.evidenceIds, []);
  assert.equal(restarted.run.currentStepRunId, restarted.step.id);
  assert.deepEqual(restarted.run.steps.map((step) => step.status), ['running', 'pending', 'pending']);
});

test('证据/摘要回写：outcome 无 evidenceIds 时保留已有，新步骤为 []；无效 recordedAt 用 now', () => {
  // 新步骤、无 evidenceIds → []。
  const started = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  const noEvidence = makeOutcome('completed', { recordedAt: iso(5000), resultSummary: '完成但没给证据' });
  const done = applyLessonPlanOutcome(started.store, 'd1', noEvidence, new Date(NOW + 6000));
  assert.deepEqual(done.step.evidenceIds, []);
  assert.equal(done.step.endedAt, iso(5000));

  // 先 incomplete 带证据，再 upgrade 不带 evidenceIds → 保留旧证据（不从摘要猜）。
  const s2 = startStep(emptyLessonPlanRunStore(), singlePlan, 0, 'd9');
  const inc = applyOutcome(s2.store, 'd9', 'incomplete', { recordedAt: iso(5000), resultSummary: '差一点', evidenceIds: ['ev-keep-1', 'ev-keep-2'] }, new Date(NOW + 6000));
  assert.deepEqual(inc.step.evidenceIds, ['ev-keep-1', 'ev-keep-2']);
  const up = applyOutcome(inc.store, 'd9', 'completed', { recordedAt: iso(8000), resultSummary: '再练通过' }, new Date(NOW + 9000));
  assert.deepEqual(up.step.evidenceIds, ['ev-keep-1', 'ev-keep-2'], 'outcome 没有 evidenceIds 字段时保留已有');
  assert.equal(up.step.resultSummary, '再练通过');
  assert.equal(up.run.status, 'completed');

  // 无效 recordedAt → 用 now；有效非 ISO → 归一 ISO。
  const s3 = startStep(emptyLessonPlanRunStore(), singlePlan, 0, 'd10');
  const badTime = applyOutcome(s3.store, 'd10', 'completed', { recordedAt: 'not-a-date', resultSummary: '坏时间' }, new Date(NOW + 3000));
  assert.equal(badTime.step.endedAt, iso(3000));
  assert.equal(badTime.run.endedAt, iso(3000));
  assert.equal(badTime.run.updatedAt, iso(3000));
  const s4 = startStep(emptyLessonPlanRunStore(), livePlan, 0, 'd11');
  const looseTime = applyLessonPlanOutcome(s4.store, 'd11', makeOutcome('completed', { recordedAt: '2026-12-20T12:00:05Z', resultSummary: '非毫秒 ISO' }), new Date(NOW + 3000));
  assert.equal(looseTime.step.endedAt, '2026-12-20T12:00:05.000Z');
  assert.equal(looseTime.run.endedAt, '2026-12-20T12:00:05.000Z');
  assert.equal(looseTime.run.updatedAt, iso(3000));
});

test('apply evidenceIds：trim、去空、去重、单条 80 字、最多 120 项，按首次出现顺序', () => {
  const r = startStep(emptyLessonPlanRunStore(), singlePlan, 0, 'd1');
  const longId = 'x'.repeat(120);
  const many = Array.from({ length: 130 }, (_, index) => `ev-${index}`);
  const out = makeOutcome('completed', {
    recordedAt: iso(5000),
    resultSummary: '证据清洗',
    evidenceIds: [' ev-1 ', 'ev-1', '', 7, null, 'ev-2', longId, ...many],
  });
  const a = applyLessonPlanOutcome(r.store, 'd1', out, new Date(NOW + 6000));
  assert.equal(a.changed, true);
  assert.equal(a.step.evidenceIds.length, 120);
  assert.equal(a.step.evidenceIds[0], 'ev-1');
  assert.equal(a.step.evidenceIds[1], 'ev-2');
  assert.equal(a.step.evidenceIds[2], 'x'.repeat(80));
  assert.equal(a.step.evidenceIds[3], 'ev-0');
  assert.equal(a.step.evidenceIds.at(-1), 'ev-118');
  assert.equal(new Set(a.step.evidenceIds).size, 120);
  assert.ok(a.step.evidenceIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 80));
  assert.equal(a.step.evidenceIds.includes('ev-119'), false);
  assert.equal(a.step.evidenceIds.some((id) => id.includes('结果')), false, '不从摘要文本生成证据');
});

test('completed 不可降级：interrupted/incomplete 新 outcome 返回原引用 changed:false', () => {
  const r = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  const done = applyOutcome(r.store, 'd1', 'completed', { recordedAt: iso(5000), resultSummary: '已完成' }, new Date(NOW + 6000));
  const snapshot = JSON.stringify(done.store);

  for (const [status, offset] of [['interrupted', 7000], ['incomplete', 8000]]) {
    const downgrade = applyLessonPlanOutcome(done.store, 'd1', makeOutcome(status, {
      recordedAt: iso(offset),
      resultSummary: '试图降级',
      evidenceIds: ['ev-bad'],
    }), new Date(NOW + offset + 100));
    assert.ok(downgrade, `${status} 入参合法，应返回结果对象`);
    assert.equal(downgrade.changed, false, `${status} 不得降级 completed`);
    assert.equal(downgrade.store, done.store);
    assert.equal(downgrade.run, done.run);
    assert.equal(downgrade.step, done.step);
  }
  assert.equal(JSON.stringify(done.store), snapshot);
  assert.equal(done.step.outcomeStatus, 'completed');
  assert.equal(done.step.status, 'completed');
  assert.equal(done.step.endedAt, iso(5000));
  assert.equal(done.step.resultSummary, '已完成');
  assert.deepEqual(done.step.evidenceIds, []);
  assert.equal(done.run.status, 'active');

  // 旧数据里 status 已是 completed、但 outcomeStatus 缺失：同样不可被降级。
  const raw = JSON.parse(JSON.stringify(done.store));
  raw.runs[0].steps[0].outcomeStatus = null;
  raw.runs[0].steps[0].outcomeId = null;
  raw.runs[0].steps[0].reason = '旧数据';
  const migrated = migrateLessonPlanRunStore(raw);
  assert.equal(migrated.runs[0].steps[0].status, 'completed');
  assert.equal(migrated.runs[0].steps[0].outcomeStatus, null);
  const guarded = applyLessonPlanOutcome(migrated, 'd1', makeOutcome('interrupted', { recordedAt: iso(9000), resultSummary: '不能降级' }), new Date(NOW + 9100));
  assert.equal(guarded.changed, false);
  assert.equal(guarded.store, migrated);
  assert.equal(guarded.step.status, 'completed');
  assert.equal(guarded.step.outcomeStatus, null);
});

test('apply 幂等：同一 outcome 重复回放返回原引用，不推进已开始的下一步；同状态新摘要/证据才更新', () => {
  const r = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  const out = makeOutcome('completed', { recordedAt: iso(5000), resultSummary: '完成 A', evidenceIds: ['ev-2', 'ev-1', 'ev-2'] });
  const first = applyLessonPlanOutcome(r.store, 'd1', out, new Date(NOW + 6000));
  assert.equal(first.changed, true);
  assert.deepEqual(first.step.evidenceIds, ['ev-2', 'ev-1']);
  assert.equal(first.run.steps[1].status, 'ready');

  for (const at of [NOW + 6000, NOW + 60_000]) {
    const replay = applyLessonPlanOutcome(first.store, 'd1', out, new Date(at));
    assert.equal(replay.changed, false);
    assert.equal(replay.store, first.store);
    assert.equal(replay.run, first.run);
    assert.equal(replay.step, first.step);
  }
  // 同一状态/摘要/evidenceIds、但 recordedAt/now 不同 → 仍幂等（endedAt 保持首次结果，不推进 updatedAt）。
  const replayLater = applyLessonPlanOutcome(first.store, 'd1', { ...out, recordedAt: iso(999_000) }, new Date(NOW + 999_100));
  assert.equal(replayLater.changed, false);
  assert.equal(replayLater.store, first.store);
  assert.equal(replayLater.step.endedAt, iso(5000));
  assert.equal(first.run.updatedAt, iso(6000));

  // 下一步已开始后回放旧 completed outcome：不改 store，不把 step3 提前置 ready。
  const started2 = startStep(first.store, multiPlan, 1, 'd2', new Date(NOW + 7000));
  assert.equal(started2.run.steps[1].status, 'running');
  assert.equal(started2.run.steps[2].status, 'pending');
  assert.equal(started2.run.currentStepRunId, started2.run.steps[1].id);
  const snapshot = JSON.stringify(started2.store);
  const replayAfterStart = applyLessonPlanOutcome(started2.store, 'd1', out, new Date(NOW + 8000));
  assert.equal(replayAfterStart.changed, false);
  assert.equal(replayAfterStart.store, started2.store);
  assert.equal(replayAfterStart.run, started2.run);
  assert.equal(replayAfterStart.step, started2.run.steps[0]);
  assert.equal(JSON.stringify(started2.store), snapshot);
  assert.equal(started2.run.steps[2].status, 'pending');
  assert.equal(started2.run.currentStepRunId, started2.run.steps[1].id);

  // 同状态但摘要/证据变化 → 新对象；只更新该步骤，不重复推进下一步。
  const changed = applyLessonPlanOutcome(started2.store, 'd1', {
    ...out,
    resultSummary: '完成 A（补充证据）',
    evidenceIds: ['ev-3'],
  }, new Date(NOW + 9000));
  assert.equal(changed.changed, true);
  assert.notEqual(changed.store, started2.store);
  assert.equal(changed.step.resultSummary, '完成 A（补充证据）');
  assert.deepEqual(changed.step.evidenceIds, ['ev-3']);
  assert.equal(changed.run.status, 'active');
  assert.equal(changed.run.currentStepRunId, started2.run.steps[1].id);
  assert.equal(changed.run.steps[1].status, 'running');
  assert.equal(changed.run.steps[2].status, 'pending', '已 completed 步骤的细节更新不推进新的 pending');
});

test('apply：找不到 decision 或非法入参 → null，不改输入', () => {
  const r = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  const snapshot = JSON.stringify(r.store);
  const out = makeOutcome('completed', { recordedAt: iso(5000), resultSummary: 'ok' });

  assert.equal(applyLessonPlanOutcome(r.store, 'missing', out, NOW_DATE), null);
  for (const badDecision of ['', '   ', null, undefined, 42, {}, 'x'.repeat(101)]) {
    assert.equal(applyLessonPlanOutcome(r.store, badDecision, out, NOW_DATE), null, `非法 decisionId: ${String(badDecision)}`);
  }
  for (const badOutcome of [
    null, undefined, 'completed', 42, [], {},
    { status: 'done', resultSummary: 'x' },
    { status: 'completed', evidenceIds: 'ev-1' },
    { status: 'completed', evidenceIds: { 0: 'ev' } },
  ]) {
    assert.equal(applyLessonPlanOutcome(r.store, 'd1', badOutcome, NOW_DATE), null, `非法 outcome: ${JSON.stringify(badOutcome)}`);
  }
  for (const badNow of [null, '2026-12-20T12:00:00.000Z', NOW, new Date('invalid'), { getTime: () => NOW }]) {
    assert.equal(applyLessonPlanOutcome(r.store, 'd1', out, badNow), null, `非法 now: ${String(badNow)}`);
  }
  for (const badStore of [null, undefined, {}, [], { version: 2, runs: [] }, { version: 1, runs: {} }, { version: 1, runs: null }]) {
    assert.equal(applyLessonPlanOutcome(badStore, 'd1', out, NOW_DATE), null);
  }
  assert.equal(JSON.stringify(r.store), snapshot);
  assert.equal(r.store.runs[0].steps[0].status, 'running');
  assert.equal(applyLessonPlanOutcome(r.store, 'd1', out, NOW_DATE).changed, true, '失败调用不应破坏后续合法调用');
});

test('start：非法 plan/stepId/now/store → null 且不改输入', () => {
  const empty = emptyLessonPlanRunStore();
  const snapshot = JSON.stringify([empty, multiPlan]);
  const target = multiPlan.steps[0].stepId;

  const badPlans = [
    null, undefined, 'plan', 42, [], {},
    { ...multiPlan, version: 2 },
    { ...multiPlan, schemaVersion: 'yaya-lesson-plan-v0' },
    { ...multiPlan, planId: '' },
    { ...multiPlan, planId: '   ' },
    { ...multiPlan, status: 'weird' },
    { ...multiPlan, steps: [] },
    { ...multiPlan, steps: 'none' },
    { ...multiPlan, steps: [null] },
    { ...multiPlan, steps: [{ ...multiPlan.steps[0], stepId: '' }] },
    { ...multiPlan, steps: [{ ...multiPlan.steps[0], activityKey: ' ' }] },
    { ...multiPlan, steps: [{ ...multiPlan.steps[0], action: 'dance' }] },
    { ...multiPlan, steps: [{ ...multiPlan.steps[0] }, { ...multiPlan.steps[1], stepId: multiPlan.steps[0].stepId }] },
  ];
  for (const bad of badPlans) {
    assert.equal(startLessonPlanStep(empty, bad, target, NOW_DATE), null, `非法 plan 应返回 null: ${JSON.stringify(bad)?.slice(0, 80)}`);
  }
  for (const badStepId of ['', '   ', 'lp-missing:step-1', null, undefined, 42, `${multiPlan.steps[1].stepId} `]) {
    assert.equal(startLessonPlanStep(empty, multiPlan, badStepId, NOW_DATE), null, `非法 stepId: ${String(badStepId)}`);
  }
  const wrapUpPlan = buildPlan({ sessionMinutes: 0 });
  assert.equal(wrapUpPlan.status, 'wrap_up');
  assert.equal(startLessonPlanStep(empty, wrapUpPlan, 'none', NOW_DATE), null, 'wrap_up 无 steps，不能启动');
  const noContentPlan = buildPlan({ ageMonths: 100 });
  assert.equal(noContentPlan.status, 'no_content');
  assert.equal(startLessonPlanStep(empty, noContentPlan, 'none', NOW_DATE), null, 'no_content 无 steps，不能启动');

  for (const badNow of [null, '2026-12-20T12:00:00.000Z', NOW, new Date('invalid'), { getTime: () => NOW }]) {
    assert.equal(startLessonPlanStep(empty, multiPlan, target, badNow), null, `非法 now: ${String(badNow)}`);
  }
  for (const badStore of [null, undefined, {}, [], { version: 2, runs: [] }, { version: 1, runs: {} }, { version: 1, runs: null }, 'store']) {
    assert.equal(startLessonPlanStep(badStore, multiPlan, target, NOW_DATE), null);
  }
  assert.equal(JSON.stringify([empty, multiPlan]), snapshot);
  assert.equal(empty.runs.length, 0);
  // 成功路径仍可用。
  assert.equal(startLessonPlanStep(empty, multiPlan, target, NOW_DATE).createdRun, true);
});

test('familyId/studentId：新 run 默认 null、不伪造；仅取 options；复用不篡改', () => {
  const plain = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  assert.equal(plain.run.familyId, null);
  assert.equal(plain.run.studentId, null);

  const withIds = startLessonPlanStep(emptyLessonPlanRunStore(), multiPlan, multiPlan.steps[0].stepId, NOW_DATE, {
    decisionId: 'd1',
    familyId: 'family-local-1',
    studentId: 'student-local-1',
  });
  assert.equal(withIds.run.familyId, 'family-local-1');
  assert.equal(withIds.run.studentId, 'student-local-1');

  const blanks = startLessonPlanStep(emptyLessonPlanRunStore(), multiPlan, multiPlan.steps[0].stepId, NOW_DATE, {
    decisionId: 'd1',
    familyId: '   ',
    studentId: 42,
  });
  assert.equal(blanks.run.familyId, null);
  assert.equal(blanks.run.studentId, null);

  const long = startLessonPlanStep(emptyLessonPlanRunStore(), multiPlan, multiPlan.steps[0].stepId, NOW_DATE, {
    familyId: 'f'.repeat(300),
    studentId: ' s ',
  });
  assert.equal(long.run.familyId.length, 120);
  assert.equal(long.run.studentId, 's');

  // 复用 run：options 中的不同身份不覆盖创建时的值。
  const reused = startLessonPlanStep(withIds.store, multiPlan, multiPlan.steps[1].stepId, new Date(NOW + 1000), {
    decisionId: 'd2',
    familyId: 'family-other',
    studentId: 'student-other',
  });
  assert.equal(reused.createdRun, false);
  assert.equal(reused.run.familyId, 'family-local-1');
  assert.equal(reused.run.studentId, 'student-local-1');

  // apply 不会改身份占位。
  const applied = applyOutcome(reused.store, 'd1', 'completed', { recordedAt: iso(3000), resultSummary: '完成' }, new Date(NOW + 4000));
  assert.equal(applied.run.familyId, 'family-local-1');
  assert.equal(applied.run.studentId, 'student-local-1');
});

test('纯函数：deepFreeze 输入、不依赖 Date.now/localStorage、确定性、未涉及 run/step 保持引用', () => {
  const first = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  const second = startStep(first.store, singlePlan, 0, 'd20', new Date(NOW + 500));
  const store = deepFreeze(second.store);
  const snapshot = JSON.stringify(store);
  const outcome = makeOutcome('completed', { recordedAt: iso(5000), resultSummary: '第二步完成' });

  const originalNow = Date.now;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let storageTouched = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { storageTouched = true; throw new Error('start/apply 不应读取 localStorage'); },
  });
  Date.now = () => { throw new Error('显式传入 now 时不应调用 Date.now'); };
  let started;
  let applied;
  let startedAgain;
  let appliedAgain;
  try {
    started = startLessonPlanStep(store, multiPlan, multiPlan.steps[1].stepId, new Date(NOW + 1000), { decisionId: 'd2' });
    assert.ok(started);
    applied = applyLessonPlanOutcome(started.store, 'd2', outcome, new Date(NOW + 6000));
    assert.ok(applied);
    startedAgain = startLessonPlanStep(store, multiPlan, multiPlan.steps[1].stepId, new Date(NOW + 1000), { decisionId: 'd2' });
    appliedAgain = applyLessonPlanOutcome(startedAgain.store, 'd2', outcome, new Date(NOW + 6000));
  } finally {
    Date.now = originalNow;
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  }
  assert.equal(storageTouched, false, 'start/apply 不得访问 localStorage');
  assert.equal(JSON.stringify(store), snapshot, '冻结的输入不得被修改');
  assert.deepEqual(startedAgain, started, '相同输入 + 相同 now → 确定性结果');
  assert.deepEqual(appliedAgain, applied);

  // store 含 runA（multiPlan，原 active）与 runB（singlePlan，原 active）。
  assert.equal(store.runs[0], first.run);
  assert.equal(store.runs[1], second.run);
  assert.equal(started.store.runs[0], started.run);
  assert.equal(started.store.runs[1], second.run, '其它 run 保持引用');
  assert.notEqual(started.run, first.run);
  assert.equal(started.run.steps[2], first.run.steps[2], '未涉及步骤保持引用');
  assert.notEqual(started.run.steps[0], first.run.steps[0], '被替代的 running 步骤是新对象');
  assert.equal(started.run.steps[0].status, 'interrupted');
  assert.equal(started.run.steps[1].status, 'running');

  assert.equal(applied.store.runs[0], applied.run);
  assert.equal(applied.store.runs[1], second.run);
  assert.equal(applied.run.steps[0], started.run.steps[0], 'apply 不重写未涉及步骤');
  assert.notEqual(applied.run.steps[1], started.run.steps[1]);
  assert.notEqual(applied.store, started.store);
  assert.notEqual(applied.run, started.run);
  assert.notEqual(applied.step, started.step);
  assert.equal(JSON.stringify(store), snapshot);
});

test('MAX_LESSON_PLAN_RUNS：新 run 追加只保留最近 30 条；复用不增不减、run id 不冲突', () => {
  const plans = Array.from({ length: 31 }, (_, index) => buildPlan({ nowMs: NOW + index * 1000, requestedMode: 'guided_words', sessionMinutes: 8 + index }));
  assert.equal(new Set(plans.map((plan) => plan.planId)).size, 31);
  assert.ok(plans.every((plan) => plan.steps.length === 1));

  let store = emptyLessonPlanRunStore();
  const runIds = [];
  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index];
    const started = startLessonPlanStep(store, plan, plan.steps[0].stepId, new Date(NOW + index * 1000), { decisionId: `d-${index}` });
    assert.ok(started, `第 ${index} 个计划应可开始`);
    assert.equal(started.createdRun, true);
    store = started.store;
    runIds.push(started.run.id);
  }
  assert.equal(store.runs.length, MAX_LESSON_PLAN_RUNS);
  assert.deepEqual(store.runs.map((run) => run.planId), plans.slice(1).map((plan) => plan.planId), '只保留最近 30 条（丢弃最早一条）');
  assert.equal(new Set(runIds).size, 31, 'run id 不得冲突');
  assert.ok(store.runs.every((run) => run.status === 'active'));

  // 复用最近一条：数量保持 30，旧的最早一条不会被挤掉。
  const lastPlan = plans[30];
  const again = startLessonPlanStep(store, lastPlan, lastPlan.steps[0].stepId, new Date(NOW + 40_000), { decisionId: 'd-last' });
  assert.equal(again.createdRun, false);
  assert.equal(again.store.runs.length, 30);
  assert.equal(again.store.runs[0].planId, plans[1].planId);
  assert.equal(again.run.planId, lastPlan.planId);
  assert.equal(again.step.startedAt, iso(40_000));
  assert.equal(again.step.decisionId, 'd-last');
});

test('migrate：只接受 version 1 + runs 数组；保留合法 run、丢弃非法 run、不修改输入', () => {
  const valid = rawRun({ id: 'lpr-good', steps: [rawStep({ id: 'lpr-good:step-1', planRunId: 'lpr-good' })] });
  const emptyInputs = [
    null, undefined, 42, 'x', [], {},
    { version: '1', runs: [] },
    { version: 2, runs: [valid] },
    { version: 1, runs: null },
    { version: 1, runs: 'none' },
    { version: 1 },
    { runs: [] },
  ];
  for (const input of emptyInputs) {
    assert.deepEqual(migrateLessonPlanRunStore(input), emptyLessonPlanRunStore(), `应返回空 store: ${JSON.stringify(input)?.slice(0, 80)}`);
  }
  assert.deepEqual(migrateLessonPlanRunStore('{"version":1,"runs":[]}'), emptyLessonPlanRunStore());
  assert.deepEqual(migrateLessonPlanRunStore('{bad'), emptyLessonPlanRunStore());

  const badRuns = [
    null, 1, 'run', [], {},
    { ...valid, id: '' },
    { ...valid, id: '   ' },
    { ...valid, planId: '' },
    { ...valid, planId: '  ' },
    { ...valid, status: 'unknown' },
    { ...valid, status: undefined },
    { ...valid, version: 2 },
    { ...valid, steps: 'none' },
    { ...valid, steps: [] },
    { ...valid, steps: [null, 5, 'x', {}] },
    { ...valid, createdAt: 'bad', updatedAt: 'bad' },
    { ...valid, createdAt: 'bad', updatedAt: undefined },
  ];
  const input = { version: 1, runs: [valid, ...badRuns] };
  const migrated = migrateLessonPlanRunStore(input);
  assert.equal(migrated.version, 1);
  assert.equal(migrated.runs.length, 1);
  assert.equal(migrated.runs[0].id, 'lpr-good');
  assert.deepEqual(Object.keys(migrated.runs[0]).sort(), [...RUN_FIELDS].sort());
  assert.deepEqual(Object.keys(migrated.runs[0].steps[0]).sort(), [...STEP_RUN_FIELDS].sort());
  assert.equal(migrated.runs[0].version, 1);
  assert.equal(migrated.runs[0].planId, 'lp-m');
  assert.equal(migrated.runs[0].familyId, null);

  const frozenInput = deepFreeze(JSON.parse(JSON.stringify(input)));
  assert.deepEqual(migrateLessonPlanRunStore(frozenInput), migrated, 'migrate 不修改输入');
});

test('migrate：步骤字段安全清洗（时间/ID/evidence/长度/非法步骤丢弃/重复去重）', () => {
  const dirtyStep = rawStep({
    id: '  step-run-1  ',
    planRunId: 'wrong-run',
    stepId: '  lp-m:step-1  ',
    order: 'not-number',
    activityKey: '  unit:activity  ',
    activityTitle: '   ',
    action: 'guide',
    strategyId: '  strat  ',
    status: 'blocked',
    startedAt: '2026-12-20T12:00:00Z',
    endedAt: 'not-a-date',
    decisionId: '  d-1  ',
    outcomeId: '  ',
    outcomeStatus: 'nonsense',
    resultSummary: '  摘'.padEnd(600, '要'),
    evidenceIds: [' ev-1 ', 'ev-1', '', 7, null, 'ev-2', 'z'.repeat(100)],
    reason: '  原因'.padEnd(300, '!'),
  });
  const longTitleStep = rawStep({
    id: 'step-run-2',
    stepId: 'lp-m:step-2',
    order: 2,
    activityKey: 'unit:activity-2',
    activityTitle: '标'.repeat(300),
  });
  const invalidSteps = [
    null, 1, 'x', [],
    rawStep({ id: '' }),
    rawStep({ id: '   ' }),
    rawStep({ stepId: '' }),
    rawStep({ stepId: '   ' }),
    rawStep({ activityKey: '' }),
    rawStep({ activityKey: '   ' }),
    rawStep({ status: 'unknown' }),
    rawStep({ action: 'dance' }),
    rawStep({ action: undefined }),
    rawStep({ id: 'dup-id', stepId: 'lp-m:dup-step' }),
    rawStep({ id: 'dup-id', stepId: 'lp-m:dup-step-2' }),
    rawStep({ id: 'step-run-1', stepId: 'lp-m:dup-step-3' }),
    rawStep({ id: 'step-run-9', stepId: 'lp-m:step-1' }),
  ];
  const run = rawRun({
    id: 'lpr-clean-1',
    status: 'active',
    currentStepRunId: 'unknown-step',
    steps: [dirtyStep, ...invalidSteps, longTitleStep],
  });
  const migrated = migrateLessonPlanRunStore({ version: 1, runs: [run] });
  assert.equal(migrated.runs.length, 1);
  const clean = migrated.runs[0];
  assert.equal(clean.id, 'lpr-clean-1');
  assert.equal(clean.steps.length, 3, '非法/重复步骤被丢弃，只保留 3 个合法步骤');
  const [s1, s2, s3] = clean.steps;
  assert.equal(s1.id, 'step-run-1');
  assert.equal(s1.planRunId, 'lpr-clean-1');
  assert.equal(s1.stepId, 'lp-m:step-1');
  assert.equal(s1.order, 1, '非法 order 回退为数组位置');
  assert.equal(s1.activityKey, 'unit:activity');
  assert.equal(s1.activityTitle, 'unit:activity', '空标题回退 activityKey');
  assert.equal(s1.action, 'guide');
  assert.equal(s1.strategyId, 'strat');
  assert.equal(s1.status, 'blocked');
  assert.equal(s1.startedAt, '2026-12-20T12:00:00.000Z');
  assert.equal(s1.endedAt, null);
  assert.equal(s1.decisionId, 'd-1');
  assert.equal(s1.outcomeId, null);
  assert.equal(s1.outcomeStatus, null);
  assert.equal(s1.resultSummary, '  摘'.padEnd(600, '要').trim().slice(0, 500));
  assert.equal(s1.resultSummary.length, 500);
  assert.deepEqual(s1.evidenceIds, ['ev-1', 'ev-2', 'z'.repeat(80)]);
  assert.equal(s1.reason, '  原因'.padEnd(300, '!').trim().slice(0, 200));
  assert.equal(s1.reason.length, 200);
  assert.equal(s2.id, 'dup-id', '同 id 的第二个步骤被丢弃，先出现的保留');
  assert.equal(s2.stepId, 'lp-m:dup-step');
  assert.equal(s2.status, 'pending');
  assert.equal(s3.id, 'step-run-2');
  assert.equal(s3.order, 2);
  assert.equal(s3.activityTitle.length, 200);
  assert.equal(s3.activityKey, 'unit:activity-2');
  assert.equal(s3.status, 'pending');
  assert.equal(clean.currentStepRunId, null, 'active 但没有 running 步骤 → current 归 null');
});

test('migrate：时间字段归一/回退、currentStepRunId 仅指向 active 的 running 步骤', () => {
  const runningStep = rawStep({
    id: 'step-run-1',
    stepId: 'lp-m:step-1',
    status: 'running',
    startedAt: '2026-12-20T12:00:00Z',
    decisionId: 'd-1',
  });
  const run = rawRun({
    id: 'lpr-time-1',
    status: 'active',
    createdAt: '2026-12-20T12:00:00Z',
    startedAt: 'not-a-date',
    endedAt: '2026-12-20T12:30:00Z',
    updatedAt: 'bad-date',
    currentStepRunId: 'nowhere',
    steps: [runningStep],
  });
  const migrated = migrateLessonPlanRunStore({ version: 1, runs: [run] });
  const clean = migrated.runs[0];
  assert.equal(clean.createdAt, iso(0));
  assert.equal(clean.updatedAt, iso(0), 'updatedAt 无效时回退 createdAt');
  assert.equal(clean.startedAt, null);
  assert.equal(clean.endedAt, iso(1_800_000));
  assert.equal(clean.currentStepRunId, 'step-run-1', 'active + 唯一 running → 补 current');

  const raw = JSON.parse(JSON.stringify({ version: 1, runs: [run] }));
  raw.runs[0].currentStepRunId = 'step-run-1';
  assert.equal(migrateLessonPlanRunStore(raw).runs[0].currentStepRunId, 'step-run-1');
  raw.runs[0].status = 'paused';
  assert.equal(migrateLessonPlanRunStore(raw).runs[0].currentStepRunId, null);
  raw.runs[0].status = 'completed';
  assert.equal(migrateLessonPlanRunStore(raw).runs[0].currentStepRunId, null);
  raw.runs[0].status = 'created';
  assert.equal(migrateLessonPlanRunStore(raw).runs[0].currentStepRunId, null);

  // createdAt 无效但 updatedAt 有效 → 用 updatedAt 兜底 createdAt。
  const fallback = rawRun({ createdAt: 'bad', updatedAt: iso(9000) });
  const fb = migrateLessonPlanRunStore({ version: 1, runs: [fallback] });
  assert.equal(fb.runs.length, 1);
  assert.equal(fb.runs[0].createdAt, iso(9000));
  assert.equal(fb.runs[0].updatedAt, iso(9000));

  // 身份占位只保留非空字符串或 null。
  const family = migrateLessonPlanRunStore({ version: 1, runs: [rawRun({ familyId: '  fam  ', studentId: 7 })] });
  assert.equal(family.runs[0].familyId, 'fam');
  assert.equal(family.runs[0].studentId, null);

  // 数值字段清理。
  const numbers = migrateLessonPlanRunStore({ version: 1, runs: [rawRun({ courseRevision: 'x', ageMonths: NaN, timeBudgetMs: -20 })] });
  assert.equal(numbers.runs[0].courseRevision, 0);
  assert.equal(numbers.runs[0].ageMonths, 0);
  assert.equal(numbers.runs[0].timeBudgetMs, 0);
  assert.equal(numbers.runs[0].status, 'active');
});

test('migrate：run id 去重保留后者、保持顺序；去重后只留最近 30 条', () => {
  const runAt = (index, overrides = {}) => rawRun({
    id: `lpr-dup-${String(index).padStart(2, '0')}`,
    planId: `lp-${index}`,
    updatedAt: iso(index * 1000),
    ...overrides,
  });
  const dup = migrateLessonPlanRunStore({
    version: 1,
    runs: [
      runAt(0, { id: 'same', planId: 'old' }),
      runAt(1, { id: 'keep-a', planId: 'a' }),
      runAt(2, { id: 'same', planId: 'new' }),
      runAt(3, { id: 'keep-b', planId: 'b' }),
    ],
  });
  assert.deepEqual(dup.runs.map((item) => item.id), ['keep-a', 'same', 'keep-b']);
  assert.equal(dup.runs[1].planId, 'new', '重复 run id 保留后者');

  const many = Array.from({ length: 35 }, (_, index) => runAt(index));
  const withDup = migrateLessonPlanRunStore({ version: 1, runs: [...many, many[30]] });
  assert.equal(withDup.runs.length, MAX_LESSON_PLAN_RUNS);
  assert.equal(withDup.runs[0].id, many[5].id, '丢弃最早的 5 个合法唯一 run');
  assert.equal(withDup.runs.at(-1).id, many[30].id);
  assert.equal(withDup.runs.at(-1).planId, many[30].planId);
  assert.ok(withDup.runs.some((item) => item.id === many[31].id));
  assert.equal(new Set(withDup.runs.map((item) => item.id)).size, MAX_LESSON_PLAN_RUNS);

  // 坏条目夹在中间不应挤掉合法记录。
  const dirty = migrateLessonPlanRunStore({
    version: 1,
    runs: [null, ...many.slice(0, 29), { id: 'bad' }, ...many.slice(29)],
  });
  assert.equal(dirty.runs.length, MAX_LESSON_PLAN_RUNS);
  assert.equal(dirty.runs[0].id, many[5].id);
  assert.equal(dirty.runs.at(-1).id, many[34].id);
});

test('migrate：真实混合 store 对象/JSON 往返，不丢字段、不修改输入', () => {
  const store = buildMixedStore();
  assert.equal(store.runs.length, 3);
  assert.deepEqual(store.runs.map((run) => run.status), ['completed', 'paused', 'active']);

  const fromObject = migrateLessonPlanRunStore(store);
  assert.deepEqual(fromObject, store, '真实 store 应可无损往返（migrate 归一后与生成结果一致）');
  assert.deepEqual(migrateLessonPlanRunStore(JSON.stringify(store)), store);

  const frozen = deepFreeze(JSON.parse(JSON.stringify(store)));
  assert.deepEqual(migrateLessonPlanRunStore(frozen), store);

  for (const run of fromObject.runs) {
    assert.ok(Number.isFinite(Date.parse(run.createdAt)));
    assert.ok(Number.isFinite(Date.parse(run.updatedAt)));
    assert.ok(Number.isFinite(Date.parse(run.startedAt)));
    for (const step of run.steps) {
      assert.equal(step.planRunId, run.id);
      for (const time of [step.startedAt, step.endedAt]) {
        assert.ok(time === null || Number.isFinite(Date.parse(time)));
      }
    }
  }
  const [completed, paused, active] = fromObject.runs;
  assert.equal(completed.endedAt, iso(11_000));
  assert.equal(completed.currentStepRunId, null);
  assert.equal(paused.currentStepRunId, null);
  assert.equal(paused.steps[1].status, 'blocked');
  assert.equal(paused.steps[1].outcomeStatus, 'incomplete');
  assert.equal(active.status, 'active');
  assert.equal(active.currentStepRunId, active.steps[0].id);
  assert.equal(active.steps[0].status, 'running');
});

test('load/save：按约定 key 往返真实 store；保存的是验证后的 JSON；load 不写', () => {
  const store = buildMixedStore();
  const storage = memoryStorage();
  assert.equal(saveLessonPlanRunStore(store, storage), true);
  const writes = storage.calls.filter((call) => call[0] === 'setItem');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][1], LESSON_PLAN_RUN_STORAGE_KEY);
  const raw = storage.peek(LESSON_PLAN_RUN_STORAGE_KEY);
  assert.equal(typeof raw, 'string');
  assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ['runs', 'version']);
  assert.deepEqual(JSON.parse(raw), store);
  assert.deepEqual(loadLessonPlanRunStore(storage), store);
  assert.equal(storage.calls.filter((call) => call[0] === 'setItem').length, 1, 'load 不应写 storage');
  assert.equal(storage.peek(LESSON_PLAN_RUN_STORAGE_KEY), raw, 'load 不应改写原存储字符串');
});

test('save：非法外壳/异常 storage 返回 false 且不写入；合法外壳先清洗坏条目再写', () => {
  const store = buildMixedStore();
  const storage = memoryStorage();
  for (const bad of [null, undefined, {}, [], { version: 2, runs: [] }, { version: 1, runs: null }, { version: 1, runs: 'x' }, 'store']) {
    assert.equal(saveLessonPlanRunStore(bad, storage), false);
  }
  assert.equal(storage.calls.filter((call) => call[0] === 'setItem').length, 0, '非法 store 不得覆盖已有存储');
  assert.equal(storage.peek(LESSON_PLAN_RUN_STORAGE_KEY), null);

  assert.equal(saveLessonPlanRunStore(store, null), false);
  assert.equal(saveLessonPlanRunStore(store, {}), false);
  assert.equal(saveLessonPlanRunStore(store, { getItem: () => null }), false);
  assert.equal(saveLessonPlanRunStore(store, throwingStorage()), false);
  assert.equal(saveLessonPlanRunStore(store, { getItem: () => null, setItem: () => false }), false);
  assert.equal(saveLessonPlanRunStore(store, { getItem: () => null, setItem: 'x' }), false);

  // 合法外壳 + 坏条目 → 清洗后写。
  const dirty = {
    version: 1,
    runs: [...store.runs, null, { id: '' }, { ...JSON.parse(JSON.stringify(store.runs[0])), id: '' }],
  };
  const dirtyStorage = memoryStorage();
  assert.equal(saveLessonPlanRunStore(dirty, dirtyStorage), true);
  const written = dirtyStorage.peek(LESSON_PLAN_RUN_STORAGE_KEY);
  assert.deepEqual(JSON.parse(written), migrateLessonPlanRunStore(dirty));
  assert.deepEqual(loadLessonPlanRunStore(dirtyStorage), store);
});

test('load：损坏 JSON/错误版本/部分坏条目/异常 storage 安全恢复，不写回', () => {
  assert.deepEqual(loadLessonPlanRunStore(null), emptyLessonPlanRunStore());
  assert.deepEqual(loadLessonPlanRunStore({}), emptyLessonPlanRunStore());
  assert.deepEqual(loadLessonPlanRunStore({ getItem: () => undefined }), emptyLessonPlanRunStore());
  assert.deepEqual(loadLessonPlanRunStore(throwingStorage()), emptyLessonPlanRunStore());

  const badRawValues = [
    '{bad', '', 'null', '[]', '{}',
    JSON.stringify({ version: 2, runs: [] }),
    JSON.stringify({ version: 1, runs: {} }),
    JSON.stringify({ version: 1, runs: [null, 1, 'x'] }),
  ];
  for (const raw of badRawValues) {
    const storage = memoryStorage({ [LESSON_PLAN_RUN_STORAGE_KEY]: raw });
    assert.deepEqual(loadLessonPlanRunStore(storage), emptyLessonPlanRunStore(), `损坏 JSON 应返回空 store: ${raw.slice(0, 40)}`);
    assert.equal(storage.peek(LESSON_PLAN_RUN_STORAGE_KEY), raw, 'load 不应清空或改写损坏存储');
  }

  const store = buildMixedStore();
  const raw = JSON.stringify({
    version: 1,
    runs: [null, store.runs[0], { id: '' }, store.runs[1], 42, store.runs[2]],
  });
  const storage = memoryStorage({ [LESSON_PLAN_RUN_STORAGE_KEY]: raw });
  assert.deepEqual(loadLessonPlanRunStore(storage), store);
  assert.equal(storage.peek(LESSON_PLAN_RUN_STORAGE_KEY), raw);
});

test('默认 storage：无浏览器环境安全；全局 localStorage 存在时自动使用；hostile storage 安全', () => {
  const store = buildMixedStore();
  assert.deepEqual(loadLessonPlanRunStore(), emptyLessonPlanRunStore());
  assert.equal(saveLessonPlanRunStore(store), false);

  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const stub = memoryStorage();
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: stub });
    assert.equal(saveLessonPlanRunStore(store), true);
    assert.ok(stub.peek(LESSON_PLAN_RUN_STORAGE_KEY));
    assert.deepEqual(loadLessonPlanRunStore(), store);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }

  const hostile = new Proxy({}, {
    get() { throw new Error('storage property access blocked'); },
    set() { throw new Error('storage property access blocked'); },
  });
  assert.deepEqual(loadLessonPlanRunStore(hostile), emptyLessonPlanRunStore());
  assert.equal(saveLessonPlanRunStore(store, hostile), false);
  assert.deepEqual(loadLessonPlanRunStore(Object.create(null)), emptyLessonPlanRunStore());
  assert.equal(saveLessonPlanRunStore(store, Object.create(null)), false);
});

test('latestLessonPlanRuns：最近优先、默认 3 条、limit 边界、坏 store/坏 run 安全', () => {
  // timeBudget 不同 → 内容指纹不同，确保创建 5 个独立 run（仅时间戳变化会按内容复用）。
  const plans = Array.from({ length: 5 }, (_, index) => buildPlan({ nowMs: NOW + index * 1000, requestedMode: 'guided_words', sessionMinutes: 8 + index }));
  let store = emptyLessonPlanRunStore();
  for (let index = 0; index < plans.length; index += 1) {
    const started = startLessonPlanStep(store, plans[index], plans[index].steps[0].stepId, new Date(NOW + index * 1000), { decisionId: `d-${index}` });
    store = started.store;
  }
  const planIds = (runs) => runs.map((run) => run.planId);
  assert.deepEqual(planIds(latestLessonPlanRuns(store)), plans.slice(2).map((plan) => plan.planId).reverse());
  assert.deepEqual(planIds(latestLessonPlanRuns(store, 1)), [plans[4].planId]);
  assert.deepEqual(planIds(latestLessonPlanRuns(store, 5)), plans.map((plan) => plan.planId).reverse());
  assert.deepEqual(planIds(latestLessonPlanRuns(store, 99)), plans.map((plan) => plan.planId).reverse());
  assert.deepEqual(latestLessonPlanRuns(store, 0), []);
  assert.deepEqual(latestLessonPlanRuns(store, -2), []);
  assert.deepEqual(planIds(latestLessonPlanRuns(store, 2.9)), [plans[4].planId, plans[3].planId]);
  assert.deepEqual(planIds(latestLessonPlanRuns(store, Number.NaN)), plans.slice(2).map((plan) => plan.planId).reverse());
  for (const bad of [null, undefined, {}, [], { version: 2, runs: [] }, { version: 1, runs: 'x' }, 'store']) {
    assert.deepEqual(latestLessonPlanRuns(bad), []);
  }

  const snapshot = JSON.stringify(store);
  const dirty = { version: 1, runs: [store.runs[0], null, store.runs[1], { id: '' }, store.runs[2]] };
  assert.deepEqual(planIds(latestLessonPlanRuns(dirty, 3)), [
    store.runs[2].planId,
    store.runs[1].planId,
    store.runs[0].planId,
  ], '坏 run 被跳过，不污染最近结果');
  assert.equal(JSON.stringify(store), snapshot, 'latest 不修改输入');
});

test('apply completed：skipped 也视为终态；全部 completed/skipped → run completed', () => {
  const started = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  const raw = JSON.parse(JSON.stringify({ version: 1, runs: [started.run] }));
  raw.runs[0].steps[1].status = 'skipped';
  raw.runs[0].steps[2].status = 'skipped';
  raw.runs[0].currentStepRunId = started.step.id;
  const store = migrateLessonPlanRunStore(raw);
  assert.equal(store.runs[0].status, 'active');
  assert.equal(store.runs[0].currentStepRunId, started.step.id);

  const applied = applyOutcome(store, 'd1', 'completed', { recordedAt: iso(6000), resultSummary: '剩余步骤跳过' }, new Date(NOW + 7000));
  assert.equal(applied.changed, true);
  assert.deepEqual(applied.run.steps.map((step) => step.status), ['completed', 'skipped', 'skipped']);
  assert.equal(applied.run.status, 'completed');
  assert.equal(applied.run.endedAt, iso(6000));
  assert.equal(applied.run.currentStepRunId, null);
});

test('apply completed：下一个 pending 按 order 最小（不按数组位置），不碰其它步骤', () => {
  const started = startStep(emptyLessonPlanRunStore(), multiPlan, 0, 'd1');
  // 把 pending 的 step3 放到数组前面，验证按 order 而非数组位置选下一步。
  const raw = JSON.parse(JSON.stringify({ version: 1, runs: [started.run] }));
  raw.runs[0].steps = [raw.runs[0].steps[0], raw.runs[0].steps[2], raw.runs[0].steps[1]];
  const store = migrateLessonPlanRunStore(raw);
  assert.deepEqual(
    store.runs[0].steps.map((step) => step.stepId),
    [multiPlan.steps[0].stepId, multiPlan.steps[2].stepId, multiPlan.steps[1].stepId],
  );

  const applied = applyOutcome(store, 'd1', 'completed', { recordedAt: iso(5000), resultSummary: '完成第一步' }, new Date(NOW + 6000));
  assert.equal(applied.run.status, 'active');
  const statusByStepId = new Map(applied.run.steps.map((step) => [step.stepId, step.status]));
  assert.equal(statusByStepId.get(multiPlan.steps[0].stepId), 'completed');
  assert.equal(statusByStepId.get(multiPlan.steps[1].stepId), 'ready', 'order=2 的 step2 应先 ready');
  assert.equal(statusByStepId.get(multiPlan.steps[2].stepId), 'pending', 'order=3 的 step3 保持 pending');
});

test('start：created 状态 run 会被复用并首次设置 startedAt；最近的非终态 run 优先', () => {
  const createdRun = rawRun({
    id: 'lpr-created-1',
    planId: multiPlan.planId,
    courseId: multiPlan.courseId,
    courseRevision: multiPlan.courseRevision,
    ageMonths: multiPlan.ageMonths,
    status: 'created',
    createdAt: iso(0),
    startedAt: null,
    endedAt: null,
    updatedAt: iso(0),
    timeBudgetMs: multiPlan.timeBudgetMs,
    policyVersion: multiPlan.policyVersion,
    decisionVersion: multiPlan.decisionVersion,
    steps: multiPlan.steps.map((planStep, index) => rawStep({
      id: `lpr-created-1:step-${index + 1}`,
      planRunId: 'lpr-created-1',
      stepId: planStep.stepId,
      order: planStep.order,
      activityKey: planStep.activityKey,
      activityTitle: planStep.activityTitle,
      action: planStep.action,
      strategyId: planStep.strategyId,
      status: 'pending',
    })),
    currentStepRunId: null,
  });
  const store = migrateLessonPlanRunStore({ version: 1, runs: [createdRun] });
  assert.equal(store.runs[0].status, 'created');
  assert.equal(store.runs[0].startedAt, null);

  // 从第 2 步进入 created run：复用、首次 startedAt=now、非新 run 不会把首步自动置 ready。
  const started = startLessonPlanStep(store, multiPlan, multiPlan.steps[1].stepId, new Date(NOW + 5000), { decisionId: 'd1' });
  assert.ok(started);
  assert.equal(started.createdRun, false);
  assert.equal(started.run.id, 'lpr-created-1');
  assert.equal(started.run.status, 'active');
  assert.equal(started.run.startedAt, iso(5000), '首次开始才设置 startedAt');
  assert.equal(started.run.createdAt, iso(0));
  assert.equal(started.run.currentStepRunId, started.step.id);
  assert.deepEqual(started.run.steps.map((step) => step.status), ['pending', 'running', 'pending']);
  assert.equal(started.step.decisionId, 'd1');
  assert.equal(started.step.startedAt, iso(5000));

  // 两个同 plan 的非终态 run：复用最近（数组靠后）的 paused run，不动另一个。
  const baseRaw = JSON.parse(JSON.stringify(createdRun));
  const pausedCopy = (id, at) => ({
    ...baseRaw,
    id,
    status: 'paused',
    startedAt: iso(at),
    updatedAt: iso(at + 1000),
    steps: baseRaw.steps.map((step, index) => ({ ...step, id: `${id}:step-${index + 1}`, planRunId: id })),
  });
  const two = migrateLessonPlanRunStore({ version: 1, runs: [pausedCopy('lpr-older', 1000), pausedCopy('lpr-newer', 8000)] });
  assert.deepEqual(two.runs.map((run) => run.id), ['lpr-older', 'lpr-newer']);
  const picked = startStep(two, multiPlan, 0, 'd9', new Date(NOW + 10_000));
  assert.equal(picked.createdRun, false);
  assert.equal(picked.run.id, 'lpr-newer');
  assert.equal(picked.run.status, 'active');
  assert.equal(picked.store.runs.length, 2);
  assert.equal(picked.store.runs[0], two.runs[0], '未被复用的旧 run 保持原引用');
  assert.equal(picked.store.runs[1], picked.run);
});

test('start：迁移来的 active run 缺 startedAt 时，重复 start 会补上首次 startedAt 而不是误判幂等', () => {
  const raw = rawRun({
    id: 'lpr-repair-1',
    planId: multiPlan.planId,
    status: 'active',
    startedAt: null,
    currentStepRunId: 'lpr-repair-1:step-1',
    steps: [rawStep({
      id: 'lpr-repair-1:step-1',
      planRunId: 'lpr-repair-1',
      stepId: multiPlan.steps[0].stepId,
      order: 1,
      activityKey: multiPlan.steps[0].activityKey,
      activityTitle: multiPlan.steps[0].activityTitle,
      action: multiPlan.steps[0].action,
      strategyId: multiPlan.steps[0].strategyId,
      status: 'running',
      startedAt: null,
      decisionId: 'd1',
    })],
  });
  const store = migrateLessonPlanRunStore({ version: 1, runs: [raw] });
  assert.equal(store.runs[0].startedAt, null);
  assert.equal(store.runs[0].steps[0].startedAt, null);
  assert.equal(store.runs[0].currentStepRunId, 'lpr-repair-1:step-1');

  const repaired = startLessonPlanStep(store, multiPlan, multiPlan.steps[0].stepId, new Date(NOW + 5000), { decisionId: 'd1' });
  assert.ok(repaired);
  assert.equal(repaired.createdRun, false);
  assert.equal(repaired.run.id, 'lpr-repair-1');
  assert.equal(repaired.run.startedAt, iso(5000), '首次设置 startedAt');
  assert.equal(repaired.step.startedAt, iso(5000));
  assert.equal(repaired.run.currentStepRunId, repaired.step.id);

  const again = startLessonPlanStep(repaired.store, multiPlan, multiPlan.steps[0].stepId, new Date(NOW + 6000), { decisionId: 'd1' });
  assert.equal(again.store, repaired.store, '修复后同一 start 才真正幂等');
  assert.equal(again.step.startedAt, iso(5000));
});

test('真实决策闭环：appendTeachingDecision(planRef) → recordTeachingDecisionOutcome(evidenceIds) → apply', () => {
  const input = {
    course: pkg,
    progress: createClassroomProgress(pkg),
    knowledgeStates: [],
    ageMonths: 23,
    remainingMs: multiPlan.timeBudgetMs,
    nowMs: NOW,
  };
  const decision = decideNextTeachingAction(input);
  assert.equal(decision.activityKey, multiPlan.steps[0].activityKey, '真实规则首选应与 plan 第一步一致');
  assert.equal(decision.action, multiPlan.steps[0].action);

  const appended = appendTeachingDecision(emptyTeachingDecisionLog(), decision, NOW_DATE, undefined, {
    planId: multiPlan.planId,
    stepId: multiPlan.steps[0].stepId,
    order: multiPlan.steps[0].order,
  });
  assert.ok(appended);
  assert.ok(appended.entry.planRef);
  const decisionId = appended.entry.id;

  const started = startLessonPlanStep(emptyLessonPlanRunStore(), multiPlan, appended.entry.planRef.stepId, NOW_DATE, { decisionId });
  assert.ok(started);
  assert.equal(started.step.decisionId, decisionId);
  assert.equal(started.run.currentStepRunId, started.step.id);

  // 第一次：真实 outcome.incomplete（带 evidenceIds）。
  const incRecorded = recordTeachingDecisionOutcome(appended.log, decisionId, {
    status: 'incomplete',
    activityKey: decision.activityKey,
    resultSummary: '第一次没有全部达标',
    evidenceIds: ['ev-real-1'],
  }, new Date(NOW + 5000), { allowIncompleteToCompleted: true });
  assert.ok(incRecorded);
  assert.equal(incRecorded.changed, true);
  assert.deepEqual(incRecorded.entry.outcome.evidenceIds, ['ev-real-1']);
  const blocked = applyLessonPlanOutcome(started.store, decisionId, incRecorded.entry.outcome, new Date(NOW + 6000));
  assert.ok(blocked);
  assert.equal(blocked.changed, true);
  assert.equal(blocked.step.status, 'blocked');
  assert.equal(blocked.step.outcomeStatus, 'incomplete');
  assert.equal(blocked.step.outcomeId, `${decisionId}:outcome`);
  assert.deepEqual(blocked.step.evidenceIds, ['ev-real-1']);
  assert.equal(blocked.run.status, 'paused');

  // 再练后升级：真实 outcome.completed（allowIncompleteToCompleted）。
  const upRecorded = recordTeachingDecisionOutcome(incRecorded.log, decisionId, {
    status: 'completed',
    activityKey: decision.activityKey,
    resultSummary: '再练一次全部达标',
    evidenceIds: ['ev-real-1', 'ev-real-2'],
  }, new Date(NOW + 8000), { allowIncompleteToCompleted: true });
  assert.ok(upRecorded);
  assert.equal(upRecorded.changed, true);
  const upgraded = applyLessonPlanOutcome(blocked.store, decisionId, upRecorded.entry.outcome, new Date(NOW + 9000));
  assert.ok(upgraded);
  assert.equal(upgraded.changed, true);
  assert.equal(upgraded.step.status, 'completed');
  assert.equal(upgraded.step.outcomeStatus, 'completed');
  assert.equal(upgraded.step.resultSummary, '再练一次全部达标');
  assert.deepEqual(upgraded.step.evidenceIds, ['ev-real-1', 'ev-real-2']);
  assert.equal(upgraded.run.status, 'active');
  assert.equal(upgraded.run.currentStepRunId, null);
  assert.equal(upgraded.run.steps[1].status, 'ready');

  // 重复回写真实 outcome → 幂等原引用。
  const replay = applyLessonPlanOutcome(upgraded.store, decisionId, upRecorded.entry.outcome, new Date(NOW + 9500));
  assert.equal(replay.changed, false);
  assert.equal(replay.store, upgraded.store);
  assert.equal(replay.step, upgraded.step);
  assert.equal(replay.run, upgraded.run);
});

test('内容相同但 planId 因聚焦/时间变化时复用同一 run 并重绑 stepId，不留下重复 active run', () => {
  const first = startStep(emptyLessonPlanRunStore(), multiPlan, 1, 'td-focus-1', new Date(NOW));
  assert.ok(first);
  const completed = applyOutcome(first.store, 'td-focus-1', 'completed', {
    activityKey: multiPlan.steps[1].activityKey,
    evidenceIds: ['ev-focus-1'],
  }, new Date(NOW + 1000));
  assert.ok(completed);
  assert.equal(completed.run.status, 'active');
  assert.notEqual(laterPlan.planId, multiPlan.planId);

  const restarted = startStep(completed.store, laterPlan, 1, 'td-focus-2', new Date(NOW + 2000));
  assert.ok(restarted);
  assert.equal(restarted.createdRun, false);
  assert.equal(restarted.store.runs.length, 1);
  assert.equal(restarted.run.id, first.run.id);
  assert.equal(restarted.run.planId, laterPlan.planId);
  assert.deepEqual(restarted.run.steps.map((step) => step.stepId), laterPlan.steps.map((step) => step.stepId));
  assert.equal(restarted.run.steps[0].status, 'ready');
  assert.equal(restarted.run.steps[2].status, 'ready');
  assert.equal(restarted.step.status, 'running');
  assert.equal(restarted.step.decisionId, 'td-focus-2');
  assert.equal(restarted.step.outcomeStatus, null);
  // 内容确实变化时仍应创建新 run，不能错误复用。
  const differentMode = buildPlan({ requestedMode: 'guided_words' });
  const different = startStep(restarted.store, differentMode, 0, 'td-different-mode', new Date(NOW + 3000));
  assert.ok(different);
  assert.equal(different.createdRun, true);
  assert.equal(different.store.runs.length, 2);
});

test('恢复 orphan running step：重载/导入后无进行中课堂时收束为 interrupted+paused，幂等且不降级 completed', () => {
  const started = startStep(emptyLessonPlanRunStore(), multiPlan, 1, 'td-orphan', new Date(NOW));
  assert.ok(started);
  const recovered = recoverInterruptedLessonPlanRuns(started.store, new Date(NOW + 5000));
  assert.equal(recovered.recoveredStepCount, 1);
  const run = recovered.store.runs[0];
  const orphan = run.steps[1];
  assert.equal(run.status, 'paused');
  assert.equal(run.currentStepRunId, null);
  assert.equal(orphan.status, 'interrupted');
  assert.equal(orphan.decisionId, 'td-orphan');
  assert.equal(orphan.outcomeStatus, null);
  assert.equal(orphan.endedAt, iso(5000));
  assert.match(orphan.reason || '', /恢复时未找到进行中的课堂/);
  assert.equal(started.store.runs[0].steps[1].status, 'running', '恢复不修改原 store');

  // 幂等：没有 running/current 后不再变化，也不改 paused 状态。
  const again = recoverInterruptedLessonPlanRuns(recovered.store, new Date(NOW + 6000));
  assert.equal(again.recoveredStepCount, 0);
  assert.equal(again.store.runs[0].status, 'paused');

  // 已完成一步、等待下一步 ready 的 active run 是正常状态，不标记 interrupted。
  const normal = startStep(emptyLessonPlanRunStore(), multiPlan, 1, 'td-normal', new Date(NOW));
  assert.ok(normal);
  const completed = applyOutcome(normal.store, 'td-normal', 'completed', {
    activityKey: multiPlan.steps[1].activityKey,
  }, new Date(NOW + 1000));
  assert.ok(completed);
  const untouched = recoverInterruptedLessonPlanRuns(completed.store, new Date(NOW + 2000));
  assert.equal(untouched.recoveredStepCount, 0);
  assert.equal(untouched.store.runs[0].status, 'active');
  assert.equal(untouched.store.runs[0].steps[1].status, 'completed');
});
