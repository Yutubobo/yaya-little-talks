import {
  createAgentTask,
  executeAgentTask,
  type AgentResult,
  type AgentTask,
} from './agentRuntime.ts';
import {
  TEACHING_CHOICE_TIMEOUT_MS,
  chooseTeachingDecision,
  fallbackTeachingChoice,
  type ChooseTeachingDecisionOptions,
  type TeachingChoiceOutcome,
} from './teachingChoice.ts';
import type { TeachingCandidate } from './teachingOrchestrator.ts';

/**
 * V1.0 C 残余：Learning Planner 的受限模型候选选择接入统一 AgentTask/AgentResult。
 *
 * 诚实边界：
 * - 模型仍只能从规则生成的合法候选（candidateId 白名单）里选；服务端 /api/teaching/choose 重验，
 *   prompt 只描述候选/课程上下文，不把儿童原文交给模型；不改掌握/证据。
 * - 既有 7s 超时/网络失败/非法响应 → 规则首选 c1 回退语义保持不变；本模块只是外层任务协议、
 *   预算硬超时、AbortSignal、输出校验、内存摘要日志与统一 AgentResult（不新增持久化）。
 * - 成功结果 mode='hybrid'（规则候选 + 受限模型选择，内部失败会回退 c1）；runtime 级失败才
 *   fallbackUsed=true/mode='rule'。候选≤1、未配置等既有短路在调用方，不产生模型任务。
 */

export interface PlannerChoiceRun {
  outcome: TeachingChoiceOutcome;
  taskResult: AgentResult<TeachingChoiceOutcome>;
  task: AgentTask;
}

export function validateTeachingChoiceOutcome(
  output: unknown,
  candidates: readonly TeachingCandidate[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!output || typeof output !== 'object' || Array.isArray(output)) return { ok: false, errors: ['TeachingChoiceOutcome 不是对象'] };
  const value = output as Partial<TeachingChoiceOutcome>;
  const selection = value.selection;
  const decision = value.decision;
  const candidateIds = candidates.map((candidate) => candidate.candidateId);
  if (!selection || typeof selection !== 'object') errors.push('selection 缺失');
  if (!decision || typeof decision !== 'object') errors.push('decision 缺失');
  if (selection) {
    if (!['model', 'rule-only', 'fallback'].includes(String(selection.mode))) errors.push('selection.mode 不支持');
    if (!Array.isArray(selection.candidateIds) || selection.candidateIds.length !== candidateIds.length
      || selection.candidateIds.some((id, index) => id !== candidateIds[index])) errors.push('selection.candidateIds 与候选不一致');
    const chosen = candidates.find((candidate) => candidate.candidateId === selection.chosenCandidateId);
    if (!chosen) errors.push('chosenCandidateId 不在候选白名单');
    else if (decision && decision !== chosen.decision) errors.push('decision 与所选候选不一致');
  }
  return { ok: errors.length === 0, errors };
}

/** 把 /api/teaching/choose 的受限模型选择包装为 learning_planner 的 hybrid 任务（一次尝试 + 规则回退 c1）。 */
export async function runPlannerTeachingChoice(
  options: Omit<ChooseTeachingDecisionOptions, 'signal'>,
): Promise<PlannerChoiceRun> {
  const candidates = options.candidates;
  const candidateIds = candidates.map((candidate) => candidate.candidateId);
  const timeoutMs = Math.max(1, options.timeoutMs ?? TEACHING_CHOICE_TIMEOUT_MS);
  const budgetMs = Math.max(1000, Math.min(60_000, timeoutMs + 500));
  const task = createAgentTask({
    role: 'learning_planner',
    action: 'choose_teaching_decision',
    inputSummary: `teaching_choice candidates=${candidates.length} ageMonths=${options.ageMonths}`,
    sourceRefKeys: candidateIds.map((id) => `teaching-candidate:${id}`).slice(0, 80),
    budgetMs,
    maxAttempts: 1,
    allowModel: true,
  });
  const validate = (output: unknown) => validateTeachingChoiceOutcome(output, candidates);
  const taskResult = await executeAgentTask({
    task,
    input: options,
    execute: async (input, context) => chooseTeachingDecision({
      ...input,
      timeoutMs: Math.max(1, Math.min(timeoutMs, budgetMs - 100)),
      signal: context.signal,
    }),
    validate,
    validatorName: 'teaching_choice_outcome_v1',
    fallback: () => fallbackTeachingChoice(candidates, 'agent_task_failed'),
    validateFallback: validate,
    mode: 'hybrid',
  });
  return {
    outcome: taskResult.output ?? fallbackTeachingChoice(candidates, 'agent_task_error'),
    taskResult,
    task,
  };
}
