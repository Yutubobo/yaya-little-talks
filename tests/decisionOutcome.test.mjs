import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';
import { LESSON_PLAN_VERSION, buildLessonPlan } from '../src/lib/lessonPlan.ts';
import {
  MAX_EVIDENCE_COUNT_DELTA,
  MAX_OUTCOME_EVIDENCE_IDS,
  MAX_OUTCOME_EVIDENCE_ID_LENGTH,
  MAX_RESULT_SUMMARY_LENGTH,
  TEACHING_DECISION_STORAGE_KEY,
  appendTeachingDecision,
  decideNextTeachingAction,
  emptyTeachingDecisionLog,
  loadTeachingDecisionLog,
  migrateTeachingDecisionLog,
  recordTeachingDecisionOutcome,
  saveTeachingDecisionLog,
} from '../src/lib/teachingOrchestrator.ts';

const pkg = createBuiltinCoursePackage();
const NOW = new Date('2026-12-20T12:00:00.000Z');
const PLAN_REF = { planId: 'lp1-outcome-test', stepId: 'lp1-outcome-test:step-1', order: 1 };

function freshDecision(now = NOW) {
  return decideNextTeachingAction({
    course: pkg,
    progress: createClassroomProgress(pkg),
    knowledgeStates: [],
    ageMonths: 23,
    nowMs: now.getTime(),
  });
}

function logWithOneDecision(now = NOW, planRef) {
  const appended = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(now), now, undefined, planRef);
  assert.ok(appended, 'append 应成功');
  return appended;
}

function storageStub() {
  return {
    values: new Map(),
    getItem(key) { return this.values.get(key) ?? null; },
    setItem(key, value) { this.values.set(key, value); },
  };
}

function outcomeDraft(overrides = {}) {
  return { status: 'completed', resultSummary: '完成了本次尝试。', evidenceCountDelta: 1, ...overrides };
}

test('appendTeachingDecision：4 参调用完全兼容，不产生 planRef/outcome 额外字段', () => {
  const decision = freshDecision();
  const first = appendTeachingDecision(emptyTeachingDecisionLog(), decision, NOW);
  assert.ok(first);
  assert.equal('planRef' in first.entry, false);
  assert.equal('outcome' in first.entry, false);
  assert.equal('selection' in first.entry, false);
  assert.equal(first.entry.decision.activityKey, decision.activityKey);
  assert.equal(first.log.entries.length, 1);

  const selection = { mode: 'rule-only', candidateIds: ['c1'], chosenCandidateId: 'c1' };
  const second = appendTeachingDecision(first.log, decision, NOW, selection);
  assert.ok(second);
  assert.deepEqual(second.entry.selection, selection);
  assert.equal('planRef' in second.entry, false);
  assert.equal('outcome' in second.entry, false);
  assert.deepEqual(migrateTeachingDecisionLog(second.log), second.log);
});

test('appendTeachingDecision：合法 planRef 写入 entry 并可往返迁移；只传第 5 参也生效', () => {
  const selection = { mode: 'model', candidateIds: ['c1', 'c2'], chosenCandidateId: 'c2', promptVersion: 'p1', model: 'planner-test' };
  const appended = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW, selection, PLAN_REF);
  assert.ok(appended);
  assert.deepEqual(appended.entry.planRef, PLAN_REF);
  assert.deepEqual(appended.entry.selection, selection);
  assert.equal('outcome' in appended.entry, false);
  assert.deepEqual(migrateTeachingDecisionLog(JSON.stringify(appended.log)), appended.log);

  const planRefOnly = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW, undefined, PLAN_REF);
  assert.ok(planRefOnly);
  assert.deepEqual(planRefOnly.entry.planRef, PLAN_REF);
  assert.equal('selection' in planRefOnly.entry, false);
});

test('appendTeachingDecision：planRef 边界值与空白裁剪；不合法 planRef 整段忽略且不阻断 append', () => {
  const maxPlanId = `p-${'a'.repeat(198)}`;
  const maxStepId = `s-${'b'.repeat(258)}`;
  assert.equal(maxPlanId.length, 200);
  assert.equal(maxStepId.length, 260);
  const boundary = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW, undefined, { planId: maxPlanId, stepId: maxStepId, order: 20 });
  assert.ok(boundary);
  assert.deepEqual(boundary.entry.planRef, { planId: maxPlanId, stepId: maxStepId, order: 20 });

  const trimmed = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW, undefined, { planId: '  lp1-trim  ', stepId: '  lp1-trim:step-2  ', order: 2 });
  assert.ok(trimmed);
  assert.deepEqual(trimmed.entry.planRef, { planId: 'lp1-trim', stepId: 'lp1-trim:step-2', order: 2 });

  const badPlanRefs = [
    undefined,
    null,
    'lp1-test',
    42,
    [],
    {},
    { planId: '', stepId: 's', order: 1 },
    { planId: '   ', stepId: 's', order: 1 },
    { planId: 42, stepId: 's', order: 1 },
    { planId: 'p', stepId: '', order: 1 },
    { planId: 'p', stepId: '   ', order: 1 },
    { planId: 'p', stepId: 42, order: 1 },
    { planId: 'p'.repeat(201), stepId: 's', order: 1 },
    { planId: 'p', stepId: 's'.repeat(261), order: 1 },
    { planId: 'p', stepId: 's', order: 0 },
    { planId: 'p', stepId: 's', order: 21 },
    { planId: 'p', stepId: 's', order: 1.5 },
    { planId: 'p', stepId: 's', order: '1' },
    { planId: 'p', stepId: 's', order: Number.NaN },
    { planId: 'p', stepId: 's' },
  ];
  for (const planRef of badPlanRefs) {
    const appended = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW, undefined, planRef);
    assert.ok(appended, `非法 planRef 不应阻断 append: ${JSON.stringify(planRef)}`);
    assert.equal('planRef' in appended.entry, false, `非法 planRef 不应写入: ${JSON.stringify(planRef)}`);
    assert.equal('outcome' in appended.entry, false);
    assert.deepEqual(migrateTeachingDecisionLog(appended.log), appended.log);
  }
});

