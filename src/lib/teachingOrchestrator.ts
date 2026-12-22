import {
  flattenCourseActivities,
  type CourseActivityRef,
  type CoursePackage,
} from './coursePackage.ts';
import {
  findActivityForMode,
  findActivityRef,
  type ClassroomProgress,
} from './classroom.ts';
import {
  MASTERY_POLICY,
  conceptDisplayName,
  type KnowledgeState,
  type LearningEventType,
} from './learningEvidence.ts';

export const TEACHING_ORCHESTRATOR_VERSION = 'yaya-teaching-orchestrator-v1';
export const TEACHING_DECISION_STORAGE_KEY = 'yaya-teaching-decisions-v1';
export const TEACHING_DECISION_VERSION = 1 as const;
export const MAX_TEACHING_DECISIONS = 60;
export const MIN_REMAINING_SESSION_MS = 60_000;
export const MAX_RESULT_SUMMARY_LENGTH = 500;
export const MAX_EVIDENCE_COUNT_DELTA = 100_000;
export const MAX_OUTCOME_EVIDENCE_IDS = 120;
export const MAX_OUTCOME_EVIDENCE_ID_LENGTH = 80;

export type TeachingAction = 'demonstrate' | 'ask' | 'guide' | 'play' | 'review' | 'change_strategy' | 'advance' | 'pause' | 'finish';

export interface TeachingDecision {
  objectiveId: string;
  conceptIds: string[];
  action: TeachingAction;
  strategyId: string;
  contentIds: string[];
  activityKey: string | null;
  expectedEvidence: LearningEventType[];
  difficulty: 'easier' | 'same' | 'harder';
  rationale: string;
  safetyFlags: string[];
  decisionVersion: string;
  evidenceIds: string[];
  policyVersion: string;
}

export interface TeachingDecisionInput {
  course: CoursePackage;
  progress: ClassroomProgress;
  knowledgeStates: readonly KnowledgeState[];
  ageMonths: number;
  remainingMs?: number;
  nowMs?: number;
  requestedMode?: CourseActivityRef['activity']['type'];
  /** 家长明确选定的活动（如点开某本绘本的引导共读）；仅在对应模式池内生效，不做跨模式/越权替换。 */
  preferredActivityKey?: string;
  /** 家长选定的本阶段学习目标；只影响“自然顺序”选活动，不越过 needs_review/到期复习/模式/月龄边界。 */
  preferredGoalId?: string;
  preferredGoalConceptIds?: string[];
}

export interface TeachingCandidate {
  candidateId: string;
  decision: TeachingDecision;
}

export type TeachingChoiceMode = 'rule-only' | 'model' | 'fallback';

export type TeachingDecisionOutcomeStatus = 'completed' | 'incomplete' | 'interrupted';

// 决策与生成它的 LessonPlan 步骤之间的绑定；不从缺失字段推断绑定。
export interface TeachingPlanRef {
  planId: string;
  stepId: string;
  order: number;
}

// 一次活动尝试结束后的结果回写；recordedAt 与 activityKey 由 recordTeachingDecisionOutcome 统一确定。
// evidenceIds 是本次实际新增证据的 ID 关联，可选：旧 outcome 没有该字段仍合法。
export interface TeachingDecisionOutcome {
  status: TeachingDecisionOutcomeStatus;
  recordedAt: string;
  activityKey: string | null;
  resultSummary: string;
  evidenceCountDelta: number;
  evidenceIds?: string[];
}

// recordTeachingDecisionOutcome 的输入；activityKey 缺省或为 null 时沿用决策里的活动键。
// evidenceIds 缺省时不写该字段；提供时由 recordTeachingDecisionOutcome 统一清洗并决定默认增量。
export interface TeachingDecisionOutcomeDraft {
  status: TeachingDecisionOutcomeStatus;
  activityKey?: string | null;
  resultSummary: string;
  evidenceCountDelta?: number;
  evidenceIds?: string[];
}

// 仅“未全部达标后在同一导学里再练并最终全部达标”这一条单向升级允许；
// 其他已有 outcome 默认仍不可覆盖。
export interface RecordTeachingDecisionOutcomeOptions {
  allowIncompleteToCompleted?: boolean;
}

export interface TeachingDecisionSelection {
  mode: TeachingChoiceMode;
  candidateIds: string[];
  chosenCandidateId: string;
  promptVersion?: string;
  fallbackReason?: string;
  model?: string;
}

