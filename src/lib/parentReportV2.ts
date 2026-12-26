/**
 * Phase 5 parent-report slice (pure, deterministic, model-free, read-only).
 *
 * This derives a small parent-facing digest from the existing LearningReport
 * and EvidenceSummary. It never reads original audio/transcripts, never calls
 * a model, never adds evidence and never writes LearningEvidence/Mastery.
 */
import type { EvidenceSummary } from './evidence.ts';
import type { KnowledgeStatus } from './learningEvidence.ts';
import type { LearningReport } from './learningReport.ts';

export const PARENT_REPORT_V2_POLICY_VERSION = 'yaya-parent-report-v2-rules-v1';

export interface ParentReportV2Input {
  report: LearningReport;
  evidence: EvidenceSummary;
  generatedAt?: Date | string;
}

export interface ParentReportV2ReadAloud {
  samples: number;
  targetPhraseHeard: number;
  partialTarget: number;
  otherSpeech: number;
  hasClues: boolean;
  summary: string;
  caveat: string;
}

export interface ParentReportV2ConceptClue {
  conceptId: string;
  label: string;
  status: KnowledgeStatus;
  productionEvidenceCount: number;
  comprehensionEvidenceCount: number;
  evidenceCount: number;
  evidenceIds: string[];
  nextReviewAt: string | null;
}

export interface ParentReportV2ReviewFocus {
  conceptId: string;
  label: string;
  nextReviewAt: string;
  due: boolean;
  evidenceCount: number;
}

export interface ParentReportV2 {
  schemaVersion: 'yaya-parent-report-v2';
  policyVersion: typeof PARENT_REPORT_V2_POLICY_VERSION;
  generatedAt: string;
  windowDays: number;
  period: {
    activeDays: number;
    sessionCount: number;
    sessionMinutes: number;
    evidenceCount: number;
    exposureCount: number;
    vocalizationCount: number;
    independentSelectionHits: number;
  };
  statusCounts: Record<KnowledgeStatus, number>;
  readAloud: ParentReportV2ReadAloud;
  expressionClues: ParentReportV2ConceptClue[];
  reviewFocus: ParentReportV2ReviewFocus[];
  nextStep: { title: string; reason: string; expectedEvidence: string[] } | null;
  parentTips: string[];
  caveats: string[];
  evidenceIds: string[];
  readOnly: true;
  writesMastery: false;
  providerCalls: 0;
}

function normalizeGeneratedAt(value: Date | string | undefined, fallback: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return Number.isFinite(Date.parse(fallback)) ? new Date(fallback).toISOString() : new Date(0).toISOString();
}

function readAloudFor(evidence: EvidenceSummary, windowDays: number): ParentReportV2ReadAloud {
  const samples = Math.max(0, evidence.speechSamples);
  const targetPhraseHeard = Math.max(0, evidence.targetSpeechHits);
  const partialTarget = Math.max(0, evidence.partialSpeechHits);
  const otherSpeech = Math.max(0, evidence.otherSpeechSamples);
  const hasClues = samples > 0;
  let summary: string;
  if (!hasClues) {
    summary = `最近 ${windowDays} 天还没有可核对的目标句转写线索；没有记录不等于不会说，也不代表没有开口。`;
  } else {
    const parts = [
      `最近 ${windowDays} 天共 ${samples} 次目标句转写线索：${targetPhraseHeard} 次包含目标文字、${partialTarget} 次部分匹配、${otherSpeech} 次其他语音。`,
    ];
    if (targetPhraseHeard > 0) parts.push('“包含目标文字”只表示本次转写与目标有文字重合，可能受识别影响，不等于发音标准或已经掌握。');
    if (partialTarget > 0) parts.push('“部分匹配”不应当作说错，可能只识别到其中一部分。');
    if (otherSpeech > 0) parts.push('“其他语音”不应当作说错或不会。');
    summary = parts.join('');
  }
  return {
    samples,
    targetPhraseHeard,
    partialTarget,
    otherSpeech,
    hasClues,
    summary,
    caveat: '这只是语音转写与目标句的文字重合计次；不是发音/音素/声调评估，没有保存原始转写或音频。',
  };
}