test('真实 LessonPlan 步骤绑定 + 结果回写闭环', () => {
  const nowMs = NOW.getTime();
  const progress = createClassroomProgress(pkg);
  const decision = decideNextTeachingAction({ course: pkg, progress, knowledgeStates: [], ageMonths: 23, nowMs });
  const plan = buildLessonPlan({ course: pkg, progress, knowledgeStates: [], ageMonths: 23, nowMs, sessionMinutes: 8 });
  assert.equal(plan.status, 'planned');
  assert.equal(plan.schemaVersion, LESSON_PLAN_VERSION);
  const step = plan.steps[0];
  assert.ok(step);
  const planRef = { planId: plan.planId, stepId: step.stepId, order: step.order };

  const appended = appendTeachingDecision(emptyTeachingDecisionLog(), decision, new Date(nowMs), undefined, planRef);
  assert.ok(appended);
  assert.deepEqual(appended.entry.planRef, planRef);
  assert.equal(appended.entry.planRef.stepId, `${plan.planId}:step-1`);

  const recorded = recordTeachingDecisionOutcome(appended.log, appended.entry.id, {
    status: 'completed',
    resultSummary: '  完成了实时示范，观察到一次回应。  ',
    evidenceCountDelta: 2,
  }, new Date('2026-12-20T12:08:00.000Z'));
  assert.ok(recorded);
  assert.equal(recorded.changed, true);
  assert.equal(recorded.entry.planRef.planId, plan.planId);
  assert.equal(recorded.entry.planRef.stepId, step.stepId);
  assert.equal(recorded.entry.outcome.activityKey, step.activityKey);
  assert.equal(recorded.entry.outcome.activityKey, decision.activityKey);
  assert.equal(recorded.entry.outcome.resultSummary, '完成了实时示范，观察到一次回应。');
  assert.equal(recorded.entry.outcome.recordedAt, '2026-12-20T12:08:00.000Z');
  assert.deepEqual(migrateTeachingDecisionLog(JSON.stringify(recorded.log)), recorded.log);
});

test('recordTeachingDecisionOutcome：三种状态均成功，且不可变地只替换目标 entry', () => {
  for (const status of ['completed', 'incomplete', 'interrupted']) {
    const first = logWithOneDecision();
    const secondAt = new Date(NOW.getTime() + 60_000);
    const second = appendTeachingDecision(first.log, freshDecision(secondAt), secondAt);
    assert.ok(second);
    const target = second.log.entries[0];
    const other = second.log.entries[1];
    const before = structuredClone(second.log);
    const recordedAt = new Date('2026-12-20T12:05:00.000Z');

    const result = recordTeachingDecisionOutcome(second.log, target.id, {
      status,
      resultSummary: `  ${status} 结果摘要  `,
      evidenceCountDelta: 3,
    }, recordedAt);
    assert.ok(result, status);
    assert.equal(result.changed, true);
    assert.notEqual(result.log, second.log);
    assert.notEqual(result.log.entries, second.log.entries);
    assert.notEqual(result.entry, target);
    assert.equal(result.log.entries[0], result.entry);
    assert.equal(result.log.entries[1], other);
    assert.equal(result.log.entries.length, 2);
    assert.equal(result.log.nextSeq, second.log.nextSeq);
    assert.equal(result.log.version, second.log.version);
    assert.deepEqual(second.log, before, '原日志不可变');
    assert.equal('outcome' in target, false, '原 entry 不可变');
    assert.equal(other.outcome, undefined);
    assert.deepEqual(result.entry.outcome, {
      status,
      recordedAt: recordedAt.toISOString(),
      activityKey: target.decision.activityKey,
      resultSummary: `${status} 结果摘要`,
      evidenceCountDelta: 3,
    });
    assert.deepEqual(result.entry.decision, target.decision);
    assert.equal(result.entry.id, target.id);
    assert.equal(result.entry.recordedAt, target.recordedAt);
    assert.deepEqual(migrateTeachingDecisionLog(result.log), result.log);
  }
});

test('recordTeachingDecisionOutcome：summary 去空白并截断 500 字；delta 默认 0、取整并 clamp 到 0..100000', () => {
  assert.equal(MAX_RESULT_SUMMARY_LENGTH, 500);
  assert.equal(MAX_EVIDENCE_COUNT_DELTA, 100000);

  let base = logWithOneDecision();
  const longSummary = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed', resultSummary: `  ${'长'.repeat(600)}  `, evidenceCountDelta: 1,
  }, NOW);
  assert.ok(longSummary);
  assert.equal(longSummary.entry.outcome.resultSummary.length, 500);
  assert.equal(longSummary.entry.outcome.resultSummary, '长'.repeat(500));

  base = logWithOneDecision();
  const trimmed = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'incomplete', resultSummary: '\n  未完成：提前退出  \t',
  }, NOW);
  assert.ok(trimmed);
  assert.equal(trimmed.entry.outcome.resultSummary, '未完成：提前退出');
  assert.equal(trimmed.entry.outcome.evidenceCountDelta, 0);
  assert.equal(trimmed.entry.outcome.activityKey, base.entry.decision.activityKey);

  const deltaCases = [
    [undefined, 0], [-5, 0], [0, 0], [1, 1], [37, 37], [100000, 100000], [100001, 100000], [1e9, 100000], [12.9, 12], [-0.5, 0],
  ];
  for (const [input, expected] of deltaCases) {
    const fresh = logWithOneDecision();
    const draft = input === undefined
      ? { status: 'completed', resultSummary: 'delta 默认值' }
      : outcomeDraft({ evidenceCountDelta: input });
    const result = recordTeachingDecisionOutcome(fresh.log, fresh.entry.id, draft, NOW);
    assert.ok(result, `delta ${String(input)} 应合法`);
    assert.equal(result.entry.outcome.evidenceCountDelta, expected, `delta ${String(input)}`);
    assert.equal(Number.isInteger(result.entry.outcome.evidenceCountDelta), true);
  }

  for (const badDelta of [null, '1', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, {}, [], true]) {
    const fresh = logWithOneDecision();
    const before = structuredClone(fresh.log);
    assert.equal(recordTeachingDecisionOutcome(fresh.log, fresh.entry.id, outcomeDraft({ evidenceCountDelta: badDelta }), NOW), null, `非法 delta: ${String(badDelta)}`);
    assert.deepEqual(fresh.log, before, '非法 delta 不修改日志');
    assert.equal('outcome' in fresh.entry, false);
  }
});

test('recordTeachingDecisionOutcome：非法 decisionId/status/summary/now/日志返回 null 且不改原日志', () => {
  const base = logWithOneDecision();
  const before = structuredClone(base.log);
  const okDraft = outcomeDraft();

  for (const decisionId of ['', '   ', 'missing-id', 'td-other', null, undefined, 42]) {
    assert.equal(recordTeachingDecisionOutcome(base.log, decisionId, okDraft, NOW), null, `非法 decisionId: ${String(decisionId)}`);
  }
  for (const status of ['done', 'Completed', 'completed ', '', null, undefined, 42]) {
    assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, outcomeDraft({ status }), NOW), null, `非法 status: ${String(status)}`);
  }
  for (const resultSummary of ['', '   ', '\n\t', null, undefined, 42, {}, []]) {
    assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, outcomeDraft({ resultSummary }), NOW), null, `非法 summary: ${String(resultSummary)}`);
  }
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, okDraft, new Date('invalid')), null);
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, null, NOW), null);
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, undefined, NOW), null);
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, 'completed', NOW), null);
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, [], NOW), null);
  assert.equal(recordTeachingDecisionOutcome(null, base.entry.id, okDraft, NOW), null);
  assert.equal(recordTeachingDecisionOutcome({ version: 1, nextSeq: 2, entries: 'bad' }, base.entry.id, okDraft, NOW), null);
  assert.equal(recordTeachingDecisionOutcome(base.log, `${base.entry.id}${'x'.repeat(101)}`, okDraft, NOW), null);

  assert.deepEqual(base.log, before);
  assert.equal('outcome' in base.entry, false);
});

