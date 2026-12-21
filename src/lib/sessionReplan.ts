import {
  getTeachingStrategy,
  isSupportedReplanStrategy,
  type StrategyActivityType,
  type StrategyTrigger,
  type TeachingStrategyDefinition,
} from './teachingStrategies.ts';

export const SESSION_REPLAN_VERSION = 'yaya-session-replan-v1';

export interface SessionReplanLastOutcome {
  status: 'completed' | 'incomplete' | 'interrupted';
  activityKey?: string | null;
  resultSummary?: string;
}

export interface SessionReplanInput {
  remainingMs?: number;
  lastOutcome?: SessionReplanLastOutcome | null;
  activityKey?: string | null;
  activityType?: StrategyActivityType | null;
  activityTitle?: string | null;
  consecutiveMisses?: number;
  consecutiveHits?: number;
  consecutiveSilences?: number;
  talkFailures?: number;
  parentPaused?: boolean;
  parentSkipped?: boolean;
  networkError?: boolean;
  /** strategyId → 本次会话已使用次数；超过策略 maxRepeats 后不再作为候选。 */
  repeatCounts?: Readonly<Record<string, number>>;
}

export interface SessionReplanCandidate {
  strategyId: string;
  label: string;
  action: TeachingStrategyDefinition['action'];
}

export interface SessionReplanDecision {
  version: typeof SESSION_REPLAN_VERSION;
  action: 'continue' | 'change_strategy' | 'pause' | 'finish';
  strategyId: string | null;
  strategyLabel: string | null;
  activityKey: string | null;
  reasonCodes: string[];
  rationale: string;
  candidateStrategyIds: string[];
  candidates: SessionReplanCandidate[];
  /** 存在多个合法策略候选时，未来只允许模型在这些候选内选择；当前引擎不调用模型。 */
  modelSelectable: boolean;
}

