import {
  MIN_REMAINING_SESSION_MS,
  conceptsForActivityRef,
  decideNextTeachingAction,
  proposeTeachingCandidates,
  type TeachingAction,
  type TeachingDecision,
  type TeachingDecisionInput,
} from './teachingOrchestrator.ts';
import { flattenCourseActivities, type CourseActivityRef } from './coursePackage.ts';
import {
  MASTERY_POLICY,
  conceptDisplayName,
  type KnowledgeState,
  type LearningEventType,
} from './learningEvidence.ts';
import { isKnowledgeReviewDue } from './knowledgeReview.ts';

export const LESSON_PLAN_VERSION = 'yaya-lesson-plan-v1' as const;
export const LESSON_PLAN_SCHEMA_VERSION = 1 as const;
export const DEFAULT_SESSION_MINUTES = 8;
export const MAX_SESSION_MINUTES = 120;
export const MAX_LESSON_STEPS = 4;

// 证据账本的真实产出通道：实时课只写 exposure 与 speech_target→production；
// 参与/理解来自三选一点选（听词点图/共读）。完成标准只能要求这里存在的证据类型。
const EVIDENCE_CHANNELS: Record<CourseActivityRef['activity']['type'], ReadonlySet<LearningEventType>> = {
  live_dialogue: new Set<LearningEventType>(['exposure', 'production']),
  guided_words: new Set<LearningEventType>(['exposure', 'participation', 'comprehension', 'transfer']),
  guided_reading: new Set<LearningEventType>(['exposure', 'participation', 'comprehension', 'transfer']),
};

export type LessonPlanStatus = 'planned' | 'wrap_up' | 'no_content';
export type LessonPlanStepReadiness = 'start_now' | 'after_previous_step';

export interface LessonPlanInput extends TeachingDecisionInput {
  sessionMinutes?: number;
  nowMs?: number;
}

export interface LessonPlanStep {
  stepId: string;
  order: number;
  activityKey: string;
  unitTitle: string;
  lessonTitle: string;
  activityTitle: string;
  action: TeachingAction;
  strategyId: string;
  conceptIds: string[];
  objectiveId: string;
  objective: string;
  expectedEvidence: LearningEventType[];
  difficulty: TeachingDecision['difficulty'];
  rationale: string;
  // 该概念在计划生成前已有的证据 ID，用于解释为什么现在安排这一步（尤其 needs_review）。
  evidenceIds: string[];
  // 第一步可立即开始；后续步骤是“前一步之后再由规则重新评估”的顺序建议，不是并行备选。
  readiness: LessonPlanStepReadiness;
}

export interface LessonPlan {
  version: typeof LESSON_PLAN_SCHEMA_VERSION;
  schemaVersion: typeof LESSON_PLAN_VERSION;
  planId: string;
  courseId: string;
  courseRevision: number;
  ageMonths: number;
  generatedAt: string;
  timeBudgetMs: number;
  status: LessonPlanStatus;
  focusConceptIds: string[];
  // 知识状态标为 needs_review、但本计划步骤没有覆盖到的概念（例如所选模式里没有对应活动，或超出 4 步上限）。
  // 这些概念不会被当作“已复习”，也不会被偷偷替换成绕过家长模式的步骤。
  pendingReviewConceptIds: string[];
  // 已到期但本计划未覆盖的概念（例如所选模式内没有对应活动或超过 4 步）；不视为已复习。
  pendingDueConceptIds: string[];
  steps: LessonPlanStep[];
  completionCriteria: string[];
  policyVersion: string;
  decisionVersion: string;
}

export const LESSON_EVIDENCE_LABELS: Readonly<Record<LearningEventType, string>> = {
  exposure: '曝光',
  participation: '参与',
  comprehension: '独立理解',
  production: '口语表达',
  transfer: '跨场景迁移',
};

// UI 可直接取用的中文标签；步骤里实际只会出现前 7 种可执行动作。
export const LESSON_ACTION_LABELS: Readonly<Record<TeachingAction, string>> = {
  demonstrate: '示范',
  ask: '提问',
  guide: '引导',
  play: '游戏练习',
  review: '复习',
  change_strategy: '换策略',
  advance: '巩固',
  pause: '暂停',
  finish: '收尾',
};

