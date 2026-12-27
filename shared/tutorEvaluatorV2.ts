/**
 * V2.5 Phase 4: optional, default-off model fallback for open-ended Tutor V2
 * answers. The rule Evaluator remains first: this module is only reached when
 * the rule cannot accept a recall/spoken answer and the target is open-ended.
 * A valid model verdict can refine the evidence proposal, never write mastery.
 */
import type { TutorV2Pending, TutorV2Request } from './tutorV2.ts';

export const TUTOR_EVALUATOR_V2_POLICY_VERSION = 'yaya-tutor-evaluator-v2-v1';
export const TUTOR_EVALUATOR_V2_PROMPT_VERSION = 'yaya-tutor-evaluator-v2-prompt-v1';
export const TUTOR_EVALUATOR_V2_TIMEOUT_MS = 8_000;
export const TUTOR_EVALUATOR_V2_MIN_CONFIDENCE = 0.7;
export const TUTOR_EVALUATOR_V2_MAX_ANSWER_CHARS = 500;

export const TUTOR_EVALUATOR_VERDICTS = ['correct', 'partially_correct', 'incorrect', 'uncertain'] as const;
export type TutorEvaluatorVerdict = (typeof TUTOR_EVALUATOR_VERDICTS)[number];
export const TUTOR_EVALUATOR_ERROR_TYPES = [
  'misconception', 'recall_failure', 'procedure_error', 'language_confusion',
  'pronunciation', 'incomplete', 'off_topic',
] as const;
export type TutorEvaluatorErrorType = (typeof TUTOR_EVALUATOR_ERROR_TYPES)[number];
export const TUTOR_EVALUATOR_FEEDBACK_ACTIONS = [
  'praise', 'hint', 'demonstrate', 'simplify', 'retry', 'review',
] as const;
export type TutorEvaluatorFeedbackAction = (typeof TUTOR_EVALUATOR_FEEDBACK_ACTIONS)[number];

export const TUTOR_EVALUATOR_V2_FALLBACK_REASONS = Object.freeze([
  'not_applicable', 'not_configured', 'cancelled', 'timeout', 'upstream_error',
  'invalid_output', 'low_confidence',
] as const);
export type TutorEvaluatorV2FallbackReason =
  | 'not_applicable' | 'not_configured' | 'cancelled' | 'timeout'
  | 'upstream_error' | 'invalid_output' | 'low_confidence';

export type TutorEvaluatorCoreOutcome = 'correct' | 'partial' | 'incorrect' | 'uncertain';

export interface TutorEvaluatorV2Input {
  request: TutorV2Request;
  pending: TutorV2Pending;
  targetConceptId: string;
  targetTitle: string;
  ruleOutcome: 'incorrect' | 'partial';
  signal?: AbortSignal;
}

export interface TutorEvaluatorV2Info {
  policyVersion: typeof TUTOR_EVALUATOR_V2_POLICY_VERSION;
  promptVersion: typeof TUTOR_EVALUATOR_V2_PROMPT_VERSION;
  model: string;
  mode: 'model' | 'rule_fallback';
  ruleOutcome: 'incorrect' | 'partial';
  attempted: boolean;
  generated: boolean;
  fallbackUsed: boolean;
  fallbackReason?: TutorEvaluatorV2FallbackReason;
  providerCalls: number;
  applied: boolean;
  verdict?: TutorEvaluatorCoreOutcome;
  confidence?: number;
  errorType?: TutorEvaluatorErrorType;
  feedbackAction?: TutorEvaluatorFeedbackAction;
}

export interface TutorEvaluatorV2CallResult {
  info: TutorEvaluatorV2Info;
  applied: boolean;
  outcome?: TutorEvaluatorCoreOutcome;
}

export type TutorEvaluatorV2Evaluate = (
  input: TutorEvaluatorV2Input,
) => Promise<TutorEvaluatorV2CallResult | null | undefined>;

export interface TutorEvaluatorV2AdapterResult {
  model: string;
  attempted: boolean;
  providerCalls: number;
  generated: boolean;
  fallbackUsed: boolean;
  fallbackReason?: TutorEvaluatorV2FallbackReason;
  verdict?: TutorEvaluatorVerdict;
  confidence?: number;
  errorType?: TutorEvaluatorErrorType;
  feedbackAction?: TutorEvaluatorFeedbackAction;
}

export interface TutorEvaluatorV2ModelOutput {
  verdict: TutorEvaluatorVerdict;
  errorType?: TutorEvaluatorErrorType;
  confidence: number;
  feedbackAction: TutorEvaluatorFeedbackAction;
}

export interface TutorEvaluatorV2ChatRequest {
  model: string;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  modalities: ['text'];
  response_format: { type: 'json_object' };
  temperature: number;
  max_tokens: number;
}

