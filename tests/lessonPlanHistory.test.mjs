import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import { buildLessonPlan, LESSON_PLAN_VERSION } from '../src/lib/lessonPlan.ts';
import {
  LESSON_PLAN_HISTORY_STORAGE_KEY,
  LESSON_PLAN_HISTORY_VERSION,
  MAX_LESSON_PLAN_HISTORY,
  appendLessonPlanRecord,
  compareLessonPlans,
  emptyLessonPlanHistory,
  latestStoredPlan,
  lessonPlanRefForActivity,
  loadLessonPlanHistory,
  migrateLessonPlanHistory,
  saveLessonPlanHistory,
} from '../src/lib/lessonPlanHistory.ts';

const pkg = createBuiltinCoursePackage();
const refs = flattenCourseActivities(pkg);
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const NOW_DATE = new Date(NOW);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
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

function buildRealPlan(overrides = {}) {
  return buildLessonPlan(planInput(overrides));
}

function guidedWordsRef(optionId) {
  const ref = refs.find((candidate) => candidate.activity.type === 'guided_words'
    && 23 >= candidate.minMonths && 23 <= candidate.maxMonths
    && candidate.activity.targets.some((target) => target.optionId === optionId));
  assert.ok(ref, `内置课程应包含 word:${optionId} 的真实听词点图活动`);
  return ref;
}

// 用真实证据账本派生出有明确状态/到期时间的 KnowledgeState，再交给 buildLessonPlan 生成计划。
function deriveSelectionStates(entries) {
  let ledger = emptyEvidenceLedger();
  for (const [optionId, outcome, independent, at] of entries) {
    const ref = guidedWordsRef(optionId);
    const appended = appendEvidence(ledger, {
      kind: 'selection',
      context: 'guided_words',
      activityKey: ref.key,
      targetId: optionId,
      outcome,
      independent,
      supported: false,
      revealed: false,
    }, new Date(at));
    assert.ok(appended, `证据追加失败: ${optionId} @ ${at}`);
    ledger = appended.ledger;
  }
  return deriveKnowledgeStates(ledger);
}

// 真实 FSRS 排期：12-01/12-03 的成功理解，在 12-20 已到期。
const dueStates = deriveSelectionStates([
  ['milk', 'hit', true, '2026-12-01T08:00:00.000Z'],
  ['milk', 'hit', true, '2026-12-03T08:00:00.000Z'],
  ['water', 'hit', true, '2026-12-02T08:00:00.000Z'],
  ['water', 'hit', true, '2026-12-04T08:00:00.000Z'],
]);

// 12-19 最近一次明确理解失败 → needs_review，并在请求共读模式时留在 pendingReview。
const needsReviewStates = deriveSelectionStates([
  ['milk', 'hit', true, '2026-12-19T08:00:00.000Z'],
  ['milk', 'miss', false, '2026-12-19T08:05:00.000Z'],
  ['toy', 'hit', true, '2026-12-19T09:00:00.000Z'],
  ['toy', 'miss', false, '2026-12-19T09:05:00.000Z'],
]);

const basePlan = deepFreeze(buildRealPlan());
const laterPlan = deepFreeze(buildRealPlan({ nowMs: NOW + 60_000 }));
const readingPlan = deepFreeze(buildRealPlan({ requestedMode: 'guided_reading' }));
const guidedWordsPlan = deepFreeze(buildRealPlan({ requestedMode: 'guided_words' }));
const duePlan = deepFreeze(buildRealPlan({ knowledgeStates: dueStates }));
const reviewReadingPlan = deepFreeze(buildRealPlan({ knowledgeStates: needsReviewStates, requestedMode: 'guided_reading' }));
const dueReadingPlan = deepFreeze(buildRealPlan({ knowledgeStates: dueStates, requestedMode: 'guided_reading' }));
const wrapUpPlan = deepFreeze(buildRealPlan({ sessionMinutes: 0 }));
const noContentPlan = deepFreeze(buildRealPlan({ ageMonths: 100 }));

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

test('测试夹具：全部计划由真实内置课程 + buildLessonPlan + 固定时钟生成', () => {
  assert.equal(basePlan.status, 'planned');
  assert.ok(basePlan.steps.length >= 2 && basePlan.steps.length <= 4);
  assert.deepEqual(basePlan.steps.map((step) => step.activityTitle).slice(0, 3), ['实时对话', '听词点图', '引导共读：Baby Babble']);
  assert.equal(basePlan.steps[0].strategyId, 'introduce-live');
  assert.equal(basePlan.planId, buildRealPlan().planId, '同一输入 + 同一时钟必须生成同一 planId');

  assert.notEqual(laterPlan.planId, basePlan.planId, '换一个生成时刻应得到不同 planId');
  assert.equal(laterPlan.generatedAt, new Date(NOW + 60_000).toISOString());
  assert.deepEqual(
    laterPlan.steps.map((step) => `${step.activityKey}|${step.strategyId}`),
    basePlan.steps.map((step) => `${step.activityKey}|${step.strategyId}`),
    'laterPlan 应与 basePlan 语义相同，仅生成时刻/planId 不同',
  );

  assert.equal(readingPlan.status, 'planned');
  assert.equal(readingPlan.steps[0].activityTitle, '引导共读：Baby Babble');
  assert.equal(guidedWordsPlan.steps[0].activityTitle, '听词点图');
  assert.equal(duePlan.steps[0].strategyId, 'review-due');

  assert.equal(wrapUpPlan.status, 'wrap_up');
  assert.deepEqual(wrapUpPlan.steps, []);
  assert.equal(noContentPlan.status, 'no_content');
  assert.deepEqual(noContentPlan.steps, []);

  assert.ok(needsReviewStates.some((state) => state.conceptId === 'word:milk' && state.status === 'needs_review'));
  assert.ok(needsReviewStates.some((state) => state.conceptId === 'word:toy' && state.status === 'needs_review'));
  assert.ok(dueStates.some((state) => state.conceptId === 'word:milk' && state.status === 'developing' && state.nextReviewAt));
  assert.deepEqual(reviewReadingPlan.pendingReviewConceptIds, ['word:milk', 'word:toy']);
  assert.deepEqual(dueReadingPlan.pendingDueConceptIds, ['word:milk', 'word:water']);
  assert.deepEqual(basePlan.pendingReviewConceptIds, []);
  assert.deepEqual(basePlan.pendingDueConceptIds, []);
});

