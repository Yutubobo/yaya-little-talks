/**
 * Phase 5 teaching-strategy advisory slice (pure, deterministic, model-free).
 *
 * This derives an explainable error label and next-step difficulty suggestion
 * from the already-computed Tutor V2 evidence proposal. It is advisory shadow
 * metadata only: it does not rewrite the authoritative turn, does not persist
 * the child utterance and never writes mastery.
 */
import type { TutorDifficulty } from './contracts/tutor.ts';

export const TUTOR_STRATEGY_V2_POLICY_VERSION = 'yaya-tutor-strategy-v2-rules-v1';

export type TutorStrategyV2Intent = 'chat' | 'teach' | 'practice' | 'review' | 'clarify' | 'answer';
export type TutorStrategyV2ErrorType =
  | 'not_an_answer'
  | 'exposure_only'
  | 'correct_independent'
  | 'correct_supported'
  | 'partial_response'
  | 'incorrect_response'
  | 'uncertain_transcript'
  | 'uncertain_evaluation'
  | 'no_response'
  | 'repeated_incorrect';
export type TutorStrategyV2Next =
  | 'maintain'
  | 'exposure_continue'
  | 'scaffold_down'
  | 'supported_retry'
  | 'no_answer_wait'
  | 'confirm_repeat'
  | 'gentle_pause'
  | 'independent_extension';

export interface TutorStrategyV2EvidenceSignal {
  kind: 'exposure' | 'attempt';
  outcome: 'exposed' | 'correct' | 'partial' | 'incorrect' | 'uncertain';
  independent: boolean;
  supported: boolean;
}

export interface TutorStrategyV2Info {
  policyVersion: typeof TUTOR_STRATEGY_V2_POLICY_VERSION;
  mode: 'advisory_shadow';
  baseDifficulty: TutorDifficulty;
  recommendedDifficulty: TutorDifficulty;
  difficultyAdjusted: boolean;
  errorType: TutorStrategyV2ErrorType;
  nextStrategy: TutorStrategyV2Next;
  rationale: string[];
  providerCalls: 0;
  notMastery: true;
}

export interface DeriveTutorStrategyV2Input {
  intent: TutorStrategyV2Intent;
  action: string;
  baseDifficulty: TutorDifficulty;
  ageMonths?: number;
  evidence?: TutorStrategyV2EvidenceSignal | null;
  attemptNumber?: number;
  noResponse?: boolean;
  /** Distinguishes low-confidence ASR from an ambiguous model Evaluator verdict. */
  uncertaintySource?: 'asr' | 'evaluator';
}

const DIFFICULTY_ORDER: readonly TutorDifficulty[] = ['easy', 'normal', 'challenge'];

function lowerDifficulty(left: TutorDifficulty, right: TutorDifficulty): TutorDifficulty {
  return DIFFICULTY_ORDER[Math.min(DIFFICULTY_ORDER.indexOf(left), DIFFICULTY_ORDER.indexOf(right))] ?? 'easy';
}

/** Age bands mirror the product's existing 23–36 month stage boundaries. */
function difficultyCapForAge(ageMonths: number | undefined): TutorDifficulty {
  if (!Number.isFinite(ageMonths)) return 'challenge';
  if ((ageMonths as number) < 25) return 'easy';
  if ((ageMonths as number) < 30) return 'normal';
  return 'challenge';
}

export function deriveTutorStrategyV2(input: DeriveTutorStrategyV2Input): TutorStrategyV2Info {
  const baseDifficulty = DIFFICULTY_ORDER.includes(input.baseDifficulty) ? input.baseDifficulty : 'easy';
  const ageCap = difficultyCapForAge(input.ageMonths);
  const capped = lowerDifficulty(baseDifficulty, ageCap);
  let recommendedDifficulty: TutorDifficulty = capped;
  let errorType: TutorStrategyV2ErrorType = 'not_an_answer';
  let nextStrategy: TutorStrategyV2Next = 'maintain';
  const rationale: string[] = [];

  if (capped !== baseDifficulty) {
    rationale.push(`按年龄阶段规则把建议难度上限定为 ${capped}（启发式上限，不是能力诊断）。`);
  }

  const evidence = input.evidence;
  if (!evidence) {
    rationale.push('本轮没有学习证据提案，不因此调整建议难度。');
  } else if (evidence.kind === 'exposure') {
    errorType = 'exposure_only';
    nextStrategy = 'exposure_continue';
    rationale.push('只有讲解/示范曝光，不算答对，也不提升建议难度。');
  } else if (evidence.outcome === 'uncertain') {
    const evaluatorUncertain = input.uncertaintySource === 'evaluator';
    errorType = evaluatorUncertain ? 'uncertain_evaluation' : 'uncertain_transcript';
    recommendedDifficulty = capped;
    nextStrategy = 'confirm_repeat';
    rationale.push(evaluatorUncertain
      ? '模型 Evaluator 无法确定当前回答含义：建议请孩子再补充说明，不判知识错误，也不调整难度或掌握结论。'
      : '转写置信度不足：建议请孩子再说一次或确认，不判知识错误，也不调整难度或掌握结论。');
  } else if (evidence.outcome === 'correct' && evidence.independent) {
    errorType = 'correct_independent';
    recommendedDifficulty = capped;
    nextStrategy = capped === 'challenge' ? 'maintain' : 'independent_extension';
    rationale.push('本轮是独立正确证据建议，不凭单次成功自动升难度；可在后续规则重新评估后再尝试更高一层。');
  } else if (evidence.outcome === 'correct') {
    errorType = 'correct_supported';
    recommendedDifficulty = 'easy';
    nextStrategy = 'supported_retry';
    rationale.push('提示后正确不是独立掌握证据；下一步保持/降为 easy 支架，稍后再试。');
  } else if (evidence.outcome === 'partial') {
    errorType = 'partial_response';
    recommendedDifficulty = 'easy';
    nextStrategy = 'scaffold_down';
    rationale.push('只部分匹配目标：下一步降低一步支架并保留同一目标，不把尝试当作掌握。');
  } else if (evidence.outcome === 'incorrect') {
    if ((input.attemptNumber ?? 1) >= 2) {
      errorType = 'repeated_incorrect';
      recommendedDifficulty = 'easy';
      nextStrategy = 'gentle_pause';
      rationale.push('同目标连续两轮未正确：下一步建议温和收束，只保留尝试证据，不继续加压或宣称掌握。');
    } else if (input.noResponse) {
      errorType = 'no_response';
      recommendedDifficulty = 'easy';
      nextStrategy = 'no_answer_wait';
    } else {
      errorType = 'incorrect_response';
      recommendedDifficulty = 'easy';
      nextStrategy = 'scaffold_down';
      rationale.push('回答未匹配目标：下一步降低一步支架并给一次重试机会，失败本身只记尝试。');
    }
    if (input.noResponse && (input.attemptNumber ?? 1) < 2) {
      rationale.push('没有可评估的回应：不把沉默当作说错或掌握，建议更短等待和 easy 支架。');
    }
  } else {
    rationale.push('证据提案不是可评估的回答，不调整建议难度。');
  }

  return {
    policyVersion: TUTOR_STRATEGY_V2_POLICY_VERSION,
    mode: 'advisory_shadow',
    baseDifficulty,
    recommendedDifficulty,
    difficultyAdjusted: recommendedDifficulty !== baseDifficulty,
    errorType,
    nextStrategy,
    rationale,
    providerCalls: 0,
    notMastery: true,
  };
}