function evidenceName(type: LearningEventType): string {
  return LESSON_EVIDENCE_LABELS[type] || type;
}

function evidenceNames(types: readonly LearningEventType[]): string {
  return types.length ? types.map(evidenceName).join('、') : '可核验的预期证据';
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function conceptNames(conceptIds: readonly string[]): string {
  return conceptIds.slice(0, 3).map(conceptDisplayName).join('、');
}

function resolveNowMs(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = Math.trunc(value);
    if (!Number.isNaN(new Date(ms).getTime())) return ms;
  }
  return Date.now();
}

function resolveSessionMinutes(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SESSION_MINUTES;
  return Math.min(MAX_SESSION_MINUTES, Math.max(0, value));
}

// timeBudgetMs 是这一课真正可用的时间：sessionMinutes（缺省 8，限制在 0–120 分钟）换算后，
// 再被显式传入的 remainingMs（也限制在 0–120 分钟）收紧；只传 remainingMs 时直接采用它。
// 预算不足 1 分钟时，规则会返回 finish，计划对应 wrap_up。
function resolveTimeBudgetMs(sessionMinutes: number | undefined, remainingMs: number | undefined): number {
  const remainingBudgetMs = typeof remainingMs === 'number' && Number.isFinite(remainingMs)
    ? Math.max(0, Math.min(MAX_SESSION_MINUTES * 60_000, Math.floor(remainingMs)))
    : null;
  if (typeof sessionMinutes !== 'number' || !Number.isFinite(sessionMinutes)) {
    return remainingBudgetMs ?? DEFAULT_SESSION_MINUTES * 60_000;
  }
  const sessionBudgetMs = Math.round(resolveSessionMinutes(sessionMinutes) * 60_000);
  return remainingBudgetMs === null ? sessionBudgetMs : Math.min(sessionBudgetMs, remainingBudgetMs);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) ordered[key] = canonicalize(record[key]);
    }
    return ordered;
  }
  return value;
}

// 两个 32 位 FNV 变体拼成约 64 位指纹；只用整数运算，浏览器/Node 结果一致，不依赖随机数或 crypto。
function hashText(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
  }
  return `${first.toString(36).padStart(7, '0')}${second.toString(36).padStart(7, '0')}`;
}

function planFingerprint(input: LessonPlanInput, nowMs: number, timeBudgetMs: number): string {
  const orderedStates = [...input.knowledgeStates].sort((a, b) => a.conceptId.localeCompare(b.conceptId));
  return JSON.stringify(canonicalize({
    schema: LESSON_PLAN_VERSION,
    version: LESSON_PLAN_SCHEMA_VERSION,
    nowMs,
    timeBudgetMs,
    courseId: input.course.id,
    courseRevision: input.course.revision,
    ageMonths: input.ageMonths,
    requestedMode: input.requestedMode ?? null,
    ...(input.preferredActivityKey ? { preferredActivityKey: input.preferredActivityKey } : {}),
    ...(input.preferredGoalId ? { preferredGoalId: input.preferredGoalId, preferredGoalConceptIds: input.preferredGoalConceptIds ?? [] } : {}),
    course: input.course,
    progress: input.progress,
    knowledgeStates: orderedStates,
  }));
}

function makePlanId(input: LessonPlanInput, nowMs: number, timeBudgetMs: number): string {
  return `lp1-${nowMs.toString(36)}-${hashText(planFingerprint(input, nowMs, timeBudgetMs))}`;
}

function executableAction(action: TeachingAction): boolean {
  return action !== 'finish' && action !== 'pause';
}

function mapKnowledgeStates(states: readonly KnowledgeState[]): Map<string, KnowledgeState> {
  return new Map(states.map((state) => [state.conceptId, state]));
}

// 与 teachingOrchestrator 的 dueReviewStates 保持同一判定；按结构读取 nextReviewAt（未接入排期时为 null），
// 只用于说明与证据标准，不参与步骤选择。
function isDueState(state: KnowledgeState, nowMs: number): boolean {
  const nextReviewAt = (state as { nextReviewAt?: unknown }).nextReviewAt;
  if (typeof nextReviewAt !== 'string') return false;
  const dueAt = Date.parse(nextReviewAt);
  return Number.isFinite(dueAt) && dueAt <= nowMs;
}