test('常量与空历史：导出值符合约定，每次返回独立空对象', () => {
  assert.equal(LESSON_PLAN_HISTORY_STORAGE_KEY, 'yaya-lesson-plans-v1');
  assert.equal(LESSON_PLAN_HISTORY_VERSION, 1);
  assert.equal(MAX_LESSON_PLAN_HISTORY, 12);

  const first = emptyLessonPlanHistory();
  const second = emptyLessonPlanHistory();
  assert.deepEqual(first, { version: 1, plans: [] });
  assert.notEqual(first, second);
  assert.notEqual(first.plans, second.plans);
  assert.equal(latestStoredPlan(first), null);
  assert.equal(latestStoredPlan(null), null);
  assert.equal(latestStoredPlan(undefined), null);
  assert.equal(latestStoredPlan({ version: 2, plans: [] }), null);
});

test('append：追加真实计划，记录 ISO 时间与字符串/null decisionId，不修改原历史', () => {
  const empty = deepFreeze(emptyLessonPlanHistory());
  const first = appendLessonPlanRecord(empty, basePlan, NOW_DATE, { decisionId: 'td-100' });
  assert.equal(first.stored, true);
  assert.notEqual(first.history, empty);
  assert.notEqual(first.history.plans, empty.plans);
  assert.deepEqual(empty, { version: 1, plans: [] });
  assert.equal(first.history.version, 1);
  assert.equal(first.history.plans.length, 1);

  const record = first.history.plans[0];
  assert.equal(record.plan.planId, basePlan.planId);
  assert.equal(record.recordedAt, '2026-12-20T12:00:00.000Z');
  assert.equal(record.decisionId, 'td-100');
  assert.deepEqual(record.plan, basePlan);
  assert.equal(latestStoredPlan(first.history).planId, basePlan.planId);

  const options = { decisionId: 'td-200' };
  const second = appendLessonPlanRecord(first.history, laterPlan, new Date(NOW + 60_000), options);
  assert.equal(second.stored, true);
  assert.equal(second.history.plans.length, 2);
  assert.deepEqual(second.history.plans.map((item) => item.plan.planId), [basePlan.planId, laterPlan.planId]);
  assert.equal(second.history.plans[1].recordedAt, '2026-12-20T12:01:00.000Z');
  assert.equal(second.history.plans[1].decisionId, 'td-200');
  assert.deepEqual(options, { decisionId: 'td-200' }, 'options 不应被修改');
  assert.equal(first.history.plans.length, 1, '旧历史不应被修改');

  const third = appendLessonPlanRecord(second.history, readingPlan, new Date(NOW + 120_000));
  assert.equal(third.stored, true);
  assert.equal('decisionId' in third.history.plans[2], false, '未提供 decisionId 时不应写入该字段');

  const fourth = appendLessonPlanRecord(third.history, duePlan, new Date(NOW + 180_000), { decisionId: null });
  assert.equal(fourth.stored, true);
  assert.equal(fourth.history.plans[3].decisionId, null, '显式 null 应保留');

  // steps=[] 的 wrap_up / no_content 也属于基本合法计划，可以保存。
  const wrapped = appendLessonPlanRecord(fourth.history, wrapUpPlan, new Date(NOW + 240_000));
  assert.equal(wrapped.stored, true);
  assert.deepEqual(wrapped.history.plans.at(-1).plan.steps, []);
  const emptyContent = appendLessonPlanRecord(wrapped.history, noContentPlan, new Date(NOW + 300_000));
  assert.equal(emptyContent.stored, true);
  assert.equal(emptyContent.history.plans.at(-1).plan.status, 'no_content');
  assert.equal(latestStoredPlan(emptyContent.history).planId, noContentPlan.planId);
});

test('append：深拷贝新计划，调用方之后修改原计划不会污染历史', () => {
  const mutable = JSON.parse(JSON.stringify(basePlan));
  const result = appendLessonPlanRecord(emptyLessonPlanHistory(), mutable, NOW_DATE);
  assert.equal(result.stored, true);
  mutable.planId = 'lp1-mutated';
  mutable.steps[0].activityTitle = '被改掉的标题';
  mutable.focusConceptIds.push('word:injected');
  assert.equal(result.history.plans[0].plan.planId, basePlan.planId);
  assert.equal(result.history.plans[0].plan.steps[0].activityTitle, basePlan.steps[0].activityTitle);
  assert.deepEqual(result.history.plans[0].plan.focusConceptIds, basePlan.focusConceptIds);
});

test('append：仅当最后一条同 planId 时幂等（返回原 history）；非末尾同 planId 可再次追加', () => {
  const first = appendLessonPlanRecord(emptyLessonPlanHistory(), basePlan, NOW_DATE, { decisionId: 'td-100' });
  const duplicate = appendLessonPlanRecord(first.history, basePlan, new Date(NOW + 60_000), { decisionId: 'ignored' });
  assert.equal(duplicate.stored, false);
  assert.equal(duplicate.history, first.history, '重复时返回原 history 引用');
  assert.equal(duplicate.history.plans.length, 1);
  assert.equal(duplicate.history.plans[0].recordedAt, '2026-12-20T12:00:00.000Z');
  assert.equal(duplicate.history.plans[0].decisionId, 'td-100');

  const second = appendLessonPlanRecord(first.history, laterPlan, new Date(NOW + 60_000));
  assert.equal(second.stored, true);
  const again = appendLessonPlanRecord(second.history, basePlan, new Date(NOW + 120_000));
  assert.equal(again.stored, true, '同 planId 不在末尾时可以再次追加');
  assert.deepEqual(
    again.history.plans.map((item) => item.plan.planId),
    [basePlan.planId, laterPlan.planId, basePlan.planId],
  );

  const duplicateLast = appendLessonPlanRecord(again.history, basePlan, new Date(NOW + 180_000));
  assert.equal(duplicateLast.stored, false);
  assert.equal(duplicateLast.history, again.history);
  assert.equal(again.history.plans.length, 3);
});

test('append：最多保留最近 12 条，旧记录被淘汰且历史按追加顺序排列', () => {
  let history = emptyLessonPlanHistory();
  const plans = [];
  for (let index = 0; index < 14; index += 1) {
    const plan = buildRealPlan({ nowMs: NOW + index * 1000 });
    plans.push(plan);
    const before = history;
    const result = appendLessonPlanRecord(history, plan, new Date(NOW + index * 60_000));
    assert.equal(result.stored, true);
    history = result.history;
    assert.equal(before.plans.length, Math.min(index, MAX_LESSON_PLAN_HISTORY), '旧历史对象不应被修改');
  }
  assert.equal(history.plans.length, MAX_LESSON_PLAN_HISTORY);
  assert.deepEqual(history.plans.map((item) => item.plan.planId), plans.slice(-MAX_LESSON_PLAN_HISTORY).map((plan) => plan.planId));
  assert.equal(history.plans[0].recordedAt, new Date(NOW + 2 * 60_000).toISOString());
  assert.equal(history.plans.at(-1).recordedAt, new Date(NOW + 13 * 60_000).toISOString());
  assert.equal(latestStoredPlan(history).planId, plans.at(-1).planId);
});

