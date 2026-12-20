import { LESSON_PLAN_VERSION, type LessonPlan } from './lessonPlan.ts';
import {
  MAX_OUTCOME_EVIDENCE_IDS,
  MAX_OUTCOME_EVIDENCE_ID_LENGTH,
  MAX_RESULT_SUMMARY_LENGTH,
  type TeachingAction,
  type TeachingDecisionOutcome,
  type TeachingDecisionOutcomeStatus,
} from './teachingOrchestrator.ts';

export const LESSON_PLAN_RUN_VERSION = 1 as const;
export const LESSON_PLAN_RUN_STORAGE_KEY = 'yaya-lesson-plan-runs-v1';
export const MAX_LESSON_PLAN_RUNS = 30;

export type LessonPlanRunStatus = 'created' | 'active' | 'paused' | 'completed' | 'aborted';
export type LessonPlanStepRunStatus = 'pending' | 'ready' | 'running' | 'completed' | 'skipped' | 'blocked' | 'interrupted';

// 一次“步骤执行”的只读轨迹：只引用现有 LessonPlan 的 planId/stepId 与决策日志中的 decisionId/outcome，
// 不复制或另建 LessonPlan，也不持有证据正文（evidenceIds 只是证据账本里的事件 ID）。
export interface LessonPlanStepRun {
  id: string;
  planRunId: string;
  stepId: string;
  order: number;
  activityKey: string;
  activityTitle: string;
  action: TeachingAction;
  strategyId: string;
  status: LessonPlanStepRunStatus;
  startedAt: string | null;
  endedAt: string | null;
  decisionId: string | null;
  outcomeId: string | null;
  outcomeStatus: TeachingDecisionOutcomeStatus | null;
  resultSummary: string | null;
  evidenceIds: string[];
  reason: string | null;
}

export interface LessonPlanRun {
  version: typeof LESSON_PLAN_RUN_VERSION;
  id: string;
  planId: string;
  courseId: string;
  courseRevision: number;
  ageMonths: number;
  familyId: string | null;
  studentId: string | null;
  status: LessonPlanRunStatus;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  updatedAt: string;
  timeBudgetMs: number;
  policyVersion: string;
  decisionVersion: string;
  steps: LessonPlanStepRun[];
  currentStepRunId: string | null;
}

export interface LessonPlanRunStore {
  version: typeof LESSON_PLAN_RUN_VERSION;
  runs: LessonPlanRun[];
}

export interface StartLessonPlanStepOptions {
  decisionId?: string | null;
  familyId?: string | null;
  studentId?: string | null;
}

export interface StartLessonPlanStepResult {
  store: LessonPlanRunStore;
  run: LessonPlanRun;
  step: LessonPlanStepRun;
  createdRun: boolean;
}