test('recordTeachingDecisionOutcome：activityKey 缺省回退决策值，错配返回 null；无绑定活动时允许补充', () => {
  const base = logWithOneDecision();
  const decisionKey = base.entry.decision.activityKey;
  assert.equal(typeof decisionKey, 'string');

  for (const mismatched of ['guided_words:other', '', '   ', 42, {}, []]) {
    const fresh = logWithOneDecision();
    assert.equal(recordTeachingDecisionOutcome(fresh.log, fresh.entry.id, outcomeDraft({ activityKey: mismatched }), NOW), null, `错配 activityKey: ${String(mismatched)}`);
    assert.equal('outcome' in fresh.entry, false);
  }

  for (const activityKey of [undefined, null, decisionKey, `  ${decisionKey}  `]) {
    const fresh = logWithOneDecision();
    const draft = activityKey === undefined ? outcomeDraft() : outcomeDraft({ activityKey });
    const result = recordTeachingDecisionOutcome(fresh.log, fresh.entry.id, draft, NOW);
    assert.ok(result, `activityKey ${String(activityKey)} 应通过`);
    assert.equal(result.entry.outcome.activityKey, decisionKey);
  }

  // 错配被拒后，仍可用正确活动键回写同一条决策。
  const retryBase = logWithOneDecision();
  assert.equal(recordTeachingDecisionOutcome(retryBase.log, retryBase.entry.id, outcomeDraft({ activityKey: 'guided_words:other' }), NOW), null);
  const retried = recordTeachingDecisionOutcome(retryBase.log, retryBase.entry.id, outcomeDraft({ status: 'interrupted', resultSummary: '改正后回写' }), NOW);
  assert.ok(retried);
  assert.equal(retried.entry.outcome.activityKey, decisionKey);

  // finish/pause 决策的 activityKey 为 null：允许保持 null，也允许调用方显式补充活动键。
  const finishDecision = decideNextTeachingAction({ course: pkg, progress: createClassroomProgress(pkg), knowledgeStates: [], ageMonths: 23, remainingMs: 30_000 });
  assert.equal(finishDecision.action, 'finish');
  assert.equal(finishDecision.activityKey, null);
  const finishLog = appendTeachingDecision(emptyTeachingDecisionLog(), finishDecision, NOW);
  assert.ok(finishLog);
  const noActivity = recordTeachingDecisionOutcome(finishLog.log, finishLog.entry.id, outcomeDraft({ status: 'interrupted', resultSummary: '时间不足，提前收尾' }), NOW);
  assert.ok(noActivity);
  assert.equal(noActivity.entry.outcome.activityKey, null);

  const attached = appendTeachingDecision(emptyTeachingDecisionLog(), finishDecision, NOW);
  assert.ok(attached);
  const explicit = recordTeachingDecisionOutcome(attached.log, attached.entry.id, outcomeDraft({ status: 'interrupted', resultSummary: '补记活动键', activityKey: 'custom:activity' }), NOW);
  assert.ok(explicit);
  assert.equal(explicit.entry.outcome.activityKey, 'custom:activity');

  const longKey = appendTeachingDecision(emptyTeachingDecisionLog(), finishDecision, NOW);
  assert.ok(longKey);
  const clipped = recordTeachingDecisionOutcome(longKey.log, longKey.entry.id, outcomeDraft({ status: 'interrupted', resultSummary: '超长活动键', activityKey: 'k'.repeat(400) }), NOW);
  assert.ok(clipped);
  assert.equal(clipped.entry.outcome.activityKey.length, 260);
});

test('recordTeachingDecisionOutcome：已有 outcome 时幂等返回 changed:false，绝不覆盖', () => {
  const base = logWithOneDecision();
  const first = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed',
    resultSummary: '第一次完成',
    evidenceCountDelta: 2,
    activityKey: base.entry.decision.activityKey,
  }, new Date('2026-12-20T12:01:00.000Z'));
  assert.ok(first);
  assert.equal(first.changed, true);
  const snapshot = structuredClone(first.log);

  for (const nextDraft of [
    { status: 'completed', resultSummary: '重复提交', evidenceCountDelta: 2 },
    { status: 'incomplete', resultSummary: '试图改写为未完成', evidenceCountDelta: 9 },
    { status: 'interrupted', resultSummary: '试图改写为中断', evidenceCountDelta: 0 },
  ]) {
    const again = recordTeachingDecisionOutcome(first.log, base.entry.id, nextDraft, new Date('2026-12-20T12:30:00.000Z'));
    assert.ok(again);
    assert.equal(again.changed, false);
    assert.equal(again.log, first.log, '幂等时应返回原 log 引用');
    assert.equal(again.entry, first.entry, '幂等时应返回原 entry 引用');
    assert.equal(again.entry.outcome.resultSummary, '第一次完成');
    assert.equal(again.entry.outcome.status, 'completed');
    assert.equal(again.entry.outcome.recordedAt, '2026-12-20T12:01:00.000Z');
  }
  // 非法入参优先返回 null；即使目标已有 outcome，也不会被改写。
  assert.equal(recordTeachingDecisionOutcome(first.log, base.entry.id, { status: 'done', resultSummary: '' }, NOW), null);
  assert.equal(recordTeachingDecisionOutcome(first.log, base.entry.id, { status: 'completed', resultSummary: 'x', activityKey: 'wrong:key' }, NOW), null);
  assert.deepEqual(first.log, snapshot, '幂等调用不修改日志');

  const afterMigrate = migrateTeachingDecisionLog(JSON.stringify(first.log));
  const migratedAgain = recordTeachingDecisionOutcome(afterMigrate, base.entry.id, outcomeDraft({ status: 'incomplete', resultSummary: '迁移后再关闭' }), NOW);
  assert.ok(migratedAgain);
  assert.equal(migratedAgain.changed, false);
  assert.equal(migratedAgain.log, afterMigrate);
  assert.deepEqual(migratedAgain.entry.outcome, first.entry.outcome);
});

test('migrateTeachingDecisionLog：旧日志（无 planRef/outcome）完全兼容且不新增字段', () => {
  const appended = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW);
  assert.ok(appended);
  const migrated = migrateTeachingDecisionLog(JSON.parse(JSON.stringify(appended.log)));
  assert.deepEqual(migrated, appended.log);
  assert.equal('planRef' in migrated.entries[0], false);
  assert.equal('outcome' in migrated.entries[0], false);
  assert.equal('selection' in migrated.entries[0], false);
});