test('append：非法 now / 非法 plan / 非法 history 不修改、不抛错', () => {
  const history = deepFreeze(appendLessonPlanRecord(emptyLessonPlanHistory(), basePlan, NOW_DATE).history);
  const snapshot = JSON.stringify(history);

  for (const now of [null, '2026-12-20', 0, {}, new Date('not-a-date'), new Date(NaN), new Date(8.64e15 + 1)]) {
    const result = appendLessonPlanRecord(history, laterPlan, now);
    assert.equal(result.stored, false);
    assert.equal(result.history, history);
  }

  const badPlans = [
    null,
    undefined,
    'plan',
    42,
    [],
    { ...basePlan, version: 2 },
    { ...basePlan, schemaVersion: 'yaya-lesson-plan-v0' },
    { ...basePlan, planId: '' },
    { ...basePlan, planId: '   ' },
    { ...basePlan, status: 'paused' },
    { ...basePlan, steps: 'none' },
    { ...basePlan, steps: [null] },
    { ...basePlan, steps: [{ ...basePlan.steps[0], stepId: '' }] },
    { ...basePlan, steps: [{ ...basePlan.steps[0], activityKey: '  ' }] },
    { ...basePlan, steps: [...basePlan.steps, { ...basePlan.steps[0], stepId: '' }] },
  ];
  for (const plan of badPlans) {
    const result = appendLessonPlanRecord(history, plan, new Date(NOW + 1000));
    assert.equal(result.stored, false);
    assert.equal(result.history, history);
  }

  for (const bad of [null, undefined, {}, [], { version: 2, plans: [] }, { version: 1, plans: {} }, { version: 1, plans: null }, 'not-history', 7]) {
    const result = appendLessonPlanRecord(bad, laterPlan, new Date(NOW + 1000));
    assert.equal(result.stored, false);
    assert.equal(result.history, bad);
  }

  assert.equal(JSON.stringify(history), snapshot, '被拒绝的追加不应改变历史内容');
  assert.deepEqual(history.plans.length, 1);

  // 无法序列化的 plan（循环引用）也不得写入。
  const circular = { ...basePlan };
  circular.self = circular;
  const circularResult = appendLessonPlanRecord(history, circular, new Date(NOW + 1000));
  assert.equal(circularResult.stored, false);
  assert.equal(circularResult.history, history);

  // 非字符串/非 null 的 decisionId 被忽略，但计划仍可追加；options 为 null 也安全。
  const oddOptions = appendLessonPlanRecord(history, laterPlan, new Date(NOW + 1000), { decisionId: 123 });
  assert.equal(oddOptions.stored, true);
  assert.equal('decisionId' in oddOptions.history.plans.at(-1), false);
  const nullOptions = appendLessonPlanRecord(history, laterPlan, new Date(NOW + 1000), null);
  assert.equal(nullOptions.stored, true);
  assert.equal('decisionId' in nullOptions.history.plans.at(-1), false);
});

test('latestStoredPlan：跳过尾部损坏记录，返回最近一条基本合法计划', () => {
  const first = appendLessonPlanRecord(emptyLessonPlanHistory(), basePlan, NOW_DATE).history;
  const second = appendLessonPlanRecord(first, laterPlan, new Date(NOW + 1000)).history;
  assert.equal(latestStoredPlan(second).planId, laterPlan.planId);

  const brokenTail = { version: 1, plans: [...second.plans, { plan: readingPlan, recordedAt: 'bad-date' }] };
  assert.equal(latestStoredPlan(brokenTail).planId, laterPlan.planId, '尾部日期损坏时回退到上一条合法记录');
  const brokenPlanTail = { version: 1, plans: [...second.plans, { plan: { ...readingPlan, planId: '' }, recordedAt: new Date(NOW + 2000).toISOString() }] };
  assert.equal(latestStoredPlan(brokenPlanTail).planId, laterPlan.planId);
  assert.equal(latestStoredPlan({ version: 1, plans: [{ plan: basePlan, recordedAt: 'bad' }] }), null);
});

test('lessonPlanRefForActivity：按 steps[].activityKey 绑定真实步骤，未找到/空步骤返回 null', () => {
  assert.equal(basePlan.steps.length, 3);
  for (const [index, step] of basePlan.steps.entries()) {
    const ref = lessonPlanRefForActivity(basePlan, step.activityKey);
    assert.deepEqual(ref, { planId: basePlan.planId, stepId: step.stepId, order: index + 1 });
    assert.equal(ref.stepId, `${basePlan.planId}:step-${index + 1}`);
  }
  // 只匹配 activityKey，不接受标题或步骤 id。
  assert.equal(lessonPlanRefForActivity(basePlan, basePlan.steps[0].activityTitle), null);
  assert.equal(lessonPlanRefForActivity(basePlan, basePlan.steps[0].stepId), null);
  assert.equal(lessonPlanRefForActivity(basePlan, 'unit-not-in-plan'), null);
  assert.equal(lessonPlanRefForActivity(basePlan, ''), null);
  assert.equal(lessonPlanRefForActivity(basePlan, null), null);
  assert.equal(lessonPlanRefForActivity(null, basePlan.steps[0].activityKey), null);
  assert.equal(lessonPlanRefForActivity(undefined, basePlan.steps[0].activityKey), null);
  assert.equal(lessonPlanRefForActivity(wrapUpPlan, basePlan.steps[0].activityKey), null);
  assert.equal(lessonPlanRefForActivity(noContentPlan, basePlan.steps[0].activityKey), null);

  // 重复 activityKey 时取最靠前的一步；缺 order 的 legacy 记录按位置补 order。
  const legacy = {
    ...basePlan,
    planId: 'lp-legacy',
    steps: [{ stepId: 'legacy-step-a', activityKey: 'legacy-key' }, { stepId: 'legacy-step-b', activityKey: 'legacy-key' }],
  };
  assert.deepEqual(lessonPlanRefForActivity(legacy, 'legacy-key'), { planId: 'lp-legacy', stepId: 'legacy-step-a', order: 1 });
});

