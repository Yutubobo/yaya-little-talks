/**
 * A-2b-4c/D-4? live repeat_same_prompt 的可执行资格纯判定。
 * 关键：进入导学/绘本时 live 连接只是 paused 仍 active，active decision 已换；
 * 必须同时匹配当前 live decision 与 live activity/advice 活动，防止拿旧 live 句卡执行 guided 建议。
 */
export interface LiveRepeatEligibility {
  activeKind?: string | null;
  activeDecisionId?: string | null;
  activeActivityKey?: string | null;
  liveActivityKey?: string | null;
  adviceStrategyId?: string | null;
  adviceActivityKey?: string | null;
  realtimeActive: boolean;
  hasLastSentence: boolean;
  usedDecisionId?: string | null;
}

export function canRepeatLiveSentence(input: LiveRepeatEligibility): boolean {
  if (!input || input.realtimeActive !== true || input.hasLastSentence !== true) return false;
  if (input.activeKind !== 'live_dialogue') return false;
  if (!input.activeDecisionId || !input.activeActivityKey) return false;
  if (!input.liveActivityKey || input.activeActivityKey !== input.liveActivityKey) return false;
  if (input.adviceStrategyId !== 'repeat_same_prompt') return false;
  if (input.adviceActivityKey !== input.activeActivityKey) return false;
  if (input.usedDecisionId === input.activeDecisionId) return false;
  return true;
}
