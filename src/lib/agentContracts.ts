export const AGENT_RUN_SCHEMA_VERSION = 1 as const;
export const AGENT_PROMPT_VERSIONS = {
  knowledge_analyst: 'yaya-knowledge-analyst-prompt-v1',
  voice_script: 'yaya-voice-script-prompt-v1',
} as const;
export const RULE_TEMPLATE_MODEL_VERSION = 'rule-template-v1' as const;

export type AgentId = keyof typeof AGENT_PROMPT_VERSIONS;
export type AgentRunStatus = 'ok' | 'error';
export type AgentRunMode = 'rule-template' | 'model';

export interface AgentRun {
  agentRunId: string;
  agent: AgentId;
  conceptId: string | null;
  status: AgentRunStatus;
  mode: AgentRunMode;
  modelVersion: string;
  promptVersion: string;
  schemaVersion: number;
  inputHash: string;
  sourceRefKeys: string[];
  confidence: number | null;
  startedAt: string;
  durationMs: number;
  error?: string;
}

export interface AgentRunInput {
  agent: AgentId;
  conceptId: string | null;
  status?: AgentRunStatus;
  mode?: AgentRunMode;
  modelVersion?: string;
  promptVersion?: string;
  schemaVersion: number;
  inputHash: string;
  sourceRefKeys?: string[];
  confidence?: number | null;
  nowMs?: number;
  durationMs?: number;
  error?: string;
}

export function buildAgentRun(input: AgentRunInput): AgentRun {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const startedAt = new Date(nowMs).toISOString();
  const promptVersion = input.promptVersion || AGENT_PROMPT_VERSIONS[input.agent];
  const mode = input.mode || 'rule-template';
  const modelVersion = input.modelVersion || RULE_TEMPLATE_MODEL_VERSION;
  const sourceRefKeys = [...new Set(input.sourceRefKeys || [])].slice(0, 80);
  return {
    agentRunId: `agentrun:${input.agent}:${input.inputHash}:${nowMs.toString(36)}`,
    agent: input.agent,
    conceptId: input.conceptId,
    status: input.status || 'ok',
    mode,
    modelVersion,
    promptVersion,
    schemaVersion: input.schemaVersion,
    inputHash: input.inputHash,
    sourceRefKeys,
    confidence: typeof input.confidence === 'number' && Number.isFinite(input.confidence)
      ? Math.max(0, Math.min(1, input.confidence))
      : null,
    startedAt,
    durationMs: typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.round(input.durationMs)
      : 0,
    ...(input.error ? { error: input.error.slice(0, 200) } : {}),
  };
}

export function validateAgentRun(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['AgentRun 不是对象'] };
  const run = input as Partial<AgentRun>;
  if (typeof run.agentRunId !== 'string' || !run.agentRunId) errors.push('缺少 agentRunId');
  if (!run.agent || !['knowledge_analyst', 'voice_script'].includes(run.agent)) errors.push('agent 不支持');
  if (!run.status || !['ok', 'error'].includes(run.status)) errors.push('status 不支持');
  if (!run.mode || !['rule-template', 'model'].includes(run.mode)) errors.push('mode 不支持');
  if (typeof run.modelVersion !== 'string' || !run.modelVersion) errors.push('缺少 modelVersion');
  if (typeof run.promptVersion !== 'string' || !run.promptVersion) errors.push('缺少 promptVersion');
  if (run.agent && run.promptVersion && AGENT_PROMPT_VERSIONS[run.agent] !== run.promptVersion) errors.push('promptVersion 与 agent 不匹配');
  if (run.mode === 'rule-template' && run.modelVersion !== RULE_TEMPLATE_MODEL_VERSION) errors.push('rule-template 的 modelVersion 不正确');
  if (!Number.isInteger(run.schemaVersion) || (run.schemaVersion as number) < 1) errors.push('schemaVersion 不正确');
  if (typeof run.inputHash !== 'string' || !run.inputHash) errors.push('缺少 inputHash');
  if (!Array.isArray(run.sourceRefKeys) || run.sourceRefKeys.some((key) => typeof key !== 'string')) errors.push('sourceRefKeys 格式错误');
  else if (run.status === 'ok' && run.sourceRefKeys.length === 0) errors.push('ok 的 AgentRun 必须有来源');
  if (run.confidence !== null && (typeof run.confidence !== 'number' || run.confidence < 0 || run.confidence > 1)) errors.push('confidence 越界');
  if (typeof run.startedAt !== 'string' || Number.isNaN(Date.parse(run.startedAt))) errors.push('startedAt 无效');
  if (typeof run.durationMs !== 'number' || run.durationMs < 0) errors.push('durationMs 无效');
  if (run.agentRunId && run.inputHash && run.startedAt === '') errors.push('agentRunId 无效');
  return { ok: errors.length === 0, errors };
}