test('compare：first 明确首次且不引用结果；same 无结果时明确「计划未变化」，不编造证据/掌握', () => {
  const first = compareLessonPlans(null, basePlan);
  assert.deepEqual(first, {
    fromPlanId: null,
    toPlanId: basePlan.planId,
    relation: 'first',
    headline: '首次生成下一课计划',
    changes: [],
  });

  // 首次没有 previous.planId，不能被 outcomeNotes 误用。
  const firstWithNotes = compareLessonPlans(null, basePlan, [
    { planId: basePlan.planId, status: 'completed', resultSummary: '不应出现在首次对比' },
  ]);
  assert.deepEqual(firstWithNotes.changes, []);
  assert.equal(firstWithNotes.headline, '首次生成下一课计划');

  const same = compareLessonPlans(basePlan, basePlan);
  assert.equal(same.relation, 'same');
  assert.equal(same.fromPlanId, basePlan.planId);
  assert.equal(same.toPlanId, basePlan.planId);
  assert.equal(same.headline, '学习状态未变，沿用上一计划');
  assert.deepEqual(same.changes, ['计划未变化']);

  for (const text of [first.headline, ...first.changes, same.headline, ...same.changes]) {
    assert.doesNotMatch(text, /掌握|已完成|新证据|达标/);
  }

  // 只给了其他 planId 的 outcome 时，same 仍然只说明计划未变化。
  const sameUnrelated = compareLessonPlans(basePlan, basePlan, [
    { planId: laterPlan.planId, status: 'completed', resultSummary: '别的计划完成了' },
  ]);
  assert.deepEqual(sameUnrelated.changes, ['计划未变化']);
});

test('compare：changed 时解释第一步活动/策略、步骤增删、focus 增删（用可读概念名）', () => {
  const changed = compareLessonPlans(basePlan, readingPlan);
  assert.equal(changed.relation, 'changed');
  assert.equal(changed.fromPlanId, basePlan.planId);
  assert.equal(changed.toPlanId, readingPlan.planId);
  assert.equal(changed.headline, '下一步计划已调整');
  assert.ok(changed.changes.length > 0);

  assert.ok(changed.changes.some((item) => item.startsWith('第一步') && item.includes('活动与策略') && item.includes('实时对话') && item.includes('引导共读：Baby Babble') && item.includes('introduce-live') && item.includes('guided-reading')));
  assert.ok(changed.changes.some((item) => item.startsWith('移除步骤：') && item.includes('听词点图') && item.includes('guided-word-introduce')));
  assert.ok(changed.changes.some((item) => item.startsWith('移除步骤：') && item.includes('实时对话')));
  assert.ok(changed.changes.some((item) => item.startsWith('重点概念（focusConceptIds）移除：') && item.includes('milk') && item.includes('water') && item.includes('mouth')));
  assert.ok(!changed.changes.some((item) => item.startsWith('新增步骤：')), '共读步骤仍以相同 activityKey+strategyId 保留，不应算新增');

  const text = changed.changes.join('\n');
  assert.ok(!text.includes('word:milk'), '应优先使用 conceptDisplayName 可读名，而不是原始概念 id');
  assert.ok(!text.includes('sentence:meal-'), '应优先使用可读名，而不是原始概念 id');
  assert.doesNotMatch(text, /掌握|新证据|已完成|达标/);

  // 反向对比：步骤/重点概念新增。
  const reverse = compareLessonPlans(readingPlan, basePlan);
  assert.equal(reverse.relation, 'changed');
  assert.ok(reverse.changes.some((item) => item.startsWith('新增步骤：') && item.includes('实时对话')));
  assert.ok(reverse.changes.some((item) => item.startsWith('新增步骤：') && item.includes('听词点图')));
  assert.ok(reverse.changes.some((item) => item.startsWith('重点概念（focusConceptIds）新增：') && item.includes('milk') && item.includes('mouth')));

  // 活动相同、仅策略/动作变化。
  assert.equal(guidedWordsPlan.steps[0].activityKey, duePlan.steps[0].activityKey);
  assert.notEqual(guidedWordsPlan.steps[0].strategyId, duePlan.steps[0].strategyId);
  const strategyChanged = compareLessonPlans(guidedWordsPlan, duePlan);
  assert.ok(strategyChanged.changes.some((item) => item.startsWith('第一步策略改变：')
    && item.includes('听词点图')
    && item.includes('guided-word-introduce')
    && item.includes('review-due')));

  // 从有计划 → 收尾/暂停：第一步不再安排，原步骤被移除。
  for (const next of [wrapUpPlan, noContentPlan]) {
    const toEmpty = compareLessonPlans(basePlan, next);
    assert.ok(toEmpty.changes.some((item) => item.startsWith('第一步「实时对话」不再安排')));
    assert.ok(toEmpty.changes.some((item) => item.startsWith('移除步骤：') && item.includes('引导共读：Baby Babble')));
  }
  // 从收尾/暂停 → 有计划：第一步安排 + 新增步骤 + 重点概念新增。
  for (const previous of [wrapUpPlan, noContentPlan]) {
    const fromEmpty = compareLessonPlans(previous, basePlan);
    assert.ok(fromEmpty.changes.some((item) => item.startsWith('第一步安排为') && item.includes('实时对话')));
    assert.ok(fromEmpty.changes.some((item) => item.startsWith('新增步骤：') && item.includes('引导共读：Baby Babble')));
    assert.ok(fromEmpty.changes.some((item) => item.startsWith('重点概念（focusConceptIds）新增：') && item.includes('milk')));
  }

  // planId 变了（生成时刻不同）但步骤/重点/待复习项相同：如实说明未发现差异，不编造调整。
  const timeOnly = compareLessonPlans(basePlan, laterPlan);
  assert.equal(timeOnly.relation, 'changed');
  assert.equal(timeOnly.fromPlanId, basePlan.planId);
  assert.equal(timeOnly.toPlanId, laterPlan.planId);
  assert.equal(timeOnly.headline, '下一步计划已更新');
  assert.deepEqual(timeOnly.changes, ['步骤、重点概念与待复习项未发现差异；计划标识已更新。']);
  assert.doesNotMatch(timeOnly.changes.join('\n'), /掌握|新证据|已完成|达标/);
});

