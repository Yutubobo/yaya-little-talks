import {
  LESSON_ACTION_LABELS,
  LESSON_PLAN_VERSION,
  type LessonPlan,
} from './lessonPlan.ts';
import { conceptDisplayName } from './learningEvidence.ts';

export const LESSON_PLAN_HISTORY_STORAGE_KEY = 'yaya-lesson-plans-v1';
export const LESSON_PLAN_HISTORY_VERSION = 1 as const;
export const MAX_LESSON_PLAN_HISTORY = 12;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface StoredLessonPlan {
  plan: LessonPlan;
  recordedAt: string;
  decisionId?: string | null;
}

export interface LessonPlanHistory {
  version: 1;
  plans: StoredLessonPlan[];
}

export type PlanOutcomeStatus = 'completed' | 'incomplete' | 'interrupted';

export interface PlanOutcomeNote {
  planId: string;
  status: PlanOutcomeStatus;
  resultSummary: string;
  recordedAt?: string;
}

export interface LessonPlanComparison {
  fromPlanId: string | null;
  toPlanId: string;
  relation: 'first' | 'same' | 'changed';
  headline: string;
  changes: string[];
}

// 返回值与 TeachingDecision.planRef 的结构一致，Lead 可直接写入决策条目。
export interface LessonPlanActivityRef {
  planId: string;
  stepId: string;
  order: number;
}