test('migrateTeachingDecisionLog：保留合法 planRef/outcome，丢弃损坏字段但保留 entry', () => {
  const base = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW);
  assert.ok(base);
  const baseEntry = base.entry;
  const validPlanRef = { planId: 'lp1-keep', stepId: 'lp1-keep:step-1', order: 1 };
  const validOutcome = {
    status: 'incomplete',
    recordedAt: '2026-12-20T12:10:00.000Z',
    activityKey: baseEntry.decision.activityKey,
    resultSummary: '未全部达标',
    evidenceCountDelta: 2,
  };
  const make = (id, extra) => ({ ...baseEntry, id, ...extra });
  const entries = [
    make('e-plan-bad-outcome-ok', { planRef: { planId: '', stepId: 's', order: 1 }, outcome: validOutcome }),
    make('e-plan-ok-outcome-bad', { planRef: validPlanRef, outcome: { ...validOutcome, status: 'done' } }),
    make('e-both-bad', { planRef: { planId: 'p'.repeat(201), stepId: 's', order: 1 }, outcome: { ...validOutcome, recordedAt: 'not-a-date' } }),
    make('e-clipped', {
      planRef: { planId: '  lp1-clip  ', stepId: '  lp1-clip:step-20  ', order: 20 },
      outcome: { ...validOutcome, resultSummary: `  ${'长'.repeat(800)}  `, evidenceCountDelta: 999999, activityKey: `  ${'k'.repeat(400)}` },
    }),
    make('e-delta-missing', {
      planRef: validPlanRef,
      outcome: { status: 'completed', recordedAt: '2026-12-20T12:10:00.000Z', activityKey: null, resultSummary: '缺 delta' },
    }),
    make('e-activity-missing', {
      planRef: validPlanRef,
      outcome: { status: 'incomplete', recordedAt: '2026-12-20T12:10:00.000Z', resultSummary: '缺 activityKey', evidenceCountDelta: 1 },
    }),
    make('e-delta-bad', { planRef: validPlanRef, outcome: { ...validOutcome, evidenceCountDelta: '2' } }),
    make('e-summary-blank', { planRef: validPlanRef, outcome: { ...validOutcome, resultSummary: '   ' } }),
    make('e-activity-bad', { planRef: validPlanRef, outcome: { ...validOutcome, activityKey: 42 } }),
    make('e-outcome-array', { planRef: validPlanRef, outcome: [validOutcome] }),
    make('e-plan-order-bad', { planRef: { ...validPlanRef, order: 21 }, outcome: validOutcome }),
    make('e-plan-step-too-long', { planRef: { planId: 'lp1-keep', stepId: 's'.repeat(261), order: 1 }, outcome: validOutcome }),
  ];

  const migrated = migrateTeachingDecisionLog({ version: 1, nextSeq: 500, entries });
  assert.equal(migrated.entries.length, entries.length, '损坏字段不丢弃 entry');
  assert.equal(migrated.nextSeq, 500);
  assert.equal(migrated.version, 1);
  const byId = new Map(migrated.entries.map((item) => [item.id, item]));

  for (const id of ['e-plan-bad-outcome-ok', 'e-both-bad', 'e-plan-order-bad', 'e-plan-step-too-long']) {
    assert.equal('planRef' in byId.get(id), false, `${id} 应丢弃非法 planRef`);
  }
  for (const id of ['e-plan-ok-outcome-bad', 'e-both-bad', 'e-delta-bad', 'e-summary-blank', 'e-activity-bad', 'e-outcome-array']) {
    assert.equal('outcome' in byId.get(id), false, `${id} 应丢弃损坏 outcome`);
  }

  assert.deepEqual(byId.get('e-plan-bad-outcome-ok').outcome, validOutcome);
  assert.deepEqual(byId.get('e-plan-ok-outcome-bad').planRef, validPlanRef);
  assert.deepEqual(byId.get('e-both-bad').decision.action, baseEntry.decision.action);
  assert.deepEqual(byId.get('e-plan-order-bad').outcome, validOutcome);
  assert.deepEqual(byId.get('e-plan-step-too-long').outcome, validOutcome);
  for (const id of ['e-delta-bad', 'e-summary-blank', 'e-activity-bad', 'e-outcome-array']) {
    assert.deepEqual(byId.get(id).planRef, validPlanRef, `${id} 应保留合法 planRef`);
  }

  const clipped = byId.get('e-clipped');
  assert.deepEqual(clipped.planRef, { planId: 'lp1-clip', stepId: 'lp1-clip:step-20', order: 20 });
  assert.equal(clipped.outcome.resultSummary.length, 500);
  assert.equal(clipped.outcome.resultSummary, '长'.repeat(500));
  assert.equal(clipped.outcome.evidenceCountDelta, 100000);
  assert.equal(clipped.outcome.activityKey, 'k'.repeat(260));

  const deltaMissing = byId.get('e-delta-missing');
  assert.deepEqual(deltaMissing.planRef, validPlanRef);
  assert.deepEqual(deltaMissing.outcome, {
    status: 'completed',
    recordedAt: '2026-12-20T12:10:00.000Z',
    activityKey: null,
    resultSummary: '缺 delta',
    evidenceCountDelta: 0,
  });

  const activityMissing = byId.get('e-activity-missing');
  assert.deepEqual(activityMissing.planRef, validPlanRef);
  assert.equal(activityMissing.outcome.activityKey, null);
  assert.equal(activityMissing.outcome.evidenceCountDelta, 1);
  assert.equal(activityMissing.outcome.resultSummary, '缺 activityKey');
});

test('migrateTeachingDecisionLog：selection/planRef/outcome 的长字符串都有上限', () => {
  const base = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW);
  assert.ok(base);
  const hugeCandidateId = `c${'9'.repeat(500)}`;
  const migrated = migrateTeachingDecisionLog({
    version: 1,
    nextSeq: 2,
    entries: [{
      ...base.entry,
      selection: {
        mode: 'model',
        candidateIds: [hugeCandidateId, 'c1'],
        chosenCandidateId: 'c1',
        promptVersion: 'p'.repeat(500),
        fallbackReason: 'f'.repeat(500),
        model: 'm'.repeat(500),
      },
      planRef: { planId: 'p'.repeat(500), stepId: 's', order: 1 },
      outcome: {
        status: 'completed',
        recordedAt: '2026-12-20T12:00:00.000Z',
        activityKey: 'a'.repeat(600),
        resultSummary: 's'.repeat(600),
        evidenceCountDelta: 1,
      },
    }],
  });
  assert.equal(migrated.entries.length, 1);
  const entry = migrated.entries[0];
  assert.deepEqual(entry.selection.candidateIds, ['c1']);
  assert.equal(entry.selection.chosenCandidateId, 'c1');
  assert.equal(entry.selection.promptVersion.length, 80);
  assert.equal(entry.selection.fallbackReason.length, 80);
  assert.equal(entry.selection.model.length, 80);
  assert.equal('planRef' in entry, false, '超长 planId 的 planRef 整段丢弃');
  assert.equal(entry.outcome.activityKey.length, 260);
  assert.equal(entry.outcome.resultSummary.length, 500);
  assert.equal(entry.outcome.resultSummary, 's'.repeat(500));
});