export function buildParentReportV2(input: ParentReportV2Input): ParentReportV2 {
  const { report, evidence } = input;
  const windowDays = Math.max(1, Math.min(90, Math.round(report.windowDays || 7)));
  const readAloud = readAloudFor(evidence, windowDays);
  const concepts = Array.isArray(report.assessment?.concepts) ? report.assessment.concepts : [];
  const conceptById = new Map(concepts.map((concept) => [concept.conceptId, concept]));

  const expressionClues: ParentReportV2ConceptClue[] = concepts
    .filter((concept) => concept.productionEvidenceCount > 0)
    .sort((left, right) => right.productionEvidenceCount - left.productionEvidenceCount
      || right.comprehensionEvidenceCount - left.comprehensionEvidenceCount
      || left.conceptId.localeCompare(right.conceptId))
    .slice(0, 5)
    .map((concept) => ({
      conceptId: concept.conceptId,
      label: concept.label,
      status: concept.status,
      productionEvidenceCount: concept.productionEvidenceCount,
      comprehensionEvidenceCount: concept.comprehensionEvidenceCount,
      evidenceCount: concept.evidenceCount,
      evidenceIds: [...concept.evidenceIds].slice(0, 12),
      nextReviewAt: concept.nextReviewAt,
    }));

  const reviewFocus: ParentReportV2ReviewFocus[] = (report.reviews || []).slice(0, 3).map((item) => ({
    conceptId: item.conceptId,
    label: item.label,
    nextReviewAt: item.nextReviewAt,
    due: item.due,
    evidenceCount: conceptById.get(item.conceptId)?.evidenceCount ?? item.evidenceIds.length,
  }));

  const firstStep = report.nextSteps?.[0];
  const nextStep = firstStep ? {
    title: firstStep.title,
    reason: firstStep.reason,
    expectedEvidence: [...firstStep.expectedEvidence].slice(0, 8),
  } : null;

  const tips: string[] = [];
  if (!readAloud.hasClues) {
    tips.push('如果孩子愿意，可以先示范一个短词或短句，等待回应；不要求重复或跟读。');
  } else if (readAloud.targetPhraseHeard > 0) {
    tips.push('可以在轻松情境里再听一遍、慢慢说一次；只把这次当作表达线索，不贴“会说/不会说”标签。');
  }
  if (readAloud.partialTarget > 0 || readAloud.otherSpeech > 0) {
    tips.push('可以放慢速度、缩短目标或换一个熟悉情境；不把未命中当失败，也不反复强迫练习。');
  }
  if (reviewFocus.some((item) => item.due)) {
    tips.push('先做一次短复习：优先看已到期的概念；复习结果仍由原有证据规则记录。');
  }
  if (nextStep) tips.push(`当前建议的下一步：${nextStep.title}（来自既有 LessonPlan，不是自动执行）。`);
  tips.push('看状态时优先看证据数量/场景，不把一次表现当长期能力；证据不足时报告留白。');

  const evidenceIds = [...new Set((report.assessment?.evidenceIds || []).map((id) => String(id)))].slice(0, 80);
  return {
    schemaVersion: 'yaya-parent-report-v2',
    policyVersion: PARENT_REPORT_V2_POLICY_VERSION,
    generatedAt: normalizeGeneratedAt(input.generatedAt, report.generatedAt),
    windowDays,
    period: {
      activeDays: Math.max(0, report.period.activeDays),
      sessionCount: Math.max(0, report.period.sessionCount),
      sessionMinutes: Math.max(0, report.period.sessionMinutes),
      evidenceCount: Math.max(0, report.period.evidenceCount),
      exposureCount: Math.max(0, report.period.exposureCount),
      vocalizationCount: Math.max(0, report.period.vocalizationCount),
      independentSelectionHits: Math.max(0, report.period.independentSelectionHits),
    },
    statusCounts: {
      unknown: report.assessment.counts.unknown || 0,
      introduced: report.assessment.counts.introduced || 0,
      developing: report.assessment.counts.developing || 0,
      likely_mastered: report.assessment.counts.likely_mastered || 0,
      needs_review: report.assessment.counts.needs_review || 0,
    },
    readAloud,
    expressionClues,
    reviewFocus,
    nextStep,
    parentTips: [...new Set(tips)].slice(0, 6),
    caveats: [
      '只读取本机现有学习证据与规则报告，不采集新音频/转写，不调用模型，不修改 LearningEvidence/FSRS/Mastery。',
      '所有状态/计数均由既有规则派生；没有证据时留白，不贴“会/不会”“擅长/不擅长”标签，也不做医学/发展诊断。',
      '跟读线索只来自既有 speech_target 的文字重合分级；不是发音评估，不能替代家长和老师观察。',
    ],
    evidenceIds,
    readOnly: true,
    writesMastery: false,
    providerCalls: 0,
  };
}