function reviewFocusConceptIds(
  step: Pick<LessonPlanStep, 'strategyId' | 'conceptIds'>,
  states: ReadonlyMap<string, KnowledgeState>,
  nowMs: number,
): string[] {
  if (step.strategyId === 'review-needs') {
    const reviewIds = step.conceptIds.filter((conceptId) => states.get(conceptId)?.status === 'needs_review');
    return reviewIds.length ? reviewIds : step.conceptIds;
  }
  if (step.strategyId === 'review-due') {
    const dueIds = step.conceptIds.filter((conceptId) => {
      const state = states.get(conceptId);
      return state ? isDueState(state, nowMs) : false;
    });
    return dueIds.length ? dueIds : step.conceptIds;
  }
  return step.conceptIds;
}

function objectiveFor(
  decision: TeachingDecision,
  ref: CourseActivityRef,
  states: ReadonlyMap<string, KnowledgeState>,
  nowMs: number,
): string {
  const conceptIds = conceptsForActivityRef(ref);
  const focusIds = reviewFocusConceptIds({ strategyId: decision.strategyId, conceptIds }, states, nowMs);
  const names = conceptNames(focusIds) || ref.activity.title;
  const title = ref.activity.title;
  const live = ref.activity.type === 'live_dialogue';
  if (live && ['review-needs', 'review-due', 'review-all-experienced'].includes(decision.strategyId)) {
    return `用「${title}」对 ${names} 做一次实时回访：以 ${evidenceNames(decision.expectedEvidence)} 为本次可观察事实；实时课没有独立理解点选通道，不把听见或发声直接当成掌握。`;
  }
  switch (decision.strategyId) {
    case 'review-needs':
      return `先复习 ${names}，再评估是否推进新内容：在「${title}」中取得新的独立理解证据；未取得前保持 needs_review 优先。`;
    case 'review-due':
      return `先完成到期复习：在「${title}」中回访 ${names}，取得新的独立理解证据；到期本身不代表遗忘或掌握。`;
    case 'review-all-experienced':
      return `用「${title}」对 ${names} 做一次短复习：所有活动都已体验，只产生本次证据，证据不足时保持不确定。`;
    case 'introduce-live':
      return `在「${title}」中首次接触 ${names}：先积累曝光，不把这次接触当作理解。`;
    case 'extend-live':
      return `在「${title}」中回访 ${names}：争取可追溯的候选表达证据（文字重合只是线索），不靠一次表现判断掌握。`;
    case 'guided-word-introduce':
      return `在「${title}」中给 ${names} 一次独立指认机会：以独立命中作为理解证据，曝光和提示后命中不算。`;
    case 'guided-word-practice':
      return `在「${title}」中继续练 ${names}：以独立理解证据为主，提示后找到只记部分证据。`;
    case 'guided-word-consolidate':
      return `在「${title}」中巩固 ${names}：若能在不同场景再次独立理解，才由规则评估迁移证据。`;
    case 'guided-reading':
      return `用「${title}」的图文线索观察 ${names} 的理解：独立点选命中才记理解证据，本次表现不直接等于掌握。`;
    default:
      return `围绕 ${names} 完成「${title}」，争取 ${evidenceNames(decision.expectedEvidence)} 证据；是否掌握由规则重新评估。`;
  }
}