test('load/save：planRef 与 outcome 可持久化往返，旧日志仍能加载', () => {
  const first = logWithOneDecision(NOW, PLAN_REF);
  const recorded = recordTeachingDecisionOutcome(first.log, first.entry.id, {
    status: 'completed', resultSummary: '  持久化结果  ', evidenceCountDelta: 4,
  }, new Date('2026-12-20T12:04:00.000Z'));
  assert.ok(recorded);

  const storage = storageStub();
  assert.equal(saveTeachingDecisionLog(recorded.log, storage), true);
  assert.equal(storage.values.has(TEACHING_DECISION_STORAGE_KEY), true);
  const raw = JSON.parse(storage.values.get(TEACHING_DECISION_STORAGE_KEY));
  assert.equal(raw.entries.length, 1);
  assert.deepEqual(raw.entries[0].planRef, PLAN_REF);
  assert.equal(raw.entries[0].outcome.status, 'completed');
  assert.equal(raw.entries[0].outcome.resultSummary, '持久化结果');
  assert.equal(raw.entries[0].outcome.evidenceCountDelta, 4);
  assert.equal(raw.entries[0].outcome.activityKey, first.entry.decision.activityKey);
  assert.deepEqual(loadTeachingDecisionLog(storage), recorded.log);

  const legacy = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW);
  assert.ok(legacy);
  const legacyStorage = storageStub();
  legacyStorage.setItem(TEACHING_DECISION_STORAGE_KEY, JSON.stringify(legacy.log));
  const loadedLegacy = loadTeachingDecisionLog(legacyStorage);
  assert.deepEqual(loadedLegacy, legacy.log);
  assert.equal('planRef' in loadedLegacy.entries[0], false);
  assert.equal('outcome' in loadedLegacy.entries[0], false);

  const throwingStorage = { getItem() { throw new Error('read failed'); }, setItem() { throw new Error('write failed'); } };
  assert.deepEqual(loadTeachingDecisionLog(throwingStorage), emptyTeachingDecisionLog());
  assert.equal(saveTeachingDecisionLog(recorded.log, throwingStorage), false);
});

test('recordTeachingDecisionOutcome：仅显式 allowIncompleteToCompleted 时允许 incomplete→completed 单向升级', () => {
  const base = logWithOneDecision(NOW, PLAN_REF);
  const incomplete = recordTeachingDecisionOutcome(base.log, base.entry.id, outcomeDraft({
    status: 'incomplete',
    resultSummary: '第一次独立找对 2 / 3 个目标词',
    evidenceCountDelta: 3,
  }), new Date('2026-12-20T12:01:00.000Z'));
  assert.ok(incomplete);
  assert.equal(incomplete.changed, true);
  assert.equal(incomplete.entry.outcome.status, 'incomplete');
  const snapshot = structuredClone(incomplete.log);

  // 默认仍不可覆盖：即使新结果是 completed，也必须显式允许单向升级。
  const refused = recordTeachingDecisionOutcome(incomplete.log, base.entry.id, outcomeDraft({
    status: 'completed', resultSummary: '再练后独立找对 3 / 3 个目标词', evidenceCountDelta: 5,
  }), new Date('2026-12-20T12:02:00.000Z'));
  assert.ok(refused);
  assert.equal(refused.changed, false);
  assert.equal(refused.entry, incomplete.entry);
  assert.equal(refused.log, incomplete.log);

  // 显式允许后，同一决策可从 incomplete 升级为 completed，并保留 planRef/活动绑定。
  const upgraded = recordTeachingDecisionOutcome(incomplete.log, base.entry.id, outcomeDraft({
    status: 'completed', resultSummary: '再练后独立找对 3 / 3 个目标词', evidenceCountDelta: 5,
  }), new Date('2026-12-20T12:02:00.000Z'), { allowIncompleteToCompleted: true });
  assert.ok(upgraded);
  assert.equal(upgraded.changed, true);
  assert.notEqual(upgraded.log, incomplete.log);
  assert.notEqual(upgraded.entry, incomplete.entry);
  assert.equal(upgraded.entry.outcome.status, 'completed');
  assert.equal(upgraded.entry.outcome.resultSummary, '再练后独立找对 3 / 3 个目标词');
  assert.equal(upgraded.entry.outcome.recordedAt, '2026-12-20T12:02:00.000Z');
  assert.equal(upgraded.entry.outcome.evidenceCountDelta, 5);
  assert.deepEqual(upgraded.entry.planRef, PLAN_REF);
  assert.equal(upgraded.entry.decision.activityKey, base.entry.decision.activityKey);
  assert.deepEqual(incomplete.log, snapshot, '升级不修改旧日志');

  // 不允许 completed→incomplete/interrupted 降级，也不允许 incomplete→interrupted。
  for (const status of ['incomplete', 'interrupted']) {
    const downgrade = recordTeachingDecisionOutcome(upgraded.log, base.entry.id, outcomeDraft({ status }), new Date('2026-12-20T12:03:00.000Z'), { allowIncompleteToCompleted: true });
    assert.ok(downgrade);
    assert.equal(downgrade.changed, false);
    assert.equal(downgrade.entry, upgraded.entry);
  }
  const interrupted = recordTeachingDecisionOutcome(incomplete.log, base.entry.id, outcomeDraft({ status: 'interrupted' }), new Date('2026-12-20T12:03:00.000Z'), { allowIncompleteToCompleted: true });
  assert.ok(interrupted);
  assert.equal(interrupted.changed, false);
  assert.equal(interrupted.entry.outcome.status, 'incomplete');
});

test('recordTeachingDecisionOutcome：evidenceIds 保序清洗（trim/去空/去重/80 截断）且缺省 delta 取清洗后数量', () => {
  const base = logWithOneDecision();
  const exact80 = 'e'.repeat(80);
  const rawIds = [
    ' evt-1 ', 'evt-2', 'evt-1', '', '   ', 42, null, { id: 'evt-object' }, true,
    `  ${'x'.repeat(100)}  `, 'evt-2 ', `${'e'.repeat(79)}1`, exact80, `${exact80}tail`, 'evt-3\t',
  ];
  const rawSnapshot = structuredClone(rawIds);
  const result = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed',
    resultSummary: '带实际证据完成',
    evidenceIds: rawIds,
  }, NOW);
  assert.ok(result);
  assert.equal(result.changed, true);
  const expected = ['evt-1', 'evt-2', 'x'.repeat(80), `${'e'.repeat(79)}1`, exact80, 'evt-3'];
  assert.deepEqual(result.entry.outcome.evidenceIds, expected, '保持输入顺序、去重并清洗');
  assert.equal(result.entry.outcome.evidenceIds.length, expected.length);
  assert.equal(result.entry.outcome.resultSummary, '带实际证据完成');
  assert.equal(result.entry.outcome.evidenceCountDelta, expected.length, '缺省 delta 取清洗后证据数量');
  assert.equal(result.entry.outcome.evidenceCountDelta, 6);
  assert.notEqual(result.entry.outcome.evidenceIds, rawIds, '保存清洗后的新数组');
  assert.deepEqual(rawIds, rawSnapshot, '不修改调用方数组');
  rawIds.push('mutated-after');
  assert.deepEqual(result.entry.outcome.evidenceIds, expected, '不持有调用方数组引用');
  assert.equal('evidenceIds' in result.entry.outcome, true);
  assert.equal('outcome' in base.entry, false, '原 entry 不可变');
  assert.deepEqual(migrateTeachingDecisionLog(JSON.stringify(result.log)), result.log);
});