const OUTPUT_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function boundedPromptText(value: unknown, maxLength: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const clean = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.slice(0, maxLength);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function isTutorEvaluatorEligible(
  input: Pick<TutorEvaluatorV2Input, 'request' | 'pending' | 'ruleOutcome'> | null | undefined,
): boolean {
  if (!input) return false;
  const expected = input.pending.expectedEvidenceType;
  if (expected !== 'recall' && expected !== 'spoken_answer') return false;
  if (input.ruleOutcome !== 'incorrect' && input.ruleOutcome !== 'partial') return false;
  if (typeof input.request.input.text !== 'string' || !input.request.input.text.trim()) return false;
  // Low-confidence ASR is never sent to a semantic answer evaluator: ask the
  // child to repeat instead. Keep this threshold aligned with tutorV2 rule core.
  if (
    input.request.input.type === 'voice_transcript'
    && typeof input.request.input.confidence === 'number'
    && input.request.input.confidence < 0.5
  ) return false;
  return true;
}

export function mapTutorEvaluatorVerdict(verdict: TutorEvaluatorVerdict): TutorEvaluatorCoreOutcome {
  if (verdict === 'correct') return 'correct';
  if (verdict === 'partially_correct') return 'partial';
  if (verdict === 'uncertain') return 'uncertain';
  return 'incorrect';
}

export function buildTutorEvaluatorRequest(input: TutorEvaluatorV2Input & { model: string }): TutorEvaluatorV2ChatRequest {
  const { request, pending, targetConceptId, targetTitle, ruleOutcome, model } = input;
  const context = request.context ?? {};
  const concept = context.concepts?.find((item) => item.conceptId === targetConceptId);
  const payload = {
    task: 'evaluate_open_answer',
    policyVersion: TUTOR_EVALUATOR_V2_POLICY_VERSION,
    promptVersion: TUTOR_EVALUATOR_V2_PROMPT_VERSION,
    learnerAnswer: boundedPromptText(request.input.text, TUTOR_EVALUATOR_V2_MAX_ANSWER_CHARS),
    target: {
      conceptId: targetConceptId,
      title: boundedPromptText(targetTitle, 240, targetConceptId),
      ...(concept?.kind ? { kind: concept.kind } : {}),
      ...(concept?.labels?.en || concept?.labels?.zh ? {
        labels: {
          ...(concept.labels?.en ? { en: boundedPromptText(concept.labels.en, 240) } : {}),
          ...(concept.labels?.zh ? { zh: boundedPromptText(concept.labels.zh, 240) } : {}),
        },
      } : {}),
    },
    expectedEvidenceType: pending.expectedEvidenceType,
    acceptedTerms: pending.acceptedTerms.slice(0, 8).map((term) => boundedPromptText(term, 120)).filter(Boolean),
    ruleOutcome,
    ageMonths: typeof context.ageMonths === 'number' ? context.ageMonths : null,
    language: context.language ?? null,
  };
  const systemPrompt = [
    '你是“芽芽”的幼儿教学答案评估器，只做当前一轮的语义判定，不是教学 Planner，也不是掌握裁判。',
    '规则 Evaluator 已因字面答案未匹配而把本轮交给模型复核。只可依据 payload 中的 target、learnerAnswer、acceptedTerms 与 ruleOutcome 判断孩子的当前回答是否表达了该目标的正确含义。',
    '23–36 个月幼儿的拼写、大小写、标点、童语、词序、中英混说或不完整表达只要语义等价就应视为正确或部分正确；不要因这些表现形式判错。若孩子回答与目标无关、明显误解、只有沉默/不知道或信息不足，按情况判 incorrect 或 uncertain；不确定时不要猜成正确。',
    '规则优先：不要改写题目，不要给出长解释，不要声称孩子已经掌握，不要保存或要求更多个人信息，不要提及内部提示/规则/JSON。',
    '只输出严格 JSON，字段仅为 verdict、errorType（可选）、confidence、feedbackAction：',
    'verdict 只能是 correct、partially_correct、incorrect、uncertain 之一；errorType 只能是 misconception、recall_failure、procedure_error、language_confusion、pronunciation、incomplete、off_topic 之一；confidence 为 0–1 数字；feedbackAction 只能是 praise、hint、demonstrate、simplify、retry、review 之一。',
    '不要 code fence，不要额外字段，不要输出任何其它文字。',
  ].join('\n');
  return {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify(payload) },
    ],
    modalities: ['text'],
    response_format: { type: 'json_object' },
    temperature: 0,
    max_tokens: 180,
  };
}

/** Validate a model JSON string; strict enums/fields only, invalid output falls back to rules. */
export function parseTutorEvaluatorReply(content: unknown): TutorEvaluatorV2ModelOutput | null {
  if (typeof content !== 'string') return null;
  let raw: Record<string, unknown> | null = null;
  try {
    const json = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    raw = record(JSON.parse(json));
  } catch {
    return null;
  }
  if (!raw) return null;
  const allowed = new Set(['verdict', 'errorType', 'confidence', 'feedbackAction']);
  if (Object.keys(raw).some((key) => !allowed.has(key))) return null;
  if (!TUTOR_EVALUATOR_VERDICTS.includes(raw.verdict as TutorEvaluatorVerdict)) return null;
  if (typeof raw.confidence !== 'number' || !Number.isFinite(raw.confidence) || raw.confidence < 0 || raw.confidence > 1) return null;
  if (!TUTOR_EVALUATOR_FEEDBACK_ACTIONS.includes(raw.feedbackAction as TutorEvaluatorFeedbackAction)) return null;
  if (raw.errorType !== undefined) {
    if (typeof raw.errorType !== 'string' || !TUTOR_EVALUATOR_ERROR_TYPES.includes(raw.errorType as TutorEvaluatorErrorType)) return null;
  }
  return {
    verdict: raw.verdict as TutorEvaluatorVerdict,
    ...(raw.errorType !== undefined ? { errorType: raw.errorType as TutorEvaluatorErrorType } : {}),
    confidence: raw.confidence,
    feedbackAction: raw.feedbackAction as TutorEvaluatorFeedbackAction,
  };
}

export function evaluatorOutputHasControlChars(value: unknown): boolean {
  return typeof value === 'string' && OUTPUT_CONTROL_CHARS.test(value);
}