export interface RecordedTeachingDecision {
  id: string;
  recordedAt: string;
  decision: TeachingDecision;
  selection?: TeachingDecisionSelection;
  planRef?: TeachingPlanRef;
  outcome?: TeachingDecisionOutcome;
}

export interface TeachingDecisionLog {
  version: typeof TEACHING_DECISION_VERSION;
  nextSeq: number;
  entries: RecordedTeachingDecision[];
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const MAX_SEQ = 100_000_000;

function eligibleRefs(course: CoursePackage, ageMonths: number): CourseActivityRef[] {
  return flattenCourseActivities(course).filter((ref) => ageMonths >= ref.minMonths && ageMonths <= ref.maxMonths);
}

export function conceptsForActivityRef(ref: CourseActivityRef): string[] {
  if (ref.activity.type === 'guided_words') return ref.activity.targets.map((target) => `word:${target.optionId}`);
  if (ref.activity.type === 'guided_reading') return ref.activity.prompts.map((prompt) => `reading:${prompt.bookSlug}:${prompt.pageIndex}`);
  return ref.activity.sentences.map((sentence) => `sentence:${sentence.id}`);
}

function stateMap(states: readonly KnowledgeState[]): Map<string, KnowledgeState> {
  return new Map(states.map((state) => [state.conceptId, state]));
}

function evidenceFor(concepts: readonly string[], states: Map<string, KnowledgeState>): string[] {
  return [...new Set(concepts.flatMap((conceptId) => states.get(conceptId)?.evidenceIds || []))];
}

function reviewDue(state: KnowledgeState, nowMs: number): boolean {
  if (state.status === 'needs_review' || !state.nextReviewAt) return false;
  const dueAt = Date.parse(state.nextReviewAt);
  return Number.isFinite(dueAt) && dueAt <= nowMs;
}

function dueReviewStates(knowledgeStates: readonly KnowledgeState[], nowMs: number | undefined): KnowledgeState[] {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return [];
  return knowledgeStates
    .filter((state) => reviewDue(state, nowMs))
    .sort((a, b) => Date.parse(a.nextReviewAt || '') - Date.parse(b.nextReviewAt || '') || b.evidenceCount - a.evidenceCount || a.conceptId.localeCompare(b.conceptId));
}

function emptyDecision(input: {
  action: 'pause' | 'finish';
  objectiveId: string;
  strategyId: string;
  rationale: string;
  safetyFlags: string[];
}): TeachingDecision {
  return {
    objectiveId: input.objectiveId,
    conceptIds: [],
    action: input.action,
    strategyId: input.strategyId,
    contentIds: [],
    activityKey: null,
    expectedEvidence: [],
    difficulty: 'same',
    rationale: input.rationale,
    safetyFlags: input.safetyFlags,
    decisionVersion: TEACHING_ORCHESTRATOR_VERSION,
    evidenceIds: [],
    policyVersion: MASTERY_POLICY.version,
  };
}

function decideForRef(
  ref: CourseActivityRef,
  states: Map<string, KnowledgeState>,
  reason: 'natural' | 'review-needs' | 'review-due' | 'review-complete',
): TeachingDecision {
  const conceptIds = conceptsForActivityRef(ref);
  const relevant = conceptIds.map((conceptId) => states.get(conceptId)).filter((state): state is KnowledgeState => Boolean(state));
  const names = conceptIds.slice(0, 3).map(conceptDisplayName).join('、') || ref.activity.title;
  const allIntroducedOrUnknown = relevant.length === 0 || relevant.every((state) => state.status === 'unknown' || state.status === 'introduced');
  const anyDeveloping = relevant.some((state) => state.status === 'developing');
  const hasEvidenceGaps = relevant.length < conceptIds.length || relevant.some((state) => state.status === 'unknown' || state.status === 'introduced');
  let action: TeachingAction;
  let strategyId: string;
  let difficulty: TeachingDecision['difficulty'] = 'same';
  let expectedEvidence: LearningEventType[];
  let rationale: string;
  const liveActivity = ref.activity.type === 'live_dialogue';

  if (reason === 'review-needs') {
    action = 'review';
    strategyId = 'review-needs';
    difficulty = 'easier';
    // 实时课没有三选一独立理解通道：只能观察完整播放曝光与候选表达，不能要求不存在的 participation/comprehension 证据。
    expectedEvidence = liveActivity ? ['exposure', 'production'] : ['comprehension'];
    rationale = `${names} 最近一次明确理解未成功，先安排更轻的复习活动，不直接推进新内容。`;
  } else if (reason === 'review-due') {
    action = 'review';
    strategyId = 'review-due';
    difficulty = 'easier';
    expectedEvidence = liveActivity ? ['exposure', 'production'] : ['comprehension'];
    rationale = `${names} 的复习窗口已到，先按独立复习排程回访；这次表现只产生新证据，不直接宣布掌握。`;
  } else if (reason === 'review-complete') {
    action = 'review';
    strategyId = 'review-all-experienced';
    expectedEvidence = liveActivity ? ['exposure'] : ['comprehension'];
    rationale = `本阶段活动都已体验；用 ${names} 再做一次短复习，证据不足时仍保持不确定。`;
  } else if (ref.activity.type === 'live_dialogue') {
    action = allIntroducedOrUnknown ? 'demonstrate' : 'guide';
    strategyId = allIntroducedOrUnknown ? 'introduce-live' : 'extend-live';
    expectedEvidence = allIntroducedOrUnknown ? ['exposure'] : ['production'];
    rationale = allIntroducedOrUnknown
      ? `用实时示范接触 ${names}，先积累曝光；听过本身不增加理解证据。`
      : `继续用实时对话回访 ${names}，观察能否出现可追溯的回应证据。`;
  } else if (ref.activity.type === 'guided_words') {
    if (allIntroducedOrUnknown) {
      action = 'play';
      strategyId = 'guided-word-introduce';
      difficulty = 'easier';
      expectedEvidence = ['comprehension'];
      rationale = `用三选一听词点图给 ${names} 一次独立指认机会，曝光本身不增加成功证据。`;
    } else if (anyDeveloping || hasEvidenceGaps) {
      action = 'guide';
      strategyId = 'guided-word-practice';
      expectedEvidence = ['comprehension'];
      rationale = `${names} 正在积累证据，留在可观察的听词点图里继续练，提示后再找到只记部分证据。`;
    } else {
      action = 'advance';
      strategyId = 'guided-word-consolidate';
      expectedEvidence = ['comprehension'];
      rationale = `${names} 已有多次证据，安排一次巩固；若能跨场景再次独立理解，再由策略评估迁移证据。`;
    }
  } else {
    action = 'ask';
    strategyId = 'guided-reading';
    expectedEvidence = ['comprehension'];
    rationale = `用绘本共读的图文线索复习 ${names}，点选结果仍只代表本次表现。`;
  }

  return {
    objectiveId: `objective:${ref.key}`,
    conceptIds,
    action,
    strategyId,
    contentIds: [ref.key, ...conceptIds],
    activityKey: ref.key,
    expectedEvidence,
    difficulty,
    rationale,
    safetyFlags: [],
    decisionVersion: TEACHING_ORCHESTRATOR_VERSION,
    evidenceIds: evidenceFor(conceptIds, states),
    policyVersion: MASTERY_POLICY.version,
  };
}

// 规则优先的教学总控：先处理复习/时间边界，再决定采用当前活动或适龄同类活动。模型不参与该函数的裁决。
export function decideNextTeachingAction(input: TeachingDecisionInput): TeachingDecision {
  const { course, progress, knowledgeStates, ageMonths } = input;
  if (typeof input.remainingMs === 'number' && Number.isFinite(input.remainingMs) && input.remainingMs < MIN_REMAINING_SESSION_MS) {
    return emptyDecision({
      action: 'finish',
      objectiveId: 'objective:session-wrap-up',
      strategyId: 'time-budget-finish',
      rationale: '距离本次时长上限不足 1 分钟，温和收尾，不再开启新的教学目标。',
      safetyFlags: ['time_budget_low'],
    });
  }
  const refs = eligibleRefs(course, ageMonths);
  const requestedMode = input.requestedMode;
  if (!refs.length) {
    return emptyDecision({
      action: 'pause',
      objectiveId: 'objective:no-content',
      strategyId: 'no-eligible-activity',
      rationale: '当前月龄和课程包没有可用活动，暂停而不是编造内容。',
      safetyFlags: ['no_eligible_activity'],
    });
  }
  const states = stateMap(knowledgeStates);
  const needsReview = knowledgeStates
    .filter((state) => state.status === 'needs_review')
    .sort((a, b) => b.evidenceCount - a.evidenceCount || a.conceptId.localeCompare(b.conceptId));
  const pool = requestedMode ? refs.filter((ref) => ref.activity.type === requestedMode) : refs;
  if (!pool.length) {
    return emptyDecision({
      action: 'pause',
      objectiveId: 'objective:mode-unavailable',
      strategyId: 'mode-unavailable',
      rationale: '当前课程包没有所选模式的活动，请改用已有活动；不会偷偷回退到别的课程。',
      safetyFlags: ['mode_unavailable'],
    });
  }

  // 家长主动选定的活动优先于自动排序（仍只允许当前模式池内的适龄活动）；未指定/不匹配时回到规则顺序。
  if (input.preferredActivityKey) {
    const preferredRef = pool.find((ref) => ref.key === input.preferredActivityKey);
    if (preferredRef) {
      // 家长选书是显式顺序例外，但若选定活动覆盖待复习/到期概念，仍按对应复习策略记录，不把复习静默吞掉。
      const preferredConcepts = conceptsForActivityRef(preferredRef);
      const coversNeedsReview = needsReview.some((state) => preferredConcepts.includes(state.conceptId));
      const coversDue = dueReviewStates(knowledgeStates, input.nowMs).some((state) => preferredConcepts.includes(state.conceptId));
      return decideForRef(preferredRef, states, coversNeedsReview ? 'review-needs' : coversDue ? 'review-due' : 'natural');
    }
  }

  for (const state of needsReview) {
    const reviewRef = pool.find((ref) => conceptsForActivityRef(ref).includes(state.conceptId));
    if (reviewRef) return decideForRef(reviewRef, states, 'review-needs');
  }

  for (const state of dueReviewStates(knowledgeStates, input.nowMs)) {
    const reviewRef = pool.find((ref) => conceptsForActivityRef(ref).includes(state.conceptId));
    if (reviewRef) return decideForRef(reviewRef, states, 'review-due');
  }

  // 家长目标只调整“自然顺序”：在合法池内优先未完成、覆盖目标概念的活动；复习优先仍在其之前。
  if (input.preferredGoalConceptIds?.length) {
    const goalConcepts = new Set(input.preferredGoalConceptIds);
    const goalRef = pool.find((ref) =>
      progress.activities[ref.key]?.status !== 'completed'
      && conceptsForActivityRef(ref).some((conceptId) => goalConcepts.has(conceptId)));
    if (goalRef) return decideForRef(goalRef, states, 'natural');
  }

  if (requestedMode) {
    const ref = findActivityForMode(course, progress, requestedMode, ageMonths);
    if (ref) return decideForRef(ref, states, 'natural');
  } else {
    const storedActive = findActivityRef(course, progress.activeKey);
    const active = storedActive && refs.some((ref) => ref.key === storedActive.key) ? storedActive : null;
    if (active && progress.activities[active.key]?.status !== 'completed') return decideForRef(active, states, 'natural');
    const next = refs.find((ref) => progress.activities[ref.key]?.status !== 'completed');
    if (next) return decideForRef(next, states, 'natural');
    return decideForRef(active || refs[0], states, 'review-complete');
  }
  return emptyDecision({
    action: 'pause',
    objectiveId: 'objective:no-activity',
    strategyId: 'no-eligible-activity',
    rationale: '没有找到可执行的适龄活动，暂停等待家长确认。',
    safetyFlags: ['no_eligible_activity'],
  });
}

function candidateKey(decision: TeachingDecision): string {
  return `${decision.activityKey || 'none'}|${decision.action}|${decision.strategyId}|${decision.conceptIds.join(',')}`;
}

// 规则先生成彼此不同但都合法的候选；不把“跳过需要复习”当候选，确保模型选择不会越过策略底线。
// 没有真实分歧时只返回 1 个候选，客户端会直接采用规则结果，不会无谓调用模型。
export function proposeTeachingCandidates(input: TeachingDecisionInput): TeachingCandidate[] {
  const primary = decideNextTeachingAction(input);
  if (primary.action === 'finish' || primary.action === 'pause') return [{ candidateId: 'c1', decision: primary }];
  const refs = eligibleRefs(input.course, input.ageMonths);
  const pool = input.requestedMode ? refs.filter((ref) => ref.activity.type === input.requestedMode) : refs;
  const states = stateMap(input.knowledgeStates);
  const decisions: TeachingDecision[] = [primary];
  const seen = new Set([candidateKey(primary)]);
  const add = (decision: TeachingDecision) => {
    const key = candidateKey(decision);
    if (decisions.length >= 4 || seen.has(key)) return;
    seen.add(key);
    decisions.push(decision);
  };

  const needsReview = input.knowledgeStates
    .filter((state) => state.status === 'needs_review')
    .sort((a, b) => b.evidenceCount - a.evidenceCount || a.conceptId.localeCompare(b.conceptId));
  for (const state of needsReview) {
    for (const reviewRef of pool.filter((ref) => conceptsForActivityRef(ref).includes(state.conceptId))) {
      add(decideForRef(reviewRef, states, 'review-needs'));
    }
  }

  // 只要规则首选是“需要再复习”，候选也只能是复习候选，不能让模型借选择绕过复习优先策略。
  if (primary.strategyId === 'review-needs') {
    return decisions.map((decision, index) => ({ candidateId: `c${index + 1}`, decision }));
  }
  for (const state of dueReviewStates(input.knowledgeStates, input.nowMs)) {
    for (const reviewRef of pool.filter((ref) => conceptsForActivityRef(ref).includes(state.conceptId))) {
      add(decideForRef(reviewRef, states, 'review-due'));
    }
  }
  if (primary.strategyId === 'review-due') {
    return decisions.map((decision, index) => ({ candidateId: `c${index + 1}`, decision }));
  }
  if (primary.action === 'review') return [{ candidateId: 'c1', decision: primary }];

  // 没有指定模式时，允许模型在同样合法的不同活动类型之间选择；指定模式时只有自然首选合法。
  if (!input.requestedMode) {
    for (const mode of ['live_dialogue', 'guided_words', 'guided_reading'] as const) {
      if (decisions.length >= 4) break;
      const ref = findActivityForMode(input.course, input.progress, mode, input.ageMonths);
      if (ref && input.progress.activities[ref.key]?.status !== 'completed') add(decideForRef(ref, states, 'natural'));
    }
  }
  return decisions.map((decision, index) => ({ candidateId: `c${index + 1}`, decision }));
}

export function emptyTeachingDecisionLog(): TeachingDecisionLog {
  return { version: TEACHING_DECISION_VERSION, nextSeq: 1, entries: [] };
}

function validDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function sanitizeDecision(value: unknown): TeachingDecision | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const action = raw.action;
  if (!['demonstrate', 'ask', 'guide', 'play', 'review', 'change_strategy', 'advance', 'pause', 'finish'].includes(String(action))) return null;
  const stringArray = (field: unknown, max: number, maxLength = 100) => Array.isArray(field)
    ? field.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, maxLength)).slice(0, max)
    : [];
  return {
    objectiveId: typeof raw.objectiveId === 'string' ? raw.objectiveId.slice(0, 200) : 'objective:unknown',
    conceptIds: stringArray(raw.conceptIds, 24, 160),
    action: action as TeachingAction,
    strategyId: typeof raw.strategyId === 'string' ? raw.strategyId.slice(0, 80) : 'unknown-strategy',
    contentIds: stringArray(raw.contentIds, 24, 260),
    activityKey: typeof raw.activityKey === 'string' ? raw.activityKey.slice(0, 260) : null,
    expectedEvidence: stringArray(raw.expectedEvidence, 8, 30).filter((item): item is LearningEventType =>
      ['exposure', 'participation', 'comprehension', 'production', 'transfer'].includes(item)),
    difficulty: raw.difficulty === 'easier' || raw.difficulty === 'harder' ? raw.difficulty : 'same',
    rationale: typeof raw.rationale === 'string' ? raw.rationale.slice(0, 500) : '',
    safetyFlags: stringArray(raw.safetyFlags, 10, 60),
    decisionVersion: typeof raw.decisionVersion === 'string' ? raw.decisionVersion.slice(0, 80) : TEACHING_ORCHESTRATOR_VERSION,
    evidenceIds: stringArray(raw.evidenceIds, 100, 140),
    policyVersion: typeof raw.policyVersion === 'string' ? raw.policyVersion.slice(0, 80) : MASTERY_POLICY.version,
  };
}