function integer(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function labelFor(strategyId: string | null): string | null {
  return getTeachingStrategy(strategyId)?.label || null;
}

function repeatAllowed(strategy: TeachingStrategyDefinition, repeatCounts: Readonly<Record<string, number>>): boolean {
  if (strategy.maxRepeats <= 0) return false;
  return integer(repeatCounts[strategy.strategyId]) < strategy.maxRepeats;
}

/** 规则首选顺序；只保留 registered + supported + 触发条件/活动类型匹配 + 未超过 maxRepeats 的策略。 */
function changeCandidates(
  trigger: StrategyTrigger,
  activityType: StrategyActivityType | null | undefined,
  repeatCounts: Readonly<Record<string, number>>,
): SessionReplanCandidate[] {
  const preference = activityType === 'live_dialogue'
    ? ['shorten_sentence', 'repeat_same_prompt']
    : activityType
      ? ['show_visual_example', 'guided_choice_2_options', 'switch_to_pointing', 'repeat_same_prompt']
      : ['repeat_same_prompt', 'show_visual_example'];
  const candidates: SessionReplanCandidate[] = [];
  for (const strategyId of preference) {
    const strategy = getTeachingStrategy(strategyId);
    if (!strategy) continue;
    if (!isSupportedReplanStrategy(strategyId, trigger, activityType)) continue;
    if (!repeatAllowed(strategy, repeatCounts)) continue;
    candidates.push({ strategyId: strategy.strategyId, label: strategy.label, action: strategy.action });
  }
  return candidates;
}

function decision(
  action: SessionReplanDecision['action'],
  strategyId: string | null,
  reasonCodes: string[],
  rationale: string,
  candidates: SessionReplanCandidate[] = [],
  activityKey: string | null = null,
): SessionReplanDecision {
  return {
    version: SESSION_REPLAN_VERSION,
    action,
    strategyId,
    strategyLabel: labelFor(strategyId),
    activityKey,
    reasonCodes,
    rationale,
    candidateStrategyIds: candidates.map((candidate) => candidate.strategyId),
    candidates,
    modelSelectable: candidates.length > 1,
  };
}

function pauseDecision(reasonCode: string, rationale: string, activityKey: string | null = null): SessionReplanDecision {
  return decision('pause', 'pause_and_resume', [reasonCode], rationale, [], activityKey);
}

/**
 * 确定性会话重规划规则：先由信号产生合法策略候选，不调用模型、不写证据、不宣布掌握。
 *
 * 优先级：时间不足 → 家长暂停/跳过 → 网络失败 → 连续沉默/talk 失败 → 上次未达标/连续未命中 →
 * 上次中断 → 已达标继续 → 无信号继续。每次最多 1–2 个 supported 策略；重复预算耗尽则暂停。
 */
export function evaluateSessionReplan(input: SessionReplanInput | null | undefined): SessionReplanDecision {
  const safe: SessionReplanInput = input && typeof input === 'object' ? input : {};
  const remainingMs = typeof safe.remainingMs === 'number' && Number.isFinite(safe.remainingMs) ? safe.remainingMs : null;
  const activityType = safe.activityType ?? null;
  const activityKey = typeof safe.activityKey === 'string' && safe.activityKey.trim() ? safe.activityKey.trim().slice(0, 260) : null;
  const activityTitle = typeof safe.activityTitle === 'string' && safe.activityTitle.trim() ? safe.activityTitle.trim().slice(0, 80) : '当前活动';
  const repeatCounts = safe.repeatCounts && typeof safe.repeatCounts === 'object' ? safe.repeatCounts : {};
  const outcome = safe.lastOutcome && typeof safe.lastOutcome === 'object' ? safe.lastOutcome : null;

  if (remainingMs !== null && remainingMs <= 60_000) {
    return decision('finish', 'time-budget-finish', ['time_budget'],
      `剩余时间不足 1 分钟：先温和收尾并保存当前证据，不开启新活动。`, [], activityKey);
  }
  if (safe.parentPaused === true) {
    return pauseDecision('parent_pause', '家长已暂停：立即保留现有证据并停在这里，不自动补位或继续提问。', activityKey);
  }
  if (safe.parentSkipped === true) {
    return pauseDecision('parent_skip', '家长已跳过当前活动：不把跳过当作学习证据，也不自动推进新内容，等待下一次规则重算。', activityKey);
  }
  if (safe.networkError === true) {
    return pauseDecision('network_error', '网络或模型服务失败：暂停本次教学，不伪装成模型已成功回应；恢复后由规则重算。', activityKey);
  }

  const silences = integer(safe.consecutiveSilences);
  const failures = integer(safe.talkFailures);
  if (silences >= 2) {
    const candidates = changeCandidates('silence', activityType, repeatCounts);
    if (candidates.length) {
      return decision('change_strategy', candidates[0].strategyId, ['silence'],
        `${activityTitle} 已连续 ${silences} 次没有回应：改用更轻的“${candidates[0].label}”，减少提问压力或短暂等待；不推断孩子不配合，不强迫继续。`,
        candidates, activityKey);
    }
    return pauseDecision('silence_budget_exhausted', '连续没有回应且轻量重试预算已用完：暂停并请家长决定是否休息，不继续施压。', activityKey);
  }
  if (failures >= 2) {
    const candidates = changeCandidates('talk_failure', activityType, repeatCounts);
    if (candidates.length) {
      return decision('change_strategy', candidates[0].strategyId, ['talk_failure'],
        `连续 ${failures} 次模型/对话失败：改用更稳的“${candidates[0].label}”，不假装模型已经成功回应，也不降低证据标准。`,
        candidates, activityKey);
    }
    return pauseDecision('talk_failure_budget_exhausted', '连续对话失败且轻量策略预算已用完：暂停，避免反复报错打断孩子。', activityKey);
  }

  const misses = integer(safe.consecutiveMisses);
  const incomplete = outcome?.status === 'incomplete' || misses >= 2;
  if (incomplete) {
    const trigger: StrategyTrigger = outcome?.status === 'incomplete' ? 'incomplete' : 'consecutive_misses';
    const candidates = changeCandidates(trigger, activityType, repeatCounts);
    if (candidates.length) {
      return decision('change_strategy', candidates[0].strategyId, outcome?.status === 'incomplete' ? ['incomplete'] : ['consecutive_misses'],
        `上一次在「${activityTitle}」没有全部达标：先改用更轻的“${candidates[0].label}”再试（每次只按策略 maxRepeats 限制），提示后命中不冒充独立理解，也不宣布掌握。`,
        candidates, activityKey);
    }
    return pauseDecision('incomplete_budget_exhausted', '上一次未达标且轻量重试预算已用完：先暂停，请家长决定是否休息或换活动；不继续施压。', activityKey);
  }
  if (outcome?.status === 'interrupted') {
    return pauseDecision('interrupted', '上一活动被提前结束/中断：先暂停并保留已有证据，不自动补位、不把中断当作已掌握。', activityKey);
  }
  if (outcome?.status === 'completed') {
    const hits = integer(safe.consecutiveHits);
    const streak = hits > 1 ? `（连续独立命中 ${hits} 次）` : '';
    return decision('continue', null, ['completed'],
      `上一次在「${activityTitle}」已完成本次教学活动${streak}（按活动完成标准，可能仍含提示后命中）：按当前规则计划继续下一步；一次完成不等于长期掌握，也不自动开启新内容。`, [], activityKey);
  }
  if (integer(safe.consecutiveHits) >= 2) {
    return decision('continue', null, ['consecutive_hits'],
      `连续 ${integer(safe.consecutiveHits)} 次独立命中：可以按计划尝试巩固或新场景，但仍由规则/服务端校验是否允许，不直接宣布掌握。`, [], activityKey);
  }
  return decision('continue', null, ['no_signal'], '还没有足够信号触发重规划：保持当前计划继续，不自动加快或提高难度。', [], activityKey);
}