test('recordTeachingDecisionOutcome：evidenceIds 每项最多 80（UTF-16）且最多 120 项，空数组合法', () => {
  assert.equal(MAX_OUTCOME_EVIDENCE_IDS, 120);
  assert.equal(MAX_OUTCOME_EVIDENCE_ID_LENGTH, 80);

  // 80 原文保留；81 截断到 80；超长字符串先 trim 再截断。
  let base = logWithOneDecision();
  const boundary = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed', resultSummary: '长度边界', evidenceIds: [`  ${'a'.repeat(81)}  `, 'b'.repeat(80)],
  }, NOW);
  assert.ok(boundary);
  assert.deepEqual(boundary.entry.outcome.evidenceIds, ['a'.repeat(80), 'b'.repeat(80)]);
  assert.equal(boundary.entry.outcome.evidenceCountDelta, 2);

  // 按 UTF-16 code unit slice：41 个 emoji = 82 units → 保留 40 个 = 80 units。
  base = logWithOneDecision();
  const emoji = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed', resultSummary: 'UTF-16 截断', evidenceIds: ['😀'.repeat(41), 'evt-after-emoji'],
  }, NOW);
  assert.ok(emoji);
  assert.equal(emoji.entry.outcome.evidenceIds[0], '😀'.repeat(40));
  assert.equal(emoji.entry.outcome.evidenceIds[0].length, 80);
  assert.deepEqual(emoji.entry.outcome.evidenceIds, ['😀'.repeat(40), 'evt-after-emoji']);

  // 最多 120 项；第 121 项起丢弃，默认 delta 也停在 120。
  base = logWithOneDecision();
  const many = Array.from({ length: 135 }, (_, index) => `evt-${String(index).padStart(3, '0')}`);
  const capped = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed', resultSummary: '证据上限', evidenceIds: many,
  }, NOW);
  assert.ok(capped);
  assert.equal(capped.entry.outcome.evidenceIds.length, 120);
  assert.deepEqual(capped.entry.outcome.evidenceIds, many.slice(0, 120));
  assert.equal(capped.entry.outcome.evidenceCountDelta, 120);
  assert.deepEqual(migrateTeachingDecisionLog(capped.log), capped.log);

  // 空数组合法：确实保存 []（不是缺省），delta 默认 0。
  base = logWithOneDecision();
  const empty = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed', resultSummary: '没有新增证据', evidenceIds: [],
  }, NOW);
  assert.ok(empty);
  assert.equal(empty.changed, true);
  assert.equal('evidenceIds' in empty.entry.outcome, true);
  assert.deepEqual(empty.entry.outcome.evidenceIds, []);
  assert.equal(empty.entry.outcome.evidenceCountDelta, 0);
  assert.deepEqual(empty.entry.outcome, {
    status: 'completed',
    recordedAt: NOW.toISOString(),
    activityKey: base.entry.decision.activityKey,
    resultSummary: '没有新增证据',
    evidenceCountDelta: 0,
    evidenceIds: [],
  });
  assert.deepEqual(migrateTeachingDecisionLog(JSON.stringify(empty.log)), empty.log);
});

test('recordTeachingDecisionOutcome：显式 delta 优先并沿用 clamp，不强制等于 evidenceIds 数量；非法 delta 返回 null', () => {
  const cases = [
    [{ evidenceCountDelta: 9 }, 9],
    [{ evidenceCountDelta: 0 }, 0],
    [{ evidenceCountDelta: -3 }, 0],
    [{ evidenceCountDelta: 12.9 }, 12],
    [{ evidenceCountDelta: 100001 }, 100000],
    [{ evidenceCountDelta: 1e9 }, 100000],
  ];
  for (const [extra, expected] of cases) {
    const fresh = logWithOneDecision();
    const result = recordTeachingDecisionOutcome(fresh.log, fresh.entry.id, {
      status: 'completed',
      resultSummary: '显式 delta',
      evidenceIds: ['evt-1', 'evt-2', 'evt-1'],
      ...extra,
    }, NOW);
    assert.ok(result, `显式 delta ${String(extra.evidenceCountDelta)} 应合法`);
    assert.equal(result.entry.outcome.evidenceCountDelta, expected, `显式 delta ${String(extra.evidenceCountDelta)}`);
    assert.deepEqual(result.entry.outcome.evidenceIds, ['evt-1', 'evt-2']);
  }

  // 只给 evidenceIds：默认等于清洗后的数量（重复/空串/非字符串不计）。
  const base = logWithOneDecision();
  const defaulted = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed', resultSummary: '默认 delta', evidenceIds: [' evt-1 ', 'evt-1', '', 42, 'evt-2', 'evt-3'],
  }, NOW);
  assert.ok(defaulted);
  assert.deepEqual(defaulted.entry.outcome.evidenceIds, ['evt-1', 'evt-2', 'evt-3']);
  assert.equal(defaulted.entry.outcome.evidenceCountDelta, 3);

  // 显式 delta 非法时即使 evidenceIds 合法也按旧规则返回 null。
  for (const badDelta of [null, '1', Number.NaN, Number.POSITIVE_INFINITY, {}, [], true]) {
    const fresh = logWithOneDecision();
    const before = structuredClone(fresh.log);
    assert.equal(recordTeachingDecisionOutcome(fresh.log, fresh.entry.id, {
      status: 'completed', resultSummary: '非法 delta 优先', evidenceIds: ['evt-1', 'evt-2'], evidenceCountDelta: badDelta,
    }, NOW), null, `非法 delta: ${String(badDelta)}`);
    assert.deepEqual(fresh.log, before, '非法 delta 不修改日志');
    assert.equal('outcome' in fresh.entry, false);
  }
});