function sanitizeSelection(value: unknown): TeachingDecisionSelection | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!['rule-only', 'model', 'fallback'].includes(String(raw.mode))) return undefined;
  const candidateIds = Array.isArray(raw.candidateIds)
    ? raw.candidateIds.filter((item): item is string => typeof item === 'string' && /^c\d{1,9}$/.test(item)).slice(0, 4)
    : [];
  const chosenCandidateId = typeof raw.chosenCandidateId === 'string' ? raw.chosenCandidateId.slice(0, 10) : '';
  if (!candidateIds.length || !candidateIds.includes(chosenCandidateId)) return undefined;
  return {
    mode: raw.mode as TeachingChoiceMode,
    candidateIds: [...new Set(candidateIds)],
    chosenCandidateId,
    ...(typeof raw.promptVersion === 'string' ? { promptVersion: raw.promptVersion.slice(0, 80) } : {}),
    ...(typeof raw.fallbackReason === 'string' ? { fallbackReason: raw.fallbackReason.slice(0, 80) } : {}),
    ...(typeof raw.model === 'string' ? { model: raw.model.slice(0, 80) } : {}),
  };
}

function isOutcomeStatus(value: unknown): value is TeachingDecisionOutcomeStatus {
  return value === 'completed' || value === 'incomplete' || value === 'interrupted';
}