function stepCompletionCriterion(step: LessonPlanStep, states: ReadonlyMap<string, KnowledgeState>, nowMs: number): string {
  const names = conceptNames(reviewFocusConceptIds(step, states, nowMs)) || step.activityTitle;
  const base = `步骤 ${step.order}「${step.activityTitle}」（${names}）`;
  const hasComprehensionChannel = step.expectedEvidence.includes('comprehension');
  if (!hasComprehensionChannel && ['review-needs', 'review-due', 'review-all-experienced'].includes(step.strategyId)) {
    return `${base}：实时课没有独立理解点选通道；本次需取得可核验的 ${evidenceNames(step.expectedEvidence)} 证据（完整播放/语音转写事件），只表示本轮回访事实，不构成理解或掌握；不因“都体验过”升级为掌握。`;
  }
  switch (step.strategyId) {
    case 'review-needs':
      return `${base}：需新增至少 1 次独立理解证据（点选命中且 independent=true，未 supported/revealed）；仅曝光、参与、完成活动或提示后命中都不算；未取得则 ${names} 继续保持 needs_review 优先。`;
    case 'review-due':
      return `${base}：需新增至少 1 次独立理解证据（点选命中且 independent=true，未 supported/revealed）；本次表现只更新证据，不因“到期”直接宣布掌握。`;
    case 'review-all-experienced':
      return `${base}：需至少 1 次独立理解证据（independent=true，未 supported/revealed）；证据不足时保持不确定，不因“都体验过”升级为掌握。`;
    case 'introduce-live':
      return `${base}：需至少 1 次曝光（完整播放）即算完成本次体验；曝光不构成理解或掌握证据。`;
    case 'extend-live':
      return `${base}：需至少 1 次可追溯的表达事件（speech_target；target_phrase_heard 为候选表达，partial/other 只算低置信线索）；仅曝光不够，文字重合不能单独宣布掌握。`;
    case 'guided-word-introduce':
    case 'guided-word-practice':
      return `${base}：需至少 1 次独立理解证据（听词点选命中且 independent=true，未 supported/revealed）；曝光、参与、提示后命中或家长口头反馈不算。`;
    case 'guided-reading':
      return `${base}：本活动的完成标准=走完全部共读任务（finished）；只完成阅读不算理解达标：独立理解证据另计，共读点选命中且 independent=true（未 supported/revealed）才记 comprehension，曝光、参与、提示后命中只记部分；走完活动不等于掌握。`;
    case 'guided-word-consolidate':
      return `${base}：需至少 1 次独立理解证据（点选命中且 independent=true，未 supported/revealed）；若能在不同于首次成功场景的活动/上下文再次独立理解，证据账本才会派生 transfer；同一场景重复命中不算迁移，也不以此直接宣布掌握。`;
    default:
      return `${base}：需取得 ${evidenceNames(step.expectedEvidence)} 证据；以证据账本中可核验的记录为准，不把点完活动当作达标。`;
  }
}

function masteryCriterion(): string {
  return `本计划不宣布掌握：完成活动、曝光、参与、家长口头反馈或模型判断都不算掌握；只有 ${MASTERY_POLICY.version} 在成功理解（含迁移）不少于 ${MASTERY_POLICY.minSuccessfulComprehensions} 次、覆盖不少于 ${MASTERY_POLICY.minContexts} 个不同场景、分布在不少于 ${MASTERY_POLICY.minDays} 天、置信度不低于 ${MASTERY_POLICY.minConfidence} 且最近一次明确理解未失败后，KnowledgeState 才可能为 likely_mastered。`;
}

function stopCriterion(): string {
  const minutes = MIN_REMAINING_SESSION_MS / 60_000;
  return `停止条件：剩余时间不足 ${minutes} 分钟，或孩子抗拒、无法继续、某步未取得预期证据时，停止后续新内容并回到 decideNextTeachingAction 重算；不得为了凑步骤而跳过复习或强行推进。`;
}

function pendingReviewCriterion(
  pendingReviewConceptIds: readonly string[],
  requestedMode: LessonPlanInput['requestedMode'],
): string {
  const modeNote = requestedMode ? `所选模式（${requestedMode}）` : '当前适龄活动/课程包';
  const boundary = requestedMode ? '家长所选模式' : '规则边界';
  return `仍有需要再复习的概念未被本计划覆盖：${pendingReviewConceptIds.join('、')}。可能是${modeNote}里没有对应活动，或已超出 ${MAX_LESSON_STEPS} 步上限；本计划不把它们视为已复习，也不会绕过${boundary}偷偷加回；请调整模式或下一次优先安排。`;
}

function pendingDueCriterion(
  pendingDueConceptIds: readonly string[],
  requestedMode: LessonPlanInput['requestedMode'],
): string {
  const modeNote = requestedMode ? `所选模式（${requestedMode}）` : '当前适龄活动/课程包';
  return `另有已到期的复习概念未被本计划覆盖：${pendingDueConceptIds.join('、')}。可能是${modeNote}里没有对应活动，或已超出 ${MAX_LESSON_STEPS} 步上限；本计划不把它们视为已复习，也不会偷偷换模式；请调整模式或下一次优先安排。`;
}

