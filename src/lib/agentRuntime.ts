/**
 * V1.0 阶段 C：轻量 Agent 统一任务/结果协议与调度。
 *
 * 诚实边界：
 * - 六类“Agent”是逻辑职责；knowledge_analyst / voice_script / assessment / learning_analyst 是被独立调用、独立校验的规则模块/服务。
 * - Learning Planner 候选选择（ADR 0038）也已包为 hybrid 任务；仅 Teaching Tutor 实时模型仍落在实时辅导服务中（不为了名称一致拆成独立进程/Agent）。
 * - 本运行时不做自由协作/递归委派/投票/黑板；模型只能返回受校验的输出，不能直接写掌握或证据。
 * - 任务日志只在内存保留有限摘要，不写儿童原文、转写、模型输出文本，也不写 localStorage。
 */

export const AGENT_TASK_SCHEMA_VERSION = 1 as const;
export const AGENT_RESULT_SCHEMA_VERSION = 1 as const;
export const AGENT_TASK_LOG_LIMIT = 80;
export const AGENT_TASK_DEFAULT_BUDGET_MS = 3000;

export const AGENT_ROLE_IDS = [
  'learning_planner',
  'knowledge_analyst',
  'teaching_tutor',
  'assessment',
  'learning_analyst',
  'voice_script',
] as const;

export type AgentRoleId = typeof AGENT_ROLE_IDS[number];
export type AgentImplementation = 'orchestrator-service' | 'rule-module' | 'rule-service' | 'model-service';
export type AgentResultMode = 'rule' | 'model' | 'hybrid' | 'service';
export type AgentResultStatus = 'ok' | 'fallback' | 'error';

export interface AgentRoleDescriptor {
  role: AgentRoleId;
  title: string;
  implementation: AgentImplementation;
  implementationLabel: string;
  /** 是否是独立可调用模块（可单独测试/调用），不是“是否真的会调用 LLM”。 */
  callableModule: boolean;
  /** 是否产出既有 AgentRun（当前仅两个规则模板模块）。 */
  producesAgentRun: boolean;
  usesModel: 'none' | 'constrained_choice' | 'realtime_model';
  outputSchema: string;
  modules: readonly string[];
  boundary: string;
  writesCoreState: false;
}