// planRef 必须完整合法：planId 非空且 ≤200、stepId 非空且 ≤260、order 是 1–20 的整数。
// 不裁剪成“看起来合法”的错绑定；任何一项不合法就整段不写入（migrate 时只丢弃 planRef，保留 entry）。
function sanitizePlanRef(value: unknown): TeachingPlanRef | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.planId !== 'string' || typeof raw.stepId !== 'string') return undefined;
  const planId = raw.planId.trim();
  const stepId = raw.stepId.trim();
  if (!planId || planId.length > 200 || !stepId || stepId.length > 260) return undefined;
  const order = raw.order;
  if (typeof order !== 'number' || !Number.isInteger(order) || order < 1 || order > 20) return undefined;
  return { planId, stepId, order };
}

function clampEvidenceCountDelta(value: number): number {
  return Math.max(0, Math.min(MAX_EVIDENCE_COUNT_DELTA, Math.trunc(value)));
}

// evidenceIds 统一清洗（record 与 migrate 共用，保证往返一致）：只接受字符串；
// 每项 trim 后按 UTF-16 截断到 80，丢弃空串，按首次出现顺序去重，最多保留 120 项。
// 非数组返回 null，由调用方决定是拒绝入参（record）还是丢弃字段（migrate）。
function sanitizeEvidenceIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const evidenceIds: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim().slice(0, MAX_OUTCOME_EVIDENCE_ID_LENGTH);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    evidenceIds.push(id);
    if (evidenceIds.length >= MAX_OUTCOME_EVIDENCE_IDS) break;
  }
  return evidenceIds;
}