function buildCompletionCriteria(params: {
  status: LessonPlanStatus;
  steps: readonly LessonPlanStep[];
  knowledgeStates: readonly KnowledgeState[];
  pendingReviewConceptIds: readonly string[];
  pendingDueConceptIds: readonly string[];
  timeBudgetMs: number;
  nowMs: number;
  requestedMode?: LessonPlanInput['requestedMode'];
  preferredActivityKey?: string;
  primary: TeachingDecision;
}): string[] {
  const { status, steps, knowledgeStates, pendingReviewConceptIds, pendingDueConceptIds, timeBudgetMs, nowMs, requestedMode, preferredActivityKey, primary } = params;
  const states = mapKnowledgeStates(knowledgeStates);
  const preferredOverride = Boolean(preferredActivityKey && primary.activityKey === preferredActivityKey);
  const criteria: string[] = [];
  if (status === 'wrap_up') {
    const seconds = Math.max(0, Math.round(timeBudgetMs / 1000));
    criteria.push(`时间边界：本次有效时间预算为 ${seconds} 秒，不足 ${MIN_REMAINING_SESSION_MS / 60_000} 分钟，按规则温和收尾，不开启新的教学目标。`);
    criteria.push('收尾不是学习达标：不产生新的理解或掌握证据；不把已体验活动、曝光、参与或家长转述当作掌握。');
    criteria.push('下一次有足够时间时，由 decideNextTeachingAction 依据最新证据重新生成计划。');
  } else if (status === 'no_content') {
    if (primary.strategyId === 'mode-unavailable') {
      criteria.push(`所选模式（${requestedMode || '未知'}）在当前课程包里没有可用活动：本次暂停，不偷偷回退到其他模式，也不编造替代内容。`);
    } else if (primary.strategyId === 'no-eligible-activity' || primary.strategyId === 'no-activity') {
      criteria.push('当前课程包和月龄没有可执行的适龄活动：本次暂停，不编造活动、概念或动作。');
    } else {
      criteria.push('规则首选无法映射到当前课程包的适龄活动：本次暂停，不编造或强行替换活动。');
    }
    criteria.push('暂停不是学习达标：不产生新的理解或掌握证据。');
    criteria.push('调整年龄、模式或课程包后重新调用 buildLessonPlan；规则恢复可执行活动时再安排教学。');
  } else {
    const needsReviewIds = uniqueStrings(steps.flatMap((step) => (step.strategyId === 'review-needs'
      ? reviewFocusConceptIds(step, states, nowMs)
      : [])));
    const dueIds = uniqueStrings(steps.flatMap((step) => (step.strategyId === 'review-due'
      ? reviewFocusConceptIds(step, states, nowMs)
      : [])));
    const allExperienced = steps.some((step) => step.strategyId === 'review-all-experienced');
    if (preferredOverride) {
      const neededReviewIds = uniqueStrings(knowledgeStates.filter((state) => state.status === 'needs_review').map((state) => state.conceptId));
      const neededDueIds = uniqueStrings(knowledgeStates
        .filter((state) => state.status !== 'needs_review' && isKnowledgeReviewDue(state, nowMs))
        .map((state) => state.conceptId));
      const covered = uniqueStrings([...neededReviewIds, ...neededDueIds].filter((conceptId) => primary.conceptIds.includes(conceptId)));
      const remaining = uniqueStrings([...neededReviewIds, ...neededDueIds].filter((conceptId) => !primary.conceptIds.includes(conceptId)));
      const coveredMode = primary.strategyId === 'review-needs'
        ? '按复习（review-needs）步骤记录'
        : primary.strategyId === 'review-due'
          ? '按到期复习（review-due）步骤记录'
          : '仍按自然共读记录，不额外声称完成 must-first 复习';
      if (covered.length || remaining.length) {
        criteria.push(`家长已选定先进行「${primary.activityKey}」（家长选书顺序例外）：${covered.length ? `选定活动覆盖的待复习/到期概念 ${covered.join('、')} ${coveredMode}` : '先进行该活动不视为已完成任何待复习/到期概念'}${remaining.length ? `；未覆盖且不视为已复习的待复习/到期概念：${remaining.join('、')}，应在后续步骤或下一次优先安排。` : '；没有未覆盖的待复习/到期概念。'}`);
      }
    } else {
      if (needsReviewIds.length) {
        criteria.push(`需要再复习优先（needs_review）：必须先完成 ${needsReviewIds.join('、')} 的复习步骤并取得新的独立理解证据；在此之前不推进新内容，也不允许用自然活动或模型选择绕过。`);
      }
      if (dueIds.length) {
        criteria.push(`到期复习优先（review-due）：必须先完成 ${dueIds.join('、')} 的到期复习步骤；到期本身不代表遗忘或掌握，只产生新证据。`);
      }
    }
    if (allExperienced) {
      criteria.push('所有活动都已体验：本计划只安排短复习，不把“体验完”当作掌握或课程结束；证据不足时保持不确定。');
    }
    for (const step of steps) criteria.push(stepCompletionCriterion(step, states, nowMs));
    criteria.push('达成标准按证据而不是按钮：每一步都要取得上述预期证据才算达成；前一步未达成时，不把后续步骤当作已经完成。');
    criteria.push(masteryCriterion());
    criteria.push(stopCriterion());
  }
  if (pendingReviewConceptIds.length) criteria.push(pendingReviewCriterion(pendingReviewConceptIds, requestedMode));
  if (pendingDueConceptIds.length) criteria.push(pendingDueCriterion(pendingDueConceptIds, requestedMode));
  return criteria;
}