export const AGENT_ROLES: readonly AgentRoleDescriptor[] = [
  {
    role: 'learning_planner',
    title: '学习规划 Agent（逻辑职责）',
    implementation: 'orchestrator-service',
    implementationLabel: 'Orchestrator 服务（规则 + 受限模型候选选择；候选选择经 hybrid AgentTask）',
    callableModule: true,
    producesAgentRun: false,
    usesModel: 'constrained_choice',
    outputSchema: 'TeachingDecision / LessonPlan',
    modules: ['teachingOrchestrator.ts', 'lessonPlan.ts', 'teachingChoice.ts', 'replanChoice.ts', 'plannerAgent.ts'],
    boundary: '完整规划编排仍是 Orchestrator 服务；受限模型候选选择 wrapper（plannerAgent.ts）可独立调用/测试，规则先决定合法候选、模型只能从候选里选（/api/teaching/choose 服务端重验），不改掌握状态。',
    writesCoreState: false,
  },
  {
    role: 'knowledge_analyst',
    title: '知识点分析 Agent',
    implementation: 'rule-module',
    implementationLabel: '规则模板模块（可独立调用，0 次模型调用）',
    callableModule: true,
    producesAgentRun: true,
    usesModel: 'none',
    outputSchema: 'KnowledgeAnalysis',
    modules: ['knowledgeAgents.ts (buildKnowledgeAnalysis / runKnowledgeAgents)'],
    boundary: '只读概念图/课程来源；不写证据、学习状态或掌握；confidence 是来源完整度，不是儿童掌握概率。',
    writesCoreState: false,
  },
  {
    role: 'teaching_tutor',
    title: '教学辅导 Agent（逻辑职责）',
    implementation: 'model-service',
    implementationLabel: '实时模型辅导服务 + 课堂状态机；chat 回合已包装为 AgentTask（非独立 AgentRun）',
    callableModule: true,
    producesAgentRun: false,
    usesModel: 'realtime_model',
    outputSchema: 'TeachingAction / 引导交互（经状态机与证据回调）',
    modules: ['useRealtimeTutor.ts (chat 回合经 tutorAgent.ts)', 'tutorAgent.ts', 'GuidedLesson.tsx', 'GuidedBookReader.tsx', 'ListenAndPoint.tsx', '/api/realtime/*'],
    boundary: 'chat 自由对话回合经 teaching_tutor AgentTask/AgentResult（allowModel、25s 预算、校验、安全回退、内存日志；摘要不含孩子原话）；cards 模式、实时 WebRTC 传输/播放与课堂状态机仍走既有服务；活动完成/证据/outcome 仍由规则与用户操作回写；不直接改掌握。',
    writesCoreState: false,
  },
  {
    role: 'assessment',
    title: '考核评估 Agent（逻辑职责）',
    implementation: 'rule-service',
    implementationLabel: '规则评估服务（纯派生，可独立调用，已接入 AgentTask/AgentResult）',
    callableModule: true,
    producesAgentRun: false,
    usesModel: 'none',
    outputSchema: 'AssessmentResult',
    modules: ['learningReport.ts (buildAssessmentResult)', 'analystAgents.ts (runAssessmentAnalyst)'],
    boundary: '只从 KnowledgeState/证据派生；不写原始事件/知识状态；无模型评分/发音评分；证据不足不判定掌握。',
    writesCoreState: false,
  },
  {
    role: 'learning_analyst',
    title: '学习分析 Agent（逻辑职责）',
    implementation: 'rule-service',
    implementationLabel: '规则学习报告服务（纯派生，可独立调用，已接入 AgentTask/AgentResult）',
    callableModule: true,
    producesAgentRun: false,
    usesModel: 'none',
    outputSchema: 'LearningReport',
    modules: ['learningReport.ts (buildLearningReport)', 'analystAgents.ts (runLearningAnalyst)'],
    boundary: '只读证据/sessions/计划/目标；汇总阶段表现、薄弱点、复习建议与下一步；不修改原始事件。',
    writesCoreState: false,
  },
  {
    role: 'voice_script',
    title: '语音脚本 Agent',
    implementation: 'rule-module',
    implementationLabel: '规则模板模块（可独立调用，0 次模型调用）',
    callableModule: true,
    producesAgentRun: true,
    usesModel: 'none',
    outputSchema: 'VoiceScript[]',
    modules: ['knowledgeAgents.ts (buildVoiceScripts / runKnowledgeAgents)'],
    boundary: '只把 KnowledgeAnalysis 拆成可朗读分段；不改知识结论/来源，不决定教学或掌握。',
    writesCoreState: false,
  },
];

export function getAgentRole(role: string): AgentRoleDescriptor | null {
  return AGENT_ROLES.find((item) => item.role === role) ?? null;
}