// 迁移时保留合法 outcome：status/recordedAt/resultSummary 必须有效，否则整段丢弃。
// activityKey 缺省或 null 归 null、delta 缺省归 0（不虚报证据）；字符串统一裁剪到上限。
// evidenceIds 缺省时不新增字段；非法（非数组）时只丢弃该字段，outcome 仍保留；数组合法清洗后保留（含空数组）。
function sanitizeOutcome(value: unknown): TeachingDecisionOutcome | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!isOutcomeStatus(raw.status)) return undefined;
  const recordedAt = validDate(raw.recordedAt);
  if (!recordedAt) return undefined;
  if (typeof raw.resultSummary !== 'string') return undefined;
  const resultSummary = raw.resultSummary.trim().slice(0, MAX_RESULT_SUMMARY_LENGTH);
  if (!resultSummary) return undefined;
  let activityKey: string | null = null;
  if (raw.activityKey !== undefined && raw.activityKey !== null) {
    if (typeof raw.activityKey !== 'string') return undefined;
    activityKey = raw.activityKey.trim().slice(0, 260) || null;
  }
  let evidenceCountDelta = 0;
  if (raw.evidenceCountDelta !== undefined) {
    if (typeof raw.evidenceCountDelta !== 'number' || !Number.isFinite(raw.evidenceCountDelta)) return undefined;
    evidenceCountDelta = clampEvidenceCountDelta(raw.evidenceCountDelta);
  }
  const evidenceIds = raw.evidenceIds === undefined ? null : sanitizeEvidenceIds(raw.evidenceIds);
  return {
    status: raw.status,
    recordedAt: recordedAt.toISOString(),
    activityKey,
    resultSummary,
    evidenceCountDelta,
    ...(evidenceIds !== null ? { evidenceIds } : {}),
  };
}