function buildStep(params: {
  decision: TeachingDecision;
  ref: CourseActivityRef;
  order: number;
  planId: string;
  states: ReadonlyMap<string, KnowledgeState>;
  nowMs: number;
}): LessonPlanStep {
  const { decision, ref, order, planId, states, nowMs } = params;
  return {
    stepId: `${planId}:step-${order}`,
    order,
    activityKey: ref.key,
    unitTitle: ref.unitTitle,
    lessonTitle: ref.lessonTitle,
    activityTitle: ref.activity.title,
    action: decision.action,
    strategyId: decision.strategyId,
    conceptIds: conceptsForActivityRef(ref),
    objectiveId: decision.objectiveId,
    objective: objectiveFor(decision, ref, states, nowMs),
    expectedEvidence: [...decision.expectedEvidence],
    difficulty: decision.difficulty,
    rationale: decision.rationale,
    evidenceIds: [...decision.evidenceIds],
    readiness: order === 1 ? 'start_now' : 'after_previous_step',
  };
}

function resolveStepRef(
  decision: TeachingDecision,
  refByKey: ReadonlyMap<string, CourseActivityRef>,
  input: LessonPlanInput,
): CourseActivityRef | null {
  if (!executableAction(decision.action) || !decision.activityKey) return null;
  const ref = refByKey.get(decision.activityKey);
  if (!ref) return null;
  if (input.ageMonths < ref.minMonths || input.ageMonths > ref.maxMonths) return null;
  if (input.requestedMode && ref.activity.type !== input.requestedMode) return null;
  const reachable = EVIDENCE_CHANNELS[ref.activity.type];
  if (!decision.expectedEvidence.length || decision.expectedEvidence.some((type) => !reachable.has(type))) return null;
  return ref;
}

/**
 * 依据当前课程包、月龄、课堂进度与知识状态生成下一课短计划。
 *
 * - 规则优先：第一步骤恒等于 decideNextTeachingAction 的首选；后续步骤只从 proposeTeachingCandidates
 *   给出的合法候选里补充（最多 4 步、活动不重复），不生成 finish/pause 步骤，也不越过复习/家长模式边界。
 * - 纯函数：不写 storage、不调用网络或模型、不修改传入对象；相同输入 + 相同 nowMs 得到完全相同的计划。
 * - 无内容（pause）→ status 'no_content'；时间不足（finish）→ status 'wrap_up'，两者 steps 均为空。
 */
