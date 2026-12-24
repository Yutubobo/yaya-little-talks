import {
  createAgentTask,
  executeAgentTask,
  type AgentResult,
  type AgentTask,
} from './agentRuntime.ts';
import type { TalkResult, TalkState } from './types.ts';

/**
 * Teaching Tutor 的自由对话（默认 LIVE_MODE=chat）回合包装。
 *
 * 边界：
 * - 只把「一次 /api/talk 自由对话回合」纳入统一 AgentTask/AgentResult（角色 teaching_tutor，
 *   action=chat_turn，allowModel=true）；请求仍经服务端代理，输出仍经校验/回退后才交给状态机朗读。
 * - 实时 WebRTC 传输、语音播放、课堂状态机与句卡模式（LIVE_MODE=cards）仍走既有服务路径，
 *   不把它们伪装成已迁移的 AgentTask。
 * - 任务摘要与日志不包含孩子原话、音频或视频；输入只保留“free_chat_turn”摘要。
 */
const TALK_STATES: readonly TalkState[] = ['model', 'wait', 'recast', 'next'];

export interface TutorTalkAgentOptions {
  /** 执行一次 /api/talk 请求（应走服务端代理；收到 signal 时应中止 fetch）。 */
  request: (signal: AbortSignal) => Promise<unknown>;
  /** 失败时的安全回退（必须通过校验）。 */
  fallback: TalkResult;
  budgetMs?: number;
  maxAttempts?: number;
}

export interface TutorTalkAgentRun {
  result: TalkResult;
  taskResult: AgentResult<TalkResult>;
  task: AgentTask;
}

export function validateTutorTalkOutput(output: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!output || typeof output !== 'object') return { ok: false, errors: ['output_not_object'] };
  const value = output as Partial<TalkResult>;
  if (typeof value.en !== 'string' || !value.en.trim()) errors.push('en_required');
  if (typeof value.zh !== 'string' || !value.zh.trim()) errors.push('zh_required');
  if (typeof value.state !== 'string' || !TALK_STATES.includes(value.state as TalkState)) errors.push('state_invalid');
  return { ok: errors.length === 0, errors };
}

export async function runTutorTalkAgentTask(options: TutorTalkAgentOptions): Promise<TutorTalkAgentRun> {
  const task = createAgentTask({
    role: 'teaching_tutor',
    action: 'chat_turn',
    inputSummary: 'free_chat_turn',
    evidenceIds: [],
    sourceRefKeys: [],
    budgetMs: options.budgetMs ?? 25_000,
    maxAttempts: options.maxAttempts ?? 1,
    allowModel: true,
  });
  const taskResult = await executeAgentTask<null, TalkResult>({
    task,
    input: null,
    execute: async (_input, context) => (await options.request(context.signal)) as TalkResult,
    validate: validateTutorTalkOutput,
    validatorName: 'tutor_talk_result_v1',
    fallback: () => options.fallback,
    validateFallback: validateTutorTalkOutput,
    mode: 'hybrid',
  });
  return {
    result: taskResult.output ?? options.fallback,
    taskResult,
    task,
  };
}
