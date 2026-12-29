/**
 * V2.5 Phase 4/2C: independent rule-first AnswerEvaluation output.
 *
 * This is an additive, read-only contract derived after the existing Tutor V2
 * decision. It never changes the evidence proposal, mastery, or the child's
 * text, and it is never stored as raw input. ASR confidence is deliberately
 * not copied into `confidence` (deterministic verdicts use null).
 */
import {
  TUTOR_EVALUATOR_ERROR_TYPES,
  TUTOR_EVALUATOR_FEEDBACK_ACTIONS,
} from './tutorEvaluatorV2.ts';

export const TUTOR_ANSWER_EVALUATION_V2_POLICY_VERSION = 'yaya-tutor-answer-evaluation-v2-v1';

export const TUTOR_ANSWER_EVALUATION_VERDICTS = Object.freeze([
  'correct', 'partially_correct', 'incorrect', 'uncertain', 'opt_out',
] as const);
export type TutorAnswerEvaluationVerdict = (typeof TUTOR_ANSWER_EVALUATION_VERDICTS)[number];
export type TutorAnswerEvaluationSource = 'deterministic_rule' | 'model_fallback';

/** Existing model-evaluator error labels plus the deterministic ASR uncertainty signal. */
export const TUTOR_ANSWER_EVALUATION_ERROR_TYPES = Object.freeze([
  ...TUTOR_EVALUATOR_ERROR_TYPES,
  'asr_uncertain',
] as const);
export type TutorAnswerEvaluationErrorType = (typeof TUTOR_ANSWER_EVALUATION_ERROR_TYPES)[number];

/** Existing model feedback actions plus deterministic switch/pause-compatible options. */
export const TUTOR_ANSWER_EVALUATION_FEEDBACK_ACTIONS = Object.freeze([
  ...TUTOR_EVALUATOR_FEEDBACK_ACTIONS,
  'change_example',
  'pause',
] as const);
export type TutorAnswerEvaluationFeedbackAction = (typeof TUTOR_ANSWER_EVALUATION_FEEDBACK_ACTIONS)[number];

export interface TutorAnswerEvaluationV2 {
  policyVersion: typeof TUTOR_ANSWER_EVALUATION_V2_POLICY_VERSION;
  verdict: TutorAnswerEvaluationVerdict;
  errorType?: TutorAnswerEvaluationErrorType;
  /** Model-stated assessment confidence only; never ASR confidence or a mastery score. */
  confidence: number | null;
  source: TutorAnswerEvaluationSource;
  feedbackAction: TutorAnswerEvaluationFeedbackAction;
  /** True only for an eligible real attempt verdict; opt-out/uncertain never write evidence. */
  evidenceEligible: boolean;
  reasonCode: string;
}

export interface TutorAnswerEvaluationV2Input {
  intent: string;
  action: string;
  strategyId: string;
  /** Set by the rule core for explicit refusal/pause/switch-activity turns. */
  controlIntent?: boolean;
  /** Distinguishes low-confidence ASR from an ambiguous evaluator verdict. */
  uncertaintySource?: 'asr' | 'evaluator';
  evidenceProposal?: {
    kind: 'exposure' | 'attempt';
    outcome: 'exposed' | 'correct' | 'partial' | 'incorrect' | 'uncertain';
  } | null;
  evaluation?: {
    applied?: boolean;
    verdict?: 'correct' | 'partial' | 'incorrect' | 'uncertain';
    confidence?: number;
    errorType?: string;
  } | null;
}

function allowedErrorType(value: unknown): value is TutorAnswerEvaluationErrorType {
  return typeof value === 'string'
    && (TUTOR_ANSWER_EVALUATION_ERROR_TYPES as readonly string[]).includes(value);
}

function feedbackForAction(input: TutorAnswerEvaluationV2Input, verdict: TutorAnswerEvaluationVerdict): TutorAnswerEvaluationFeedbackAction {
  if (verdict === 'opt_out') return 'pause';
  if (verdict === 'uncertain') return 'retry';
  if (verdict === 'correct') {
    if (input.action === 'hint') return 'retry';
    if (input.action === 'review') return 'review';
    return 'praise';
  }
  if (input.action === 'hint') {
    return input.strategyId === 'answer-evaluator-simplify' ? 'simplify' : 'hint';
  }
  switch (input.action) {
    case 'demonstrate': return 'demonstrate';
    case 'ask': return 'retry';
    case 'review': return 'review';
    case 'encourage': return 'pause';
    case 'clarify': return 'retry';
    default: return 'hint';
  }
}

export function buildTutorAnswerEvaluationV2(
  input: TutorAnswerEvaluationV2Input,
): TutorAnswerEvaluationV2 | null {
  let verdict: TutorAnswerEvaluationVerdict;
  if (input.controlIntent === true) {
    verdict = 'opt_out';
  } else {
    if (input.intent !== 'answer' || input.evidenceProposal?.kind !== 'attempt') return null;
    switch (input.evidenceProposal.outcome) {
      case 'correct': verdict = 'correct'; break;
      case 'partial': verdict = 'partially_correct'; break;
      case 'incorrect': verdict = 'incorrect'; break;
      case 'uncertain': verdict = 'uncertain'; break;
      default: return null;
    }
  }

  const modelApplied = input.evaluation?.applied === true;
  const source: TutorAnswerEvaluationSource = modelApplied ? 'model_fallback' : 'deterministic_rule';
  const confidence = modelApplied
    && typeof input.evaluation?.confidence === 'number'
    && Number.isFinite(input.evaluation.confidence)
    && input.evaluation.confidence >= 0
    && input.evaluation.confidence <= 1
    ? input.evaluation.confidence
    : null;

  let errorType: TutorAnswerEvaluationErrorType | undefined;
  if (modelApplied && allowedErrorType(input.evaluation?.errorType)) {
    errorType = input.evaluation!.errorType as TutorAnswerEvaluationErrorType;
  } else if (verdict === 'uncertain' && input.uncertaintySource === 'asr') {
    errorType = 'asr_uncertain';
  } else if (verdict === 'partially_correct') {
    errorType = 'incomplete';
  }
  const evidenceEligible = verdict === 'correct'
    || verdict === 'partially_correct'
    || verdict === 'incorrect';

  return {
    policyVersion: TUTOR_ANSWER_EVALUATION_V2_POLICY_VERSION,
    verdict,
    ...(errorType ? { errorType } : {}),
    confidence,
    source,
    feedbackAction: feedbackForAction(input, verdict),
    evidenceEligible,
    reasonCode: input.strategyId,
  };
}