export function appendTeachingDecision(
  log: TeachingDecisionLog,
  decision: TeachingDecision,
  now = new Date(),
  selection?: TeachingDecisionSelection,
  planRef?: TeachingPlanRef,
): { log: TeachingDecisionLog; entry: RecordedTeachingDecision } | null {
  if (Number.isNaN(now.getTime())) return null;
  const sanitized = sanitizeDecision(decision);
  if (!sanitized) return null;
  const sanitizedPlanRef = sanitizePlanRef(planRef);
  const seq = Math.max(1, Math.min(MAX_SEQ, Math.floor(log.nextSeq) || 1));
  const entry: RecordedTeachingDecision = {
    id: `td-${now.getTime().toString(36)}-${seq.toString(36)}`,
    recordedAt: now.toISOString(),
    decision: sanitized,
    ...(selection ? { selection: sanitizeSelection(selection) } : {}),
    ...(sanitizedPlanRef ? { planRef: sanitizedPlanRef } : {}),
  };
  if (entry.selection === undefined) delete entry.selection;
  return {
    entry,
    log: { version: TEACHING_DECISION_VERSION, nextSeq: seq >= MAX_SEQ ? MAX_SEQ : seq + 1, entries: [...log.entries, entry].slice(-MAX_TEACHING_DECISIONS) },
  };
}

