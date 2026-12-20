import type { TeachingAction } from './teachingOrchestrator.ts';
import type { LearningEventType } from './learningEvidence.ts';
import type { CourseActivityRef } from './coursePackage.ts';

export const TEACHING_STRATEGIES_VERSION = 'yaya-teaching-strategies-v1';

export type StrategyActivityType = CourseActivityRef['activity']['type'];
export type StrategyTrigger =
  | 'natural'
  | 'review'
  | 'time_budget'
  | 'no_content'
  | 'incomplete'
  | 'consecutive_misses'
  | 'silence'
  | 'talk_failure'
  | 'network_error'
  | 'parent_pause'
  | 'parent_skip'
  | 'completed'
  | 'consecutive_hits';

/**
 * 策略注册表条目。`supported=true` 表示当前已有真实活动/组件承载该策略；
 * `supported=false` 是架构方案里的计划项，只能用于说明，不允许被重规划或模型选中执行。
 */
export interface TeachingStrategyDefinition {
  strategyId: string;
  label: string;
  action: TeachingAction;
  activityTypes: readonly StrategyActivityType[];
  triggers: readonly StrategyTrigger[];
  expectedEvidence: Partial<Record<StrategyActivityType, readonly LearningEventType[]>>;
  maxRepeats: number;
  fallbackStrategyId: string | null;
  supported: boolean;
  description: string;
}

const ALL_TYPES: readonly StrategyActivityType[] = ['live_dialogue', 'guided_words', 'guided_reading'];
const GUIDED_TYPES: readonly StrategyActivityType[] = ['guided_words', 'guided_reading'];
const LIVE_ONLY: readonly StrategyActivityType[] = ['live_dialogue'];

const NO_EVIDENCE: Partial<Record<StrategyActivityType, readonly LearningEventType[]>> = {};
const LIVE_EXPOSURE: Partial<Record<StrategyActivityType, readonly LearningEventType[]>> = {
  live_dialogue: ['exposure'],
};
const LIVE_PRODUCTION: Partial<Record<StrategyActivityType, readonly LearningEventType[]>> = {
  live_dialogue: ['production'],
};
const COMPREHENSION: Partial<Record<StrategyActivityType, readonly LearningEventType[]>> = {
  guided_words: ['comprehension'],
  guided_reading: ['comprehension'],
};