function fnv1a(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, '0')}`;
}

function uniqueStrings(values: readonly string[] | undefined, max: number, maxLength = 260): string[] {
  return [...new Set((values ?? []).filter((value) => typeof value === 'string' && value.trim()).map((value) => value.slice(0, maxLength)))].slice(0, max);
}

export interface AgentTask {
  schemaVersion: typeof AGENT_TASK_SCHEMA_VERSION;
  taskId: string;
  role: AgentRoleId;
  action: string;
  createdAt: string;
  inputHash: string;
  inputSummary: string;
  evidenceIds: string[];
  sourceRefKeys: string[];
  budgetMs: number;
  maxAttempts: number;
  allowModel: boolean;
}

export interface CreateAgentTaskInput {
  role: AgentRoleId;
  action: string;
  inputHash?: string;
  inputSummary?: string;
  evidenceIds?: readonly string[];
  sourceRefKeys?: readonly string[];
  budgetMs?: number;
  maxAttempts?: number;
  allowModel?: boolean;
  nowMs?: number;
  taskId?: string;
}

export function createAgentTask(input: CreateAgentTaskInput): AgentTask {
  const descriptor = getAgentRole(input.role);
  if (!descriptor) throw new Error('unknown_agent_role');
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const action = String(input.action || 'run').trim().slice(0, 80) || 'run';
  const evidenceIds = uniqueStrings(input.evidenceIds, 120);
  const sourceRefKeys = uniqueStrings(input.sourceRefKeys, 80);
  const inputHash = (input.inputHash || fnv1a({ role: input.role, action, evidenceIds, sourceRefKeys, summary: input.inputSummary || '' })).slice(0, 160);
  const budgetMs = typeof input.budgetMs === 'number' && Number.isFinite(input.budgetMs)
    ? Math.max(10, Math.min(60_000, Math.round(input.budgetMs)))
    : AGENT_TASK_DEFAULT_BUDGET_MS;
  const maxAttempts = typeof input.maxAttempts === 'number' && Number.isFinite(input.maxAttempts)
    ? Math.max(1, Math.min(3, Math.round(input.maxAttempts)))
    : 1;
  const allowModel = input.allowModel === true && descriptor.usesModel !== 'none';
  return {
    schemaVersion: AGENT_TASK_SCHEMA_VERSION,
    taskId: (input.taskId || `agenttask:${input.role}:${inputHash}:${nowMs.toString(36)}`).slice(0, 260),
    role: input.role,
    action,
    createdAt: new Date(nowMs).toISOString(),
    inputHash,
    inputSummary: (input.inputSummary || action).slice(0, 160),
    evidenceIds,
    sourceRefKeys,
    budgetMs,
    maxAttempts,
    allowModel,
  };
}

export interface AgentTaskValidation {
  validator: string;
  ok: boolean;
  errors: string[];
}

export interface AgentResult<TOutput = unknown> {
  schemaVersion: typeof AGENT_RESULT_SCHEMA_VERSION;
  taskId: string;
  role: AgentRoleId;
  status: AgentResultStatus;
  mode: AgentResultMode;
  output: TOutput | null;
  errorCode: string | null;
  errorMessage: string | null;
  attempts: number;
  durationMs: number;
  fallbackUsed: boolean;
  validation: AgentTaskValidation;
  evidenceIds: string[];
  sourceRefKeys: string[];
  startedAt: string;
  finishedAt: string;
}

export interface AgentTaskLogEntry {
  taskId: string;
  role: AgentRoleId;
  action: string;
  status: AgentResultStatus;
  mode: AgentResultMode;
  attempts: number;
  durationMs: number;
  fallbackUsed: boolean;
  errorCode: string | null;
  evidenceIds: string[];
  sourceRefCount: number;
  startedAt: string;
}

const agentTaskLog: AgentTaskLogEntry[] = [];

/** 内存诊断日志：仅摘要/关联 ID；不存输入/输出文本、儿童原文/转写；不落 localStorage。 */
export function recordAgentTaskResult(task: AgentTask, result: AgentResult): void {
  agentTaskLog.push({
    taskId: result.taskId,
    role: task.role,
    action: task.action,
    status: result.status,
    mode: result.mode,
    attempts: result.attempts,
    durationMs: result.durationMs,
    fallbackUsed: result.fallbackUsed,
    errorCode: result.errorCode,
    evidenceIds: result.evidenceIds.slice(0, 20),
    sourceRefCount: result.sourceRefKeys.length,
    startedAt: result.startedAt,
  });
  if (agentTaskLog.length > AGENT_TASK_LOG_LIMIT) agentTaskLog.splice(0, agentTaskLog.length - AGENT_TASK_LOG_LIMIT);
}

export function getAgentTaskLog(): readonly AgentTaskLogEntry[] {
  return [...agentTaskLog];
}

export function clearAgentTaskLog(): void {
  agentTaskLog.length = 0;
}

function safeMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 120);
  return String(error).slice(0, 120);
}

function elapsed(startedMs: number): number {
  return Math.max(0, Date.now() - startedMs);
}

interface FinalizeInput<TOutput> {
  task: AgentTask;
  startedAt: string;
  startedMs: number;
  status: AgentResultStatus;
  mode: AgentResultMode;
  output: TOutput | null;
  attempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  fallbackUsed: boolean;
  validation: AgentTaskValidation;
  recordLog: boolean;
}

function finalize<TOutput>(input: FinalizeInput<TOutput>): AgentResult<TOutput> {
  const result: AgentResult<TOutput> = {
    schemaVersion: AGENT_RESULT_SCHEMA_VERSION,
    taskId: input.task.taskId,
    role: input.task.role,
    status: input.status,
    mode: input.mode,
    output: input.output,
    errorCode: input.errorCode,
    errorMessage: input.errorMessage,
    attempts: input.attempts,
    durationMs: elapsed(input.startedMs),
    fallbackUsed: input.fallbackUsed,
    validation: input.validation,
    evidenceIds: [...input.task.evidenceIds],
    sourceRefKeys: [...input.task.sourceRefKeys],
    startedAt: input.startedAt,
    finishedAt: new Date().toISOString(),
  };
  if (input.recordLog) recordAgentTaskResult(input.task, result);
  return result;
}

export interface AgentValidationResult {
  ok: boolean;
  errors: string[];
}

export interface ExecuteRuleAgentTaskOptions<TInput, TOutput> {
  task: AgentTask;
  input: TInput;
  execute: (input: TInput) => TOutput;
  validate: (output: unknown) => AgentValidationResult;
  validatorName: string;
  fallback?: (input: TInput) => TOutput | null;
  validateFallback?: (output: unknown) => AgentValidationResult;
  recordLog?: boolean;
}

/**
 * 同步规则模块执行：只用于无模型、纯本地、确定性的规则 Agent（Knowledge Analyst / Voice Script）。
 * 不能抢占同步函数，但会测量耗时、检查预算（超预算记 error/budget_exceeded）、校验输出、支持一次规则回退。
 */
export function executeRuleAgentTaskSync<TInput, TOutput>(
  options: ExecuteRuleAgentTaskOptions<TInput, TOutput>,
): AgentResult<TOutput> {
  const { task, input } = options;
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const recordLog = options.recordLog !== false;
  const validatorName = options.validatorName;
  const maxAttempts = Math.max(1, Math.min(3, task.maxAttempts));
  let attempts = 0;
  let lastErrorCode: string | null = null;
  let lastErrorMessage: string | null = null;
  let lastValidation: AgentTaskValidation = { validator: validatorName, ok: false, errors: [] };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    if (elapsed(startedMs) > task.budgetMs) {
      lastErrorCode = 'budget_exceeded';
      lastErrorMessage = 'rule task exceeded its budget';
      break;
    }
    try {
      const output = options.execute(input);
      if (elapsed(startedMs) > task.budgetMs) {
        lastErrorCode = 'budget_exceeded';
        lastErrorMessage = 'rule task exceeded its budget';
        continue;
      }
      if (output === null || output === undefined) {
        lastErrorCode = 'invalid_output';
        lastErrorMessage = 'empty output';
        lastValidation = { validator: validatorName, ok: false, errors: ['empty output'] };
        continue;
      }
      const validation = options.validate(output);
      lastValidation = { validator: validatorName, ok: validation.ok, errors: validation.errors.slice(0, 20) };
      if (!validation.ok) {
        lastErrorCode = 'invalid_output';
        lastErrorMessage = validation.errors.join('; ').slice(0, 120) || 'invalid_output';
        continue;
      }
      return finalize({
        task, startedAt, startedMs, status: 'ok', mode: 'rule', output, attempts,
        errorCode: null, errorMessage: null, fallbackUsed: false, validation: lastValidation, recordLog,
      });
    } catch (error) {
      lastErrorCode = 'execution_error';
      lastErrorMessage = safeMessage(error);
    }
  }

  if (options.fallback) {
    try {
      const fallbackOutput = options.fallback(input);
      if (fallbackOutput !== null && fallbackOutput !== undefined) {
        const fallbackValidation = (options.validateFallback || options.validate)(fallbackOutput);
        if (fallbackValidation.ok) {
          return finalize({
            task, startedAt, startedMs, status: 'fallback', mode: 'rule', output: fallbackOutput, attempts,
            errorCode: lastErrorCode, errorMessage: lastErrorMessage, fallbackUsed: true,
            validation: { validator: validatorName, ok: true, errors: [] }, recordLog,
          });
        }
        lastErrorCode = 'fallback_invalid';
        lastErrorMessage = fallbackValidation.errors.join('; ').slice(0, 120) || 'fallback_invalid';
      }
    } catch (error) {
      lastErrorCode = 'fallback_failed';
      lastErrorMessage = safeMessage(error);
    }
  }

  return finalize<TOutput>({
    task, startedAt, startedMs, status: 'error', mode: 'rule', output: null, attempts,
    errorCode: lastErrorCode || 'error', errorMessage: lastErrorMessage,
    fallbackUsed: false, validation: lastValidation, recordLog,
  });
}

export class AgentTaskTimeoutError extends Error {
  constructor() {
    super('agent task timed out');
    this.name = 'AgentTaskTimeoutError';
  }
}

export interface ExecuteAgentTaskOptions<TInput, TOutput> {
  task: AgentTask;
  input: TInput;
  /** 模型/异步执行器；应尊重 context.signal（超时会 abort），runtime 也会用 Promise.race 硬超时。 */
  execute: (input: TInput, context: { attempt: number; signal: AbortSignal }) => Promise<TOutput> | TOutput;
  validate: (output: unknown) => AgentValidationResult;
  validatorName: string;
  /** 失败时回退到既有规则/安全输出（必须校验通过；fallbackUsed=true，mode='rule'）。 */
  fallback?: (input: TInput) => Promise<TOutput | null> | TOutput | null;
  validateFallback?: (output: unknown) => AgentValidationResult;
  mode?: AgentResultMode;
  recordLog?: boolean;
}

/**
 * 异步任务执行（模型/混合候选选择/未来受控模型模板）：
 * - 每次尝试受 task.budgetMs 剩余预算的硬超时约束（AbortSignal + Promise.race）；
 * - 输出必须通过校验；校验失败/超时/异常按 maxAttempts 重试（最多 3）；
 * - 全部失败时只允许规则/安全回退；回退也必须校验；
 * - 不会让模型输出直接写状态；调用方决定是否接受 result.output（本函数不写业务状态）。
 */
export async function executeAgentTask<TInput, TOutput>(
  options: ExecuteAgentTaskOptions<TInput, TOutput>,
): Promise<AgentResult<TOutput>> {
  const { task, input } = options;
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const recordLog = options.recordLog !== false;
  const validatorName = options.validatorName;
  const defaultMode: AgentResultMode = options.mode || (task.allowModel ? 'model' : 'rule');
  const maxAttempts = Math.max(1, Math.min(3, task.maxAttempts));
  let attempts = 0;
  let lastErrorCode: string | null = null;
  let lastErrorMessage: string | null = null;
  let lastValidation: AgentTaskValidation = { validator: validatorName, ok: false, errors: [] };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    const remainingMs = task.budgetMs - elapsed(startedMs);
    if (remainingMs <= 0) {
      lastErrorCode = 'budget_exhausted';
      lastErrorMessage = 'agent task budget exhausted';
      break;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const execution = Promise.resolve().then(() => options.execute(input, { attempt, signal: controller.signal }));
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new AgentTaskTimeoutError());
        }, remainingMs);
      });
      const output = await Promise.race([execution, timeout]);
      if (output === null || output === undefined) {
        lastErrorCode = 'invalid_output';
        lastErrorMessage = 'empty output';
        lastValidation = { validator: validatorName, ok: false, errors: ['empty output'] };
        continue;
      }
      const validation = options.validate(output);
      lastValidation = { validator: validatorName, ok: validation.ok, errors: validation.errors.slice(0, 20) };
      if (!validation.ok) {
        lastErrorCode = 'invalid_output';
        lastErrorMessage = validation.errors.join('; ').slice(0, 120) || 'invalid_output';
        continue;
      }
      return finalize({
        task, startedAt, startedMs, status: 'ok', mode: defaultMode, output, attempts,
        errorCode: null, errorMessage: null, fallbackUsed: false, validation: lastValidation, recordLog,
      });
    } catch (error) {
      lastErrorCode = error instanceof AgentTaskTimeoutError ? 'timeout' : 'execution_error';
      lastErrorMessage = safeMessage(error);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (options.fallback) {
    try {
      const fallbackOutput = await options.fallback(input);
      if (fallbackOutput !== null && fallbackOutput !== undefined) {
        const fallbackValidation = (options.validateFallback || options.validate)(fallbackOutput);
        if (fallbackValidation.ok) {
          return finalize({
            task, startedAt, startedMs, status: 'fallback', mode: 'rule', output: fallbackOutput, attempts,
            errorCode: lastErrorCode, errorMessage: lastErrorMessage, fallbackUsed: true,
            validation: { validator: validatorName, ok: true, errors: [] }, recordLog,
          });
        }
        lastErrorCode = 'fallback_invalid';
        lastErrorMessage = fallbackValidation.errors.join('; ').slice(0, 120) || 'fallback_invalid';
      }
    } catch (error) {
      lastErrorCode = 'fallback_failed';
      lastErrorMessage = safeMessage(error);
    }
  }

  return finalize<TOutput>({
    task, startedAt, startedMs, status: 'error', mode: defaultMode, output: null, attempts,
    errorCode: lastErrorCode || 'error', errorMessage: lastErrorMessage,
    fallbackUsed: false, validation: lastValidation, recordLog,
  });
}
