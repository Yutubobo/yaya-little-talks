import {
  createAgentTask,
  executeRuleAgentTaskSync,
  type AgentResult,
} from './agentRuntime.ts';
import {
  LEARNING_REPORT_VERSION,
  buildAssessmentResult,
  buildLearningReport,
  type AssessmentResult,
  type LearningReport,
  type LearningReportInput,
} from './learningReport.ts';
import type { EvidenceLedger } from './evidence.ts';

/**
 * V1.0 C 残余：Assessment / Learning Analyst 规则服务接入统一 AgentTask/AgentResult。
 *
 * 诚实边界：
 * - 两个模块是**纯确定性规则派生**（无模型、无网络、不写证据/掌握），只是把既有
 *   buildAssessmentResult / buildLearningReport 包进统一任务协议，产出可诊断的
 *   AgentResult 与内存任务日志；不改变输出、不新增持久化。
 * - 不是“自主 LLM Agent”；不调用其它 Agent；不递归委派；不写核心状态。
 * - 日志只保留 role/action/status/evidenceIds 等摘要，不记录儿童原文或报告全文。
 */

const ANALYST_SOURCE_REF_KEYS = ['evidence-ledger:local', 'policy:yaya-learning-policy-v1'] as const;

function ledgerEvidenceIds(ledger: EvidenceLedger): string[] {
  return ledger.events.slice(-120).map((event) => event.id);
}

function validation(errors: string[]): { ok: boolean; errors: string[] } {
  return { ok: errors.length === 0, errors };
}

export function validateAssessmentResult(output: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!output || typeof output !== 'object' || Array.isArray(output)) return validation(['AssessmentResult 不是对象']);
  const value = output as Partial<AssessmentResult>;
  if (value.schemaVersion !== 'yaya-assessment-v1') errors.push('schemaVersion 不正确');
  if (value.version !== LEARNING_REPORT_VERSION) errors.push('version 不正确');
  if (typeof value.generatedAt !== 'string' || Number.isNaN(Date.parse(value.generatedAt))) errors.push('generatedAt 无效');
  if (!Array.isArray(value.concepts)) errors.push('concepts 不是数组');
  if (!value.counts || typeof value.counts !== 'object') errors.push('counts 不是对象');
  if (!Array.isArray(value.evidenceIds)) errors.push('evidenceIds 不是数组');
  if (!Array.isArray(value.caveats) || value.caveats.length === 0) errors.push('caveats 缺失');
  return validation(errors);
}

export function validateLearningReport(output: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!output || typeof output !== 'object' || Array.isArray(output)) return validation(['LearningReport 不是对象']);
  const value = output as Partial<LearningReport>;
  if (value.schemaVersion !== 'yaya-learning-report-v1') errors.push('schemaVersion 不正确');
  if (value.version !== LEARNING_REPORT_VERSION) errors.push('version 不正确');
  if (typeof value.generatedAt !== 'string' || Number.isNaN(Date.parse(value.generatedAt))) errors.push('generatedAt 无效');
  if (!value.assessment || typeof value.assessment !== 'object') errors.push('assessment 缺失');
  else errors.push(...validateAssessmentResult(value.assessment).errors);
  if (!value.period || typeof value.period !== 'object') errors.push('period 缺失');
  if (!Array.isArray(value.weakPoints)) errors.push('weakPoints 不是数组');
  if (!Array.isArray(value.reviews)) errors.push('reviews 不是数组');
  if (!Array.isArray(value.nextSteps)) errors.push('nextSteps 不是数组');
  if (!Array.isArray(value.evidenceIds)) errors.push('evidenceIds 不是数组');
  if (!Array.isArray(value.caveats) || value.caveats.length === 0) errors.push('caveats 缺失');
  return validation(errors);
}

export interface AssessmentAnalystRun {
  assessment: AssessmentResult;
  taskResult: AgentResult<AssessmentResult>;
}

/** 规则考核评估：只从证据账本派生，结果与 buildAssessmentResult 完全一致。 */
export function runAssessmentAnalyst(input: {
  ledger: EvidenceLedger;
  now?: Date;
  conceptLabels?: Readonly<Record<string, string>>;
}): AssessmentAnalystRun {
  const now = input.now ?? new Date();
  const task = createAgentTask({
    role: 'assessment',
    action: 'build_assessment_result',
    inputSummary: `assessment ledgerEvents=${input.ledger.events.length}`,
    evidenceIds: ledgerEvidenceIds(input.ledger),
    sourceRefKeys: ANALYST_SOURCE_REF_KEYS,
    budgetMs: 1000,
    maxAttempts: 1,
    allowModel: false,
  });
  const taskResult = executeRuleAgentTaskSync({
    task,
    input: { ledger: input.ledger, now, conceptLabels: input.conceptLabels },
    execute: ({ ledger, now: at, conceptLabels }) => buildAssessmentResult(ledger, at, conceptLabels),
    fallback: ({ ledger, now: at, conceptLabels }) => buildAssessmentResult(ledger, at, conceptLabels),
    validate: validateAssessmentResult,
    validatorName: 'assessment_result_v1',
  });
  if (!taskResult.output) throw new Error(taskResult.errorMessage || 'assessment task failed');
  return { assessment: taskResult.output, taskResult };
}

export interface LearningAnalystRun {
  report: LearningReport;
  assessment: AssessmentResult;
  taskResults: [AgentResult<AssessmentResult>, AgentResult<LearningReport>];
}

/** 规则学习分析：评估 + 报告两次规则 AgentTask，结果分别与纯函数完全一致。 */
export function runLearningAnalyst(input: LearningReportInput): LearningAnalystRun {
  const now = input.now ?? new Date();
  const assessmentRun = runAssessmentAnalyst({
    ledger: input.ledger,
    now,
    conceptLabels: input.conceptLabels,
  });
  const windowDays = Number.isFinite(input.windowDays) && (input.windowDays as number) > 0
    ? Math.max(1, Math.min(90, Math.round(input.windowDays as number)))
    : 7;
  const reportTask = createAgentTask({
    role: 'learning_analyst',
    action: 'build_learning_report',
    inputSummary: `learning_report ledgerEvents=${input.ledger.events.length} sessions=${input.sessions.length} windowDays=${windowDays}`,
    evidenceIds: ledgerEvidenceIds(input.ledger),
    sourceRefKeys: [...ANALYST_SOURCE_REF_KEYS, 'lesson-plan:next'],
    budgetMs: 2000,
    maxAttempts: 1,
    allowModel: false,
  });
  const reportResult = executeRuleAgentTaskSync({
    task: reportTask,
    // 固定同一次 now：否则不传 now 时 report 内部会重新取时间，导致 assessment 与 report.assessment.generatedAt 不一致。
    input: { ...input, now },
    execute: (reportInput) => buildLearningReport(reportInput),
    fallback: (reportInput) => buildLearningReport(reportInput),
    validate: validateLearningReport,
    validatorName: 'learning_report_v1',
  });
  if (!reportResult.output) throw new Error(reportResult.errorMessage || 'learning analyst task failed');
  return {
    report: reportResult.output,
    assessment: assessmentRun.assessment,
    taskResults: [assessmentRun.taskResult, reportResult],
  };
}