test('recordTeachingDecisionOutcome：evidenceIds 非法非数组返回 null，非法入参优先于幂等判断', () => {
  const badEvidenceIds = [null, 'evt-1', 42, true, {}, { length: 1, 0: 'evt-1' }, new Set(['evt-1']), () => 'evt-1'];
  for (const evidenceIds of badEvidenceIds) {
    const fresh = logWithOneDecision();
    const before = structuredClone(fresh.log);
    assert.equal(recordTeachingDecisionOutcome(fresh.log, fresh.entry.id, {
      status: 'completed', resultSummary: '非法 evidenceIds', evidenceIds,
    }, NOW), null, `非法 evidenceIds: ${String(evidenceIds)}`);
    assert.deepEqual(fresh.log, before, '非法 evidenceIds 不修改日志');
    assert.equal('outcome' in fresh.entry, false);
  }

  // 目标已有 outcome 时，非法 evidenceIds 仍是 null，不能走“同状态幂等 changed:false”。
  const base = logWithOneDecision();
  const first = recordTeachingDecisionOutcome(base.log, base.entry.id, outcomeDraft({ evidenceIds: ['evt-1'] }), NOW);
  assert.ok(first);
  const snapshot = structuredClone(first.log);
  for (const evidenceIds of badEvidenceIds) {
    assert.equal(recordTeachingDecisionOutcome(first.log, base.entry.id, outcomeDraft({ evidenceIds }), new Date(NOW.getTime() + 60_000)), null);
  }
  assert.deepEqual(first.log, snapshot);

  // 其他非法字段与合法 evidenceIds 同时出现仍优先 null；activityKey 错配优先于 evidenceIds。
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, { status: 'completed', resultSummary: '', evidenceIds: ['evt-1'] }, NOW), null);
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, { status: 'done', resultSummary: 'x', evidenceIds: ['evt-1'] }, NOW), null);
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, outcomeDraft({ activityKey: 'wrong:key', evidenceIds: ['evt-1'] }), NOW), null);
  assert.equal(recordTeachingDecisionOutcome(base.log, base.entry.id, outcomeDraft({ activityKey: 'wrong:key', evidenceIds: [] }), NOW), null);
  assert.equal('outcome' in base.entry, false);
});

test('recordTeachingDecisionOutcome：incomplete→completed 升级同时更新 evidenceIds；同状态幂等不改 evidenceIds', () => {
  const base = logWithOneDecision(NOW, PLAN_REF);
  const incomplete = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'incomplete',
    resultSummary: '第一次未全部达标',
    evidenceCountDelta: 2,
    evidenceIds: ['evt-1', 'evt-2'],
  }, new Date('2026-12-20T12:01:00.000Z'));
  assert.ok(incomplete);
  assert.deepEqual(incomplete.entry.outcome.evidenceIds, ['evt-1', 'evt-2']);
  const snapshot = structuredClone(incomplete.log);

  // 默认不允许升级：不改 evidenceIds/summary/recordedAt。
  const refused = recordTeachingDecisionOutcome(incomplete.log, base.entry.id, {
    status: 'completed', resultSummary: '默认不允许升级', evidenceCountDelta: 3, evidenceIds: ['evt-3'],
  }, new Date('2026-12-20T12:02:00.000Z'));
  assert.ok(refused);
  assert.equal(refused.changed, false);
  assert.equal(refused.log, incomplete.log);
  assert.equal(refused.entry, incomplete.entry);
  assert.deepEqual(refused.entry.outcome.evidenceIds, ['evt-1', 'evt-2']);

  // 同状态幂等：即使新 draft 的 evidenceIds/summary/delta 都不同，也不得改写。
  const sameStatus = recordTeachingDecisionOutcome(incomplete.log, base.entry.id, {
    status: 'incomplete', resultSummary: '重复提交不同证据', evidenceCountDelta: 99, evidenceIds: ['evt-9'],
  }, new Date('2026-12-20T12:02:30.000Z'));
  assert.ok(sameStatus);
  assert.equal(sameStatus.changed, false);
  assert.equal(sameStatus.log, incomplete.log);
  assert.equal(sameStatus.entry, incomplete.entry);
  assert.deepEqual(sameStatus.entry.outcome.evidenceIds, ['evt-1', 'evt-2']);
  assert.equal(sameStatus.entry.outcome.resultSummary, '第一次未全部达标');
  assert.equal(sameStatus.entry.outcome.recordedAt, '2026-12-20T12:01:00.000Z');

  // 显式允许升级：evidenceIds/summary/recordedAt 同时用新 draft 更新。
  const upgraded = recordTeachingDecisionOutcome(incomplete.log, base.entry.id, {
    status: 'completed',
    resultSummary: '再练后全部达标',
    evidenceCountDelta: 3,
    evidenceIds: [' evt-2 ', 'evt-3', 'evt-3', 'evt-4'],
  }, new Date('2026-12-20T12:02:00.000Z'), { allowIncompleteToCompleted: true });
  assert.ok(upgraded);
  assert.equal(upgraded.changed, true);
  assert.deepEqual(upgraded.entry.outcome.evidenceIds, ['evt-2', 'evt-3', 'evt-4']);
  assert.equal(upgraded.entry.outcome.resultSummary, '再练后全部达标');
  assert.equal(upgraded.entry.outcome.recordedAt, '2026-12-20T12:02:00.000Z');
  assert.equal(upgraded.entry.outcome.evidenceCountDelta, 3);
  assert.equal(upgraded.entry.outcome.status, 'completed');
  assert.deepEqual(upgraded.entry.planRef, PLAN_REF);
  assert.deepEqual(incomplete.log, snapshot, '升级不修改旧日志');

  // completed 后同状态幂等，不同 evidenceIds 也不改；降级尝试同样不改。
  const completedAgain = recordTeachingDecisionOutcome(upgraded.log, base.entry.id, {
    status: 'completed', resultSummary: '重复完成', evidenceCountDelta: 10, evidenceIds: ['evt-99'],
  }, new Date('2026-12-20T12:03:00.000Z'));
  assert.ok(completedAgain);
  assert.equal(completedAgain.changed, false);
  assert.equal(completedAgain.entry, upgraded.entry);
  assert.equal(completedAgain.log, upgraded.log);
  assert.deepEqual(completedAgain.entry.outcome.evidenceIds, ['evt-2', 'evt-3', 'evt-4']);

  const downgrade = recordTeachingDecisionOutcome(upgraded.log, base.entry.id, {
    status: 'incomplete', resultSummary: '不允许降级', evidenceCountDelta: 2, evidenceIds: ['evt-downgrade'],
  }, new Date('2026-12-20T12:03:30.000Z'), { allowIncompleteToCompleted: true });
  assert.ok(downgrade);
  assert.equal(downgrade.changed, false);
  assert.equal(downgrade.entry, upgraded.entry);
  assert.deepEqual(downgrade.entry.outcome.evidenceIds, ['evt-2', 'evt-3', 'evt-4']);

  // 旧式 outcome（无 evidenceIds）已存在时，后补 evidenceIds 仍是幂等 false，不新增字段。
  const legacyBase = logWithOneDecision();
  const legacyFirst = recordTeachingDecisionOutcome(legacyBase.log, legacyBase.entry.id, outcomeDraft({ evidenceCountDelta: 1 }), NOW);
  assert.ok(legacyFirst);
  assert.equal('evidenceIds' in legacyFirst.entry.outcome, false);
  const legacyAgain = recordTeachingDecisionOutcome(legacyFirst.log, legacyBase.entry.id, outcomeDraft({ evidenceCountDelta: 3, evidenceIds: ['evt-1'] }), new Date(NOW.getTime() + 60_000));
  assert.ok(legacyAgain);
  assert.equal(legacyAgain.changed, false);
  assert.equal(legacyAgain.entry, legacyFirst.entry);
  assert.equal(legacyAgain.log, legacyFirst.log);
  assert.equal('evidenceIds' in legacyAgain.entry.outcome, false);

  // 升级 draft 缺省 evidenceIds：沿用“缺省不写字段”的旧行为，不继承旧值。
  const partialBase = logWithOneDecision();
  const partialIncomplete = recordTeachingDecisionOutcome(partialBase.log, partialBase.entry.id, {
    status: 'incomplete', resultSummary: '未达标', evidenceCountDelta: 1, evidenceIds: ['evt-old'],
  }, NOW);
  assert.ok(partialIncomplete);
  const partialUpgrade = recordTeachingDecisionOutcome(partialIncomplete.log, partialBase.entry.id, {
    status: 'completed', resultSummary: '再练达标', evidenceCountDelta: 0,
  }, new Date(NOW.getTime() + 60_000), { allowIncompleteToCompleted: true });
  assert.ok(partialUpgrade);
  assert.equal(partialUpgrade.changed, true);
  assert.equal('evidenceIds' in partialUpgrade.entry.outcome, false);
  assert.equal(partialUpgrade.entry.outcome.evidenceCountDelta, 0);
});