export interface ApplyLessonPlanOutcomeResult {
  store: LessonPlanRunStore;
  run: LessonPlanRun;
  step: LessonPlanStepRun;
  changed: boolean;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

// 被另一个教学活动替代时写入 StepRun.reason；只影响“抢占 running”的旧步骤，不伪造 outcome。
export const STEP_RUN_REPLACED_REASON = '被新的教学活动替代';

// 由决策 outcome 派生的简短状态说明（completed 不写 reason，结果摘要由 resultSummary 表达）。
export const STEP_RUN_OUTCOME_REASONS: Readonly<Record<TeachingDecisionOutcomeStatus, string | null>> = {
  completed: null,
  incomplete: '未全部达标，可再练',
  interrupted: '活动中断，可重新开始',
};

const RUN_STATUSES: readonly LessonPlanRunStatus[] = ['created', 'active', 'paused', 'completed', 'aborted'];
const NON_TERMINAL_RUN_STATUSES: readonly LessonPlanRunStatus[] = ['created', 'active', 'paused'];
const STEP_RUN_STATUSES: readonly LessonPlanStepRunStatus[] = [
  'pending', 'ready', 'running', 'completed', 'skipped', 'blocked', 'interrupted',
];
const TEACHING_ACTIONS: readonly TeachingAction[] = [
  'demonstrate', 'ask', 'guide', 'play', 'review', 'change_strategy', 'advance', 'pause', 'finish',
];
const OUTCOME_STATUSES: readonly TeachingDecisionOutcomeStatus[] = ['completed', 'incomplete', 'interrupted'];
const STEP_STATUS_BY_OUTCOME: Readonly<Record<TeachingDecisionOutcomeStatus, LessonPlanStepRunStatus>> = {
  completed: 'completed',
  incomplete: 'blocked',
  interrupted: 'interrupted',
};

// 与 lessonPlanHistory / teachingOrchestrator 的迁移上限保持一致；全部只做截断，不把截断后的值当成新事实。
const MAX_RUN_ID_LENGTH = 120;
const MAX_STEP_RUN_ID_LENGTH = 200;
const MAX_PLAN_ID_LENGTH = 200;
const MAX_STEP_ID_LENGTH = 260;
const MAX_ACTIVITY_KEY_LENGTH = 260;
const MAX_ACTIVITY_TITLE_LENGTH = 200;
const MAX_STRATEGY_ID_LENGTH = 120;
const MAX_COURSE_ID_LENGTH = 200;
const MAX_VERSION_LABEL_LENGTH = 100;
const MAX_PERSON_ID_LENGTH = 120;
const MAX_DECISION_ID_LENGTH = 100;
const MAX_OUTCOME_ID_LENGTH = 160;
const MAX_REASON_LENGTH = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTeachingAction(value: unknown): value is TeachingAction {
  return typeof value === 'string' && TEACHING_ACTIONS.includes(value as TeachingAction);
}

function isRunStatus(value: unknown): value is LessonPlanRunStatus {
  return typeof value === 'string' && RUN_STATUSES.includes(value as LessonPlanRunStatus);
}

function isStepRunStatus(value: unknown): value is LessonPlanStepRunStatus {
  return typeof value === 'string' && STEP_RUN_STATUSES.includes(value as LessonPlanStepRunStatus);
}

function isOutcomeStatus(value: unknown): value is TeachingDecisionOutcomeStatus {
  return typeof value === 'string' && OUTCOME_STATUSES.includes(value as TeachingDecisionOutcomeStatus);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function validDate(value: unknown): Date | null {
  if (!(value instanceof Date)) return null;
  const time = value.getTime();
  return Number.isFinite(time) ? value : null;
}

// 接受任何可解析日期字符串，并统一成 ISO；无效/空/非字符串返回 null（由调用方决定丢弃还是回退现在）。
function dateToIso(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// 必填 ID：trim 后非空，长度裁剪。
function cleanId(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

// 可选文本：trim 后为空视为 null，长度裁剪；非字符串也归 null（旧/坏数据不抛错）。
function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function finiteTrunc(value: unknown, fallback: number): number {
  return isFiniteNumber(value) ? Math.trunc(value) : fallback;
}

// 与 teachingOrchestrator 的 outcome.evidenceIds 清洗规则一致：仅字符串、trim、UTF-16 截 80、
// 丢空串、保序去重、最多 120 项。绝不从 resultSummary/文本里推导 ID。
function cleanEvidenceIds(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const evidenceIds: string[] = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const id = item.trim().slice(0, MAX_OUTCOME_EVIDENCE_ID_LENGTH);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    evidenceIds.push(id);
    if (evidenceIds.length >= MAX_OUTCOME_EVIDENCE_IDS) break;
  }
  return evidenceIds;
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function isRunStore(value: unknown): value is LessonPlanRunStore {
  return isRecord(value) && value.version === LESSON_PLAN_RUN_VERSION && Array.isArray(value.runs);
}

// 运行时形态守卫：用于 start/apply 读取“已有 store 里的 run/step”。只有完整合法的条目才会被复用或更新；
// 局部损坏的条目保持原样（不静默删除用户数据），也不会让其参与状态机。
function isUsableStepRun(value: unknown): value is LessonPlanStepRun {
  if (!isRecord(value)) return false;
  return isNonEmptyString(value.id)
    && isNonEmptyString(value.planRunId)
    && isNonEmptyString(value.stepId)
    && isFiniteNumber(value.order)
    && isNonEmptyString(value.activityKey)
    && typeof value.activityTitle === 'string'
    && isTeachingAction(value.action)
    && typeof value.strategyId === 'string'
    && isStepRunStatus(value.status)
    && isNullableString(value.startedAt)
    && isNullableString(value.endedAt)
    && isNullableString(value.decisionId)
    && isNullableString(value.outcomeId)
    && (value.outcomeStatus === null || isOutcomeStatus(value.outcomeStatus))
    && isNullableString(value.resultSummary)
    && Array.isArray(value.evidenceIds)
    && value.evidenceIds.every((id) => typeof id === 'string')
    && isNullableString(value.reason);
}

function isUsableRun(value: unknown): value is LessonPlanRun {
  if (!isRecord(value)) return false;
  if (value.version !== LESSON_PLAN_RUN_VERSION) return false;
  if (!isNonEmptyString(value.id) || !isNonEmptyString(value.planId)) return false;
  if (typeof value.courseId !== 'string' || !isFiniteNumber(value.courseRevision) || !isFiniteNumber(value.ageMonths)) return false;
  if (!isNullableString(value.familyId) || !isNullableString(value.studentId)) return false;
  if (!isRunStatus(value.status)) return false;
  if (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))) return false;
  if (!isNullableString(value.startedAt) || !isNullableString(value.endedAt)) return false;
  if (typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) return false;
  if (!isFiniteNumber(value.timeBudgetMs) || typeof value.policyVersion !== 'string' || typeof value.decisionVersion !== 'string') return false;
  if (!Array.isArray(value.steps) || value.steps.length === 0) return false;
  if (!value.steps.every((step) => isUsableStepRun(step))) return false;
  if (!isNullableString(value.currentStepRunId)) return false;
  return true;
}

interface PlanStepSnapshot {
  stepId: string;
  order: number;
  activityKey: string;
  activityTitle: string;
  action: TeachingAction;
  strategyId: string;
}

interface PlanSnapshot {
  planId: string;
  courseId: string;
  courseRevision: number;
  ageMonths: number;
  timeBudgetMs: number;
  policyVersion: string;
  decisionVersion: string;
  steps: PlanStepSnapshot[];
}

// 启动步骤只消费现有 LessonPlan，不重新生成/改写计划。校验沿用 lessonPlanHistory 的“基本合法计划”口径：
// version/schemaVersion/planId/status/steps；另要求每个步骤有非空 stepId/activityKey、合法 action，
// 因为它要变成 StepRun；activityTitle/strategyId/order 缺失时用可解释的安全回退（不臆造活动）。
function readStartPlan(plan: unknown): PlanSnapshot | null {
  if (!isRecord(plan)) return null;
  if (plan.version !== 1 || plan.schemaVersion !== LESSON_PLAN_VERSION) return null;
  if (!isNonEmptyString(plan.planId)) return null;
  if (plan.status !== 'planned' && plan.status !== 'wrap_up' && plan.status !== 'no_content') return null;
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) return null;

  const steps: PlanStepSnapshot[] = [];
  const seenStepIds = new Set<string>();
  for (let index = 0; index < plan.steps.length; index += 1) {
    const raw: unknown = plan.steps[index];
    if (!isRecord(raw)) return null;
    if (!isNonEmptyString(raw.stepId) || !isNonEmptyString(raw.activityKey)) return null;
    if (!isTeachingAction(raw.action)) return null;
    if (seenStepIds.has(raw.stepId)) return null;
    seenStepIds.add(raw.stepId);
    const order = isFiniteNumber(raw.order) ? raw.order : index + 1;
    const activityTitle = isNonEmptyString(raw.activityTitle)
      ? raw.activityTitle.trim().slice(0, MAX_ACTIVITY_TITLE_LENGTH)
      : raw.activityKey.slice(0, MAX_ACTIVITY_TITLE_LENGTH);
    const strategyId = typeof raw.strategyId === 'string' ? raw.strategyId.trim().slice(0, MAX_STRATEGY_ID_LENGTH) : '';
    steps.push({
      stepId: raw.stepId,
      order,
      activityKey: raw.activityKey,
      activityTitle,
      action: raw.action,
      strategyId,
    });
  }

  return {
    planId: plan.planId,
    courseId: typeof plan.courseId === 'string' ? plan.courseId.trim().slice(0, MAX_COURSE_ID_LENGTH) : '',
    courseRevision: finiteTrunc(plan.courseRevision, 0),
    ageMonths: finiteTrunc(plan.ageMonths, 0),
    timeBudgetMs: Math.max(0, finiteTrunc(plan.timeBudgetMs, 0)),
    policyVersion: typeof plan.policyVersion === 'string' ? plan.policyVersion.trim().slice(0, MAX_VERSION_LABEL_LENGTH) : '',
    decisionVersion: typeof plan.decisionVersion === 'string' ? plan.decisionVersion.trim().slice(0, MAX_VERSION_LABEL_LENGTH) : '',
    steps,
  };
}

// planId 含生成时间；focus/重载后内容未变的同一份计划会换 planId。
// 复用 run 时用不含 planId/时间的内容指纹，避免时间线出现重复的“进行中”run。
function runMatchesPlanContent(run: LessonPlanRun, snapshot: PlanSnapshot): boolean {
  if (run.courseId !== snapshot.courseId || run.courseRevision !== snapshot.courseRevision
    || run.ageMonths !== snapshot.ageMonths || run.timeBudgetMs !== snapshot.timeBudgetMs) return false;
  if (run.steps.length !== snapshot.steps.length) return false;
  return snapshot.steps.every((planStep, index) => {
    const step = run.steps[index];
    return step.order === planStep.order
      && step.activityKey === planStep.activityKey
      && step.strategyId === planStep.strategyId
      && step.action === planStep.action;
  });
}

export function emptyLessonPlanRunStore(): LessonPlanRunStore {
  return { version: LESSON_PLAN_RUN_VERSION, runs: [] };
}

/**
 * 开始（或重新进入）LessonPlan 的某一步。纯函数、不可变、不读写 localStorage/网络/证据账本。
 *
 * - plan 必须仍是当前 LessonPlan 形状（version/schemaVersion/planId/status/steps，至少一步）；
 *   stepId 必须是 plan.steps 中的一项；now 必须是有效 Date；否则返回 null 且不修改任何输入。
 * - 同一 planId 取“最近一个非终态（created/active/paused）且包含该 stepId 的 run”复用；否则从 plan 新建 run：
 *   steps 按 plan.steps 顺序，首步 ready、其余 pending，run id 为确定性的 lpr-<base36 now>-<n>（避开已有 id）。
 * - 目标步骤置 running（startedAt=now、endedAt=null、清空旧 outcome 字段、evidenceIds=[]）；
 *   options.decisionId 为字符串或 null 时写入/清除 decisionId，未提供时保留原值（新步骤为 null）。
 * - 同一 run 里除目标外的 running 步骤 → interrupted、endedAt=now、reason='被新的教学活动替代'，其余步骤不动。
 * - run → active、startedAt 首次设置（已有则保留）、endedAt=null、updatedAt=now、currentStepRunId=目标步骤 id。
 * - 幂等：目标已是唯一 running、run 为 active 且指向它、无旧 outcome 残留、decisionId 未变时，
 *   返回原 store/run/step 引用与 createdRun=false（即使 now 不同，startedAt 保持首次值）。
 * - 新 run 追加后只保留最近 MAX_LESSON_PLAN_RUNS 条；familyId/studentId 仅在新建时取 options（无效/空为 null），
 *   复用 run 不篡改已有身份占位。
 */
export function startLessonPlanStep(
  store: LessonPlanRunStore,
  plan: LessonPlan,
  stepId: string,
  now: Date = new Date(),
  options?: StartLessonPlanStepOptions,
): StartLessonPlanStepResult | null {
  if (!isRunStore(store)) return null;
  const nowDate = validDate(now);
  if (!nowDate) return null;
  const snapshot = readStartPlan(plan);
  if (!snapshot) return null;
  if (typeof stepId !== 'string' || !stepId.trim()) return null;
  const targetPlanStep = snapshot.steps.find((step) => step.stepId === stepId);
  if (!targetPlanStep) return null;

  const nowIso = nowDate.toISOString();
  const opts: Record<string, unknown> = isRecord(options) ? options : {};
  const decisionProvided = typeof opts.decisionId === 'string' || opts.decisionId === null;
  const nextDecisionId = decisionProvided ? cleanId(opts.decisionId, MAX_DECISION_ID_LENGTH) : undefined;

  // 从最近往前找可复用的非终态 run：同 planId，或内容指纹相同（planId 会随时间戳/聚焦刷新变化）。
  // 缺少目标步骤或结构损坏的 run 不参与复用（不删除它）。
  const targetPlanIndex = snapshot.steps.findIndex((step) => step.stepId === targetPlanStep.stepId);
  let reuseIndex = -1;
  for (let index = store.runs.length - 1; index >= 0; index -= 1) {
    const candidate: unknown = store.runs[index];
    if (!isUsableRun(candidate)) continue;
    if (!NON_TERMINAL_RUN_STATUSES.includes(candidate.status)) continue;
    const samePlan = candidate.planId === snapshot.planId;
    const sameContent = runMatchesPlanContent(candidate, snapshot);
    if (!samePlan && !sameContent) continue;
    if (!sameContent && !candidate.steps.some((step) => step.stepId === targetPlanStep.stepId)) continue;
    reuseIndex = index;
    break;
  }

  if (reuseIndex >= 0) {
    const currentRun = store.runs[reuseIndex];
    const needsRebase = currentRun.planId !== snapshot.planId;
    const baseSteps: LessonPlanStepRun[] = needsRebase
      ? currentRun.steps.map((step, index) => {
        const planStep = snapshot.steps[index];
        return planStep
          ? {
            ...step,
            stepId: planStep.stepId,
            order: planStep.order,
            activityKey: planStep.activityKey,
            activityTitle: planStep.activityTitle,
            action: planStep.action,
            strategyId: planStep.strategyId,
          }
          : step;
      })
      : currentRun.steps;
    const targetIndex = needsRebase ? targetPlanIndex : baseSteps.findIndex((step) => step.stepId === targetPlanStep.stepId);
    if (targetIndex < 0 || !baseSteps[targetIndex]) return null;
    const baseRun: LessonPlanRun = needsRebase
      ? {
        ...currentRun,
        planId: snapshot.planId,
        courseId: snapshot.courseId,
        courseRevision: snapshot.courseRevision,
        ageMonths: snapshot.ageMonths,
        timeBudgetMs: snapshot.timeBudgetMs,
        policyVersion: snapshot.policyVersion,
        decisionVersion: snapshot.decisionVersion,
        steps: baseSteps,
        updatedAt: nowIso,
      }
      : currentRun;
    const currentStep = baseRun.steps[targetIndex];
    const effectiveDecisionId = decisionProvided ? (nextDecisionId ?? null) : currentStep.decisionId;
    const otherRunning = baseRun.steps.some((step) => step.id !== currentStep.id && step.status === 'running');
    const alreadyRunning = currentStep.status === 'running'
      && baseRun.status === 'active'
      && baseRun.currentStepRunId === currentStep.id
      && baseRun.endedAt === null
      && baseRun.startedAt !== null
      && currentStep.startedAt !== null
      && currentStep.endedAt === null
      && currentStep.decisionId === effectiveDecisionId
      && currentStep.outcomeId === null
      && currentStep.outcomeStatus === null
      && currentStep.resultSummary === null
      && currentStep.reason === null
      && currentStep.evidenceIds.length === 0
      && !otherRunning;
    if (alreadyRunning) {
      if (!needsRebase) return { store, run: currentRun, step: currentStep, createdRun: false };
      const rebasedStore: LessonPlanRunStore = {
        version: LESSON_PLAN_RUN_VERSION,
        runs: store.runs.map((run, index) => (index === reuseIndex ? baseRun : run)),
      };
      return { store: rebasedStore, run: baseRun, step: currentStep, createdRun: false };
    }

    const nextSteps: LessonPlanStepRun[] = baseRun.steps.map((step, index) => {
      if (index === targetIndex) {
        return {
          ...step,
          planRunId: baseRun.id,
          status: 'running' as const,
          startedAt: nowIso,
          endedAt: null,
          decisionId: effectiveDecisionId,
          outcomeId: null,
          outcomeStatus: null,
          resultSummary: null,
          evidenceIds: [],
          reason: null,
        };
      }
      if (step.status === 'running') {
        return { ...step, status: 'interrupted' as const, endedAt: nowIso, reason: STEP_RUN_REPLACED_REASON };
      }
      return step;
    });
    const nextRun: LessonPlanRun = {
      ...baseRun,
      status: 'active',
      startedAt: baseRun.startedAt ?? nowIso,
      endedAt: null,
      updatedAt: nowIso,
      steps: nextSteps,
      currentStepRunId: currentStep.id,
    };
    const nextStore: LessonPlanRunStore = {
      version: LESSON_PLAN_RUN_VERSION,
      runs: store.runs.map((run, index) => (index === reuseIndex ? nextRun : run)),
    };
    return { store: nextStore, run: nextRun, step: nextSteps[targetIndex], createdRun: false };
  }

  // 新建 run：id 由 now 决定，并对已有 run id 逐个探测，保证确定且不冲突。
  const usedRunIds = new Set<string>();
  for (const run of store.runs) {
    if (isRecord(run) && typeof run.id === 'string') usedRunIds.add(run.id);
  }
  const baseId = `lpr-${nowDate.getTime().toString(36)}`;
  let sequence = 1;
  while (usedRunIds.has(`${baseId}-${sequence}`)) sequence += 1;
  const runId = `${baseId}-${sequence}`;
  const targetIndex = snapshot.steps.findIndex((step) => step.stepId === targetPlanStep.stepId);

  const steps: LessonPlanStepRun[] = snapshot.steps.map((planStep, index) => {
    const isTarget = index === targetIndex;
    return {
      id: `${runId}:step-${index + 1}`,
      planRunId: runId,
      stepId: planStep.stepId,
      order: planStep.order,
      activityKey: planStep.activityKey,
      activityTitle: planStep.activityTitle,
      action: planStep.action,
      strategyId: planStep.strategyId,
      status: isTarget ? 'running' : index === 0 ? 'ready' : 'pending',
      startedAt: isTarget ? nowIso : null,
      endedAt: null,
      decisionId: isTarget ? (decisionProvided ? (nextDecisionId ?? null) : null) : null,
      outcomeId: null,
      outcomeStatus: null,
      resultSummary: null,
      evidenceIds: [],
      reason: null,
    };
  });

  const newRun: LessonPlanRun = {
    version: LESSON_PLAN_RUN_VERSION,
    id: runId,
    planId: snapshot.planId,
    courseId: snapshot.courseId,
    courseRevision: snapshot.courseRevision,
    ageMonths: snapshot.ageMonths,
    familyId: cleanText(opts.familyId, MAX_PERSON_ID_LENGTH),
    studentId: cleanText(opts.studentId, MAX_PERSON_ID_LENGTH),
    status: 'active',
    createdAt: nowIso,
    startedAt: nowIso,
    endedAt: null,
    updatedAt: nowIso,
    timeBudgetMs: snapshot.timeBudgetMs,
    policyVersion: snapshot.policyVersion,
    decisionVersion: snapshot.decisionVersion,
    steps,
    currentStepRunId: steps[targetIndex].id,
  };
  const nextRuns = [...store.runs, newRun];
  if (nextRuns.length > MAX_LESSON_PLAN_RUNS) nextRuns.splice(0, nextRuns.length - MAX_LESSON_PLAN_RUNS);
  const nextStore: LessonPlanRunStore = { version: LESSON_PLAN_RUN_VERSION, runs: nextRuns };
  return { store: nextStore, run: newRun, step: newRun.steps[targetIndex], createdRun: true };
}

/**
 * 把决策日志里的 TeachingDecisionOutcome 回写到对应的 StepRun，并按规则推进/暂停/结束 run。
 * 纯函数：不读 localStorage/网络，不写掌握状态或证据账本，不修改输入对象。
 *
 * - 按 decisionId 从最近 run 往前、同 run 内从后往前找 step.decisionId === decisionId；
 *   非法入参（store/decisionId/outcome/now/evidenceIds）或找不到 → null，不抛错。
 * - completed → step completed；incomplete → step blocked；interrupted → step interrupted。
 *   endedAt 用有效 outcome.recordedAt（归一为 ISO），否则 now；outcomeId=`${decisionId}:outcome`；
 *   resultSummary 去首尾空白并截 500 字（空→null）；evidenceIds 仅在 outcome 提供了数组时替换为清洗后的值，
 *   否则保留该 step 已有值（新步骤为 []）；reason 为 STEP_RUN_OUTCOME_REASONS 的固定短说明。
 * - completed：全部步骤为 completed/skipped → run completed + endedAt=本次 endedAt + currentStepRunId=null；
 *   否则 run active、把 order 最小的 pending 步骤置 ready（不自动 running），currentStepRunId 指向仍 running 的步骤或 null。
 *   已经是 completed 的步骤再次收到 completed 的其他细节（摘要/证据变化）时只更新该步骤，不重复推进下一步。
 * - incomplete/interrupted：run paused、currentStepRunId=null，保留各步骤状态供重试。
 * - 同一 decisionId 的 incomplete→completed 允许升级并按 completed 规则推进/结束 run；
 *   completed 步骤不可被 interrupted/incomplete 降级（旧 outcomeStatus==='completed' 或 status==='completed' →
 *   返回原 store/run/step，changed=false）。
 * - 幂等：目标步骤已体现同一 outcome（status/outcomeStatus/outcomeId/resultSummary/evidenceIds 相同）时，
 *   返回原 store/run/step 引用，changed=false；即使 recordedAt/now 不同也不改写 endedAt/updatedAt。
 *   重复回放旧 completed outcome 不会把已经开始的下一步再推进一个 pending。
 * - 升级或细节变化时返回新 store/run/step（changed=true）；只有目标 run 与目标 step 是新引用，
 *   其它 run 与步骤保持原引用。
 */
export function applyLessonPlanOutcome(
  store: LessonPlanRunStore,
  decisionId: string,
  outcome: TeachingDecisionOutcome,
  now: Date = new Date(),
): ApplyLessonPlanOutcomeResult | null {
  if (!isRunStore(store)) return null;
  if (typeof decisionId !== 'string') return null;
  const normalizedDecisionId = decisionId.trim();
  if (!normalizedDecisionId || normalizedDecisionId.length > MAX_DECISION_ID_LENGTH) return null;
  const nowDate = validDate(now);
  if (!nowDate) return null;
  if (!isRecord(outcome)) return null;
  const rawOutcome = outcome as unknown as Record<string, unknown>;
  if (!isOutcomeStatus(rawOutcome.status)) return null;
  const status = rawOutcome.status;

  const rawEvidence = rawOutcome.evidenceIds;
  const evidenceProvided = rawEvidence !== undefined && rawEvidence !== null;
  if (evidenceProvided && !Array.isArray(rawEvidence)) return null;

  // 先定位目标：最近 run 优先；同一 run 内后出现的 step 优先（更近一次尝试）。
  let runIndex = -1;
  let stepIndex = -1;
  for (let candidateRunIndex = store.runs.length - 1; candidateRunIndex >= 0 && runIndex < 0; candidateRunIndex -= 1) {
    const candidate: unknown = store.runs[candidateRunIndex];
    if (!isUsableRun(candidate)) continue;
    for (let candidateStepIndex = candidate.steps.length - 1; candidateStepIndex >= 0; candidateStepIndex -= 1) {
      if (candidate.steps[candidateStepIndex].decisionId === normalizedDecisionId) {
        runIndex = candidateRunIndex;
        stepIndex = candidateStepIndex;
        break;
      }
    }
  }
  if (runIndex < 0 || stepIndex < 0) return null;

  const run = store.runs[runIndex];
  const oldStep = run.steps[stepIndex];

  // completed 不可降级：旧 outcome 已是 completed（或步骤已是 completed）时，非 completed 的新 outcome 原样退回。
  if ((oldStep.outcomeStatus === 'completed' || oldStep.status === 'completed') && status !== 'completed') {
    return { store, run, step: oldStep, changed: false };
  }

  const nowIso = nowDate.toISOString();
  const recordedIso = dateToIso(rawOutcome.recordedAt);
  const endedAtIso = recordedIso ?? nowIso;
  const outcomeId = `${normalizedDecisionId}:outcome`;
  const resultSummary = typeof rawOutcome.resultSummary === 'string'
    ? (rawOutcome.resultSummary.trim().slice(0, MAX_RESULT_SUMMARY_LENGTH) || null)
    : null;
  const nextEvidenceIds = evidenceProvided ? cleanEvidenceIds(rawEvidence as readonly unknown[]) : oldStep.evidenceIds;
  const nextStepStatus = STEP_STATUS_BY_OUTCOME[status];
  const nextReason = STEP_RUN_OUTCOME_REASONS[status];

  // 幂等：只比较“状态/摘要/证据 ID/派生 outcomeId”，忽略 endedAt/updatedAt 等时间字段。
  // 这样重复关闭、旧 outcome 回放（即使此时下一步已在运行）都不会产生新对象或推进状态机。
  if (
    oldStep.status === nextStepStatus
    && oldStep.outcomeStatus === status
    && oldStep.outcomeId === outcomeId
    && oldStep.resultSummary === resultSummary
    && sameStringList(oldStep.evidenceIds, nextEvidenceIds)
  ) {
    return { store, run, step: oldStep, changed: false };
  }

  const nextStep: LessonPlanStepRun = {
    ...oldStep,
    planRunId: run.id,
    status: nextStepStatus,
    endedAt: endedAtIso,
    outcomeId,
    outcomeStatus: status,
    resultSummary,
    evidenceIds: [...nextEvidenceIds],
    reason: nextReason,
  };
  const nextSteps: LessonPlanStepRun[] = run.steps.slice();
  nextSteps[stepIndex] = nextStep;

  const completedOutcomeAlreadyApplied = oldStep.outcomeStatus === 'completed' && oldStep.status === 'completed';
  let nextRunStatus: LessonPlanRunStatus;
  let nextRunEndedAt: string | null;
  let nextCurrentStepRunId: string | null;

  if (status === 'completed') {
    const allTerminal = nextSteps.every((step) => step.status === 'completed' || step.status === 'skipped');
    if (allTerminal) {
      nextRunStatus = 'completed';
      nextRunEndedAt = endedAtIso;
      nextCurrentStepRunId = null;
    } else {
      // 只有“新完成”才把 order 最小的 pending 置 ready；对已 completed 步骤的细节更新不重复推进。
      if (!completedOutcomeAlreadyApplied) {
        let pendingIndex = -1;
        for (let index = 0; index < nextSteps.length; index += 1) {
          if (nextSteps[index].status !== 'pending') continue;
          if (pendingIndex < 0 || nextSteps[index].order < nextSteps[pendingIndex].order) pendingIndex = index;
        }
        if (pendingIndex >= 0) {
          nextSteps[pendingIndex] = { ...nextSteps[pendingIndex], status: 'ready' };
        }
      }
      nextRunStatus = 'active';
      nextRunEndedAt = null;
      const runningStep = nextSteps.find((step) => step.status === 'running');
      nextCurrentStepRunId = runningStep ? runningStep.id : null;
    }
  } else {
    // 严格按状态映射：incomplete/interrupted → paused，currentStepRunId=null，保留步骤状态供重试。
    nextRunStatus = 'paused';
    nextRunEndedAt = null;
    nextCurrentStepRunId = null;
  }

  const nextRun: LessonPlanRun = {
    ...run,
    status: nextRunStatus,
    endedAt: nextRunEndedAt,
    updatedAt: nowIso,
    steps: nextSteps,
    currentStepRunId: nextCurrentStepRunId,
  };
  const nextStore: LessonPlanRunStore = {
    version: LESSON_PLAN_RUN_VERSION,
    runs: store.runs.map((item, index) => (index === runIndex ? nextRun : item)),
  };
  return { store: nextStore, run: nextRun, step: nextSteps[stepIndex], changed: true };
}

/**
 * 最近的 run，最近优先（store.runs 末尾最新）。安全处理坏输入与 limit：
 * 非有限 limit 按默认 3；负数/0 → []；小数向下取整；先按 migrate 口径清洗，再取最近若干条。
 */
export function latestLessonPlanRuns(store: unknown, limit = 3): LessonPlanRun[] {
  let count = 3;
  if (isFiniteNumber(limit)) count = Math.max(0, Math.floor(limit));
  if (count <= 0) return [];
  const migrated = migrateLessonPlanRunStore(store);
  return migrated.runs.slice(-count).reverse();
}

/**
 * 页面重载/导入备份后，如果持久化里有 running step，但当前页面没有对应的进行中课堂，
 * 就不能让它永远显示“正在执行”：把这类步骤收束为 interrupted、run 置 paused。
 *
 * - 只处理 created/active/paused 的 run，且只改 `status === 'running'` 的步骤；completed 不降级。
 * - 没有 running step/currentStepRunId 时返回原 store 引用，幂等；坏输入安全返回空/清洗后的 store。
 */
export function recoverInterruptedLessonPlanRuns(
  store: LessonPlanRunStore,
  now = new Date(),
): { store: LessonPlanRunStore; recoveredStepCount: number } {
  const migrated = migrateLessonPlanRunStore(store);
  const nowDate = validDate(now);
  if (!nowDate) return { store: migrated, recoveredStepCount: 0 };
  const nowIso = nowDate.toISOString();
  let changed = false;
  let recoveredStepCount = 0;
  const runs = migrated.runs.map((run) => {
    if (!NON_TERMINAL_RUN_STATUSES.includes(run.status)) return run;
    const hasRunning = run.steps.some((step) => step.status === 'running');
    if (!hasRunning && run.currentStepRunId === null) return run;
    const steps = run.steps.map((step) => {
      if (step.status !== 'running') return step;
      recoveredStepCount += 1;
      return {
        ...step,
        status: 'interrupted' as const,
        endedAt: step.endedAt ?? nowIso,
        reason: step.reason ?? '恢复时未找到进行中的课堂，已标记中断',
      };
    });
    changed = true;
    return {
      ...run,
      status: 'paused' as const,
      currentStepRunId: null,
      endedAt: null,
      updatedAt: nowIso,
      steps,
    };
  });
  if (!changed) return { store: migrated, recoveredStepCount: 0 };
  return {
    store: { version: LESSON_PLAN_RUN_VERSION, runs },
    recoveredStepCount,
  };
}

function sanitizeStepRun(raw: unknown, runId: string, fallbackOrder: number): LessonPlanStepRun | null {
  if (!isRecord(raw)) return null;
  const id = cleanId(raw.id, MAX_STEP_RUN_ID_LENGTH);
  const stepId = cleanId(raw.stepId, MAX_STEP_ID_LENGTH);
  const activityKey = cleanId(raw.activityKey, MAX_ACTIVITY_KEY_LENGTH);
  if (!id || !stepId || !activityKey) return null;
  if (!isStepRunStatus(raw.status) || !isTeachingAction(raw.action)) return null;
  const order = isFiniteNumber(raw.order) ? raw.order : fallbackOrder;
  return {
    id,
    planRunId: runId,
    stepId,
    order,
    activityKey,
    activityTitle: cleanText(raw.activityTitle, MAX_ACTIVITY_TITLE_LENGTH) ?? activityKey,
    action: raw.action,
    strategyId: cleanText(raw.strategyId, MAX_STRATEGY_ID_LENGTH) ?? '',
    status: raw.status,
    startedAt: dateToIso(raw.startedAt),
    endedAt: dateToIso(raw.endedAt),
    decisionId: cleanText(raw.decisionId, MAX_DECISION_ID_LENGTH),
    outcomeId: cleanText(raw.outcomeId, MAX_OUTCOME_ID_LENGTH),
    outcomeStatus: isOutcomeStatus(raw.outcomeStatus) ? raw.outcomeStatus : null,
    resultSummary: cleanText(raw.resultSummary, MAX_RESULT_SUMMARY_LENGTH),
    evidenceIds: Array.isArray(raw.evidenceIds) ? cleanEvidenceIds(raw.evidenceIds) : [],
    reason: cleanText(raw.reason, MAX_REASON_LENGTH),
  };
}

function sanitizeRun(raw: unknown): LessonPlanRun | null {
  if (!isRecord(raw)) return null;
  // run 自身也带 version；缺省（更早的手工/旧数据）按 1 处理，但显式其它版本不冒充当前版本。
  if (raw.version !== undefined && raw.version !== 1) return null;
  const id = cleanId(raw.id, MAX_RUN_ID_LENGTH);
  const planId = cleanId(raw.planId, MAX_PLAN_ID_LENGTH);
  if (!id || !planId) return null;
  if (!isRunStatus(raw.status)) return null;
  if (!Array.isArray(raw.steps)) return null;

  const rawUpdatedAt = dateToIso(raw.updatedAt);
  const createdAt = dateToIso(raw.createdAt) ?? rawUpdatedAt;
  if (!createdAt) return null;
  const updatedAt = rawUpdatedAt ?? createdAt;

  const steps: LessonPlanStepRun[] = [];
  const seenStepRunIds = new Set<string>();
  const seenStepIds = new Set<string>();
  raw.steps.forEach((item, index) => {
    const step = sanitizeStepRun(item, id, index + 1);
    if (!step) return;
    // 同 run 内重复的 StepRun id 或 plan stepId 只保留先出现的那个，避免 current/定位歧义。
    if (seenStepRunIds.has(step.id) || seenStepIds.has(step.stepId)) return;
    seenStepRunIds.add(step.id);
    seenStepIds.add(step.stepId);
    steps.push(step);
  });
  if (steps.length === 0) return null;

  // currentStepRunId 仅用于 active run 中仍处于 running 的步骤；其它状态/悬空引用一律归 null。
  let currentStepRunId: string | null = null;
  if (raw.status === 'active') {
    const running = steps.filter((step) => step.status === 'running');
    if (running.length > 0) {
      const rawCurrent = typeof raw.currentStepRunId === 'string' ? raw.currentStepRunId : null;
      currentStepRunId = rawCurrent !== null && running.some((step) => step.id === rawCurrent)
        ? rawCurrent
        : running[0].id;
    }
  }

  return {
    version: LESSON_PLAN_RUN_VERSION,
    id,
    planId,
    courseId: cleanText(raw.courseId, MAX_COURSE_ID_LENGTH) ?? '',
    courseRevision: finiteTrunc(raw.courseRevision, 0),
    ageMonths: finiteTrunc(raw.ageMonths, 0),
    familyId: cleanText(raw.familyId, MAX_PERSON_ID_LENGTH),
    studentId: cleanText(raw.studentId, MAX_PERSON_ID_LENGTH),
    status: raw.status,
    createdAt,
    startedAt: dateToIso(raw.startedAt),
    endedAt: dateToIso(raw.endedAt),
    updatedAt,
    timeBudgetMs: Math.max(0, finiteTrunc(raw.timeBudgetMs, 0)),
    policyVersion: cleanText(raw.policyVersion, MAX_VERSION_LABEL_LENGTH) ?? '',
    decisionVersion: cleanText(raw.decisionVersion, MAX_VERSION_LABEL_LENGTH) ?? '',
    steps,
    currentStepRunId,
  };
}

/**
 * 迁移/校验任意输入为 LessonPlanRunStore（兼容 JSON 字符串）。永不抛错。
 *
 * - 仅接受 { version: 1, runs: [...] }；其它输入返回空 store。
 * - run：id/planId 非空、status 合法、steps 为数组、createdAt（或可回退的 updatedAt）有效；
 *   否则丢弃。时间统一归一为 ISO（startedAt/endedAt 无效→null；updatedAt 无效→createdAt）。
 * - step：id/stepId/activityKey 非空、status 合法、action 合法；否则丢弃。重复的 stepRun id / stepId 只留先出现的。
 *   order 缺失→按数组位置；时间无效→null；摘要/原因裁 500/200 字；evidenceIds 清洗并限 120 条；空步骤 run 丢弃。
 * - 字符串统一 trim + 上限裁剪；decisionId/outcomeId 可为空；familyId/studentId 仅保留非空字符串，否则 null。
 * - currentStepRunId 只保留 active run 中真实 running 的步骤引用（缺失时若唯一 running 则补上）。
 * - 按 run id 去重保留后者、保持其余相对顺序，最多保留最近 MAX_LESSON_PLAN_RUNS 条（先清洗再去重/截断）。
 * - 不修改输入对象。
 */
export function migrateLessonPlanRunStore(input: unknown): LessonPlanRunStore {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return emptyLessonPlanRunStore();
    }
  }
  if (!isRecord(value) || value.version !== LESSON_PLAN_RUN_VERSION || !Array.isArray(value.runs)) {
    return emptyLessonPlanRunStore();
  }

  const candidates: LessonPlanRun[] = [];
  for (const item of value.runs) {
    const run = sanitizeRun(item);
    if (run) candidates.push(run);
  }

  // 去重保留后者：从后往前收集，再翻回“旧→新”的顺序；截断也在去重后做，避免坏条目挤掉合法记录。
  const seen = new Set<string>();
  const keptReversed: LessonPlanRun[] = [];
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const run = candidates[index];
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    keptReversed.push(run);
    if (keptReversed.length >= MAX_LESSON_PLAN_RUNS) break;
  }
  keptReversed.reverse();
  return { version: LESSON_PLAN_RUN_VERSION, runs: keptReversed };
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
 * 读取 run store。storage 不可用、getItem 抛错、JSON 损坏、版本不对 → 空 store；局部坏条目由 migrate 清洗。
 * 只读，不写回/不清理 storage。
 */
