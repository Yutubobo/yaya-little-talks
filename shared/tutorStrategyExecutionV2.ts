/**
 * Phase 5 strategy-execution slice (pure, deterministic, model-free).
 *
 * This consumes the advisory strategy computed from an already-evaluated Tutor
 * V2 turn and returns a conservative patch for that same V2 turn. It can only
 * lower/keep difficulty, make scaffolds shorter, and schedule a supported retry
 * after a prompted success. It never promotes difficulty from a single success,
 * never rewrites the evidence proposal and never writes mastery.
 */
import type { ExpectedEvidence, TutorAction, TutorDifficulty } from './contracts/tutor.ts';
import type { TutorStrategyV2ErrorType, TutorStrategyV2Info, TutorStrategyV2Next } from './tutorStrategyV2.ts';

export const TUTOR_STRATEGY_EXECUTION_V2_POLICY_VERSION = 'yaya-tutor-strategy-execution-v2-rules-v1';

export type TutorStrategyExecutionChange = 'difficulty' | 'action' | 'template' | 'supported_retry';

export interface TutorStrategyExecutionV2Info {
  policyVersion: typeof TUTOR_STRATEGY_EXECUTION_V2_POLICY_VERSION;
  mode: 'executed';
  applied: boolean;
  changes: TutorStrategyExecutionChange[];
  errorType: TutorStrategyV2ErrorType;
  nextStrategy: TutorStrategyV2Next;
  baseDifficulty: TutorDifficulty;
  executedDifficulty: TutorDifficulty;
  originalAction: TutorAction;
  executedAction: TutorAction;
  retryScheduled: boolean;
  rationale: string[];
  providerCalls: 0;
  notMastery: true;
}

export interface TutorStrategyExecutionBase {
  action: TutorAction;
  difficulty: TutorDifficulty;
  responseText: string;
  translation?: string;
  nextStep?: TutorAction;
  expectedEvidence?: ExpectedEvidence;
}

export interface PlanTutorStrategyExecutionV2Input {
  strategy: TutorStrategyV2Info;
  base: TutorStrategyExecutionBase;
  targetTitle?: string | null;
  /** True only when a real pending target is available for a supported retry. */
  retryAvailable: boolean;
}

export interface TutorStrategyExecutionPlan {
  action: TutorAction;
  difficulty: TutorDifficulty;
  responseText: string;
  translation?: string;
  nextStep?: TutorAction;
  requestSupportedRetry: boolean;
  execution: TutorStrategyExecutionV2Info;
}

const DIFFICULTY_ORDER: readonly TutorDifficulty[] = ['easy', 'normal', 'challenge'];

function boundedTitle(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const title = value.replace(/\s+/g, ' ').trim();
  return title.length > 0 && title.length <= 120 ? title : null;
}

function lowerOrKeep(original: TutorDifficulty, target: TutorDifficulty): TutorDifficulty {
  const originalRank = DIFFICULTY_ORDER.indexOf(original);
  const targetRank = DIFFICULTY_ORDER.indexOf(target);
  if (originalRank < 0 || targetRank < 0) return original;
  // Execution is deliberately one-way: an advice layer can scaffold down, but
  // must never promote difficulty, even if handed an inconsistent input.
  return targetRank <= originalRank ? target : original;
}