test('migrateTeachingDecisionLog：保留并清洗 evidenceIds，缺失不新增，非法字段丢弃但保留 outcome', () => {
  const base = appendTeachingDecision(emptyTeachingDecisionLog(), freshDecision(), NOW);
  assert.ok(base);
  const baseEntry = base.entry;
  const validOutcome = {
    status: 'incomplete',
    recordedAt: '2026-12-20T12:10:00.000Z',
    activityKey: baseEntry.decision.activityKey,
    resultSummary: '带证据未达标',
    evidenceCountDelta: 3,
  };
  const exact80 = 'e'.repeat(80);
  const rawEvidenceIds = [
    ' evt-1 ', 'evt-2', 'evt-1', '', 42, null,
    `  ${'x'.repeat(100)}  `, exact80, `${exact80}tail`, 'evt-3 ', '😀'.repeat(41),
  ];
  const make = (id, extra) => ({ ...baseEntry, id, ...extra });
  const entries = [
    make('e-evidence-ok', { outcome: { ...validOutcome, evidenceIds: rawEvidenceIds } }),
    make('e-evidence-empty', { outcome: { ...validOutcome, evidenceIds: [] } }),
    make('e-evidence-missing', { outcome: { ...validOutcome } }),
    make('e-evidence-null', { outcome: { ...validOutcome, evidenceIds: null } }),
    make('e-evidence-string', { outcome: { ...validOutcome, evidenceIds: 'evt-1' } }),
    make('e-evidence-number', { outcome: { ...validOutcome, evidenceIds: 42 } }),
    make('e-evidence-object', { outcome: { ...validOutcome, evidenceIds: { 0: 'evt-1' } } }),
    make('e-evidence-all-junk', { outcome: { ...validOutcome, evidenceIds: [1, '', '   ', null] } }),
    make('e-evidence-capped', { outcome: { ...validOutcome, evidenceIds: Array.from({ length: 135 }, (_, index) => `evt-${String(index).padStart(3, '0')}`) } }),
  ];
  const migrated = migrateTeachingDecisionLog({ version: 1, nextSeq: 500, entries });
  assert.equal(migrated.entries.length, entries.length, 'evidenceIds 问题不丢弃 entry/outcome');
  assert.equal(migrated.nextSeq, 500);
  const byId = new Map(migrated.entries.map((item) => [item.id, item]));

  assert.deepEqual(byId.get('e-evidence-ok').outcome.evidenceIds, ['evt-1', 'evt-2', 'x'.repeat(80), exact80, 'evt-3', '😀'.repeat(40)]);
  assert.equal(byId.get('e-evidence-ok').outcome.evidenceCountDelta, 3, '迁移不按 evidenceIds 重算显式 delta');
  assert.deepEqual(byId.get('e-evidence-empty').outcome.evidenceIds, []);
  assert.equal('evidenceIds' in byId.get('e-evidence-missing').outcome, false);
  assert.deepEqual(byId.get('e-evidence-missing').outcome, validOutcome);
  for (const id of ['e-evidence-null', 'e-evidence-string', 'e-evidence-number', 'e-evidence-object']) {
    assert.equal('evidenceIds' in byId.get(id).outcome, false, `${id} 应丢弃非法 evidenceIds 字段`);
    assert.deepEqual(byId.get(id).outcome, validOutcome, `${id} 其余 outcome 字段保留`);
  }
  assert.deepEqual(byId.get('e-evidence-all-junk').outcome.evidenceIds, []);
  assert.equal(byId.get('e-evidence-capped').outcome.evidenceIds.length, 120);
  assert.equal(byId.get('e-evidence-capped').outcome.evidenceIds[119], 'evt-119');
  assert.deepEqual(migrateTeachingDecisionLog(migrated), migrated, '迁移幂等');
});

test('load/save：outcome.evidenceIds 可持久化往返；旧 outcome 缺失该字段不新增', () => {
  const base = logWithOneDecision(NOW, PLAN_REF);
  const recorded = recordTeachingDecisionOutcome(base.log, base.entry.id, {
    status: 'completed', resultSummary: '带证据持久化', evidenceIds: [' evt-1 ', 'evt-2', 'evt-1'],
  }, new Date('2026-12-20T12:04:00.000Z'));
  assert.ok(recorded);
  assert.deepEqual(recorded.entry.outcome.evidenceIds, ['evt-1', 'evt-2']);
  assert.equal(recorded.entry.outcome.evidenceCountDelta, 2, '缺省 delta 来自清洗后 evidenceIds');

  const storage = storageStub();
  assert.equal(saveTeachingDecisionLog(recorded.log, storage), true);
  const raw = JSON.parse(storage.values.get(TEACHING_DECISION_STORAGE_KEY));
  assert.deepEqual(raw.entries[0].outcome.evidenceIds, ['evt-1', 'evt-2']);
  assert.equal(raw.entries[0].outcome.evidenceCountDelta, 2);
  assert.deepEqual(loadTeachingDecisionLog(storage), recorded.log);

  // evidenceIds 显式 undefined 与缺省一致：不写字段。
  const legacy = logWithOneDecision(NOW, PLAN_REF);
  const legacyRecorded = recordTeachingDecisionOutcome(legacy.log, legacy.entry.id, {
    status: 'incomplete', resultSummary: '旧 outcome', evidenceCountDelta: 1, evidenceIds: undefined,
  }, NOW);
  assert.ok(legacyRecorded);
  assert.equal('evidenceIds' in legacyRecorded.entry.outcome, false);
  const legacyStorage = storageStub();
  legacyStorage.setItem(TEACHING_DECISION_STORAGE_KEY, JSON.stringify(legacyRecorded.log));
  const loaded = loadTeachingDecisionLog(legacyStorage);
  assert.deepEqual(loaded, legacyRecorded.log);
  assert.equal('evidenceIds' in loaded.entries[0].outcome, false);
});