test('compare：pendingReviewConceptIds / pendingDueConceptIds 变化可读，未变化不输出', () => {
  const review = compareLessonPlans(basePlan, reviewReadingPlan);
  assert.ok(review.changes.some((item) => item.startsWith('待再复习概念（pendingReviewConceptIds）新增：')
    && item.includes('milk') && item.includes('toy')));
  assert.ok(review.changes.some((item) => item.startsWith('重点概念（focusConceptIds）移除：')));
  assert.ok(!review.changes.some((item) => item.includes('pendingDueConceptIds')), 'pendingDue 未变化时不应出现相关文案');

  const reviewBack = compareLessonPlans(reviewReadingPlan, basePlan);
  assert.ok(reviewBack.changes.some((item) => item.startsWith('待再复习概念（pendingReviewConceptIds）移除：')
    && item.includes('milk') && item.includes('toy')));

  const due = compareLessonPlans(basePlan, dueReadingPlan);
  assert.ok(due.changes.some((item) => item.startsWith('已到期未覆盖概念（pendingDueConceptIds）新增：')
    && item.includes('milk') && item.includes('water')));
  assert.ok(!due.changes.some((item) => item.includes('pendingReviewConceptIds')), 'pendingReview 未变化时不应出现相关文案');

  // 同一份共读计划，只是状态从 needs_review 换成到期：两类 pending 一减一增。
  const swap = compareLessonPlans(reviewReadingPlan, dueReadingPlan);
  assert.ok(swap.changes.some((item) => item.startsWith('待再复习概念（pendingReviewConceptIds）移除：') && item.includes('milk') && item.includes('toy')));
  assert.ok(swap.changes.some((item) => item.startsWith('已到期未覆盖概念（pendingDueConceptIds）新增：') && item.includes('milk') && item.includes('water')));
  assert.equal(swap.changes.some((item) => item.startsWith('新增步骤：') || item.startsWith('移除步骤：') || item.startsWith('第一步')), false);
  assert.doesNotMatch(swap.changes.join('\n'), /掌握|新证据|已完成|达标/);
});

test('compare：三种 outcome 精确文案 + headline，只取 previous.planId 的最新结果', () => {
  const summary = '听词点图独立命中 2 次，共读完成 1 页';
  const cases = [
    {
      status: 'completed',
      headline: '上一计划已完成，下一步已调整',
      line: `上一计划已完成：${summary}；已根据新证据重算下一步`,
    },
    {
      status: 'incomplete',
      headline: '上一计划未全部达标，下一步已重排',
      line: `已尝试但未全部达标：${summary}；未达标部分保留/重排`,
    },
    {
      status: 'interrupted',
      headline: '上一计划提前结束，下一步已重排',
      line: `提前结束：${summary}；未取得预期证据，计划已重排`,
    },
  ];
  for (const item of cases) {
    const comparison = compareLessonPlans(basePlan, readingPlan, [
      { planId: basePlan.planId, status: item.status, resultSummary: summary, recordedAt: '2026-12-20T11:00:00.000Z' },
    ]);
    assert.equal(comparison.relation, 'changed');
    assert.equal(comparison.headline, item.headline);
    assert.ok(comparison.changes.includes(item.line), `${item.status} 的 outcome 文案应完全符合约定`);
    assert.equal(comparison.changes.at(-1), item.line, 'outcome 结果应作为最后一条变化说明');
    assert.ok(comparison.changes.some((change) => change.startsWith('第一步')));
    assert.doesNotMatch(comparison.changes.join('\n'), /宣布掌握|已掌握/);
  }

  // 最新按 recordedAt，而不是数组顺序；其他 planId 的结果完全不参与。
  const latest = compareLessonPlans(basePlan, readingPlan, [
    { planId: basePlan.planId, status: 'completed', resultSummary: '旧结果-完成', recordedAt: '2026-12-20T10:00:00.000Z' },
    { planId: basePlan.planId, status: 'incomplete', resultSummary: '新结果-未达标', recordedAt: '2026-12-20T11:30:00.000Z' },
    { planId: basePlan.planId, status: 'completed', resultSummary: '更旧但排在后面', recordedAt: '2026-12-20T09:00:00.000Z' },
    { planId: laterPlan.planId, status: 'interrupted', resultSummary: '别的计划-中断', recordedAt: '2026-12-20T12:30:00.000Z' },
  ]);
  const latestText = latest.changes.join('\n');
  assert.ok(latestText.includes('新结果-未达标'));
  assert.ok(!latestText.includes('旧结果-完成'));
  assert.ok(!latestText.includes('更旧但排在后面'));
  assert.ok(!latestText.includes('别的计划-中断'));
  assert.equal(latest.headline, '上一计划未全部达标，下一步已重排');

  // 没有 recordedAt 时按数组顺序取靠后者。
  const ordered = compareLessonPlans(basePlan, readingPlan, [
    { planId: basePlan.planId, status: 'completed', resultSummary: '第一次结果' },
    { planId: basePlan.planId, status: 'interrupted', resultSummary: '第二次结果' },
  ]);
  assert.equal(ordered.changes.at(-1), '提前结束：第二次结果；未取得预期证据，计划已重排');
  assert.equal(ordered.headline, '上一计划提前结束，下一步已重排');
  assert.ok(!ordered.changes.join('\n').includes('第一次结果'));

  // 状态非法的 note 被忽略，不产生“已完成/掌握”等编造结果。
  const invalidStatus = compareLessonPlans(basePlan, readingPlan, [
    { planId: basePlan.planId, status: 'mastered', resultSummary: '不应出现' },
  ]);
  assert.ok(!invalidStatus.changes.join('\n').includes('不应出现'));
  assert.ok(!invalidStatus.changes.join('\n').includes('上一计划已完成'));

  // 不传 outcomeNotes / 空数组 / null 时没有结果说明。
  for (const notes of [undefined, [], null]) {
    const noOutcome = compareLessonPlans(basePlan, readingPlan, notes);
    assert.ok(!noOutcome.changes.join('\n').includes('上一计划已完成'));
    assert.ok(!noOutcome.changes.join('\n').includes('未达标'));
  }

  // same + outcome：仍为 same，不能谎称“下一步已调整”；结果说明保留。
  const sameOutcome = compareLessonPlans(basePlan, basePlan, [
    { planId: basePlan.planId, status: 'completed', resultSummary: '完成了全部步骤' },
  ]);
  assert.equal(sameOutcome.relation, 'same');
  assert.equal(sameOutcome.headline, '上一计划已完成，下一步计划未变化');
  assert.ok(sameOutcome.changes.includes('上一计划已完成：完成了全部步骤；本次结果已记录，下一步计划未变化'));
  assert.ok(!sameOutcome.changes.includes('已根据新证据重算下一步'));
  assert.ok(!sameOutcome.changes.includes('计划未变化'));

  const sameInterrupted = compareLessonPlans(basePlan, basePlan, [
    { planId: basePlan.planId, status: 'interrupted', resultSummary: '中途退出' },
  ]);
  assert.equal(sameInterrupted.headline, '上一计划提前结束，下一步计划未变化');
  assert.ok(sameInterrupted.changes.includes('提前结束：中途退出；未取得预期证据，本次未改变下一步计划'));
  assert.ok(!sameInterrupted.changes.join('\n').includes('计划已重排'));

  const sameIncomplete = compareLessonPlans(basePlan, basePlan, [
    { planId: basePlan.planId, status: 'incomplete', resultSummary: '还差两项' },
  ]);
  assert.equal(sameIncomplete.headline, '上一计划未全部达标，下一步计划未变化');
  assert.ok(sameIncomplete.changes.includes('已尝试但未全部达标：还差两项；未达标部分保留，下一步计划未变化'));
  assert.ok(!sameIncomplete.changes.join('\n').includes('重排'));

  // 仅计划标识/时间变化、步骤内容一致时，不能因为 outcome 存在就谎称“已重排/已重算”。
  const idOnlyPlan = structuredClone(basePlan);
  idOnlyPlan.planId = 'lp-id-only-changed';
  idOnlyPlan.generatedAt = '2026-12-20T11:30:00.000Z';
  for (const [status, headline] of [
    ['completed', '上一计划已完成，步骤未变化（仅计划标识更新）'],
    ['incomplete', '上一计划未全部达标，步骤未变化（仅计划标识更新）'],
    ['interrupted', '上一计划提前结束，步骤未变化（仅计划标识更新）'],
  ]) {
    const idOnly = compareLessonPlans(basePlan, idOnlyPlan, [
      { planId: basePlan.planId, status, resultSummary: '同一份步骤的结果' },
    ]);
    assert.equal(idOnly.relation, 'changed');
    assert.equal(idOnly.headline, headline);
    assert.ok(idOnly.changes.includes('步骤、重点概念与待复习项未发现差异；仅计划标识更新。'));
    assert.ok(idOnly.changes.some((item) => item.includes('同一份步骤的结果') && item.includes('步骤未变化（仅计划标识更新）')));
    assert.doesNotMatch(idOnly.changes.join('\n'), /计划已重排|已根据新证据重算下一步|下一步已调整|下一步已重排/);
  }

  // 共同步骤换序不能被误报为“未发现差异”。
  assert.ok(basePlan.steps.length >= 3);
  const reorderedPlan = structuredClone(basePlan);
  reorderedPlan.planId = 'lp-reordered-steps';
  [reorderedPlan.steps[1], reorderedPlan.steps[2]] = [reorderedPlan.steps[2], reorderedPlan.steps[1]];
  const reordered = compareLessonPlans(basePlan, reorderedPlan, [
    { planId: basePlan.planId, status: 'interrupted', resultSummary: '换序后重新安排' },
  ]);
  assert.equal(reordered.relation, 'changed');
  assert.ok(reordered.changes.some((item) => item.startsWith('步骤顺序改变：')));
  assert.ok(!reordered.changes.join('\n').includes('未发现差异'));
  assert.equal(reordered.headline, '上一计划提前结束，下一步已重排');

  // 多行/多余空白的 resultSummary 压成单行可读文本。
  const whitespace = compareLessonPlans(basePlan, readingPlan, [
    { planId: basePlan.planId, status: 'incomplete', resultSummary: '  完成  两项\n活动  ' },
  ]);
  assert.ok(whitespace.changes.at(-1).includes('：完成 两项 活动；未达标部分保留/重排'));

  // 空摘要不编造内容：保留状态说明并使用占位文本。
  const emptySummary = compareLessonPlans(basePlan, readingPlan, [
    { planId: basePlan.planId, status: 'interrupted', resultSummary: '   ' },
  ]);
  assert.equal(emptySummary.changes.at(-1), '提前结束：（未填写结果摘要）；未取得预期证据，计划已重排');
});