export function planTutorStrategyExecutionV2(input: PlanTutorStrategyExecutionV2Input): TutorStrategyExecutionPlan {
  const { strategy, base } = input;
  const title = boundedTitle(input.targetTitle);
  let difficulty = lowerOrKeep(base.difficulty, strategy.recommendedDifficulty);
  let action: TutorAction = base.action;
  let responseText = base.responseText;
  let translation = base.translation;
  let nextStep = base.nextStep;
  let requestSupportedRetry = false;
  const rationale: string[] = [];

  if (difficulty !== base.difficulty) {
    rationale.push(`已执行难度调整：${base.difficulty} → ${difficulty}（只下调或按年龄阶段设上限，不自动升难度）。`);
  } else if (DIFFICULTY_ORDER.indexOf(strategy.recommendedDifficulty) > DIFFICULTY_ORDER.indexOf(base.difficulty)) {
    rationale.push(`建议难度高于本轮基础 ${base.difficulty}，执行层保守保持基础难度，不自动升难度。`);
  }

  switch (strategy.nextStrategy) {
    case 'supported_retry': {
      if (title && input.retryAvailable) {
        action = 'hint';
        nextStep = 'ask';
        responseText = `That's right with a little help. Let's try it once more by yourself: "${title}".`;
        translation = `在提示下说对了！现在我们自己再试一次：“${title}”。`;
        requestSupportedRetry = true;
        rationale.push('已执行提示后支持重试：改用 hint 支架并安排一次非独立重试；本轮正确证据仍保持 supported，不追认为独立正确。');
      } else {
        rationale.push('提示后正确但没有可用的待答目标或本轮支持性重试额度已用尽，保持现有反馈，不安排重试。');
      }
      break;
    }
    case 'gentle_pause': {
      action = 'encourage';
      nextStep = 'review';
      if (title) {
        responseText = `Let's pause "${title}" for now. We can try it again later.`;
        translation = `我们先暂停“${title}”，以后再来试。`;
        rationale.push('已执行为温和收束：保持 encourage、清除待答目标，不继续加压，也不把失败写成掌握。');
      } else {
        rationale.push('已执行为温和收束：保持鼓励、不继续追问；没有可引用的目标名称。');
      }
      break;
    }
    case 'scaffold_down': {
      action = 'hint';
      if (title) {
        if (strategy.errorType === 'partial_response') {
          responseText = `You're close. Listen once more: "${title}". Then say it.`;
          translation = `很接近了。再听一遍“${title}”，然后说出来。`;
        } else {
          responseText = `Let's make it easier. Listen: "${title}". Now you say it.`;
          translation = `我们把它变简单一点：先听“${title}”，然后你来说。`;
        }
        rationale.push('已执行降低支架：保留 hint 与同一待答目标，换成更短的提示文本，不改变本轮尝试证据。');
      } else {
        rationale.push('已执行动作降级为 hint；没有可引用的目标名称，因此保留原提示文本。');
      }
      break;
    }
    case 'no_answer_wait': {
      action = 'hint';
      if (title) {
        responseText = `Take your time. When you're ready, say "${title}".`;
        translation = `慢慢来，准备好了就说“${title}”。`;
        rationale.push('已执行无回应等待策略：保留一次重试目标，用更短等待提示与 easy 难度，不把沉默当作说错或掌握。');
      } else {
        rationale.push('已执行无回应等待动作 hint；没有可引用的目标名称，保留原提示文本。');
      }
      break;
    }
    case 'confirm_repeat': {
      rationale.push('转写置信度不足：执行层保留“请再说一次/确认”的安全提示，不当作答错或答对，也不据此改写难度。');
      break;
    }
    case 'exposure_continue': {
      if (base.action === 'demonstrate' && title && difficulty === 'easy') {
        responseText = `Listen: "${title}". Now say "${title}".`;
        translation = `先听：“${title}”。现在说一说“${title}”。`;
        rationale.push('已执行 easy 曝光支架：用更短的“先听—再说”示范，仍只产生曝光提案，不算独立正确。');
      } else if (base.action === 'explain') {
        rationale.push('外部资料讲解保留原文引用与来源，不重写知识文本；曝光策略只应用难度护栏。');
      } else {
        rationale.push('曝光策略保持现有示范与待答目标，不提升难度，也不算答对。');
      }
      break;
    }
    case 'independent_extension': {
      rationale.push('独立正确只维持当前难度、动作与证据提案，本轮不自动升难度或扩展任务；后续规则可再评估拓展。');
      break;
    }
    case 'maintain':
    default: {
      rationale.push('本轮没有需要改写的执行策略，保持核心动作、提示与难度；不据此改写掌握状态。');
      break;
    }
  }

  const changes: TutorStrategyExecutionChange[] = [];
  if (difficulty !== base.difficulty) changes.push('difficulty');
  if (action !== base.action) changes.push('action');
  if (responseText !== base.responseText || translation !== base.translation) changes.push('template');
  if (requestSupportedRetry) changes.push('supported_retry');

  return {
    action,
    difficulty,
    responseText,
    ...(translation !== undefined ? { translation } : {}),
    ...(nextStep !== undefined ? { nextStep } : {}),
    requestSupportedRetry,
    execution: {
      policyVersion: TUTOR_STRATEGY_EXECUTION_V2_POLICY_VERSION,
      mode: 'executed',
      applied: changes.length > 0,
      changes,
      errorType: strategy.errorType,
      nextStrategy: strategy.nextStrategy,
      baseDifficulty: base.difficulty,
      executedDifficulty: difficulty,
      originalAction: base.action,
      executedAction: action,
      retryScheduled: requestSupportedRetry,
      rationale,
      providerCalls: 0,
      notMastery: true,
    },
  };
}