/**
 * 回写一次教学决策的执行结果；默认只向目标 entry 追加 outcome，绝不改写已有结果。
 *
 * - decisionId 不存在/为空、status/summary/delta 非法、activityKey 与决策不匹配、now 非法时返回 null，不修改日志。
 * - 目标 entry 已有 outcome 时，合法重复调用幂等返回 { log, entry, changed: false }，原 outcome 与引用均不变。
 * - 仅当 options.allowIncompleteToCompleted 为 true 且旧结果是 incomplete、新结果是 completed 时，
 *   允许把同一次导学“再练一次后全部达标”升级为 completed；completed→interrupted 等降级仍拒绝。
 * - 成功时不可变地返回新 log 与新 entry，changed 为 true；summary 去空白并截断 500 字，
 *   delta 缺省 0 并 clamp 成 0..100000 的整数；activityKey 缺省/null 时沿用决策中的活动键。
 * - evidenceIds 缺省时不写该字段（旧行为）。提供时必须是数组：只保留字符串，逐项 trim、UTF-16 截断 80 字、
 *   去空串、按首次出现顺序去重、最多 120 项；空数组合法；非数组整次调用返回 null。
 * - 未显式给 evidenceCountDelta 而给了 evidenceIds 时，delta 默认等于清洗后的 evidenceIds.length；
 *   显式 delta 仍按旧规则校验/取整/clamp，不强制与 evidenceIds 数量一致。
 * - 同 status 的幂等调用绝不改写 evidenceIds；仅 incomplete→completed 升级会用新 draft 的
 *   evidenceIds/summary/recordedAt 整体替换旧 outcome（新 draft 未给 evidenceIds 则升级后的 outcome 不带该字段）。
 */