export function loadLessonPlanRunStore(storage: StorageLike | null = browserStorage()): LessonPlanRunStore {
  if (!storage) return emptyLessonPlanRunStore();
  try {
    if (typeof storage.getItem !== 'function') return emptyLessonPlanRunStore();
    return migrateLessonPlanRunStore(storage.getItem(LESSON_PLAN_RUN_STORAGE_KEY));
  } catch {
    return emptyLessonPlanRunStore();
  }
}

/**
 * 验证后保存 run store：外壳非法（version≠1 / runs 非数组）→ false 且不写入；
 * 合法外壳先按 migrate 清洗再 JSON 写入；storage 不可用、setItem 抛错或返回 false → false。
 * 与 lessonPlanHistory.save 一致：坏条目会被清洗后再写入，不把非法数据写进 localStorage。
 */
export function saveLessonPlanRunStore(
  store: LessonPlanRunStore,
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    if (typeof storage.setItem !== 'function') return false;
    if (!isRunStore(store)) return false;
    const migrated = migrateLessonPlanRunStore(store);
    const json = JSON.stringify(migrated);
    if (typeof json !== 'string') return false;
    const written: unknown = storage.setItem(LESSON_PLAN_RUN_STORAGE_KEY, json);
    return written !== false;
  } catch {
    return false;
  }
}