export const TEACHING_STRATEGIES: readonly TeachingStrategyDefinition[] = [
  // 现有规则决策器已经使用的策略：登记在册，便于验证“策略 ID 不再散落无审核”。
  {
    strategyId: 'time-budget-finish', label: '时间不足，温和收尾', action: 'finish', activityTypes: [], triggers: ['time_budget'],
    expectedEvidence: NO_EVIDENCE, maxRepeats: 0, fallbackStrategyId: null, supported: true, description: '剩余时间不足，不再开启新活动。',
  },
  {
    strategyId: 'no-eligible-activity', label: '没有适龄活动，暂停', action: 'pause', activityTypes: [], triggers: ['no_content'],
    expectedEvidence: NO_EVIDENCE, maxRepeats: 0, fallbackStrategyId: null, supported: true, description: '当前月龄/课程没有合法活动，不编造内容。',
  },
  {
    strategyId: 'mode-unavailable', label: '所选模式不可用，暂停', action: 'pause', activityTypes: [], triggers: ['no_content'],
    expectedEvidence: NO_EVIDENCE, maxRepeats: 0, fallbackStrategyId: null, supported: true, description: '家长所选模式没有活动，不偷偷换模式。',
  },
  {
    strategyId: 'review-needs', label: '优先复习未成功概念', action: 'review', activityTypes: ALL_TYPES, triggers: ['review'],
    expectedEvidence: { live_dialogue: ['exposure', 'production'], guided_words: ['comprehension'], guided_reading: ['comprehension'] },
    maxRepeats: 1, fallbackStrategyId: 'pause_and_resume', supported: true, description: 'needs_review 优先，不能绕过。',
  },
  {
    strategyId: 'review-due', label: '到期复习', action: 'review', activityTypes: ALL_TYPES, triggers: ['review'],
    expectedEvidence: { live_dialogue: ['exposure', 'production'], guided_words: ['comprehension'], guided_reading: ['comprehension'] },
    maxRepeats: 1, fallbackStrategyId: 'pause_and_resume', supported: true, description: 'FSRS 到期只排复习节奏，不改掌握。',
  },
  {
    strategyId: 'review-all-experienced', label: '全部体验后的短复习', action: 'review', activityTypes: ALL_TYPES, triggers: ['review'],
    expectedEvidence: { live_dialogue: ['exposure'], guided_words: ['comprehension'], guided_reading: ['comprehension'] },
    maxRepeats: 1, fallbackStrategyId: 'pause_and_resume', supported: true, description: '体验完不等于掌握，只安排短复习。',
  },
  {
    strategyId: 'introduce-live', label: '实时示范接触', action: 'demonstrate', activityTypes: LIVE_ONLY, triggers: ['natural'],
    expectedEvidence: LIVE_EXPOSURE, maxRepeats: 0, fallbackStrategyId: 'extend-live', supported: true, description: '先积累曝光，听过不等于理解。',
  },
  {
    strategyId: 'extend-live', label: '实时回访回应', action: 'guide', activityTypes: LIVE_ONLY, triggers: ['natural'],
    expectedEvidence: LIVE_PRODUCTION, maxRepeats: 1, fallbackStrategyId: 'repeat_same_prompt', supported: true, description: '只期望可追溯的表达线索。',
  },
  {
    strategyId: 'guided-word-introduce', label: '听词点图独立指认', action: 'play', activityTypes: ['guided_words'], triggers: ['natural'],
    expectedEvidence: COMPREHENSION, maxRepeats: 0, fallbackStrategyId: 'guided-word-practice', supported: true, description: '第一次独立指认机会。',
  },
  {
    strategyId: 'guided-word-practice', label: '听词点图继续练习', action: 'guide', activityTypes: ['guided_words'], triggers: ['natural', 'incomplete'],
    expectedEvidence: COMPREHENSION, maxRepeats: 2, fallbackStrategyId: 'show_visual_example', supported: true, description: '积累独立理解证据。',
  },
  {
    strategyId: 'guided-word-consolidate', label: '听词点图巩固', action: 'advance', activityTypes: ['guided_words'], triggers: ['natural'],
    expectedEvidence: COMPREHENSION, maxRepeats: 0, fallbackStrategyId: 'guided-word-practice', supported: true, description: '已有证据后巩固，期待可核验理解。',
  },
  {
    strategyId: 'guided-reading', label: '绘本共读提问', action: 'ask', activityTypes: ['guided_reading'], triggers: ['natural'],
    expectedEvidence: COMPREHENSION, maxRepeats: 1, fallbackStrategyId: 'pause_and_resume', supported: true, description: '通过图文线索观察理解。',
  },

  // Phase A-2 重规划策略。supported=false 的是方案中的计划策略，当前不冒充可执行。
  {
    strategyId: 'repeat_same_prompt', label: '重复当前提示，降低压力', action: 'guide', activityTypes: ALL_TYPES,
    triggers: ['incomplete', 'consecutive_misses', 'silence', 'talk_failure'],
    expectedEvidence: { live_dialogue: ['production'], guided_words: ['comprehension'], guided_reading: ['comprehension'] },
    maxRepeats: 1, fallbackStrategyId: 'pause_and_resume', supported: true,
    description: '同一活动再给一次轻量机会；不把沉默当不配合，也不强迫继续。',
  },
  {
    strategyId: 'show_visual_example', label: '给出可视化示范', action: 'guide', activityTypes: GUIDED_TYPES,
    triggers: ['incomplete', 'consecutive_misses'],
    expectedEvidence: COMPREHENSION, maxRepeats: 1, fallbackStrategyId: 'repeat_same_prompt', supported: true,
    description: '先看/听示范再尝试，提示后命中只算 supported，不冒充独立理解。',
  },
  {
    strategyId: 'shorten_sentence', label: '缩短句子', action: 'guide', activityTypes: LIVE_ONLY,
    triggers: ['incomplete', 'consecutive_misses', 'talk_failure'],
    expectedEvidence: LIVE_PRODUCTION, maxRepeats: 1, fallbackStrategyId: 'repeat_same_prompt', supported: false,
    description: '计划中：实时句卡缩短/降难度；当前没有句卡改写执行器。',
  },
  {
    strategyId: 'switch_to_pointing', label: '改为听词点图', action: 'guide', activityTypes: ['guided_words'],
    triggers: ['incomplete', 'consecutive_misses', 'talk_failure'],
    expectedEvidence: COMPREHENSION, maxRepeats: 1, fallbackStrategyId: 'show_visual_example', supported: false,
    description: '计划中：从回答改为指认；不得绕过家长模式。',
  },
  {
    strategyId: 'guided_choice_2_options', label: '三选一降为二选一', action: 'guide', activityTypes: ['guided_words'],
    triggers: ['incomplete', 'consecutive_misses'],
    expectedEvidence: COMPREHENSION, maxRepeats: 1, fallbackStrategyId: 'show_visual_example', supported: false,
    description: '计划中：缩减选项数；当前点图组件尚未支持动态二选一。',
  },
  {
    strategyId: 'parent_assisted_turn', label: '请家长陪同/介入', action: 'pause', activityTypes: ALL_TYPES,
    triggers: ['incomplete', 'consecutive_misses', 'silence'],
    expectedEvidence: NO_EVIDENCE, maxRepeats: 0, fallbackStrategyId: 'pause_and_resume', supported: false,
    description: '计划中：家长协助不应产生独立理解证据；当前无专门界面。',
  },
  {
    strategyId: 'pause_and_resume', label: '暂停并保留，稍后继续', action: 'pause', activityTypes: ALL_TYPES,
    triggers: ['parent_pause', 'parent_skip', 'network_error', 'time_budget', 'incomplete', 'consecutive_misses', 'silence', 'talk_failure'],
    expectedEvidence: NO_EVIDENCE, maxRepeats: 0, fallbackStrategyId: null, supported: true,
    description: '记录暂停/中断并保留证据，不自动补位、不制造学习证据。',
  },
  {
    strategyId: 'review_in_new_context', label: '换场景复习', action: 'review', activityTypes: GUIDED_TYPES,
    triggers: ['completed', 'consecutive_hits'],
    expectedEvidence: COMPREHENSION, maxRepeats: 1, fallbackStrategyId: 'pause_and_resume', supported: false,
    description: '计划中：换到合法的新活动复习以评估迁移；当前只记录建议，不自动切换。',
  },
];