export function buildLessonPlan(input: LessonPlanInput): LessonPlan {
  const nowMs = resolveNowMs(input.nowMs);
  const timeBudgetMs = resolveTimeBudgetMs(input.sessionMinutes, input.remainingMs);
  const decisionInput: TeachingDecisionInput = {
    course: input.course,
    progress: input.progress,
    knowledgeStates: input.knowledgeStates,
    ageMonths: input.ageMonths,
    remainingMs: timeBudgetMs,
    nowMs,
    ...(input.requestedMode ? { requestedMode: input.requestedMode } : {}),
    ...(input.preferredActivityKey ? { preferredActivityKey: input.preferredActivityKey } : {}),
    ...(input.preferredGoalId ? { preferredGoalId: input.preferredGoalId } : {}),
    ...(input.preferredGoalConceptIds ? { preferredGoalConceptIds: input.preferredGoalConceptIds } : {}),
  };

  const primary = decideNextTeachingAction(decisionInput);
  const planId = makePlanId(input, nowMs, timeBudgetMs);
  const states = mapKnowledgeStates(input.knowledgeStates);
  const refByKey = new Map(flattenCourseActivities(input.course).map((ref) => [ref.key, ref]));
  const steps: LessonPlanStep[] = [];

  if (executableAction(primary.action)) {
    const primaryRef = resolveStepRef(primary, refByKey, input);
    if (primaryRef) {
      steps.push(buildStep({ decision: primary, ref: primaryRef, order: 1, planId, states, nowMs }));
      const seenActivityKeys = new Set([primaryRef.key]);
      const candidates = proposeTeachingCandidates(decisionInput);
      for (const candidate of candidates) {
        if (steps.length >= MAX_LESSON_STEPS) break;
        const decision = candidate.decision;
        if (!executableAction(decision.action)) continue;
        if (!decision.activityKey || seenActivityKeys.has(decision.activityKey)) continue;
        const ref = resolveStepRef(decision, refByKey, input);
        if (!ref) continue;
        seenActivityKeys.add(ref.key);
        steps.push(buildStep({ decision, ref, order: steps.length + 1, planId, states, nowMs }));
      }
    }
  }

  const status: LessonPlanStatus = primary.action === 'finish'
    ? 'wrap_up'
    : primary.action === 'pause' || steps.length === 0
      ? 'no_content'
      : 'planned';

  const focusConceptIds = uniqueStrings(steps.flatMap((step) => step.conceptIds));
  const coveredConceptIds = new Set(focusConceptIds);
  const pendingReviewConceptIds = uniqueStrings(
    input.knowledgeStates
      .filter((state) => state.status === 'needs_review')
      .sort((a, b) => b.evidenceCount - a.evidenceCount || a.conceptId.localeCompare(b.conceptId))
      .map((state) => state.conceptId),
  ).filter((conceptId) => !coveredConceptIds.has(conceptId));
  const pendingDueConceptIds = uniqueStrings(
    input.knowledgeStates
      .filter((state) => state.status !== 'needs_review' && isKnowledgeReviewDue(state, nowMs))
      .sort((a, b) => Date.parse(a.nextReviewAt || '') - Date.parse(b.nextReviewAt || '') || a.conceptId.localeCompare(b.conceptId))
      .map((state) => state.conceptId),
  ).filter((conceptId) => !coveredConceptIds.has(conceptId));

  return {
    version: LESSON_PLAN_SCHEMA_VERSION,
    schemaVersion: LESSON_PLAN_VERSION,
    planId,
    courseId: input.course.id,
    courseRevision: input.course.revision,
    ageMonths: input.ageMonths,
    generatedAt: new Date(nowMs).toISOString(),
    timeBudgetMs,
    status,
    focusConceptIds,
    pendingReviewConceptIds,
    pendingDueConceptIds,
    steps,
    completionCriteria: uniqueStrings(buildCompletionCriteria({
      status,
      steps,
      knowledgeStates: input.knowledgeStates,
      pendingReviewConceptIds,
      pendingDueConceptIds,
      timeBudgetMs,
      nowMs,
      requestedMode: input.requestedMode,
      preferredActivityKey: input.preferredActivityKey,
      primary,
    })),
    policyVersion: primary.policyVersion,
    decisionVersion: primary.decisionVersion,
  };
}