type ComparableStep = {
  stepId: string;
  order: number;
  activityKey: string;
  activityTitle: string;
  action: string;
  strategyId: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// 历史记录只接受“基本合法”的计划：版本、schema、非空 planId、合法 status、
// steps 数组且每个步骤带非空 stepId/activityKey。其余字段不在这里加严，
// 保证旧数据或只保留必要字段的手工计划也能被读取；比较逻辑对缺省字段另做防御。
function isBasicLessonPlan(value: unknown): value is LessonPlan {
  if (!isRecord(value)) return false;
  if (value.version !== 1) return false;
  if (value.schemaVersion !== LESSON_PLAN_VERSION) return false;
  if (!isNonEmptyString(value.planId)) return false;
  if (value.status !== 'planned' && value.status !== 'wrap_up' && value.status !== 'no_content') return false;
  if (!Array.isArray(value.steps)) return false;
  return value.steps.every((step) => {
    if (!isRecord(step)) return false;
    return isNonEmptyString(step.stepId) && isNonEmptyString(step.activityKey);
  });
}

function isValidDateString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function isHistoryEnvelope(value: unknown): value is LessonPlanHistory {
  if (!isRecord(value)) return false;
  return value.version === LESSON_PLAN_HISTORY_VERSION && Array.isArray(value.plans);
}

// 保存/追加时把计划克隆成纯 JSON 数据，避免调用方随后修改原对象影响历史；
// 克隆后再次校验，防止 toJSON 等异常把基本结构弄坏。
function clonePlan(value: LessonPlan): LessonPlan | null {
  try {
    const json = JSON.stringify(value);
    if (typeof json !== 'string') return null;
    const parsed: unknown = JSON.parse(json);
    return isBasicLessonPlan(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function emptyLessonPlanHistory(): LessonPlanHistory {
  return { version: LESSON_PLAN_HISTORY_VERSION, plans: [] };
}

/**
 * 追加一条已生成的计划。
 *
 * - 纯函数：不修改传入的 history/plan/options，返回新的历史（仅追加新记录并保留最近 12 条）。
 * - 最后一条的 planId 与本次相同 → 不重复保存，stored=false 且返回原 history 引用。
 * - now 非法、plan 基本结构非法或 plan 无法安全序列化 → 不修改，stored=false。
 */
export function appendLessonPlanRecord(
  history: LessonPlanHistory,
  plan: LessonPlan,
  now: Date = new Date(),
  options?: { decisionId?: string | null },
): { history: LessonPlanHistory; stored: boolean } {
  if (!isHistoryEnvelope(history)) return { history, stored: false };
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return { history, stored: false };
  if (!isBasicLessonPlan(plan)) return { history, stored: false };

  const last = history.plans[history.plans.length - 1] as unknown;
  const lastPlanId = isRecord(last) && isRecord(last.plan) && typeof last.plan.planId === 'string'
    ? last.plan.planId
    : null;
  if (lastPlanId !== null && lastPlanId === plan.planId) return { history, stored: false };

  let recordedAt: string;
  try {
    recordedAt = now.toISOString();
  } catch {
    return { history, stored: false };
  }
  const cloned = clonePlan(plan);
  if (!cloned) return { history, stored: false };

  const decisionId = options?.decisionId;
  const record: StoredLessonPlan = {
    plan: cloned,
    recordedAt,
    ...(typeof decisionId === 'string' || decisionId === null ? { decisionId } : {}),
  };
  return {
    history: {
      version: LESSON_PLAN_HISTORY_VERSION,
      plans: [...history.plans, record].slice(-MAX_LESSON_PLAN_HISTORY),
    },
    stored: true,
  };
}

/** 最近一条仍基本合法的计划；没有可用记录时返回 null。 */
export function latestStoredPlan(history: LessonPlanHistory | null | undefined): LessonPlan | null {
  if (!isHistoryEnvelope(history)) return null;
  for (let index = history.plans.length - 1; index >= 0; index -= 1) {
    const record = history.plans[index] as unknown;
    if (!isRecord(record)) continue;
    const plan = record.plan;
    if (!isBasicLessonPlan(plan)) continue;
    if (!isValidDateString(record.recordedAt)) continue;
    return plan;
  }
  return null;
}

/**
 * 把某个活动绑定到计划中的步骤，供 Lead 写入 TeachingDecision.planRef。
 * 按 steps[].activityKey 从上到下匹配；未找到（或计划/activityKey 非法）返回 null。
 */
export function lessonPlanRefForActivity(
  plan: LessonPlan | null | undefined,
  activityKey: string | null | undefined,
): LessonPlanActivityRef | null {
  if (!plan || !isRecord(plan) || !isNonEmptyString(plan.planId)) return null;
  if (!isNonEmptyString(activityKey) || !Array.isArray(plan.steps)) return null;
  const index = plan.steps.findIndex((step) => isRecord(step) && step.activityKey === activityKey);
  if (index < 0) return null;
  const step = plan.steps[index] as unknown;
  if (!isRecord(step) || !isNonEmptyString(step.stepId)) return null;
  const order = typeof step.order === 'number' && Number.isFinite(step.order) ? step.order : index + 1;
  return { planId: plan.planId, stepId: step.stepId, order };
}

function isOutcomeStatus(value: unknown): value is PlanOutcomeStatus {
  return value === 'completed' || value === 'incomplete' || value === 'interrupted';
}

function summaryText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

// “最新结果”：匹配 previous.planId 且状态合法；recordedAt 有效时按时间取最大（同时间取数组靠后者），
// 任一方没有可比较的时间时按数组顺序取靠后者。完全不使用当前时间，保证确定性。
function latestOutcomeFor(
  planId: string,
  notes: readonly PlanOutcomeNote[] | null | undefined,
): PlanOutcomeNote | null {
  if (!Array.isArray(notes)) return null;
  let best: PlanOutcomeNote | null = null;
  let bestTime: number | null = null;
  notes.forEach((candidate) => {
    if (!isRecord(candidate)) return;
    if (candidate.planId !== planId || !isOutcomeStatus(candidate.status)) return;
    const recordedAt = candidate.recordedAt;
    const parsed = typeof recordedAt === 'string' && recordedAt.trim() ? Date.parse(recordedAt) : NaN;
    const time = Number.isFinite(parsed) ? parsed : null;
    if (best === null) {
      best = candidate as unknown as PlanOutcomeNote;
      bestTime = time;
      return;
    }
    if (time !== null && bestTime !== null && time < bestTime) return;
    best = candidate as unknown as PlanOutcomeNote;
    bestTime = time;
  });
  return best;
}

function outcomeChange(note: PlanOutcomeNote, relation: 'first' | 'same' | 'changed', hasSemanticDiff: boolean): string {
  const detail = summaryText(note.resultSummary) || '（未填写结果摘要）';
  if (relation === 'changed' && !hasSemanticDiff) {
    if (note.status === 'completed') return `上一计划已完成：${detail}；本次结果已记录，步骤未变化（仅计划标识更新）`;
    if (note.status === 'incomplete') return `已尝试但未全部达标：${detail}；未达标部分保留，步骤未变化（仅计划标识更新）`;
    return `提前结束：${detail}；未取得预期证据，步骤未变化（仅计划标识更新）`;
  }
  if (note.status === 'completed') {
    return relation === 'same'
      ? `上一计划已完成：${detail}；本次结果已记录，下一步计划未变化`
      : `上一计划已完成：${detail}；已根据新证据重算下一步`;
  }
  if (note.status === 'incomplete') {
    return relation === 'same'
      ? `已尝试但未全部达标：${detail}；未达标部分保留，下一步计划未变化`
      : `已尝试但未全部达标：${detail}；未达标部分保留/重排`;
  }
  return relation === 'same'
    ? `提前结束：${detail}；未取得预期证据，本次未改变下一步计划`
    : `提前结束：${detail}；未取得预期证据，计划已重排`;
}

function actionLabel(action: string): string {
  return LESSON_ACTION_LABELS[action as keyof typeof LESSON_ACTION_LABELS] || action || '活动';
}

function planStatusLabel(status: unknown): string {
  if (status === 'wrap_up') return '时间不足，温和收尾';
  if (status === 'no_content') return '暂无可执行活动';
  if (status === 'planned') return '按计划执行';
  return '状态未标注';
}

function readStep(raw: unknown, index: number): ComparableStep | null {
  if (!isRecord(raw)) return null;
  const activityKey = typeof raw.activityKey === 'string' ? raw.activityKey : '';
  const title = typeof raw.activityTitle === 'string' && raw.activityTitle.trim()
    ? raw.activityTitle
    : activityKey || '未命名活动';
  return {
    stepId: typeof raw.stepId === 'string' ? raw.stepId : '',
    order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : index + 1,
    activityKey,
    activityTitle: title,
    action: typeof raw.action === 'string' ? raw.action : '',
    strategyId: typeof raw.strategyId === 'string' ? raw.strategyId : '',
  };
}

function readSteps(plan: LessonPlan | null | undefined): ComparableStep[] {
  if (!plan || !isRecord(plan) || !Array.isArray(plan.steps)) return [];
  const steps: ComparableStep[] = [];
  plan.steps.forEach((raw, index) => {
    const step = readStep(raw, index);
    if (step) steps.push(step);
  });
  return steps;
}

function readStringIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    ids.push(item);
  }
  return ids;
}

function conceptNames(ids: readonly string[]): string {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const name = conceptDisplayName(id) || id;
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names.join('、');
}

function stepKey(step: ComparableStep): string {
  return `${step.activityKey}\u0000${step.strategyId}`;
}

function describeStep(step: ComparableStep): string {
  const strategy = step.strategyId || '未标注策略';
  return `「${step.activityTitle}」（${actionLabel(step.action)}，策略 ${strategy}）`;
}

function pushSetDiff(
  changes: string[],
  previousIds: readonly string[],
  currentIds: readonly string[],
  labels: { added: string; removed: string },
): void {
  const previousSet = new Set(previousIds);
  const currentSet = new Set(currentIds);
  const added = currentIds.filter((id) => !previousSet.has(id));
  const removed = previousIds.filter((id) => !currentSet.has(id));
  if (added.length) changes.push(`${labels.added}：${conceptNames(added)}。`);
  if (removed.length) changes.push(`${labels.removed}：${conceptNames(removed)}。`);
}

function headlineFor(
  relation: 'first' | 'same' | 'changed',
  outcomeStatus: PlanOutcomeStatus | null,
  hasSemanticDiff: boolean,
): string {
  if (relation === 'first') return '首次生成下一课计划';
  if (relation === 'same') {
    if (outcomeStatus === 'completed') return '上一计划已完成，下一步计划未变化';
    if (outcomeStatus === 'incomplete') return '上一计划未全部达标，下一步计划未变化';
    if (outcomeStatus === 'interrupted') return '上一计划提前结束，下一步计划未变化';
    if (hasSemanticDiff) return '计划标识未变，但步骤或重点概念存在差异';
    return '学习状态未变，沿用上一计划';
  }
  if (outcomeStatus && !hasSemanticDiff) {
    if (outcomeStatus === 'completed') return '上一计划已完成，步骤未变化（仅计划标识更新）';
    if (outcomeStatus === 'incomplete') return '上一计划未全部达标，步骤未变化（仅计划标识更新）';
    return '上一计划提前结束，步骤未变化（仅计划标识更新）';
  }
  if (outcomeStatus === 'completed') return '上一计划已完成，下一步已调整';
  if (outcomeStatus === 'incomplete') return '上一计划未全部达标，下一步已重排';
  if (outcomeStatus === 'interrupted') return '上一计划提前结束，下一步已重排';
  return hasSemanticDiff ? '下一步计划已调整' : '下一步计划已更新';
}

/**
 * 解释下一次计划相对上一份计划为何变化。纯函数、确定性、中文可读。
 *
 * - previous 为 null → first（没有可比较项，changes 为空；不引用任何 outcome）。
 * - planId 相同 → same；没有匹配结果且步骤/重点/待复习项一致时明确返回「计划未变化」。
 * - 否则 changed：按 activityKey+strategyId 比对步骤增删，另解释第一步活动/策略变化、
 *   focusConceptIds、pendingReviewConceptIds、pendingDueConceptIds 的增删，以及
 *   previous.planId 的最新 outcome note。
 * - outcome 文案只复述 resultSummary 与状态，不虚构证据、不宣称掌握；没有结果时不会出现
 *   “已完成”“新证据”“达标”“掌握”等判断。
 */
export function compareLessonPlans(
  previous: LessonPlan | null,
  current: LessonPlan,
  outcomeNotes?: readonly PlanOutcomeNote[],
): LessonPlanComparison {
  const prev = previous && isRecord(previous) && !Array.isArray(previous) && isNonEmptyString(previous.planId)
    ? previous
    : null;
  const toPlanId = isRecord(current) && typeof current.planId === 'string' ? current.planId : '';
  const fromPlanId = prev ? prev.planId : null;
  const relation: LessonPlanComparison['relation'] = prev === null
    ? 'first'
    : prev.planId === toPlanId ? 'same' : 'changed';

  if (relation === 'first') {
    return { fromPlanId: null, toPlanId, relation, headline: '首次生成下一课计划', changes: [] };
  }

  const outcome = prev ? latestOutcomeFor(prev.planId, outcomeNotes) : null;
  const previousSteps = readSteps(prev);
  const currentSteps = readSteps(current);
  const changes: string[] = [];

  // 第一步的活动/策略（以及动作）变化单独解释；其余步骤按 activityKey+strategyId 比对增删。
  const previousFirst = previousSteps[0] || null;
  const currentFirst = currentSteps[0] || null;
  if (previousFirst && currentFirst) {
    if (previousFirst.activityKey !== currentFirst.activityKey) {
      const strategyChanged = previousFirst.strategyId !== currentFirst.strategyId;
      changes.push(`第一步${strategyChanged ? '活动与策略' : '活动'}改变：由${describeStep(previousFirst)}改为${describeStep(currentFirst)}。`);
    } else if (previousFirst.strategyId !== currentFirst.strategyId) {
      changes.push(`第一步策略改变：仍为「${currentFirst.activityTitle}」，由「${actionLabel(previousFirst.action)}，策略 ${previousFirst.strategyId || '未标注策略'}」改为「${actionLabel(currentFirst.action)}，策略 ${currentFirst.strategyId || '未标注策略'}」。`);
    } else if (previousFirst.action !== currentFirst.action) {
      changes.push(`第一步动作改变：仍为「${currentFirst.activityTitle}」，由「${actionLabel(previousFirst.action)}」改为「${actionLabel(currentFirst.action)}」。`);
    }
  } else if (previousFirst && !currentFirst) {
    changes.push(`第一步「${previousFirst.activityTitle}」不再安排（新计划状态：${planStatusLabel(isRecord(current) ? current.status : undefined)}）。`);
  } else if (!previousFirst && currentFirst) {
    changes.push(`第一步安排为${describeStep(currentFirst)}。`);
  }

  const previousKeys = new Set(previousSteps.map(stepKey));
  const currentKeys = new Set(currentSteps.map(stepKey));
  const addedSeen = new Set<string>();
  for (const step of currentSteps) {
    const key = stepKey(step);
    if (previousKeys.has(key) || addedSeen.has(key)) continue;
    addedSeen.add(key);
    changes.push(`新增步骤：${describeStep(step)}。`);
  }
  const removedSeen = new Set<string>();
  for (const step of previousSteps) {
    const key = stepKey(step);
    if (currentKeys.has(key) || removedSeen.has(key)) continue;
    removedSeen.add(key);
    changes.push(`移除步骤：${describeStep(step)}。`);
  }

  // 增删之外还要检测“共同步骤的相对顺序”变化，避免换序被误报为未发现差异。
  const previousCommonOrder = previousSteps.filter((step) => currentKeys.has(stepKey(step))).map(stepKey);
  const currentCommonOrder = currentSteps.filter((step) => previousKeys.has(stepKey(step))).map(stepKey);
  if (previousCommonOrder.join('\u0000') !== currentCommonOrder.join('\u0000')) {
    const titleByKey = new Map<string, string>();
    for (const step of [...previousSteps, ...currentSteps]) titleByKey.set(stepKey(step), step.activityTitle);
    const before = previousCommonOrder.map((key) => `「${titleByKey.get(key) || '未命名活动'}」`).join(' → ');
    const after = currentCommonOrder.map((key) => `「${titleByKey.get(key) || '未命名活动'}」`).join(' → ');
    changes.push(`步骤顺序改变：由 ${before} 改为 ${after}。`);
  }

  const previousFocus = readStringIds(prev?.focusConceptIds);
  const currentFocus = readStringIds(isRecord(current) ? current.focusConceptIds : undefined);
  pushSetDiff(changes, previousFocus, currentFocus, {
    added: '重点概念（focusConceptIds）新增',
    removed: '重点概念（focusConceptIds）移除',
  });

  pushSetDiff(
    changes,
    readStringIds(prev?.pendingReviewConceptIds),
    readStringIds(isRecord(current) ? current.pendingReviewConceptIds : undefined),
    {
      added: '待再复习概念（pendingReviewConceptIds）新增',
      removed: '待再复习概念（pendingReviewConceptIds）移除',
    },
  );
  pushSetDiff(
    changes,
    readStringIds(prev?.pendingDueConceptIds),
    readStringIds(isRecord(current) ? current.pendingDueConceptIds : undefined),
    {
      added: '已到期未覆盖概念（pendingDueConceptIds）新增',
      removed: '已到期未覆盖概念（pendingDueConceptIds）移除',
    },
  );

  const hasSemanticDiff = changes.length > 0;
  if (outcome) {
    changes.push(outcomeChange(outcome, relation, hasSemanticDiff));
    if (relation === 'changed' && !hasSemanticDiff) changes.push('步骤、重点概念与待复习项未发现差异；仅计划标识更新。');
  } else if (!hasSemanticDiff) {
    changes.push(relation === 'same'
      ? '计划未变化'
      : '步骤、重点概念与待复习项未发现差异；计划标识已更新。');
  }

  return {
    fromPlanId,
    toPlanId,
    relation,
    headline: headlineFor(relation, outcome ? outcome.status : null, hasSemanticDiff),
    changes,
  };
}

/**
 * 读取历史计划。storage 不可用、getItem 抛错、JSON 损坏或版本不对时返回空历史；
 * 局部损坏的条目由 migrateLessonPlanHistory 丢弃，不影响其余合法记录。
 */
export function loadLessonPlanHistory(storage: StorageLike | null = browserStorage()): LessonPlanHistory {
  if (!storage) return emptyLessonPlanHistory();
  try {
    if (typeof storage.getItem !== 'function') return emptyLessonPlanHistory();
    return migrateLessonPlanHistory(storage.getItem(LESSON_PLAN_HISTORY_STORAGE_KEY));
  } catch {
    return emptyLessonPlanHistory();
  }
}

/**
 * 验证后保存历史计划。history 顶层结构非法、storage 不可用或 setItem 抛错时返回 false，
 * 且不写入。合法历史会先按 migrate 规则去重/截断/清理坏条目，再以 JSON 写入。
 */
export function saveLessonPlanHistory(
  history: LessonPlanHistory,
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    if (typeof storage.setItem !== 'function') return false;
    if (!isHistoryEnvelope(history)) return false;
    const migrated = migrateLessonPlanHistory(history);
    const written: unknown = storage.setItem(LESSON_PLAN_HISTORY_STORAGE_KEY, JSON.stringify(migrated));
    return written !== false;
  } catch {
    return false;
  }
}

function browserStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // 隐私模式等场景下访问 window.localStorage 可能直接抛错，继续尝试全局 localStorage。
  }
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * 迁移/校验任意输入（含 JSON 字符串）为历史计划。
 *
 * 只接受 { version: 1, plans: [...] }；每条必须 recordedAt 是有效日期字符串，
 * plan 满足: version===1、schemaVersion==='yaya-lesson-plan-v1'、非空 planId、
 * status ∈ planned/wrap_up/no_content、steps 为数组且每步 stepId/activityKey 非空。
 * decisionId 仅保留字符串或 null；其余字段丢弃。非法条目丢弃；planId 重复时保留靠后的一条；
 * 最后只保留最近 12 条合法且去重后的记录。
 */