test('compare：纯函数/确定性，不读取当前时间，不修改计划或 outcomeNotes', () => {
  const previous = deepFreeze(JSON.parse(JSON.stringify(basePlan)));
  const current = deepFreeze(JSON.parse(JSON.stringify(readingPlan)));
  const notes = deepFreeze([
    { planId: basePlan.planId, status: 'incomplete', resultSummary: '未全部达标', recordedAt: '2026-12-20T11:00:00.000Z' },
    { planId: basePlan.planId, status: 'completed', resultSummary: '更早完成', recordedAt: '2026-12-20T10:00:00.000Z' },
  ]);
  const snapshot = JSON.stringify([previous, current, notes]);

  const first = compareLessonPlans(previous, current, notes);
  const second = compareLessonPlans(previous, current, notes);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify([previous, current, notes]), snapshot, '输入对象不得被修改');

  const originalNow = Date.now;
  Date.now = () => { throw new Error('compareLessonPlans 不应读取当前时间'); };
  try {
    assert.deepEqual(compareLessonPlans(previous, current, notes), first);
    assert.deepEqual(compareLessonPlans(null, current), compareLessonPlans(null, current));
    assert.deepEqual(compareLessonPlans(previous, previous), compareLessonPlans(previous, previous));
  } finally {
    Date.now = originalNow;
  }
});

test('compare：migrate 接受的最小计划也能安全比较，不因缺失可选字段抛错', () => {
  const minimal = {
    version: 1,
    schemaVersion: LESSON_PLAN_VERSION,
    planId: 'lp-minimal',
    status: 'planned',
    steps: [{
      stepId: 'lp-minimal:step-1',
      activityKey: basePlan.steps[0].activityKey,
      activityTitle: basePlan.steps[0].activityTitle,
      order: 1,
    }],
  };
  const migrated = migrateLessonPlanHistory({
    version: 1,
    plans: [{ plan: minimal, recordedAt: '2026-12-20T09:00:00.000Z' }],
  });
  assert.equal(migrated.plans.length, 1);
  const comparison = compareLessonPlans(migrated.plans[0].plan, basePlan);
  assert.equal(comparison.relation, 'changed');
  assert.ok(comparison.changes.some((item) => item.startsWith('重点概念（focusConceptIds）新增：') && item.includes('milk')));
  assert.equal(comparison.changes.some((item) => item.startsWith('新增步骤：') && item.includes('听词点图')), true);
  assert.doesNotThrow(() => compareLessonPlans(basePlan, migrated.plans[0].plan));
  assert.equal(lessonPlanRefForActivity(migrated.plans[0].plan, basePlan.steps[0].activityKey).order, 1);
});

