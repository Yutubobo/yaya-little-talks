/**
 * V1.0 B3：规则版考核评估（AssessmentResult）与学习报告（LearningReport）。
 * 纯派生、只读：不改原始 LearningEvent / 证据账本 / KnowledgeState；不调用模型。
 * 报告只陈述可核对的计数与证据引用，不做医学/发展诊断，不把曝光/参与当掌握。
 */

import type { EvidenceEvent, EvidenceLedger } from './evidence.ts';
import {
  MASTERY_POLICY,
  conceptDisplayName,
  deriveLearningEvents,
  evaluateKnowledgeStates,
  type KnowledgeState,
  type KnowledgeStatus,
} from './learningEvidence.ts';
import type { SessionRecord } from './sessions.ts';
import type { LessonPlan } from './lessonPlan.ts';

export const LEARNING_REPORT_VERSION = 1 as const;
export const DEFAULT_REPORT_WINDOW_DAYS = 7;

export interface AssessmentConceptResult {
  conceptId: string;
  label: string;
  status: KnowledgeStatus;
  confidence: number;
  masteryEstimate: number;
  evidenceCount: number;
  comprehensionEvidenceCount: number;
  productionEvidenceCount: number;
  transferEvidenceCount: number;
  evidenceIds: string[];
  nextReviewAt: string | null;
  lastEvidenceAt: string | null;
  note: string;
}

export interface AssessmentResult {
  version: typeof LEARNING_REPORT_VERSION;
  schemaVersion: 'yaya-assessment-v1';
  generatedAt: string;
  policyVersion: string;
  concepts: AssessmentConceptResult[];
  counts: Record<KnowledgeStatus, number>;
  evidenceCount: number;
  evidenceIds: string[];
  caveats: string[];
}

export interface ReportPeriod {
  windowDays: number;
  from: string;
  to: string;
  sessionCount: number;
  sessionMinutes: number;
  activeDays: number;
  evidenceCount: number;
  exposureCount: number;
  vocalizationCount: number;
  selectionCount: number;
  independentSelectionHits: number;
  speechSamples: number;
  targetSpeechHits: number;
  childUtterances: number;
}

export interface ReportWeakPoint {
  conceptId: string;
  label: string;
  status: 'needs_review' | 'developing';
  reason: string;
  suggestion: string;
  evidenceIds: string[];
  nextReviewAt: string | null;
}

export interface ReportReviewItem {
  conceptId: string;
  label: string;
  nextReviewAt: string;
  due: boolean;
  evidenceIds: string[];
}

export interface ReportNextStep {
  order: number;
  stepId: string;
  title: string;
  activityKey: string;
  reason: string;
  conceptIds: string[];
  expectedEvidence: string[];
  readiness: string;
}

export interface LearningReport {
  version: typeof LEARNING_REPORT_VERSION;
  schemaVersion: 'yaya-learning-report-v1';
  generatedAt: string;
  windowDays: number;
  period: ReportPeriod;
  assessment: AssessmentResult;
  goal: { goalId: string; title: string; conceptIds: string[]; coveredConceptIds: string[] } | null;
  weakPoints: ReportWeakPoint[];
  reviews: ReportReviewItem[];
  dueReviewCount: number;
  nextSteps: ReportNextStep[];
  evidenceIds: string[];
  caveats: string[];
}

export interface LearningReportInput {
  ledger: EvidenceLedger;
  sessions: readonly SessionRecord[];
  nextLessonPlan?: LessonPlan | null;
  goal?: { goalId: string; title: string; conceptIds: readonly string[] } | null;
  conceptLabels?: Readonly<Record<string, string>>;
  now?: Date;
  windowDays?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function labelFor(conceptId: string, labels?: Readonly<Record<string, string>>): string {
  return labels?.[conceptId] || conceptDisplayName(conceptId);
}

// KnowledgeState.evidenceIds 是派生 LearningEvent ID（le:<rawEventId>:<type>）；报告对外统一还原为原始证据 ID，
// 这样“评估依据”与证据账本/时间线的证据 ID 一一对应（同一原始事件拆出的 participation/comprehension 不重复计数）。
function rawEvidenceIdFor(learningEventId: string): string {
  if (!learningEventId.startsWith('le:')) return learningEventId;
  const body = learningEventId.slice(3);
  const separator = body.lastIndexOf(':');
  return separator > 0 ? body.slice(0, separator) : body;
}

function rawEvidenceIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map(rawEvidenceIdFor))];
}