export function migrateLessonPlanHistory(input: unknown): LessonPlanHistory {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return emptyLessonPlanHistory();
    }
  }
  if (!isRecord(value)) return emptyLessonPlanHistory();
  if (value.version !== LESSON_PLAN_HISTORY_VERSION || !Array.isArray(value.plans)) {
    return emptyLessonPlanHistory();
  }

  const candidates: StoredLessonPlan[] = [];
  for (const item of value.plans) {
    if (!isRecord(item)) continue;
    if (!isBasicLessonPlan(item.plan)) continue;
    if (!isValidDateString(item.recordedAt)) continue;
    const cloned = clonePlan(item.plan);
    if (!cloned) continue;
    const record: StoredLessonPlan = { plan: cloned, recordedAt: item.recordedAt };
    if (typeof item.decisionId === 'string' || item.decisionId === null) record.decisionId = item.decisionId;
    candidates.push(record);
  }

  // 去重保留后者：从后往前收集，再恢复时间顺序。
  const seen = new Set<string>();
  const uniqueReversed: StoredLessonPlan[] = [];
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const record = candidates[index];
    if (seen.has(record.plan.planId)) continue;
    seen.add(record.plan.planId);
    uniqueReversed.push(record);
  }
  uniqueReversed.reverse();
  return {
    version: LESSON_PLAN_HISTORY_VERSION,
    plans: uniqueReversed.slice(-MAX_LESSON_PLAN_HISTORY),
  };
}