test('migrate：兼容对象/JSON 字符串，只接受基本合法记录并正确清洗 decisionId', () => {
  const minimal = {
    version: 1,
    schemaVersion: LESSON_PLAN_VERSION,
    planId: 'lp-minimal',
    status: 'no_content',
    steps: [],
  };
  const validEntries = [
    { plan: basePlan, recordedAt: '2026-12-20T10:00:00.000Z', decisionId: 'td-1' },
    { plan: laterPlan, recordedAt: '2026-12-20T11:00:00.000Z', decisionId: null },
    { plan: minimal, recordedAt: '2026-12-20', decisionId: 'td-min' },
    { plan: readingPlan, recordedAt: '2026-12-20T11:30:00.000Z', decisionId: 123 },
  ];
  const invalidEntries = [
    null,
    'entry',
    42,
    [],
    { plan: null, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, version: 2 }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, schemaVersion: 'yaya-lesson-plan-v0' }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, planId: '' }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, planId: '   ' }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, status: 'paused' }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, steps: 'none' }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, steps: [null] }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, steps: [{ ...basePlan.steps[0], stepId: '' }] }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, steps: [{ ...basePlan.steps[0], activityKey: ' ' }] }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: { ...basePlan, steps: [{ ...basePlan.steps[0], stepId: undefined }] }, recordedAt: '2026-12-20T10:00:00.000Z' },
    { plan: basePlan, recordedAt: 'not-a-date' },
    { plan: basePlan, recordedAt: '' },
    { plan: basePlan, recordedAt: 1766224800000 },
    { plan: basePlan },
  ];
  const input = deepFreeze({
    version: 1,
    plans: [...validEntries.slice(0, 2), ...invalidEntries, ...validEntries.slice(2)],
  });
  const rawCount = validEntries.length + invalidEntries.length;

  const fromObject = migrateLessonPlanHistory(input);
  const fromJson = migrateLessonPlanHistory(JSON.stringify(input));
  assert.deepEqual(fromObject, fromJson);
  assert.equal(fromObject.version, 1);
  assert.deepEqual(
    fromObject.plans.map((item) => item.plan.planId),
    [basePlan.planId, laterPlan.planId, minimal.planId, readingPlan.planId],
  );
  assert.equal(fromObject.plans[0].recordedAt, '2026-12-20T10:00:00.000Z');
  assert.equal(fromObject.plans[0].decisionId, 'td-1');
  assert.equal(fromObject.plans[1].decisionId, null);
  assert.equal(fromObject.plans[2].recordedAt, '2026-12-20', '有效的非 ISO 日期字符串应保留原样');
  assert.equal(fromObject.plans[2].decisionId, 'td-min');
  assert.equal('decisionId' in fromObject.plans[3], false, '非法 decisionId 类型应被丢弃');
  assert.deepEqual(fromObject.plans[0].plan, basePlan);
  assert.deepEqual(fromObject.plans[1].plan, laterPlan);
  assert.deepEqual(fromObject.plans[2].plan, minimal);
  assert.deepEqual(fromObject.plans[3].plan, readingPlan);
  assert.equal(input.plans.length, rawCount, 'migrate 不应修改输入对象');
});

test('migrate：损坏/错误版本/非对象输入返回空历史，不抛错', () => {
  const inputs = [
    undefined,
    null,
    0,
    42,
    'x',
    '{bad',
    'null',
    '[]',
    '{}',
    [],
    {},
    { version: 2, plans: [{ plan: basePlan, recordedAt: '2026-12-20T10:00:00.000Z' }] },
    { version: '1', plans: [] },
    { version: 1, plans: 'none' },
    { version: 1, plans: null },
    { plans: [] },
  ];
  for (const input of inputs) {
    assert.deepEqual(migrateLessonPlanHistory(input), emptyLessonPlanHistory());
  }
  assert.deepEqual(migrateLessonPlanHistory('{"version":1,"plans":[]}'), emptyLessonPlanHistory());
  assert.deepEqual(migrateLessonPlanHistory('{"version":1,"plans":null}'), emptyLessonPlanHistory());
});

test('migrate：同 planId 去重保留靠后记录，保持其余记录相对顺序', () => {
  const input = {
    version: 1,
    plans: [
      { plan: basePlan, recordedAt: '2026-12-20T08:00:00.000Z', decisionId: 'first' },
      { plan: laterPlan, recordedAt: '2026-12-20T09:00:00.000Z', decisionId: 'only' },
      { plan: basePlan, recordedAt: '2026-12-20T10:00:00.000Z', decisionId: 'last' },
    ],
  };
  const migrated = migrateLessonPlanHistory(input);
  assert.deepEqual(migrated.plans.map((item) => item.plan.planId), [laterPlan.planId, basePlan.planId]);
  assert.equal(migrated.plans[1].recordedAt, '2026-12-20T10:00:00.000Z');
  assert.equal(migrated.plans[1].decisionId, 'last');
  assert.equal(migrated.plans[0].decisionId, 'only');
  assert.equal(latestStoredPlan(migrated).planId, basePlan.planId, '去重后的靠后记录应成为最新计划');
});

test('migrate：先丢弃非法与重复，再只保留最近 12 条合法记录', () => {
  const plans = Array.from({ length: 15 }, (_, index) => ({
    ...basePlan,
    planId: `lp1-migrate-${String(index).padStart(2, '0')}`,
  }));
  const entries = plans.map((plan, index) => ({
    plan,
    recordedAt: new Date(NOW + index * 1000).toISOString(),
  }));
  const input = {
    version: 1,
    plans: [
      { plan: basePlan, recordedAt: 'bad' },
      ...entries,
      { plan: plans[14], recordedAt: new Date(NOW + 99_000).toISOString(), decisionId: 'newest' },
    ],
  };
  const migrated = migrateLessonPlanHistory(input);
  assert.equal(migrated.plans.length, MAX_LESSON_PLAN_HISTORY);
  assert.deepEqual(
    migrated.plans.map((item) => item.plan.planId),
    plans.slice(3).map((plan) => plan.planId),
  );
  assert.equal(migrated.plans.at(-1).decisionId, 'newest');
  assert.equal(migrated.plans.at(-1).recordedAt, new Date(NOW + 99_000).toISOString());
});

test('load/save：按约定 key 往返真实历史；保存的是验证后的 JSON，load 不写入', () => {
  let history = appendLessonPlanRecord(emptyLessonPlanHistory(), basePlan, NOW_DATE, { decisionId: 'td-100' }).history;
  history = appendLessonPlanRecord(history, laterPlan, new Date(NOW + 60_000), { decisionId: null }).history;
  const storage = memoryStorage();

  assert.equal(saveLessonPlanHistory(history, storage), true);
  const writes = storage.calls.filter((call) => call[0] === 'setItem');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][1], LESSON_PLAN_HISTORY_STORAGE_KEY);
  const raw = storage.getItem(LESSON_PLAN_HISTORY_STORAGE_KEY);
  assert.equal(typeof raw, 'string');
  const parsed = JSON.parse(raw);
  assert.deepEqual(Object.keys(parsed).sort(), ['plans', 'version']);
  assert.equal(parsed.version, 1);
  assert.deepEqual(parsed.plans.map((item) => item.plan.planId), [basePlan.planId, laterPlan.planId]);
  assert.equal(parsed.plans[0].recordedAt, '2026-12-20T12:00:00.000Z');
  assert.equal(parsed.plans[0].decisionId, 'td-100');
  assert.equal(parsed.plans[1].decisionId, null);

  const loaded = loadLessonPlanHistory(storage);
  assert.deepEqual(loaded, history);
  assert.equal(latestStoredPlan(loaded).planId, laterPlan.planId);
  assert.equal(storage.calls.filter((call) => call[0] === 'setItem').length, 1, 'load 不应写 storage');
  assert.equal(storage.peek(LESSON_PLAN_HISTORY_STORAGE_KEY), raw, 'load 不应改写原存储字符串');
});