function localDayKey(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso.slice(0, 10);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function statusNote(status: KnowledgeStatus): string {
  if (status === 'likely_mastered') return '跨活动/跨日期的独立理解证据达到保守阈值；仍需后续复习维持，不代表永久掌握。';
  if (status === 'needs_review') return '最近一次理解/表达证据未命中；建议先复习，再推进新内容。';
  if (status === 'developing') return '已有部分独立理解/表达证据，尚未达到“证据较充分”的保守阈值。';
  if (status === 'introduced') return '目前只有接触/参与证据，不能据此判定理解或掌握。';
  return '尚无证据。';
}

function toAssessmentConcept(state: KnowledgeState, labels?: Readonly<Record<string, string>>): AssessmentConceptResult {
  return {
    conceptId: state.conceptId,
    label: labelFor(state.conceptId, labels),
    status: state.status,
    confidence: state.confidence,
    masteryEstimate: state.masteryEstimate,
    evidenceCount: state.evidenceCount,
    comprehensionEvidenceCount: state.comprehensionEvidenceCount,
    productionEvidenceCount: state.productionEvidenceCount,
    transferEvidenceCount: state.transferEvidenceCount,
    evidenceIds: rawEvidenceIds(state.evidenceIds),
    nextReviewAt: state.nextReviewAt,
    lastEvidenceAt: state.lastEvidenceAt,
    note: statusNote(state.status),
  };
}

/** 规则考核评估：只把 KnowledgeState 映射成可追溯的结构化结论；不写状态、不产生新证据。 */
export function buildAssessmentResult(
  ledger: EvidenceLedger,
  now = new Date(),
  labels?: Readonly<Record<string, string>>,
): AssessmentResult {
  const learningEvents = deriveLearningEvents(ledger);
  const states = evaluateKnowledgeStates(learningEvents, MASTERY_POLICY);
  const concepts = states.map((state) => toAssessmentConcept(state, labels));
  const counts: Record<KnowledgeStatus, number> = {
    unknown: 0, introduced: 0, developing: 0, likely_mastered: 0, needs_review: 0,
  };
  for (const concept of concepts) counts[concept.status] += 1;
  return {
    version: LEARNING_REPORT_VERSION,
    schemaVersion: 'yaya-assessment-v1',
    generatedAt: now.toISOString(),
    policyVersion: MASTERY_POLICY.version,
    concepts,
    counts,
    evidenceCount: concepts.reduce((sum, concept) => sum + concept.evidenceCount, 0),
    evidenceIds: [...new Set(concepts.flatMap((concept) => concept.evidenceIds))],
    caveats: [
      '这是本机证据的规则汇总，不是医学/发展诊断，不是教师人工评估，也不能替代家长日常观察。',
      '曝光、播放与参与只代表接触；只有独立理解、表达等证据参与保守阈值判断。证据不足时不会判定“掌握”或“薄弱”。',
      '阈值策略版本 yaya-learning-policy-v1；尚未用真实幼儿数据校准。',
    ],
  };
}

function inWindow(event: EvidenceEvent, fromMs: number, toMs: number): boolean {
  const at = Date.parse(event.at);
  return Number.isFinite(at) && at >= fromMs && at <= toMs;
}

function countEvents(events: readonly EvidenceEvent[], sessionCount: number, sessionMinutes: number, childUtterances: number) {
  const days = new Set<string>();
  let exposureCount = 0;
  let vocalizationCount = 0;
  let selectionCount = 0;
  let independentSelectionHits = 0;
  let speechSamples = 0;
  let targetSpeechHits = 0;
  for (const event of events) {
    days.add(localDayKey(event.at));
    if (event.kind === 'exposure') exposureCount += 1;
    else if (event.kind === 'vocalization') vocalizationCount += 1;
    else if (event.kind === 'selection') {
      selectionCount += 1;
      if (event.outcome === 'hit' && event.independent) independentSelectionHits += 1;
    } else if (event.kind === 'speech_target') {
      speechSamples += 1;
      if (event.match === 'target_phrase_heard') targetSpeechHits += 1;
    }
  }
  return {
    activeDays: days.size,
    exposureCount,
    vocalizationCount,
    selectionCount,
    independentSelectionHits,
    speechSamples,
    targetSpeechHits,
    sessionCount,
    sessionMinutes,
    childUtterances,
  };
}

/**
 * 学习报告：阶段表现（窗口计数）+ 规则评估 + 薄弱点 + 复习建议 + 下一步；
 * 全部结论可从 evidenceIds 追溯，不修改任何原始事件。
 */
export function buildLearningReport(input: LearningReportInput): LearningReport {
  const now = input.now ?? new Date();
  const windowDays = Number.isFinite(input.windowDays) && (input.windowDays as number) > 0
    ? Math.max(1, Math.min(90, Math.round(input.windowDays as number)))
    : DEFAULT_REPORT_WINDOW_DAYS;
  const toMs = now.getTime();
  const fromMs = toMs - windowDays * DAY_MS;
  const events = input.ledger.events.filter((event) => inWindow(event, fromMs, toMs));
  const sessions = input.sessions.filter((session) => {
    const at = Date.parse(session.startedAt);
    return Number.isFinite(at) && at >= fromMs && at <= toMs;
  });
  const sessionMinutes = sessions.reduce((sum, session) => sum + Math.max(0, session.durationMs) / 60_000, 0);
  const childUtterances = sessions.reduce((sum, session) => sum + Math.max(0, session.childUtterances), 0);
  const periodBase = countEvents(events, sessions.length, sessionMinutes, childUtterances);
  const sessionDays = sessions.map((session) => localDayKey(session.startedAt));
  const period: ReportPeriod = {
    windowDays,
    from: new Date(fromMs).toISOString(),
    to: now.toISOString(),
    ...periodBase,
    activeDays: new Set([...events.map((event) => localDayKey(event.at)), ...sessionDays]).size,
    evidenceCount: events.length,
  };

  const assessment = buildAssessmentResult(input.ledger, now, input.conceptLabels);
  const states = evaluateKnowledgeStates(deriveLearningEvents(input.ledger), MASTERY_POLICY);
  const stateById = new Map(states.map((state) => [state.conceptId, state]));

  const weakPoints: ReportWeakPoint[] = states
    .filter((state) => state.status === 'needs_review' || state.status === 'developing')
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'needs_review' ? -1 : 1;
      return a.masteryEstimate - b.masteryEstimate || b.evidenceCount - a.evidenceCount || a.conceptId.localeCompare(b.conceptId);
    })
    .slice(0, 3)
    .map((state) => ({
      conceptId: state.conceptId,
      label: labelFor(state.conceptId, input.conceptLabels),
      status: state.status as 'needs_review' | 'developing',
      reason: state.status === 'needs_review'
        ? '最近一次理解/表达证据未命中，当前证据不支持“掌握”。'
        : '已有部分证据，但独立理解尚未达到保守阈值（3 次/2 场景/2 天）。',
      suggestion: state.status === 'needs_review'
        ? '先用短复习活动回看这个概念，再继续新内容；不要把本次表现说成“不会”。'
        : '安排一次同概念复习或练习；继续积累独立理解证据，而不是只增加曝光。',
      evidenceIds: rawEvidenceIds(state.evidenceIds),
      nextReviewAt: state.nextReviewAt,
    }));

  const reviewStates = states
    .filter((state) => Boolean(state.nextReviewAt))
    .sort((a, b) => Date.parse(a.nextReviewAt as string) - Date.parse(b.nextReviewAt as string) || a.conceptId.localeCompare(b.conceptId));
  const dueReviewCount = reviewStates.filter((state) => Date.parse(state.nextReviewAt as string) <= toMs).length;
  const reviews: ReportReviewItem[] = reviewStates
    .slice(0, 5)
    .map((state) => ({
      conceptId: state.conceptId,
      label: labelFor(state.conceptId, input.conceptLabels),
      nextReviewAt: state.nextReviewAt as string,
      due: Date.parse(state.nextReviewAt as string) <= toMs,
      evidenceIds: rawEvidenceIds(state.evidenceIds),
    }));
  const nextSteps: ReportNextStep[] = (input.nextLessonPlan?.steps || []).slice(0, 3).map((step) => ({
    order: step.order,
    stepId: step.stepId,
    title: step.activityTitle,
    activityKey: step.activityKey,
    reason: step.rationale,
    conceptIds: [...step.conceptIds],
    expectedEvidence: [...step.expectedEvidence],
    readiness: step.readiness,
  }));

  const goal = input.goal
    ? {
      goalId: input.goal.goalId,
      title: input.goal.title,
      conceptIds: [...input.goal.conceptIds],
      coveredConceptIds: input.goal.conceptIds.filter((conceptId) => stateById.has(conceptId)),
    }
    : null;

  const caveats = [
    '学习报告由本机证据确定性规则生成，不是医学/发展诊断，不做能力标签；没有证据的结论不会出现。',
    '曝光/播放只代表接触；只有独立理解/表达等证据进入保守阈值。本次报告不修改原始学习事件，也不替代家长和老师观察。',
    `只统计最近 ${windowDays} 天活动；知识状态/复习排期来自本机全部保留证据；不跨设备，上限为核心证据 600 + 曝光 200 + 发声 100。`,
  ];
  if (!nextSteps.length) caveats.push('当前没有可用的下一课计划（可能时间不足、模式受限或无可用活动）；请回到主界面重新生成。');

  return {
    version: LEARNING_REPORT_VERSION,
    schemaVersion: 'yaya-learning-report-v1',
    generatedAt: now.toISOString(),
    windowDays,
    period,
    assessment,
    goal,
    weakPoints,
    reviews,
    dueReviewCount,
    nextSteps,
    evidenceIds: [...new Set(events.map((event) => event.id))],
    caveats,
  };
}