export function recordTeachingDecisionOutcome(
  log: TeachingDecisionLog,
  decisionId: string,
  draft: TeachingDecisionOutcomeDraft,
  now = new Date(),
  options?: RecordTeachingDecisionOutcomeOptions,
): { log: TeachingDecisionLog; entry: RecordedTeachingDecision; changed: boolean } | null {
  if (!log || typeof log !== 'object' || !Array.isArray(log.entries)) return null;
  if (typeof decisionId !== 'string') return null;
  const id = decisionId.trim();
  if (!id || id.length > 100) return null;
  const target = log.entries.find((entry) => entry && typeof entry === 'object' && entry.id === id);
  if (!target) return null;
  if (!target.decision || typeof target.decision !== 'object') return null;
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return null;
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return null;
  if (!isOutcomeStatus(draft.status)) return null;
  if (typeof draft.resultSummary !== 'string') return null;
  const resultSummary = draft.resultSummary.trim().slice(0, MAX_RESULT_SUMMARY_LENGTH);
  if (!resultSummary) return null;

  const decisionActivityKey = typeof target.decision.activityKey === 'string' ? target.decision.activityKey : null;
  let activityKey = decisionActivityKey;
  if (draft.activityKey !== undefined && draft.activityKey !== null) {
    if (typeof draft.activityKey !== 'string') return null;
    const explicitActivityKey = draft.activityKey.trim().slice(0, 260);
    // 决策已绑定活动时，只接受同一个活动键，防止把结果写错到别的活动上。
    if (decisionActivityKey !== null && explicitActivityKey !== decisionActivityKey) return null;
    activityKey = explicitActivityKey || decisionActivityKey;
  }

  let evidenceIds: string[] | undefined;
  if (draft.evidenceIds !== undefined) {
    const sanitizedEvidenceIds = sanitizeEvidenceIds(draft.evidenceIds);
    if (sanitizedEvidenceIds === null) return null;
    evidenceIds = sanitizedEvidenceIds;
  }

  let evidenceCountDelta = 0;
  if (draft.evidenceCountDelta !== undefined) {
    if (typeof draft.evidenceCountDelta !== 'number' || !Number.isFinite(draft.evidenceCountDelta)) return null;
    evidenceCountDelta = clampEvidenceCountDelta(draft.evidenceCountDelta);
  } else if (evidenceIds !== undefined) {
    // 只给 evidenceIds 时按实际新增证据数计增量；两者都给时保留显式 delta，不强制一致。
    evidenceCountDelta = evidenceIds.length;
  }

  const outcome: TeachingDecisionOutcome = {
    status: draft.status,
    recordedAt: now.toISOString(),
    activityKey,
    resultSummary,
    evidenceCountDelta,
    ...(evidenceIds !== undefined ? { evidenceIds } : {}),
  };

  if (target.outcome !== undefined && target.outcome !== null) {
    if (target.outcome.status === outcome.status) return { log, entry: target, changed: false };
    const canUpgrade = options?.allowIncompleteToCompleted === true
      && target.outcome.status === 'incomplete' && outcome.status === 'completed';
    if (!canUpgrade) return { log, entry: target, changed: false };
  }

  const entry: RecordedTeachingDecision = { ...target, outcome };
  const entries = log.entries.map((item) => (item === target ? entry : item));
  return { log: { ...log, entries }, entry, changed: true };
}

export function migrateTeachingDecisionLog(input: unknown): TeachingDecisionLog {
  let value = input;
  if (typeof value === 'string') {
    try { value = JSON.parse(value) as unknown; } catch { return emptyTeachingDecisionLog(); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyTeachingDecisionLog();
  const raw = value as Record<string, unknown>;
  if (raw.version !== TEACHING_DECISION_VERSION || !Array.isArray(raw.entries)) return emptyTeachingDecisionLog();
  const entries: RecordedTeachingDecision[] = [];
  const ids = new Set<string>();
  for (const item of raw.entries.slice(-MAX_TEACHING_DECISIONS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === 'string' ? entry.id.slice(0, 100) : '';
    const recordedAt = validDate(entry.recordedAt);
    const decision = sanitizeDecision(entry.decision);
    const selection = sanitizeSelection(entry.selection);
    const planRef = sanitizePlanRef(entry.planRef);
    const outcome = sanitizeOutcome(entry.outcome);
    if (!id || !recordedAt || !decision || ids.has(id)) continue;
    ids.add(id);
    entries.push({
      id,
      recordedAt: recordedAt.toISOString(),
      decision,
      ...(selection ? { selection } : {}),
      ...(planRef ? { planRef } : {}),
      ...(outcome ? { outcome } : {}),
    });
  }
  const nextSeq = typeof raw.nextSeq === 'number' && Number.isFinite(raw.nextSeq) ? Math.max(1, Math.min(MAX_SEQ, Math.floor(raw.nextSeq))) : entries.length + 1;
  return { version: TEACHING_DECISION_VERSION, nextSeq, entries };
}

function browserStorage(): StorageLike | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

export function loadTeachingDecisionLog(storage: StorageLike | null = browserStorage()): TeachingDecisionLog {
  if (!storage) return emptyTeachingDecisionLog();
  try { return migrateTeachingDecisionLog(storage.getItem(TEACHING_DECISION_STORAGE_KEY)); } catch { return emptyTeachingDecisionLog(); }
}

export function saveTeachingDecisionLog(log: TeachingDecisionLog, storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try { storage.setItem(TEACHING_DECISION_STORAGE_KEY, JSON.stringify(migrateTeachingDecisionLog(log))); return true; } catch { return false; }
}