test('save：storage 不可用/写入异常/历史外壳非法时返回 false 且不写入', () => {
  const history = appendLessonPlanRecord(emptyLessonPlanHistory(), basePlan, NOW_DATE).history;

  assert.equal(saveLessonPlanHistory(history, null), false);
  assert.equal(saveLessonPlanHistory(history, {}), false);
  assert.equal(saveLessonPlanHistory(history, { getItem: () => null }), false);
  const readOnly = { getItem: () => null, setItem() { throw new Error('quota exceeded'); } };
  assert.equal(saveLessonPlanHistory(history, readOnly), false);
  assert.equal(saveLessonPlanHistory(history, throwingStorage()), false);

  const storage = memoryStorage();
  for (const bad of [null, undefined, {}, [], { version: 2, plans: [] }, { version: 1, plans: null }, { version: 1, plans: 'x' }, 'json-string']) {
    assert.equal(saveLessonPlanHistory(bad, storage), false);
  }
  assert.equal(storage.calls.filter((call) => call[0] === 'setItem').length, 0, '非法历史不得覆盖已有存储');
  assert.equal(storage.peek(LESSON_PLAN_HISTORY_STORAGE_KEY), null);
});

test('save：对合法外壳先清洗非法/重复条目再写回，load 读到的只是已验证记录', () => {
  const storage = memoryStorage();
  const dirty = {
    version: 1,
    plans: [
      { plan: basePlan, recordedAt: 'bad-date' },
      { plan: laterPlan, recordedAt: '2026-12-20T11:00:00.000Z' },
      { plan: { ...basePlan, planId: '' }, recordedAt: '2026-12-20T12:00:00.000Z' },
      { plan: laterPlan, recordedAt: '2026-12-20T12:30:00.000Z', decisionId: 'newer' },
      { plan: readingPlan, recordedAt: '2026-12-20T13:00:00.000Z', decisionId: 'ticket' },
    ],
  };
  assert.equal(saveLessonPlanHistory(dirty, storage), true);
  const loaded = loadLessonPlanHistory(storage);
  assert.deepEqual(loaded.plans.map((item) => item.plan.planId), [laterPlan.planId, readingPlan.planId]);
  assert.equal(loaded.plans[0].recordedAt, '2026-12-20T12:30:00.000Z');
  assert.equal(loaded.plans[0].decisionId, 'newer');
  assert.equal(loaded.plans[1].decisionId, 'ticket');
});

test('load：storage 异常/损坏 JSON/错误版本/局部损坏均安全恢复，不写回', () => {
  assert.deepEqual(loadLessonPlanHistory(null), emptyLessonPlanHistory());
  assert.deepEqual(loadLessonPlanHistory({}), emptyLessonPlanHistory());
  assert.deepEqual(loadLessonPlanHistory({ getItem: () => undefined }), emptyLessonPlanHistory());
  assert.deepEqual(loadLessonPlanHistory(throwingStorage()), emptyLessonPlanHistory());

  const badRawValues = [
    '{bad',
    '',
    'null',
    '[]',
    '{}',
    JSON.stringify({ version: 2, plans: [] }),
    JSON.stringify({ version: 1, plans: {} }),
    JSON.stringify({ version: 1, plans: [null, 1, 'x'] }),
  ];
  for (const raw of badRawValues) {
    const storage = memoryStorage({ [LESSON_PLAN_HISTORY_STORAGE_KEY]: raw });
    assert.deepEqual(loadLessonPlanHistory(storage), emptyLessonPlanHistory());
    assert.equal(storage.peek(LESSON_PLAN_HISTORY_STORAGE_KEY), raw, 'load 不应清空或改写损坏存储');
  }

  const partiallyCorrupt = JSON.stringify({
    version: 1,
    plans: [
      { plan: basePlan, recordedAt: '2026-12-20T10:00:00.000Z', decisionId: 'ok' },
      { plan: { ...basePlan, planId: '', steps: [] }, recordedAt: '2026-12-20T10:00:00.000Z' },
      { plan: laterPlan, recordedAt: '2026-12-20T11:00:00.000Z' },
      { plan: basePlan, recordedAt: '2026-12-20T12:00:00.000Z', decisionId: 'newer-duplicate' },
    ],
  });
  const storage = memoryStorage({ [LESSON_PLAN_HISTORY_STORAGE_KEY]: partiallyCorrupt });
  const loaded = loadLessonPlanHistory(storage);
  assert.deepEqual(loaded.plans.map((item) => item.plan.planId), [laterPlan.planId, basePlan.planId]);
  assert.equal(loaded.plans[1].decisionId, 'newer-duplicate');
  assert.equal(storage.peek(LESSON_PLAN_HISTORY_STORAGE_KEY), partiallyCorrupt);
});

test('load/save：storage 属性访问即抛错或缺少方法时也安全返回', () => {
  const history = appendLessonPlanRecord(emptyLessonPlanHistory(), basePlan, NOW_DATE).history;
  const hostile = new Proxy({}, {
    get() { throw new Error('storage property access blocked'); },
    set() { throw new Error('storage property access blocked'); },
  });
  assert.deepEqual(loadLessonPlanHistory(hostile), emptyLessonPlanHistory());
  assert.equal(saveLessonPlanHistory(history, hostile), false);
  assert.deepEqual(loadLessonPlanHistory(Object.create(null)), emptyLessonPlanHistory());
  assert.equal(saveLessonPlanHistory(history, Object.create(null)), false);
  assert.equal(saveLessonPlanHistory(history, { getItem: () => null, setItem: 'not-a-function' }), false);
});

test('默认 storage：无浏览器环境安全；存在全局 localStorage 时自动使用约定 key', () => {
  const history = appendLessonPlanRecord(emptyLessonPlanHistory(), basePlan, NOW_DATE, { decisionId: 'td-default' }).history;
  assert.deepEqual(loadLessonPlanHistory(), emptyLessonPlanHistory());
  assert.equal(saveLessonPlanHistory(history), false);

  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const stub = memoryStorage();
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: stub });
    assert.equal(saveLessonPlanHistory(history), true);
    assert.ok(stub.peek(LESSON_PLAN_HISTORY_STORAGE_KEY));
    assert.deepEqual(loadLessonPlanHistory(), history);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