const STRATEGY_BY_ID: ReadonlyMap<string, TeachingStrategyDefinition> = new Map(
  TEACHING_STRATEGIES.map((strategy) => [strategy.strategyId, strategy]),
);

export function getTeachingStrategy(strategyId: string | null | undefined): TeachingStrategyDefinition | null {
  if (typeof strategyId !== 'string') return null;
  return STRATEGY_BY_ID.get(strategyId) || null;
}

export function strategyExpectedEvidence(
  strategyId: string,
  activityType: StrategyActivityType,
): LearningEventType[] {
  const strategy = getTeachingStrategy(strategyId);
  if (!strategy || !strategy.activityTypes.includes(activityType)) return [];
  return [...(strategy.expectedEvidence[activityType] || [])];
}

export function strategiesSupportingActivity(activityType: StrategyActivityType): TeachingStrategyDefinition[] {
  return TEACHING_STRATEGIES.filter((strategy) => strategy.activityTypes.includes(activityType));
}

/** 仅返回 supported 且触发条件匹配、活动类型允许的策略；不是执行许可，执行前仍需服务端/规则重验。 */
export function supportedStrategiesForTrigger(
  trigger: StrategyTrigger,
  activityType: StrategyActivityType | null | undefined,
): TeachingStrategyDefinition[] {
  return TEACHING_STRATEGIES.filter((strategy) => (
    strategy.supported
    && strategy.triggers.includes(trigger)
    && (activityType
      ? strategy.activityTypes.length === 0 || strategy.activityTypes.includes(activityType)
      : strategy.activityTypes.length === ALL_TYPES.length)
  ));
}

export function isSupportedReplanStrategy(
  strategyId: string,
  trigger: StrategyTrigger,
  activityType: StrategyActivityType | null | undefined,
): boolean {
  const strategy = getTeachingStrategy(strategyId);
  if (!strategy || !strategy.supported) return false;
  if (!strategy.triggers.includes(trigger)) return false;
  if (activityType) {
    if (strategy.activityTypes.length > 0 && !strategy.activityTypes.includes(activityType)) return false;
  } else if (strategy.activityTypes.length !== ALL_TYPES.length) {
    // 不知道活动类型时，只能选三类活动都支持的策略；不能把 guided-only 策略当成通用候选。
    return false;
  }
  return true;
}
