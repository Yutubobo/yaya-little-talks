/**
 * Phase 3 Tutor Orchestrator 2.0 (rule-first, shadow-safe core).
 *
 * This module is pure and deterministic: it never calls a model. The caller
 * supplies the optional local Knowledge search function. It emits structured
 * TutorTurns and *evidence proposals*; it never writes mastery directly.
 * LearningEvidence/FSRS remain the source of truth for knowledge states.
 */
import type { SourceCitation } from './contracts/knowledge.ts';
import { validateSourceCitation } from './contracts/knowledge.ts';
import type { TutorV2MemoryInfo } from './memoryV2.ts';
import { deriveTutorStrategyV2 } from './tutorStrategyV2.ts';
import type { TutorStrategyV2Info } from './tutorStrategyV2.ts';
import { planTutorStrategyExecutionV2 } from './tutorStrategyExecutionV2.ts';
import type { TutorStrategyExecutionV2Info } from './tutorStrategyExecutionV2.ts';
import { buildVisualActivityV2 } from './visualActivityV2.ts';
import type { VisualActivityV2Info } from './visualActivityV2.ts';
import {
  advanceNarrativeV2,
  detectNarrativeKind,
  getNarrativeV2,
  startNarrativeV2,
} from './narrativeV2.ts';
import type { NarrativeV2Info, NarrativeV2State } from './narrativeV2.ts';
import { deriveReadAloudFeedbackV2 } from './readAloudFeedbackV2.ts';
import type { ReadAloudFeedbackV2Info } from './readAloudFeedbackV2.ts';
import type { SongSuggestionV2 } from './songLibraryV2.ts';
import type { TutorGenerationV2Info } from './tutorGenerativeV2.ts';
import type { TutorEvaluatorV2Evaluate, TutorEvaluatorV2Info } from './tutorEvaluatorV2.ts';
import { buildTutorAnswerEvaluationV2 } from './tutorAnswerEvaluationV2.ts';
import type { TutorAnswerEvaluationV2 } from './tutorAnswerEvaluationV2.ts';
import type { TutorContextBundleV2 } from './tutorContextBundleV2.ts';
import type { TutorTraceV2 } from './tutorTraceV2.ts';
import type {
  ExpectedEvidence,
  TeachingPhase,
  TeachingSessionState,
  TutorAction,
  TutorDifficulty,
  TutorEvidenceType,
  TutorTurn,
  TutorTurnResponse,
} from './contracts/tutor.ts';

export const TUTOR_V2_VERSION = 'yaya-tutor-v2';
export const TUTOR_V2_POLICY_VERSION = 'yaya-tutor-v2-rules-v1';
export const TUTOR_V2_CONTEXT_BUDGET = 2400;
export const TUTOR_V2_MAX_TEXT = 1000;
export const TUTOR_V2_MAX_CONTEXT_CONCEPTS = 80;
/** Bounded direct prerequisite IDs a client may attach to each ConceptGraph snapshot entry. */
export const TUTOR_V2_MAX_CONCEPT_PREREQUISITES = 8;
/** ASR confidence below this threshold is treated as "please confirm", never as a wrong answer. */
export const TUTOR_V2_ASR_CONFIDENCE_THRESHOLD = 0.5;
/** Only strong likely_mastered states advance to the next target; borderline states keep scaffolding. */
export const TUTOR_V2_MASTERY_ADVANCE_MIN = 0.85;
/** Unsuccessful attempts (incorrect or partial) before the default core pauses and clears pending. */
export const TUTOR_V2_MAX_UNSUCCESSFUL_ATTEMPTS = 3;

export type TutorV2Intent = 'chat' | 'teach' | 'practice' | 'review' | 'clarify' | 'answer';
export type TutorV2InputType = 'text' | 'voice_transcript' | 'activity_choice' | 'narrative_choice';
export type TutorV2RequestMode = 'interactive' | 'chat' | 'practice' | 'review';
export type TutorV2ConceptKind = 'word' | 'sentence' | 'reading' | 'knowledge';
export type TutorV2KnowledgeStatus = 'unknown' | 'introduced' | 'developing' | 'likely_mastered' | 'needs_review';

export interface TutorV2Concept {
  conceptId: string;
  title: string;
  kind?: TutorV2ConceptKind;
  labels?: { en?: string; zh?: string };
  /** Direct prerequisite concept IDs from the client-provided ConceptGraph snapshot; optional additive hint. */
  prerequisiteIds?: string[];
}

export interface TutorV2KnowledgeState {
  conceptId: string;
  status: TutorV2KnowledgeStatus;
  masteryEstimate: number;
  evidenceCount: number;
  nextReviewAt?: string | null;
}

export interface TutorV2Context {
  courseId?: string;
  conceptId?: string;
  ageMonths?: number;
  language?: 'zh' | 'en' | 'mixed' | 'unknown';
  concepts?: TutorV2Concept[];
  knowledgeStates?: TutorV2KnowledgeState[];
  collectionIds?: string[];
  conceptIds?: string[];
  retrieval?: { enabled?: boolean; topK?: number; rerank?: boolean };
  memory?: { enabled?: boolean; limit?: number };
}

export interface TutorV2Request {
  learnerId: string;
  sessionId: string;
  /** Optional client-supplied idempotency key for durable session persistence. */
  turnId?: string;
  /** Optional per-session capability key checked by the default-off server binding flag. */
  sessionBindingKey?: string;
  input: {
    type: TutorV2InputType;
    text: string;
    /** Optional ASR confidence (0..1); only used for voice_transcript answers. */
    confidence?: number;
  };
  mode?: TutorV2RequestMode;
  context?: TutorV2Context;
}

export interface TutorV2Pending {
  conceptId: string;
  expectedEvidenceType: TutorEvidenceType;
  action: TutorAction;
  attempts: number;
  acceptedTerms: string[];
  /** Set when the default-off strategy execution already scheduled one supported retry. */
  supportedRetryUsed?: boolean;
}

export interface TutorV2SessionState extends TeachingSessionState {
  schemaVersion: 2;
  turnCount: number;
  targetConceptId: string | null;
  pending: TutorV2Pending | null;
  lastAction: TutorAction | null;
  lastIntent: TutorV2Intent | null;
  lastRationale: string;
  lastDifficulty: TutorDifficulty;
  updatedAt: string;
  /** Optional active original story/roleplay pointer; contains IDs only, never child text. */
  narrative?: NarrativeV2State;
}

export interface TutorV2EvidenceProposal {
  id: string;
  conceptId: string;
  kind: 'exposure' | 'attempt';
  evidenceType: TutorEvidenceType | 'explanation';
  outcome: 'exposed' | 'correct' | 'partial' | 'incorrect' | 'uncertain';
  /** Advice for the caller; this core never writes mastery. */
  countsAsCorrectEvidence: boolean;
  independent: boolean;
  supported: boolean;
  confidence: number;
  at: string;
  source: 'tutor_v2';
}

export interface TutorV2RetrievalInfo {
  requested: boolean;
  attempted: boolean;
  used: boolean;
  reason: 'not_needed_chat' | 'not_requested' | 'knowledge_disabled' | 'disabled_by_context' | 'ok' | 'no_evidence' | 'upstream_error';
  resultCount: number;
  latencyMs?: number;
  /** Actual approved Knowledge generation reported by the service, when present. */
  generationId?: string;
  /** Service-reported retrieval latency (not the local wrapper wall time). */
  serviceLatencyMs?: number;
  fallbackMode?: string;
  rerankApplied?: boolean;
}

export interface TutorV2Decision {
  strategyId: string;
  why: string[];
  retrieval: TutorV2RetrievalInfo;
  graph: { matchedConceptIds: string[]; selectedConceptId: string | null };
  token: { providerCalls: number; estimatedPromptTokens: number; sourceExcerptChars: number; remainingBudget: number };
}

export interface TutorV2TurnResponse extends TutorTurnResponse {
  translation?: string;
  difficulty: TutorDifficulty;
  expectedEvidence?: ExpectedEvidence;
  rationale: string;
  phaseTrace: TeachingPhase[];
  inputType: TutorV2InputType;
  intent: TutorV2Intent;
  decision: TutorV2Decision;
  /** Phase 1A default-off generative expression layer; optional and never changes the rule decision. */
  generationV2?: TutorGenerationV2Info;
  /** Phase 4 default-off model fallback for open-ended answers; rules stay authoritative on failure. */
  evaluationV2?: TutorEvaluatorV2Info;
  /** Independent rule-first answer/control verdict; never writes evidence or mastery itself. */
  answerEvaluationV2?: TutorAnswerEvaluationV2;
  /** Bounded, read-only context summary assembled by the service for this turn. */
  contextBundleV2?: TutorContextBundleV2;
  /** Content-free request→plan→retrieval→model→evaluation→evidence lineage IDs. */
  traceV2?: TutorTraceV2;
  evidenceProposal?: TutorV2EvidenceProposal;
  masteryBefore?: { conceptId: string; status: TutorV2KnowledgeStatus; masteryEstimate: number; evidenceCount: number };
  memoryV2?: TutorV2MemoryInfo;
  /** Phase 5 advisory shadow only; present only when its separate flag is enabled. */
  strategyV2?: TutorStrategyV2Info;
  /** Phase 5 conservative execution result; present only when its additional flag is enabled. */
  strategyExecution?: TutorStrategyExecutionV2Info;
  /** Phase 5 visual (emoji + text) choice activity; present only when its separate flag is enabled. */
  activityV2?: VisualActivityV2Info;
  /** Phase 5 original story/roleplay branch step; present only when its separate flag is enabled. */
  narrativeV2?: NarrativeV2Info;
  /** Phase 5 text-match read-aloud feedback; never a pronunciation score. */
  readAloudV2?: ReadAloudFeedbackV2Info;
  /** Approved original-song metadata only; never includes lyrics/audio or playback. */
  songSuggestion?: SongSuggestionV2;
  state: TutorV2SessionState;
  shadow: true;
}

export interface TutorV2RetrievalResult {
  status: number;
  body: unknown;
}

export type TutorV2Retrieve = (
  input: {
    query: string;
    topK: number;
    language?: 'zh' | 'en' | 'mixed' | 'unknown';
    ageMonths?: number;
    collectionIds?: string[];
    conceptIds?: string[];
    rerank?: boolean;
  },
  options: { signal?: AbortSignal },
) => Promise<TutorV2RetrievalResult>;

export interface RunTutorV2Options {
  request: TutorV2Request;
  previous?: TutorV2SessionState | null;
  retrieve: TutorV2Retrieve;
  knowledgeEnabled: boolean;
  now?: Date;
  turnId?: string;
  signal?: AbortSignal;
  /** Separate YAYA_TUTOR_STRATEGY_V2_ENABLED opt-in; never changes the core turn. */
  strategyV2?: boolean;
  /** Requires strategyV2 and YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED. */
  strategyExecution?: boolean;
  /** Requires YAYA_ACTIVITY_V2_ENABLED; never changes core evidence semantics. */
  visualActivity?: boolean;
  /** Requires YAYA_NARRATIVE_V2_ENABLED; original scripts only, no model call or mastery. */
  narrative?: boolean;
  /** Requires YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED; text-match feedback only. */
  readAloudFeedback?: boolean;
  songSuggestion?: SongSuggestionV2 | null;
  /** Phase 4 default-off model fallback Evaluator, injected only when its flag/adapter are enabled. */
  evaluateOpenAnswer?: TutorEvaluatorV2Evaluate;
}

export interface TutorV2RunResult {
  state: TutorV2SessionState;
  response: TutorV2TurnResponse;
}

const INTENTS: readonly TutorV2Intent[] = ['chat', 'teach', 'practice', 'review', 'clarify', 'answer'];
const INPUT_TYPES: readonly TutorV2InputType[] = ['text', 'voice_transcript', 'activity_choice', 'narrative_choice'];
const REQUEST_MODES: readonly TutorV2RequestMode[] = ['interactive', 'chat', 'practice', 'review'];
const KINDS: readonly TutorV2ConceptKind[] = ['word', 'sentence', 'reading', 'knowledge'];
const STATUSES: readonly TutorV2KnowledgeStatus[] = ['unknown', 'introduced', 'developing', 'likely_mastered', 'needs_review'];
const EVIDENCE_TYPES: readonly TutorEvidenceType[] = ['spoken_answer', 'choice', 'repeat', 'action', 'recall'];
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const COLLECTION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TURN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const SESSION_BINDING_KEY = /^[A-Za-z0-9_-]{16,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedString(value: unknown, max: number, allowEmpty = false): value is string {
  return typeof value === 'string' && (allowEmpty || value.length > 0) && value.length <= max && !CONTROL_CHARS.test(value);
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function validateTutorV2Request(input: unknown):
  { ok: true; value: TutorV2Request } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  if (!boundedString(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (!boundedString(input.sessionId, 120)) errors.push('sessionId_invalid');
  if (input.turnId !== undefined) {
    if (typeof input.turnId !== 'string' || !TURN_ID.test(input.turnId)) errors.push('turnId_invalid');
  }
  if (input.sessionBindingKey !== undefined) {
    if (typeof input.sessionBindingKey !== 'string' || !SESSION_BINDING_KEY.test(input.sessionBindingKey)) {
      errors.push('sessionBindingKey_invalid');
    }
  }
  const rawInput = input.input;
  if (!isRecord(rawInput)) errors.push('input_invalid');
  else {
    if (!INPUT_TYPES.includes(rawInput.type as TutorV2InputType)) errors.push('input.type_invalid');
    if (typeof rawInput.text !== 'string') errors.push('input.text_invalid');
    else {
      const text = normalizeText(rawInput.text);
      if (!text || text.length > TUTOR_V2_MAX_TEXT || CONTROL_CHARS.test(rawInput.text)) errors.push('input.text_invalid');
    }
    if (rawInput.confidence !== undefined && (
      typeof rawInput.confidence !== 'number'
      || !Number.isFinite(rawInput.confidence)
      || rawInput.confidence < 0
      || rawInput.confidence > 1
    )) errors.push('input.confidence_invalid');
  }
  if (input.mode !== undefined && !REQUEST_MODES.includes(input.mode as TutorV2RequestMode)) errors.push('mode_invalid');
  const rawContext = input.context;
  if (rawContext !== undefined) {
    if (!isRecord(rawContext)) errors.push('context_invalid');
    else {
      if (rawContext.courseId !== undefined && !boundedString(rawContext.courseId, 120)) errors.push('context.courseId_invalid');
      if (rawContext.conceptId !== undefined && !boundedString(rawContext.conceptId, 160)) errors.push('context.conceptId_invalid');
      if (rawContext.ageMonths !== undefined && (!Number.isInteger(rawContext.ageMonths) || (rawContext.ageMonths as number) < 0 || (rawContext.ageMonths as number) > 120)) errors.push('context.ageMonths_invalid');
      if (rawContext.language !== undefined && !['zh', 'en', 'mixed', 'unknown'].includes(String(rawContext.language))) errors.push('context.language_invalid');
      if (rawContext.collectionIds !== undefined && (
        !Array.isArray(rawContext.collectionIds)
        || rawContext.collectionIds.length > 10
        || rawContext.collectionIds.some((item) => typeof item !== 'string' || !COLLECTION_ID.test(item))
      )) errors.push('context.collectionIds_invalid');
      if (rawContext.conceptIds !== undefined && (
        !Array.isArray(rawContext.conceptIds)
        || rawContext.conceptIds.length > 20
        || rawContext.conceptIds.some((item) => (
          typeof item !== 'string'
          || !item.trim()
          || item.length > 120
          || CONTROL_CHARS.test(item)
        ))
      )) errors.push('context.conceptIds_invalid');
      if (rawContext.retrieval !== undefined) {
        if (!isRecord(rawContext.retrieval)) errors.push('context.retrieval_invalid');
        else {
          if (rawContext.retrieval.enabled !== undefined && typeof rawContext.retrieval.enabled !== 'boolean') errors.push('context.retrieval.enabled_invalid');
          if (rawContext.retrieval.rerank !== undefined && typeof rawContext.retrieval.rerank !== 'boolean') errors.push('context.retrieval.rerank_invalid');
          if (rawContext.retrieval.topK !== undefined && (!Number.isInteger(rawContext.retrieval.topK) || (rawContext.retrieval.topK as number) < 1 || (rawContext.retrieval.topK as number) > 5)) errors.push('context.retrieval.topK_invalid');
        }
      }
      if (rawContext.memory !== undefined) {
        if (!isRecord(rawContext.memory)) errors.push('context.memory_invalid');
        else {
          if (rawContext.memory.enabled !== undefined && typeof rawContext.memory.enabled !== 'boolean') errors.push('context.memory.enabled_invalid');
          if (rawContext.memory.limit !== undefined && (!Number.isInteger(rawContext.memory.limit) || (rawContext.memory.limit as number) < 1 || (rawContext.memory.limit as number) > 5)) errors.push('context.memory.limit_invalid');
        }
      }
      if (rawContext.concepts !== undefined) {
        if (!Array.isArray(rawContext.concepts) || rawContext.concepts.length > TUTOR_V2_MAX_CONTEXT_CONCEPTS) errors.push('context.concepts_invalid');
        else {
          for (const [index, item] of rawContext.concepts.entries()) {
            if (!isRecord(item) || !boundedString(item.conceptId, 160) || !boundedString(item.title, 240)) {
              errors.push(`context.concepts[${index}]_invalid`);
              continue;
            }
            if (item.kind !== undefined && !KINDS.includes(item.kind as TutorV2ConceptKind)) errors.push(`context.concepts[${index}].kind_invalid`);
            if (item.prerequisiteIds !== undefined) {
              if (
                !Array.isArray(item.prerequisiteIds)
                || item.prerequisiteIds.length > TUTOR_V2_MAX_CONCEPT_PREREQUISITES
                || item.prerequisiteIds.some((conceptId) => (
                  !boundedString(conceptId, 160) || conceptId === item.conceptId
                ))
              ) errors.push(`context.concepts[${index}].prerequisiteIds_invalid`);
            }
            if (item.labels !== undefined) {
              if (!isRecord(item.labels)
                || (item.labels.en !== undefined && !boundedString(item.labels.en, 240))
                || (item.labels.zh !== undefined && !boundedString(item.labels.zh, 240))) errors.push(`context.concepts[${index}].labels_invalid`);
            }
          }
        }
      }
      if (rawContext.knowledgeStates !== undefined) {
        if (!Array.isArray(rawContext.knowledgeStates) || rawContext.knowledgeStates.length > TUTOR_V2_MAX_CONTEXT_CONCEPTS) errors.push('context.knowledgeStates_invalid');
        else {
          for (const [index, item] of rawContext.knowledgeStates.entries()) {
            if (!isRecord(item)
              || !boundedString(item.conceptId, 160)
              || !STATUSES.includes(item.status as TutorV2KnowledgeStatus)
              || typeof item.masteryEstimate !== 'number' || !Number.isFinite(item.masteryEstimate)
              || item.masteryEstimate < 0 || item.masteryEstimate > 1
              || !Number.isInteger(item.evidenceCount) || (item.evidenceCount as number) < 0 || (item.evidenceCount as number) > 10000) {
              errors.push(`context.knowledgeStates[${index}]_invalid`);
              continue;
            }
            if (item.nextReviewAt !== undefined && item.nextReviewAt !== null && (
              typeof item.nextReviewAt !== 'string' || item.nextReviewAt.length > 40 || Number.isNaN(Date.parse(item.nextReviewAt))
            )) errors.push(`context.knowledgeStates[${index}].nextReviewAt_invalid`);
          }
        }
      }
    }
  }
  if (errors.length) return { ok: false, errors };
  const rawCheckedContext = rawContext as Record<string, unknown> | undefined;
  const context: TutorV2Context | undefined = rawCheckedContext ? {
    ...(rawCheckedContext.courseId !== undefined ? { courseId: rawCheckedContext.courseId as string } : {}),
    ...(rawCheckedContext.conceptId !== undefined ? { conceptId: rawCheckedContext.conceptId as string } : {}),
    ...(rawCheckedContext.ageMonths !== undefined ? { ageMonths: rawCheckedContext.ageMonths as number } : {}),
    ...(rawCheckedContext.language !== undefined ? { language: rawCheckedContext.language as TutorV2Context['language'] } : {}),
    ...(rawCheckedContext.collectionIds !== undefined ? { collectionIds: [...(rawCheckedContext.collectionIds as string[])] } : {}),
    ...(rawCheckedContext.conceptIds !== undefined ? {
      conceptIds: [...new Set((rawCheckedContext.conceptIds as string[]).map((item) => item.trim()))],
    } : {}),
    ...(rawCheckedContext.retrieval !== undefined ? { retrieval: { ...(rawCheckedContext.retrieval as Record<string, unknown>) } } : {}),
    ...(rawCheckedContext.memory !== undefined ? { memory: { ...(rawCheckedContext.memory as Record<string, unknown>) } } : {}),
    ...(rawCheckedContext.concepts !== undefined ? {
      concepts: (rawCheckedContext.concepts as Array<Record<string, unknown>>).map((item) => ({
        conceptId: item.conceptId as string,
        title: item.title as string,
        ...(item.kind !== undefined ? { kind: item.kind as TutorV2ConceptKind } : {}),
        ...(item.labels !== undefined ? { labels: { ...(item.labels as Record<string, unknown>) } } : {}),
        ...(item.prerequisiteIds !== undefined ? {
          prerequisiteIds: [...new Set(item.prerequisiteIds as string[])],
        } : {}),
      })),
    } : {}),
    ...(rawCheckedContext.knowledgeStates !== undefined ? {
      knowledgeStates: (rawCheckedContext.knowledgeStates as Array<Record<string, unknown>>).map((item) => ({
        conceptId: item.conceptId as string,
        status: item.status as TutorV2KnowledgeStatus,
        masteryEstimate: item.masteryEstimate as number,
        evidenceCount: item.evidenceCount as number,
        ...(item.nextReviewAt !== undefined ? { nextReviewAt: item.nextReviewAt as string | null } : {}),
      })),
    } : {}),
  } : undefined;
  const rawInputChecked = rawInput as Record<string, unknown>;
  return {
    ok: true,
    value: {
      learnerId: input.learnerId as string,
      sessionId: input.sessionId as string,
      ...(input.turnId !== undefined ? { turnId: input.turnId as string } : {}),
      ...(input.sessionBindingKey !== undefined ? { sessionBindingKey: input.sessionBindingKey as string } : {}),
      input: {
        type: rawInputChecked.type as TutorV2InputType,
        text: normalizeText(rawInputChecked.text as string),
        ...(rawInputChecked.confidence !== undefined ? { confidence: rawInputChecked.confidence as number } : {}),
      },
      ...(input.mode !== undefined ? { mode: input.mode as TutorV2RequestMode } : {}),
      ...(context ? { context } : {}),
    },
  };
}

function conceptSuffix(conceptId: string): string {
  const index = conceptId.indexOf(':');
  return index >= 0 ? conceptId.slice(index + 1) : conceptId;
}

function conceptKind(conceptId: string, concept?: TutorV2Concept): TutorV2ConceptKind {
  if (concept?.kind) return concept.kind;
  if (conceptId.startsWith('word:')) return 'word';
  if (conceptId.startsWith('sentence:')) return 'sentence';
  if (conceptId.startsWith('reading:')) return 'reading';
  return 'knowledge';
}

function termHit(text: string, term: string): boolean {
  const needle = normalizeText(term.toLowerCase());
  if (!needle) return false;
  const haystack = normalizeText(text.toLowerCase());
  if (/^[a-z0-9' -]+$/.test(needle)) {
    const padded = ` ${haystack.replace(/[^a-z0-9']+/g, ' ').trim()} `;
    if (padded.includes(` ${needle} `)) return true;
    if (needle.length >= 3 && !needle.includes(' ')) {
      return padded.includes(` ${needle}s `) || padded.includes(` ${needle}es `);
    }
    return false;
  }
  const compactNeedle = needle.replace(/\s+/g, '');
  const compactHaystack = haystack.replace(/\s+/g, '');
  return compactHaystack.includes(compactNeedle);
}

function termsForConcept(conceptId: string, concept?: TutorV2Concept): string[] {
  const terms = [
    concept?.title || '',
    concept?.labels?.en || '',
    concept?.labels?.zh || '',
    conceptKind(conceptId, concept) === 'word' ? conceptSuffix(conceptId) : '',
  ];
  return [...new Set(terms.map((item) => item.trim()).filter((item) => item.length > 0 && item.length <= 200))].slice(0, 8);
}

function rankConceptMatches(text: string, concepts: readonly TutorV2Concept[]): Array<{ concept: TutorV2Concept; score: number }> {
  const scored: Array<{ concept: TutorV2Concept; score: number }> = [];
  for (const concept of concepts) {
    let best = 0;
    for (const term of termsForConcept(concept.conceptId, concept)) {
      if (!termHit(text, term)) continue;
      best = Math.max(best, term.length + (concept.kind === 'word' ? 2 : 0));
    }
    if (best > 0) scored.push({ concept, score: best });
  }
  return scored.sort((a, b) => b.score - a.score || a.concept.conceptId.localeCompare(b.concept.conceptId));
}

const TEACH_CUE_ZH = /教我|讲讲|讲一讲|讲一下|给我讲|解释|是什么|什么意思|怎么读|怎么念|怎么说|叫什么|我不认识|不认识|我不知道.{0,8}(?:英语|单词|意思)|我想学|学一学|为什么|怎么做|有多少|在哪里/;
const TEACH_CUE_EN = /\b(what is|what's|how do you say|how to say|teach me|explain|tell me about|i don't know (?:the )?word|i want to learn|learn about|what does .+ mean|why (?:is|do|does)|how (?:do|does|can))\b/i;
const CHAT_CUE = /你好|您好|嗨|哈喽|早上好|晚上好|午安|晚安|再见|拜拜|谢谢|谢谢你|我爱你|喜欢你|我喜欢|开心|难过|害怕|累了|好困|想玩|陪我玩|聊聊天|无聊|你好吗|你是谁|讲(?:个)?故事|唱(?:个)?歌|唱歌|你喜欢|喜欢.*吗|我叫|我的名字|\b(?:hello|hi|hey|bye|goodbye|thanks|thank you|love you|how are you|who are you|tell me a story|sing a song|play with me|i am happy|i'm happy|i am sad|i'm sad|i am tired|i'm tired|i am sleepy|i'm sleepy|i'm scared|i am scared|i'm bored|i am bored|my name is|do you like|i like)\b/i;
const SING_CUE = /唱(?:个)?歌|唱歌|sing a song|sing me/i;
const STORY_CUE = /讲故事|讲(?:个)?故事|tell me a story|tell a story/i;
const SAD_CUE = /难过|害怕|累了|好困|伤心|孤独|哭|sad|tired|sleepy|scared|cry/i;
const NO_ANSWER_CUE = /不知道|不会|忘了|不记得|不懂|skip|pass|dunno|i don't know|i dont know|not sure/i;
const SWITCH_ACTIVITY_CUE = /换个(?:游戏|活动|玩法)|换一个(?:游戏|活动|玩法)|换种(?:游戏|玩法)|换别的|玩点别的|玩别的|不想玩(?:这个|了)|别玩这个|不想做这个|\b(?:switch|change)\s+(?:to\s+)?(?:a\s+|another\s+|the\s+)?(?:game|activity)\b|\bswitch\s+(?:games|activities)\b|\b(?:play|do)\s+(?:something|a different activity|another game|a different game)\b|\blet'?s\s+play\s+something\s+else\b/i;
const LEARN_REFUSAL_CUE = /(?:不想|不要|不)(?:再)?(?:学|练|继续|继续学|学下去|上课|听课)|不学了|不练了|别教了|先不学|暂停(?:学习|一下|吧)?|停一下|停一停|停下来|先停一下|休息(?:一下|一会|一会儿)|我想休息|想休息|累了|好困|\b(?:i\s+)?(?:don'?t|do not|dont)\s+(?:want|feel like)\s+to\s+(?:learn|study|practice|continue|do this)|\bi\s+want\s+to\s+(?:stop|quit|rest)\b|\bi(?:'m| am)\s+(?:done|tired|sleepy)\b|\bno\s+more\s+(?:learning|studying|practice)\b|\bstop\s+(?:learning|teaching|now)\b|\blet'?s\s+(?:stop|pause|take a break)\b|\btake\s+a\s+break\b|\bnot\s+now\b/i;
const SLOW_PRONUNCIATION_CUE = /不会(?:读|念|说|发音)|不知道怎么(?:读|念|说)|怎么读|怎么念|怎么发音|发音不准|发音不标准|read (?:it|this|that)\b|how (?:do|to) (?:i |you )?(?:say|pronounce)|pronounce|pronunciation|slow(?:ly)?\b/i;
const ANSWER_STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'am', 'to', 'of', 'in', 'on', 'and', 'it', 'this', 'that',
  'i', 'you', 'we', 'my', 'your', 'me', 'do', 'does', 'can', 'be', 'at', 'for', 'with',
]);

function hasTeachCue(text: string): boolean {
  return TEACH_CUE_ZH.test(text) || TEACH_CUE_EN.test(text);
}

function isLearnRefusal(text: string): boolean {
  return LEARN_REFUSAL_CUE.test(text);
}

function isSwitchActivityRequest(text: string): boolean {
  return SWITCH_ACTIVITY_CUE.test(text);
}

function isLowConfidenceVoiceInput(input: TutorV2Request['input']): boolean {
  return input.type === 'voice_transcript'
    && typeof input.confidence === 'number'
    && Number.isFinite(input.confidence)
    && input.confidence < TUTOR_V2_ASR_CONFIDENCE_THRESHOLD;
}

function classifyIntent(input: {
  text: string;
  mode: TutorV2RequestMode;
  pending: TutorV2Pending | null;
  conceptMatched: boolean;
}): TutorV2Intent {
  const { text, mode, pending, conceptMatched } = input;
  const chatCue = CHAT_CUE.test(text);
  const teachCue = hasTeachCue(text);
  const questionCue = /[?？]/.test(text) || /^(?:what|why|how|where|when|who|which|is|are|can|do|does|请问|为什么|怎么|什么)/i.test(text);
  if (mode === 'chat') return 'chat';
  // Refusal, pause and switching-activity requests are control intent, never an
  // answer to the pending question. Check them before the pending-answer path
  // so "我不想学了", "不要继续" and "换个游戏" are not scored as incorrect.
  if (isLearnRefusal(text) || isSwitchActivityRequest(text)) return 'chat';
  if (pending) {
    if (mode === 'review' && !teachCue && !chatCue) return 'answer';
    if (teachCue || (questionCue && (conceptMatched || /[?？]/.test(text))) || conceptMatched && /[?？]/.test(text)) return 'teach';
    if (chatCue && !touchesPendingAnswer(text, pending)) return 'chat';
    if (NO_ANSWER_CUE.test(text)) return 'answer';
    return mode === 'interactive' || mode === 'practice' ? 'answer' : 'chat';
  }
  if (teachCue || (conceptMatched && !chatCue)) return 'teach';
  if (chatCue) return 'chat';
  if (mode === 'review') return 'review';
  if (mode === 'practice') return 'practice';
  return 'clarify';
}

function externalConceptId(text: string): string {
  let hash = 0x811c9dc5;
  const normalized = normalizeText(text.toLowerCase());
  for (let index = 0; index < normalized.length; index += 1) {
    hash = Math.imul(hash ^ normalized.charCodeAt(index), 0x01000193) >>> 0;
  }
  return `knowledge:${hash.toString(16).padStart(8, '0')}`;
}

function shouldUseContextConcept(
  text: string,
  conceptId: string | undefined,
  concept: TutorV2Concept | undefined,
  conceptCount: number,
): boolean {
  if (!conceptId) return false;
  if (conceptCount === 0) return true;
  if (termsForConcept(conceptId, concept).some((term) => termHit(text, term))) return true;
  const stripped = text
    .replace(/(请|帮我|给我|教我|讲讲|讲一讲|讲一下|学一学|这个|这个单词|它|再讲|再说|再教|一起|please|teach me|tell me about|again|this one)/gi, '')
    .replace(/[\s,.!?，。！？、:：;；"'“”‘’()（）-]/g, '');
  return stripped.length === 0;
}

function conceptLabel(conceptId: string, concept?: TutorV2Concept): string {
  const title = concept?.title || conceptSuffix(conceptId);
  return title.length > 120 ? `${title.slice(0, 117)}...` : title;
}

function statusToDifficulty(state: TutorV2KnowledgeState | undefined): TutorDifficulty {
  if (!state || state.status === 'unknown' || state.status === 'introduced' || state.status === 'needs_review') return 'easy';
  if (state.status === 'developing') return 'normal';
  return 'challenge';
}

function dueReview(state: TutorV2KnowledgeState | undefined, now: Date): boolean {
  if (!state?.nextReviewAt) return false;
  const due = Date.parse(state.nextReviewAt);
  return Number.isFinite(due) && due <= now.getTime();
}

function choosePracticeTarget(context: TutorV2Context, now: Date, review: boolean): string | null {
  const concepts = context.concepts ?? [];
  const states = new Map((context.knowledgeStates ?? []).map((state) => [state.conceptId, state]));
  const candidates = concepts.length ? concepts.map((concept) => concept.conceptId) : [...states.keys()];
  if (!candidates.length) return null;
  const rank = (conceptId: string): number => {
    const state = states.get(conceptId);
    if (!state) return 3;
    if (state.status === 'needs_review') return 0;
    if (dueReview(state, now)) return 1;
    if (state.status === 'developing') return 4;
    if (state.status === 'unknown' || state.status === 'introduced') return 2;
    return 5;
  };
  const kindOrder = (conceptId: string): number => {
    const kind = conceptKind(conceptId, concepts.find((concept) => concept.conceptId === conceptId));
    return kind === 'word' ? 0 : kind === 'sentence' ? 1 : kind === 'reading' ? 2 : 3;
  };
  return [...new Set(candidates)].sort((a, b) => {
    const stateA = states.get(a);
    const stateB = states.get(b);
    if (review) {
      const difference = rank(a) - rank(b);
      if (difference) return difference;
    }
    if (Boolean(stateA) !== Boolean(stateB)) return stateA ? -1 : 1;
    return (stateA?.masteryEstimate ?? 0) - (stateB?.masteryEstimate ?? 0)
      || (stateA?.nextReviewAt ?? '').localeCompare(stateB?.nextReviewAt ?? '')
      || kindOrder(a) - kindOrder(b)
      || a.localeCompare(b);
  })[0] ?? null;
}

/**
 * Deterministic, display-only word parts. This is a teaching scaffold hint, not
 * a linguistic syllable/phoneme claim; it deliberately stays small and bounded.
 */
function wordBreakdownParts(title: string): string[] {
  const normalized = normalizeText(title);
  if (!normalized) return [];
  const words = normalized.split(' ').filter(Boolean);
  if (words.length > 1) return words.slice(0, 5);
  const letters = normalized.replace(/[^A-Za-z]/g, '');
  if (!letters) {
    const characters = [...normalized].filter((character) => /[\p{L}\p{N}]/u.test(character));
    return characters.length > 1 && characters.length <= 8 ? characters : [];
  }
  if (letters.length <= 1) return [letters.toLowerCase()];
  if (letters.length <= 3) return [...letters.toLowerCase()];
  const parts: string[] = [];
  for (let index = 0; index < letters.length; index += 2) {
    parts.push(letters.slice(index, index + 2).toLowerCase());
  }
  if (parts.length > 1 && parts[parts.length - 1].length === 1) {
    const last = parts.pop() as string;
    const previous = parts.pop() as string;
    parts.push(`${previous}${last}`);
  }
  return parts;
}

function buildScaffoldStep(input: {
  title: string;
  kind: TutorV2ConceptKind;
  pending: TutorV2Pending;
}): { terms: string[]; responseText: string; translation: string; rationale: string } {
  const { title, kind, pending } = input;
  if (kind === 'word') {
    const parts = wordBreakdownParts(title);
    if (parts.length > 1) {
      const first = parts[0];
      return {
        terms: [...new Set([first, ...pending.acceptedTerms])],
        responseText: `Let's make it smaller. Break "${title}" into parts: ${parts.join(' · ')}. Listen and say the first part: "${first}".`,
        translation: `我们把它拆小一点：“${title}”可以分成 ${parts.join(' · ')}。先听并说出第一部分：“${first}”。`,
        rationale: '连续未正确：保留同一目标并拆成更小的部分，下一轮先接受第一部分，仍只记尝试证据，不把失败算作掌握。',
      };
    }
  }
  if (kind === 'sentence') {
    const words = title.split(/\s+/).filter(Boolean);
    if (words.length > 2) {
      const firstStep = words.slice(0, Math.max(1, Math.min(2, words.length - 1))).join(' ');
      return {
        terms: [...new Set([firstStep, ...pending.acceptedTerms])],
        responseText: `Let's make it smaller. Say just the first part: "${firstStep}". Then we can build the whole sentence together.`,
        translation: `我们把句子变短一点：先说第一部分“${firstStep}”，然后再一起把整句话说出来。`,
        rationale: '连续未正确：保留同一句目标并缩短为先说第一个短语，下一轮先接受该部分，仍只记尝试证据。',
      };
    }
  }
  return {
    terms: [...pending.acceptedTerms],
    responseText: `Let's make it easier. Listen again: "${title}". We can take one small step at a time.`,
    translation: `我们再把它变简单一点：再听一遍“${title}”，一小步一小步来。`,
    rationale: '连续未正确：保留同一目标、缩短提示并继续提供小步骤，仍只记尝试证据。',
  };
}

const EVALUATOR_ERROR_COPY: Record<string, { en: string; zh: string }> = {
  misconception: { en: 'Let\'s check that idea with a small example.', zh: '我们用一个例子来检查这个想法。' },
  recall_failure: { en: 'Let\'s recall it in smaller steps.', zh: '我们分小步再回忆一下。' },
  procedure_error: { en: 'Let\'s do it one step at a time.', zh: '我们一步一步来做。' },
  language_confusion: { en: 'Let\'s say it together in both languages.', zh: '我们用两种语言一起说一说。' },
  pronunciation: { en: 'Let\'s say it slowly, part by part.', zh: '我们慢慢来，一部分一部分地说。' },
  incomplete: { en: 'You have part of it. Let\'s add the missing part.', zh: '你已经说对了一部分，我们补上缺的部分。' },
  off_topic: { en: 'Let\'s come back to our question.', zh: '我们回到刚才的问题吧。' },
};

function buildEvaluatorFeedbackPlan(input: {
  feedbackAction: string;
  errorType?: string;
  title: string;
  kind: TutorV2ConceptKind;
  pending: TutorV2Pending;
}): {
  action: TutorAction;
  strategyId: string;
  difficulty: TutorDifficulty;
  responseText: string;
  translation: string;
  nextStep?: TutorAction;
  terms?: string[];
} | null {
  const { feedbackAction, errorType, title, kind, pending } = input;
  const copy = (errorType && EVALUATOR_ERROR_COPY[errorType]) || {
    en: 'Let\'s try a smaller step.', zh: '我们换小一点的一步。',
  };
  if (feedbackAction === 'demonstrate') {
    return {
      action: 'demonstrate',
      strategyId: 'answer-evaluator-demonstrate',
      difficulty: 'easy',
      responseText: `Let's look at "${title}" again. ${copy.en} Listen carefully, then try once more.`,
      translation: `我们再来看一遍“${title}”。${copy.zh}先仔细听，然后再试一次。`,
      nextStep: 'ask',
    };
  }
  if (feedbackAction === 'simplify') {
    const scaffold = buildScaffoldStep({ title, kind, pending });
    return {
      action: 'hint',
      strategyId: 'answer-evaluator-simplify',
      difficulty: 'easy',
      responseText: scaffold.responseText,
      translation: scaffold.translation,
      nextStep: 'ask',
      terms: scaffold.terms,
    };
  }
  if (feedbackAction === 'hint') {
    return {
      action: 'hint',
      strategyId: 'answer-evaluator-hint',
      difficulty: 'easy',
      responseText: `${copy.en} Listen to "${title}" again, then try once more.`,
      translation: `${copy.zh}再听一遍“${title}”，然后再试一次。`,
      nextStep: 'ask',
    };
  }
  if (feedbackAction === 'retry') {
    return {
      action: 'ask',
      strategyId: 'answer-evaluator-retry',
      difficulty: 'easy',
      responseText: `Let's try that again. ${copy.en} Take your time, then tell me about "${title}".`,
      translation: `我们再试一次。${copy.zh}慢慢来，再说说“${title}”。`,
      nextStep: 'ask',
    };
  }
  if (feedbackAction === 'review') {
    return {
      action: 'review',
      strategyId: 'answer-evaluator-review',
      difficulty: 'easy',
      responseText: `Let's come back to "${title}" for a quick review later. ${copy.en}`,
      translation: `我们稍后再来复习“${title}”。${copy.zh}`,
      nextStep: 'review',
    };
  }
  return null;
}

function chooseNextTargetAfterMastery(context: TutorV2Context, now: Date, excludeId: string): string | null {
  const concepts = context.concepts ?? [];
  const states = new Map((context.knowledgeStates ?? []).map((state) => [state.conceptId, state]));
  const conceptMap = new Map(concepts.map((concept) => [concept.conceptId, concept]));
  const prerequisitesSatisfied = (conceptId: string): boolean => {
    const prerequisiteIds = conceptMap.get(conceptId)?.prerequisiteIds ?? [];
    return prerequisiteIds.every((prerequisiteId) => {
      const prerequisiteState = states.get(prerequisiteId);
      return prerequisiteState?.status === 'likely_mastered'
        && prerequisiteState.masteryEstimate >= TUTOR_V2_MASTERY_ADVANCE_MIN
        && !dueReview(prerequisiteState, now);
    });
  };
  const conceptIds = new Set<string>([
    ...concepts.map((concept) => concept.conceptId),
    ...states.keys(),
  ]);
  conceptIds.delete(excludeId);
  const feasible = [...conceptIds].filter((conceptId) => {
    const state = states.get(conceptId);
    return !(state?.status === 'likely_mastered' && !dueReview(state, now))
      && prerequisitesSatisfied(conceptId);
  });
  const successorRank = (conceptId: string): number => (
    conceptMap.get(conceptId)?.prerequisiteIds?.includes(excludeId) ? 0 : 1
  );
  const stateRank = (state: TutorV2KnowledgeState | undefined): number => {
    if (!state) return 0;
    if (state.status === 'unknown') return 1;
    if (state.status === 'introduced') return 2;
    if (state.status === 'developing') return 3;
    if (state.status === 'needs_review') return 4;
    return 5;
  };
  return feasible.sort((left, right) => {
    const stateLeft = states.get(left);
    const stateRight = states.get(right);
    return successorRank(left) - successorRank(right)
      || stateRank(stateLeft) - stateRank(stateRight)
      || (stateLeft?.masteryEstimate ?? 0) - (stateRight?.masteryEstimate ?? 0)
      || (stateLeft?.nextReviewAt ?? '').localeCompare(stateRight?.nextReviewAt ?? '')
      || conceptKind(left, conceptMap.get(left)).localeCompare(conceptKind(right, conceptMap.get(right)))
      || left.localeCompare(right);
  })[0] ?? null;
}

function targetTokensFor(term: string): string[] {
  return term.toLowerCase().match(/[a-z]{2,}/g)?.filter((word) => !ANSWER_STOP_WORDS.has(word)) ?? [];
}

function tokenCoverage(text: string, term: string): { matched: number; total: number } {
  const targetTokens = targetTokensFor(term);
  const heard = new Set(text.toLowerCase().match(/[a-z]{2,}/g) ?? []);
  return { matched: targetTokens.filter((word) => heard.has(word)).length, total: targetTokens.length };
}

function touchesPendingAnswer(text: string, pending: TutorV2Pending): boolean {
  if (pending.acceptedTerms.some((term) => termHit(text, term))) return true;
  return tokenCoverage(text, pending.acceptedTerms[0] || '').matched > 0;
}

function evaluateAnswer(text: string, pending: TutorV2Pending): 'correct' | 'partial' | 'incorrect' {
  if (NO_ANSWER_CUE.test(text) && !pending.acceptedTerms.some((term) => termHit(text, term))) return 'incorrect';
  if (pending.acceptedTerms.some((term) => termHit(text, term))) return 'correct';
  const coverage = tokenCoverage(text, pending.acceptedTerms[0] || '');
  if (coverage.total >= 3) {
    const ratio = coverage.matched / coverage.total;
    if (ratio >= 0.75) return 'correct';
    if (ratio >= 0.35) return 'partial';
  }
  return 'incorrect';
}

async function performRetrieval(args: {
  request: TutorV2Request;
  targetLabel: string;
  knowledgeEnabled: boolean;
  retrieve: TutorV2Retrieve;
  signal?: AbortSignal;
}): Promise<{ info: TutorV2RetrievalInfo; refs: SourceCitation[]; chunkIds: string[] }> {
  const { request, targetLabel, knowledgeEnabled, retrieve, signal } = args;
  const context = request.context ?? {};
  const failed = (reason: TutorV2RetrievalInfo['reason']): { info: TutorV2RetrievalInfo; refs: SourceCitation[]; chunkIds: string[] } => ({
    info: { requested: true, attempted: false, used: false, reason, resultCount: 0 },
    refs: [],
    chunkIds: [],
  });
  if (!knowledgeEnabled) return failed('knowledge_disabled');
  if (context.retrieval?.enabled === false) return failed('disabled_by_context');
  const query = normalizeText(`${request.input.text} ${targetLabel}`).slice(0, 300);
  const topK = context.retrieval?.topK ?? 3;
  const started = Date.now();
  try {
    const result = await retrieve({
      query,
      topK,
      ...(context.language ? { language: context.language } : {}),
      ...(context.ageMonths !== undefined ? { ageMonths: context.ageMonths } : {}),
      ...(context.collectionIds?.length ? { collectionIds: context.collectionIds } : {}),
      ...(context.conceptIds?.length ? { conceptIds: context.conceptIds } : {}),
      ...(context.retrieval?.rerank === true ? { rerank: true } : {}),
    }, { signal });
    if (result.status !== 200 || !isRecord(result.body) || !Array.isArray(result.body.results)) {
      const code = isRecord(result.body) && isRecord(result.body.error) ? result.body.error.code : null;
      return { ...failed(code === 'knowledge_disabled' ? 'knowledge_disabled' : 'upstream_error'), info: { requested: true, attempted: true, used: false, reason: code === 'knowledge_disabled' ? 'knowledge_disabled' : 'upstream_error', resultCount: 0 } };
    }
    const refs: SourceCitation[] = [];
    const chunkIds: string[] = [];
    for (const rawResult of result.body.results) {
      if (!isRecord(rawResult) || !isRecord(rawResult.citation)) continue;
      const citation = rawResult.citation;
      if (!validateSourceCitation(citation).ok) continue;
      if (refs.length >= topK) break;
      refs.push(citation as unknown as SourceCitation);
      if (typeof rawResult.chunkId === 'string') chunkIds.push(rawResult.chunkId);
      else if (typeof citation.chunkId === 'string') chunkIds.push(citation.chunkId);
    }
    return {
      info: {
        requested: true,
        attempted: true,
        used: refs.length > 0,
        reason: refs.length ? 'ok' : 'no_evidence',
        resultCount: refs.length,
        latencyMs: Math.max(0, Date.now() - started),
        ...(typeof result.body.generationId === 'string'
          && result.body.generationId.length > 0
          && result.body.generationId.length <= 160
          && !/[\u0000-\u001f\u007f]/.test(result.body.generationId)
          ? { generationId: result.body.generationId }
          : {}),
        ...(typeof result.body.latencyMs === 'number'
          && Number.isFinite(result.body.latencyMs)
          && result.body.latencyMs >= 0
          && result.body.latencyMs <= 600_000
          ? { serviceLatencyMs: result.body.latencyMs }
          : {}),
        ...(typeof result.body.fallbackMode === 'string' ? { fallbackMode: result.body.fallbackMode } : {}),
        ...(typeof result.body.rerankApplied === 'boolean' ? { rerankApplied: result.body.rerankApplied } : {}),
      },
      refs,
      chunkIds,
    };
  } catch {
    return { ...failed('upstream_error'), info: { requested: true, attempted: true, used: false, reason: 'upstream_error', resultCount: 0 } };
  }
}

function emptyState(request: TutorV2Request, now: Date): TutorV2SessionState {
  return {
    sessionId: request.sessionId,
    learnerId: request.learnerId,
    phase: 'observe',
    intent: '',
    currentConceptIds: [],
    recentEvidenceIds: [],
    retrievedChunkIds: [],
    memoryIds: [],
    remainingTokenBudget: TUTOR_V2_CONTEXT_BUDGET,
    schemaVersion: 2,
    turnCount: 0,
    targetConceptId: null,
    pending: null,
    lastAction: null,
    lastIntent: null,
    lastRationale: '',
    lastDifficulty: 'easy',
    updatedAt: now.toISOString(),
  };
}

export async function runTutorV2Turn(options: RunTutorV2Options): Promise<TutorV2RunResult> {
  const { request, previous, retrieve, knowledgeEnabled, signal } = options;
  const now = options.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError('invalid_now');
  const context = request.context ?? {};
  const text = request.input.text;
  const concepts = context.concepts ?? [];
  const conceptMap = new Map(concepts.map((concept) => [concept.conceptId, concept]));
  const stateMap = new Map((context.knowledgeStates ?? []).map((state) => [state.conceptId, state]));
  const matches = rankConceptMatches(text, concepts);
  const pending = previous?.pending ?? null;
  const baseState = previous ?? emptyState(request, now);
  const mode = request.mode ?? 'interactive';
  const isActivityChoice = request.input.type === 'activity_choice';
  const isNarrativeChoice = request.input.type === 'narrative_choice';
  const narrativeAllowed = options.narrative === true;
  const narrativeState = baseState.narrative ?? null;
  const narrativeStartKind = narrativeAllowed && !isNarrativeChoice ? detectNarrativeKind(text) : null;
  let intent: TutorV2Intent;
  if (isNarrativeChoice) {
    intent = narrativeAllowed && narrativeState ? 'chat' : 'clarify';
  } else if (narrativeStartKind) {
    intent = 'chat';
  } else if (isActivityChoice && !pending) {
    intent = 'clarify';
  } else {
    intent = classifyIntent({ text, mode, pending, conceptMatched: matches.length > 0 });
  }
  const turnNo = baseState.turnCount + 1;
  const turnId = options.turnId || `turn-v2-${now.getTime().toString(36)}-${turnNo.toString(36)}`;
  const phaseTrace: TeachingPhase[] = ['observe'];
  let finalPhase: TeachingPhase = 'teach';
  let targetConceptId: string | null = null;
  let pendingNext: TutorV2Pending | null = pending ? { ...pending, acceptedTerms: [...pending.acceptedTerms] } : null;
  let narrativeNext: NarrativeV2State | null = null;
  let narrativeV2: NarrativeV2Info | undefined;
  let action: TutorAction = 'clarify';
  let strategyId = 'clarify-unknown-intent';
  let responseText = '';
  let translation: string | undefined;
  let nextStep: TutorAction | undefined;
  let expectedEvidence: ExpectedEvidence | undefined;
  let difficulty: TutorDifficulty = 'easy';
  let evidenceProposal: TutorV2EvidenceProposal | undefined;
  let evaluationV2: TutorEvaluatorV2Info | undefined;
  let answerUncertaintySource: 'asr' | 'evaluator' | undefined;
  let retryCeilingReached = false;
  let retrievalInfo: TutorV2RetrievalInfo = { requested: false, attempted: false, used: false, reason: 'not_needed_chat', resultCount: 0 };
  let sourceRefs: SourceCitation[] = [];
  let newChunkIds: string[] = [];
  const why: string[] = [];

  if (isNarrativeChoice && narrativeAllowed && narrativeState) {
    pendingNext = null;
    phaseTrace.push('plan', 'teach');
    const advanced = advanceNarrativeV2(narrativeState, text);
    if (advanced) {
      action = advanced.info.kind === 'story' ? 'story' : 'roleplay';
      strategyId = 'narrative-v2-choice';
      responseText = advanced.info.text;
      translation = advanced.info.translation;
      nextStep = advanced.info.completed ? undefined : action;
      narrativeNext = advanced.state;
      narrativeV2 = advanced.info;
      if (advanced.info.completed) {
        finalPhase = 'complete';
        phaseTrace.push('complete');
      }
      why.push('按内置原创分支剧本推进：仅保存叙事 ID/步骤，不把故事选择当成掌握证据，不写 LearningEvidence/Mastery，不调用模型。');
    } else {
      const current = getNarrativeV2(narrativeState);
      if (current) {
        action = current.kind === 'story' ? 'story' : 'roleplay';
        strategyId = 'narrative-v2-reprompt';
        responseText = 'Pick one of the choices to keep going.';
        translation = '选一个选项，我们继续吧。';
        nextStep = action;
        narrativeNext = narrativeState;
        narrativeV2 = current;
        why.push('收到无效的叙事选项：不推进、不猜测，保留当前剧本步骤并请从已有选项中选择；不记录原始输入。');
      } else {
        intent = 'clarify';
        action = 'clarify';
        strategyId = 'narrative-v2-state-invalid';
        responseText = 'Let us pick a story or practice a word together. Which would you like?';
        translation = '我们一起听个故事，或者练一个单词吧。你想选哪个？';
        why.push('叙事状态无效：安全回退到澄清，不继续剧本、不调用模型、不写学习记录。');
      }
    }
  } else if (narrativeStartKind) {
    const started = startNarrativeV2(narrativeStartKind);
    pendingNext = null;
    if (started) {
      action = narrativeStartKind === 'story' ? 'story' : 'roleplay';
      strategyId = `narrative-v2-start-${narrativeStartKind}`;
      responseText = started.info.text;
      translation = started.info.translation;
      nextStep = action;
      narrativeNext = started.state;
      narrativeV2 = started.info;
      phaseTrace.push('plan', 'teach');
      why.push('以项目自编原创短剧本开始情景故事/角色扮演；只提供结构化分支选择，不检索教材、不调用模型、不写 LearningEvidence/Mastery。');
    } else {
      intent = 'clarify';
      action = 'clarify';
      strategyId = 'narrative-v2-unavailable';
      responseText = 'Let us pick a word or a small story together. What would you like?';
      translation = '我们一起选一个单词或小故事吧。你想做什么呢？';
      why.push('没有可用的内置原创剧本：安全澄清，不编造故事、不调用模型。');
    }
  } else if (intent === 'answer' && pending) {
    targetConceptId = pending.conceptId;
    const concept = conceptMap.get(targetConceptId);
    const title = conceptLabel(targetConceptId, concept);
    difficulty = statusToDifficulty(stateMap.get(targetConceptId));
    const lowConfidenceAsr = isLowConfidenceVoiceInput(request.input);
    const ruleOutcome: TutorV2EvidenceProposal['outcome'] = lowConfidenceAsr ? 'uncertain' : evaluateAnswer(text, pending);
    let outcome: TutorV2EvidenceProposal['outcome'] = ruleOutcome;
    const openAnswerEligible = !lowConfidenceAsr
      && (pending.expectedEvidenceType === 'recall' || pending.expectedEvidenceType === 'spoken_answer')
      && (ruleOutcome === 'incorrect' || ruleOutcome === 'partial');
    if (openAnswerEligible && options.evaluateOpenAnswer) {
      try {
        const evaluated = await options.evaluateOpenAnswer({
          request,
          pending: { ...pending, acceptedTerms: [...pending.acceptedTerms] },
          targetConceptId,
          targetTitle: title,
          ruleOutcome,
          signal,
        });
        if (evaluated?.info) evaluationV2 = evaluated.info;
        if (
          evaluated?.applied === true
          && evaluated.outcome !== undefined
          && ['correct', 'partial', 'incorrect', 'uncertain'].includes(evaluated.outcome)
        ) {
          outcome = evaluated.outcome;
        }
      } catch {
        // Model evaluation is an optional fallback: any adapter failure keeps
        // the deterministic rule result and never breaks the teaching turn.
      }
    }
    const modelEvaluated = evaluationV2?.applied === true;
    const previousAttempts = pending.attempts;
    const correct = outcome === 'correct';
    const independent = correct && previousAttempts === 0 && !isActivityChoice && !modelEvaluated;
    const supported = correct && (previousAttempts > 0 || isActivityChoice || modelEvaluated);
    const spokenEvidence = pending.expectedEvidenceType === 'repeat' || pending.expectedEvidenceType === 'spoken_answer';
    const evidenceType: TutorEvidenceType = isActivityChoice ? 'choice' : pending.expectedEvidenceType;
    const confidence = outcome === 'uncertain'
      ? (lowConfidenceAsr
        ? Math.max(0, Math.min(1, request.input.confidence ?? 0))
        : Math.max(0, Math.min(0.5, evaluationV2?.confidence ?? 0.3)))
      : correct
        ? (isActivityChoice ? 0.45 : spokenEvidence ? 0.55 : independent ? 0.72 : 0.5)
        : 0.3;
    evidenceProposal = {
      id: `${turnId}:${targetConceptId}:attempt`,
      conceptId: targetConceptId,
      kind: 'attempt',
      evidenceType,
      outcome,
      countsAsCorrectEvidence: correct,
      independent,
      supported,
      confidence,
      at: now.toISOString(),
      source: 'tutor_v2',
    };
    phaseTrace.push('evaluate', 'persist');
    if (isActivityChoice) {
      why.push('本轮来自视觉选项活动：证据类型记为 choice；即使点选命中也不按独立口语重复或掌握计，仍只是尝试提案。');
    }
    if (evaluationV2) {
      why.push(evaluationV2.applied
        ? `模型 Evaluator 复核结论为 ${evaluationV2.verdict}（置信度 ${evaluationV2.confidence ?? 'n/a'}）；只细化本轮证据提案，模型正确不计为独立掌握，不直接写 mastery。`
        : `模型 Evaluator 未应用结论（${evaluationV2.fallbackReason ?? evaluationV2.mode}），保留规则结果。`);
    }
    if (outcome === 'uncertain') {
      answerUncertaintySource = lowConfidenceAsr ? 'asr' : 'evaluator';
      action = 'ask';
      strategyId = lowConfidenceAsr ? 'answer-asr-uncertain-confirm' : 'answer-evaluator-uncertain-confirm';
      nextStep = 'ask';
      responseText = lowConfidenceAsr
        ? `I didn't hear that clearly. Could you say "${title}" once more?`
        : `I'm not sure I understood your answer. Could you tell me a little more about "${title}"?`;
      translation = lowConfidenceAsr
        ? `刚才没有听清楚。你能再说一遍“${title}”吗？`
        : `我还不确定是否理解了你的回答。你能再多说一点关于“${title}”的内容吗？`;
      expectedEvidence = { evidenceType: pending.expectedEvidenceType, expectedConceptId: targetConceptId };
      pendingNext = { ...pending, acceptedTerms: [...pending.acceptedTerms] };
      phaseTrace.push('plan', 'teach');
      why.push(lowConfidenceAsr
        ? '语音转写置信度低：只生成 uncertain 提案，不计正确也不计错误，不增加尝试次数；保留待答目标并请孩子再说一次。'
        : '模型 Evaluator 判断当前回答不确定：保留待答目标与尝试次数，不计正确也不计错误，请孩子补充说明。');
    } else if (correct) {
      action = 'encourage';
      strategyId = independent
        ? 'answer-correct-independent'
        : modelEvaluated ? 'answer-correct-model-evaluated' : 'answer-correct-supported';
      nextStep = 'review';
      responseText = independent
        ? `Yes! "${title}" — that's right. You tried it yourself.`
        : modelEvaluated
          ? `Yes! That's a good way to explain "${title}". Let's come back to it later.`
          : `That's right! You got "${title}" with a little help. Let's try it again later.`;
      translation = independent
        ? `答对了！“${title}”说得好，这是你自己想出来的。`
        : modelEvaluated
          ? `说得很好！你用自己的话表达了“${title}”的意思，我们稍后再来复习。`
          : `答对了！刚才得到一点提示也说出了“${title}”，稍后再练一次。`;
      pendingNext = null;
      phaseTrace.push('plan', 'teach');
      why.push('回答与目标匹配：生成一条有来源标注的正确证据提案；是否计入掌握仍由既有 LearningEvidence 规则和置信度决定，本轮不直接写 mastery。');
    } else if (previousAttempts + 1 >= TUTOR_V2_MAX_UNSUCCESSFUL_ATTEMPTS) {
      // The default rule core must not loop the same scaffold forever. Preserve
      // this final real attempt proposal, but end the teaching loop gently and
      // clear pending so a later turn never scores this target unless the child
      // asks to learn it again.
      retryCeilingReached = true;
      action = 'encourage';
      strategyId = 'answer-gentle-pause-after-retries';
      difficulty = 'easy';
      nextStep = 'review';
      expectedEvidence = undefined;
      pendingNext = null;
      finalPhase = 'complete';
      responseText = `Let's pause "${title}" for now. You tried several times, and we can try it again later.`;
      translation = `我们先暂停“${title}”吧。你已经认真试了几次，我们以后再一起试。`;
      phaseTrace.push('plan', 'teach', 'complete');
      why.push(`连续未成功的尝试达到上限 ${TUTOR_V2_MAX_UNSUCCESSFUL_ATTEMPTS} 次：保留本轮尝试证据但不计正确、不认定掌握，温和暂停并清除待答目标，避免无限重复同一支架；孩子之后主动要求时可以重新开始。`);
    } else if (previousAttempts + 1 >= 2) {
      const scaffold = buildScaffoldStep({
        title,
        kind: conceptKind(targetConceptId, concept),
        pending,
      });
      action = 'hint';
      strategyId = 'answer-scaffold-after-retries';
      nextStep = 'ask';
      difficulty = 'easy';
      responseText = scaffold.responseText;
      translation = scaffold.translation;
      expectedEvidence = { evidenceType: pending.expectedEvidenceType, expectedConceptId: targetConceptId };
      pendingNext = {
        ...pending,
        attempts: previousAttempts + 1,
        acceptedTerms: scaffold.terms.slice(0, 12),
      };
      phaseTrace.push('plan', 'teach');
      why.push(scaffold.rationale);
    } else if (outcome === 'partial') {
      action = 'hint';
      strategyId = 'answer-partial-hint';
      nextStep = 'ask';
      responseText = `Nearly! Listen again: "${title}". Take your time, then try once more.`;
      translation = `很接近了！再听一遍“${title}”，慢慢来，再试一次。`;
      expectedEvidence = { evidenceType: pending.expectedEvidenceType, expectedConceptId: targetConceptId };
      pendingNext = { ...pending, attempts: previousAttempts + 1, acceptedTerms: [...pending.acceptedTerms] };
      phaseTrace.push('plan', 'teach');
      why.push('回答只与目标部分匹配：给一次更轻的提示并保留同一目标；下一次正确只记“提示后支持”，不是独立掌握证据。');
    } else {
      action = 'hint';
      strategyId = 'answer-incorrect-hint';
      nextStep = 'ask';
      responseText = `Let's try a smaller step. Listen: "${title}". Now you say it.`;
      translation = `我们换小一点的一步：先听“${title}”，然后你来说。`;
      expectedEvidence = { evidenceType: pending.expectedEvidenceType, expectedConceptId: targetConceptId };
      pendingNext = { ...pending, attempts: previousAttempts + 1, acceptedTerms: [...pending.acceptedTerms] };
      phaseTrace.push('plan', 'teach');
      why.push('首次尝试未匹配：生成尝试证据（不计正确证据），先给轻提示并给一次重试机会；仅失败本身不改变掌握估计。');
    }
    if (
      modelEvaluated
      && (outcome === 'incorrect' || outcome === 'partial')
      && pendingNext
      && evaluationV2?.feedbackAction
    ) {
      const feedbackPlan = buildEvaluatorFeedbackPlan({
        feedbackAction: evaluationV2.feedbackAction,
        errorType: evaluationV2.errorType,
        title,
        kind: conceptKind(targetConceptId, concept),
        pending: pendingNext,
      });
      if (feedbackPlan) {
        action = feedbackPlan.action;
        strategyId = feedbackPlan.strategyId;
        difficulty = feedbackPlan.difficulty;
        responseText = feedbackPlan.responseText;
        translation = feedbackPlan.translation;
        nextStep = feedbackPlan.nextStep;
        if (feedbackPlan.terms) {
          pendingNext = { ...pendingNext, acceptedTerms: feedbackPlan.terms.slice(0, 12) };
        }
        expectedEvidence = { evidenceType: pending.expectedEvidenceType, expectedConceptId: targetConceptId };
        why.push(`模型 Evaluator 反馈动作 ${evaluationV2.feedbackAction}（errorType=${evaluationV2.errorType ?? 'unspecified'}）已映射为 ${feedbackPlan.action}/${feedbackPlan.strategyId}；仍只保留本轮尝试证据，不增加模型调用，不直接写 mastery。`);
      }
    }
  } else if (intent === 'teach') {
    const contextConcept = context.conceptId ? conceptMap.get(context.conceptId) : undefined;
    const selectedTarget: string = matches[0]?.concept.conceptId
      ?? (shouldUseContextConcept(text, context.conceptId, contextConcept, concepts.length) ? context.conceptId! : null)
      ?? externalConceptId(text);
    targetConceptId = selectedTarget;
    const concept = conceptMap.get(selectedTarget);
    const knowledgeState = stateMap.get(selectedTarget);
    const title = conceptLabel(selectedTarget, concept);
    difficulty = statusToDifficulty(knowledgeState);
    const knownGraphTarget = Boolean(concept) || context.conceptId === selectedTarget;
    const masteredForProgression = knownGraphTarget
      && knowledgeState?.status === 'likely_mastered'
      && knowledgeState.masteryEstimate >= TUTOR_V2_MASTERY_ADVANCE_MIN
      && !dueReview(knowledgeState, now);
    if (masteredForProgression) {
      // Mastered means "move on", not "repeat the same demonstration forever".
      // Do not change any mastery here; the caller/LearningEvidence remains the
      // source of truth. Prefer the next non-mastered ConceptGraph target.
      difficulty = 'challenge';
      const nextTarget = chooseNextTargetAfterMastery(context, now, selectedTarget);
      retrievalInfo = { requested: false, attempted: false, used: false, reason: 'not_requested', resultCount: 0 };
      phaseTrace.push('plan', 'teach');
      if (nextTarget) {
        const nextConcept = conceptMap.get(nextTarget);
        const nextTitle = conceptLabel(nextTarget, nextConcept);
        const nextKind = conceptKind(nextTarget, nextConcept);
        const nextExpectedType: TutorEvidenceType = nextKind === 'reading' || nextKind === 'knowledge' ? 'recall' : 'repeat';
        targetConceptId = nextTarget;
        action = 'ask';
        strategyId = 'teach-mastered-advance';
        expectedEvidence = { evidenceType: nextExpectedType, expectedConceptId: nextTarget };
        pendingNext = {
          conceptId: nextTarget,
          expectedEvidenceType: nextExpectedType,
          action: 'ask',
          attempts: 0,
          acceptedTerms: termsForConcept(nextTarget, nextConcept),
        };
        nextStep = 'ask';
        if (nextKind === 'word') {
          const parts = wordBreakdownParts(nextTitle);
          responseText = `You already know "${title}" well. Let's try the next word: "${nextTitle}".${parts.length > 1 ? ` It has these parts: ${parts.join(' · ')}.` : ''} Can you say "${nextTitle}"?`;
          translation = `你已经很熟悉“${title}”了。我们试试下一个词：“${nextTitle}”。${parts.length > 1 ? `它可以分成 ${parts.join(' · ')}。` : ''}你能说一说“${nextTitle}”吗？`;
        } else if (nextKind === 'sentence') {
          responseText = `You already know "${title}" well. Let's try the next sentence: "${nextTitle}". Listen, then say it with me.`;
          translation = `你已经很熟悉“${title}”了。我们试试下一句话：“${nextTitle}”。先听，再跟着说。`;
        } else {
          responseText = `You already know "${title}" well. Let's try the next question: "${nextTitle}". What can you tell me about it?`;
          translation = `你已经很熟悉“${title}”了。我们试试下一个问题：“${nextTitle}”。你能说说它是什么吗？`;
        }
        evidenceProposal = proposalForExposure({
          turnId,
          conceptId: nextTarget,
          at: now.toISOString(),
          evidenceType: 'explanation',
        });
        why.push(`“${title}”已有较充分的学习证据且还未到复习时间：不再机械重复原示范，提升到 challenge 并推进到下一目标“${nextTitle}”；新目标只记曝光提案，不直接写掌握。`);
      } else {
        targetConceptId = null;
        action = 'clarify';
        strategyId = 'teach-mastered-no-next';
        pendingNext = null;
        expectedEvidence = undefined;
        nextStep = undefined;
        responseText = `You already know "${title}" well. What would you like to learn next?`;
        translation = `你已经很熟悉“${title}”了。接下来你想学点什么呢？`;
        why.push('当前目标已有较充分学习证据且未到复习时间，但没有可推进的下一目标：不重复机械示范，改为请孩子选择新目标。');
      }
    } else if (knownGraphTarget && (knowledgeState?.status === 'needs_review' || dueReview(knowledgeState, now))) {
      action = 'review';
      strategyId = 'teach-graph-review-first';
      expectedEvidence = { evidenceType: 'recall', expectedConceptId: selectedTarget };
      pendingNext = { conceptId: selectedTarget, expectedEvidenceType: 'recall', action: 'ask', attempts: 0, acceptedTerms: termsForConcept(selectedTarget, concept) };
      nextStep = 'ask';
      responseText = `Let's review "${title}" first. Can you remember what it is?`;
      translation = `我们先回顾“${title}”。你还能想起来它是什么吗？`;
      phaseTrace.push('plan', 'teach');
      why.push('ConceptGraph 的目标已有证据，且 LearningEvidence 摘要标记为 needs_review 或已到期，因此先复习而不是重复新授。');
    } else {
      const retrieved = await performRetrieval({ request, targetLabel: title, knowledgeEnabled, retrieve, signal });
      retrievalInfo = retrieved.info;
      sourceRefs = retrieved.refs;
      newChunkIds = retrieved.chunkIds;
      if (retrievalInfo.attempted) phaseTrace.push('retrieve');
      phaseTrace.push('plan', 'teach');
      if (knownGraphTarget) {
        const kind = conceptKind(selectedTarget, concept);
        const terms = termsForConcept(selectedTarget, concept);
        action = kind === 'reading' ? 'ask' : 'demonstrate';
        strategyId = `teach-graph-${kind}`;
        const expectedType: TutorEvidenceType = kind === 'reading' ? 'recall' : 'repeat';
        expectedEvidence = { evidenceType: expectedType, expectedConceptId: selectedTarget };
        pendingNext = { conceptId: selectedTarget, expectedEvidenceType: expectedType, action: 'ask', attempts: 0, acceptedTerms: terms };
        nextStep = 'ask';
        if (kind === 'word') {
          const parts = wordBreakdownParts(title);
          const partsText = parts.length > 1 ? parts.join(' · ') : title;
          if (SLOW_PRONUNCIATION_CUE.test(text)) {
            responseText = `Let's say "${title}" slowly, part by part: ${partsText}. Listen, then say "${title}" when you're ready.`;
            translation = `我们慢慢来读“${title}”，一部分一部分地读：${partsText}。先听，再跟着说“${title}”。`;
            why.push('孩子表示认识但还不会读：提供慢速分段示范的文字提示，再等待跟读；这不是真实音频或发音评分。');
          } else {
            responseText = `This is "${title}". Let's break it into parts: ${partsText}. Listen, then say "${title}" with me.`;
            translation = `这是“${title}”。我们把它拆成小段慢慢读：${partsText}。先听，再跟着说“${title}”。`;
          }
        } else if (kind === 'sentence') {
          responseText = `Let's say this sentence: "${title}". Listen, then say it with me.`;
          translation = `我们来读这句话：“${title}”。先听，再跟着说。`;
        } else if (kind === 'reading') {
          responseText = `Let's look at "${title}". What can you tell me about it?`;
          translation = `我们来看看“${title}”。你能告诉我一点关于它的内容吗？`;
        } else {
          responseText = `Let's learn "${title}". Can you tell me something about it?`;
          translation = `我们来学“${title}”。你能说说它是什么吗？`;
        }
        why.push('命中 ConceptGraph 的既有目标：先示范/提问，不把讲解或曝光当作掌握；下一回合的回应会按期望证据类型评估。');
        if (retrievalInfo.used) why.push(`本地 Knowledge API 返回 ${retrievalInfo.resultCount} 条可回查引用，作为来源上下文；不调用额外生成模型。`);
        else why.push(`本轮未注入教材片段（${retrievalInfo.reason}），只使用 ConceptGraph 中的目标名称，不编造教材内容。`);
      } else if (sourceRefs.length) {
        const first = sourceRefs[0];
        const snippet = normalizeText(first.excerpt).slice(0, 260);
        action = 'explain';
        strategyId = 'teach-retrieved-explain';
        nextStep = 'clarify';
        pendingNext = null;
        responseText = `Here is a short idea from "${first.sourceTitle}": ${snippet}`;
        translation = `我们参考本机已批准资料《${first.sourceTitle}》来了解这个话题，再一起慢慢说。`;
        why.push(`目标不在当前 ConceptGraph 中，但本地 Knowledge API 找到 ${sourceRefs.length} 条 approved/可回查引用；只引用原文片段，不额外编造事实。`);
      } else {
        action = 'clarify';
        strategyId = 'teach-no-evidence-clarify';
        nextStep = undefined;
        pendingNext = null;
        responseText = `I couldn't find "${title}" in our approved notes yet. Which word or topic should we look at together?`;
        translation = `已批准的笔记里暂时没有找到“${title}”。你想一起看哪个单词或话题呢？`;
        why.push(`本地检索未找到可回查证据（${retrievalInfo.reason}）；不凭模型记忆编造知识点，改为澄清。`);
      }
    }
  } else if (intent === 'review' || intent === 'practice') {
    const chosen = choosePracticeTarget(context, now, intent === 'review');
    const concept = chosen ? conceptMap.get(chosen) : undefined;
    if (chosen) {
      targetConceptId = chosen;
      const title = conceptLabel(chosen, concept);
      const state = stateMap.get(chosen);
      difficulty = statusToDifficulty(state);
      action = intent === 'review' ? 'review' : 'ask';
      strategyId = intent === 'review' ? 'review-rule-selected' : 'practice-rule-selected';
      expectedEvidence = { evidenceType: 'recall', expectedConceptId: chosen };
      pendingNext = { conceptId: chosen, expectedEvidenceType: 'recall', action: 'ask', attempts: 0, acceptedTerms: termsForConcept(chosen, concept) };
      nextStep = 'ask';
      responseText = intent === 'review'
        ? `Let's review "${title}". Can you tell me what it is?`
        : `Let's practice "${title}". Can you say or explain it?`;
      translation = intent === 'review' ? `我们复习“${title}”。你能说说它是什么吗？` : `我们来练一练“${title}”。你能说一说或解释一下吗？`;
      phaseTrace.push('plan', 'teach');
      why.push(`${intent === 'review' ? '复习' : '练习'}沿用现有规则优先级：先 needs_review、到期或较弱的 ConceptGraph 目标；不触发知识检索或额外模型调用。`);
    } else {
      action = 'clarify';
      strategyId = 'practice-no-concept-clarify';
      responseText = 'Which word or topic would you like to practice? Tell me one thing you want to try.';
      translation = '你想练习哪个单词或话题呢？告诉我一个想试一试的内容。';
      phaseTrace.push('plan', 'teach');
      why.push('没有可用的 ConceptGraph 目标或掌握摘要，先澄清，不编造内容。');
    }
  } else if (intent === 'chat') {
    phaseTrace.push('plan', 'teach');
    if (isSwitchActivityRequest(text)) {
      action = 'encourage';
      strategyId = 'chat-switch-activity-unavailable';
      pendingNext = null;
      nextStep = undefined;
      finalPhase = 'complete';
      responseText = 'Okay, let\'s try something different. There isn\'t a quick game I can open right now. We can pause and take a little break instead.';
      translation = '好呀，我们换一换。现在还没有能马上打开的小游戏，我们可以先暂停、休息一下。';
      phaseTrace.push('complete');
      why.push('识别到“换个游戏/活动”的控制意图：优先于待答评估，清除待答目标，不生成任何错误或正确证据；当前没有可直接启动的独立小游戏，明确说明并提供暂停选择，不伪装活动已经启动。');
    } else if (isLearnRefusal(text)) {
      action = 'encourage';
      strategyId = 'chat-refusal-pause';
      pendingNext = null;
      nextStep = undefined;
      finalPhase = 'complete';
      responseText = 'That\'s okay. Let\'s pause here and take a little break. We can learn again when you feel ready.';
      translation = '没关系，我们先休息一下。等你准备好了，我们再一起学。';
      phaseTrace.push('complete');
      why.push('孩子表达不想继续学习：尊重意愿，暂停并清除待答目标；不写作答证据，不把拒学判成知识错误，不调用模型。');
    } else if (SING_CUE.test(text)) {
      action = 'encourage';
      strategyId = 'chat-song-unavailable';
      responseText = 'I can\'t play a song yet because there is no approved audio available. We can clap a little rhythm or make up a short rhyme together instead.';
      translation = '现在还没有可以播放的合法歌曲音频，所以我先不放歌。我们可以一起拍拍节奏，或者编一段短短的小韵律，好吗？';
      why.push('收到唱歌请求，但当前没有真实可访问且已获授权的音频资源：不进入 sing 活动，不承诺播放，也不编造音频资源；改为诚实的轻互动提议，不调用模型。');
    } else if (STORY_CUE.test(text)) {
      action = 'story';
      strategyId = 'chat-story-template';
      responseText = 'Let\'s make up a tiny story. Once upon a time, a little seed woke up in the warm sun.';
      translation = '我们一起编一个小故事：很久很久以前，一颗小种子在暖洋洋的太阳下醒来了。';
    } else if (SAD_CUE.test(text)) {
      action = 'encourage';
      strategyId = 'chat-small-talk';
      responseText = 'Thank you for telling me. Let\'s take a slow breath together. I am here with you.';
      translation = '谢谢你告诉我。我们一起慢慢深呼吸，我在这里陪着你。';
    } else if (/谢谢|thank/i.test(text)) {
      action = 'encourage';
      strategyId = 'chat-small-talk';
      responseText = 'You\'re welcome! I like learning and talking with you.';
      translation = '不客气！我喜欢和你一起学习和聊天。';
    } else if (/你是谁|who are you/i.test(text)) {
      action = 'encourage';
      strategyId = 'chat-small-talk';
      responseText = 'I\'m Yaya, your gentle learning buddy. What would you like to do together?';
      translation = '我是芽芽，你温和的学习伙伴。你想一起做什么呢？';
    } else {
      action = 'encourage';
      strategyId = 'chat-small-talk';
      responseText = 'Hi! I\'m happy to talk with you. Tell me a little more!';
      translation = '嗨！很高兴和你聊天。再多告诉我一点吧！';
    }
    why.push('普通闲聊/情绪/故事或歌曲请求：不触发教材检索，也不调用额外大模型，直接走轻量模板回应以控制 Token 与延迟。');
    if (action === 'story') why.push('未提供任何受版权保护的歌词或音频资源；只给项目自编原创故事开场，正式媒体能力仍属后续阶段。');
  } else {
    if (pending) {
      // Defensive fallback: classifyIntent routes pending non-chat/non-teach inputs to answer.
      action = 'ask';
      strategyId = 'clarify-pending';
      responseText = 'Can you tell me a little more?';
      translation = '能再多告诉我一点吗？';
    } else {
      action = 'clarify';
      strategyId = 'clarify-unknown-intent';
      responseText = 'I\'m not sure what you would like to learn. You can say a word, ask a question, or tell me how you feel.';
      translation = '我还不确定你想学什么。你可以说一个单词、问一个问题，或者告诉我你的感受。';
    }
    phaseTrace.push('plan', 'teach');
    why.push('没有识别到明确教学或闲聊意图：先问一个澄清问题，不做知识检索、不猜测儿童原话，也不调用额外模型。');
  }

  if (!evidenceProposal && targetConceptId && (action === 'demonstrate' || action === 'explain')) {
    evidenceProposal = proposalForExposure({
      turnId,
      conceptId: targetConceptId,
      at: now.toISOString(),
      evidenceType: 'explanation',
    });
  }

  let strategyV2: TutorStrategyV2Info | undefined;
  let strategyExecution: TutorStrategyExecutionV2Info | undefined;
  if (options.strategyV2 === true) {
    const noResponse = pending !== null && intent === 'answer'
      && evidenceProposal?.kind === 'attempt'
      && evidenceProposal.outcome === 'incorrect'
      && NO_ANSWER_CUE.test(text)
      && !pending.acceptedTerms.some((term) => termHit(text, term));
    strategyV2 = deriveTutorStrategyV2({
      intent,
      action,
      baseDifficulty: difficulty,
      ageMonths: context.ageMonths,
      evidence: evidenceProposal ? {
        kind: evidenceProposal.kind,
        outcome: evidenceProposal.outcome,
        independent: evidenceProposal.independent,
        supported: evidenceProposal.supported,
      } : null,
      attemptNumber: intent === 'answer' && pending ? pending.attempts + 1 : undefined,
      noResponse,
      uncertaintySource: evidenceProposal?.outcome === 'uncertain' ? answerUncertaintySource : undefined,
    });
    if (options.strategyExecution === true && (!retryCeilingReached || strategyV2.nextStrategy === 'gentle_pause')) {
      const targetTitle = targetConceptId ? conceptLabel(targetConceptId, conceptMap.get(targetConceptId)) : null;
      const plan = planTutorStrategyExecutionV2({
        strategy: strategyV2,
        base: {
          action,
          difficulty,
          responseText,
          ...(translation !== undefined ? { translation } : {}),
          ...(nextStep !== undefined ? { nextStep } : {}),
          ...(expectedEvidence !== undefined ? { expectedEvidence } : {}),
        },
        targetTitle,
        retryAvailable: Boolean(
          pending && targetConceptId && pending.conceptId === targetConceptId && !pending.supportedRetryUsed,
        ),
      });
      action = plan.action;
      difficulty = plan.difficulty;
      responseText = plan.responseText;
      translation = plan.translation;
      nextStep = plan.nextStep;
      strategyExecution = plan.execution;
      if (plan.requestSupportedRetry && pending) {
        pendingNext = {
          ...pending,
          attempts: pending.attempts + 1,
          acceptedTerms: [...pending.acceptedTerms],
          supportedRetryUsed: true,
        };
        expectedEvidence = {
          evidenceType: pending.expectedEvidenceType,
          expectedConceptId: pending.conceptId,
        };
        nextStep = 'ask';
      }
      if (plan.execution.nextStrategy === 'gentle_pause') {
        // Preserve the optional strategy-execution layer's conservative pause:
        // without this flag the base rule now scaffolds instead of pausing.
        pendingNext = null;
        finalPhase = 'complete';
        if (!phaseTrace.includes('complete')) phaseTrace.push('complete');
      }
      why.push(...strategyExecution.rationale);
    }
  }

  let activityV2: VisualActivityV2Info | undefined;
  if (
    options.visualActivity === true
    && pendingNext
    && targetConceptId
    && pendingNext.expectedEvidenceType === 'repeat'
  ) {
    activityV2 = buildVisualActivityV2({ concepts, targetConceptId, turnId }) ?? undefined;
  }

  let readAloudV2: ReadAloudFeedbackV2Info | undefined;
  if (options.readAloudFeedback === true && evidenceProposal?.kind === 'attempt') {
    readAloudV2 = deriveReadAloudFeedbackV2({
      inputType: request.input.type,
      evidenceType: evidenceProposal.evidenceType,
      outcome: evidenceProposal.outcome,
    }) ?? undefined;
  }

  const sourceExcerptChars = sourceRefs.reduce((sum, ref) => sum + ref.excerpt.length, 0);
  const estimatedPromptTokens = Math.ceil((responseText.length + (translation?.length ?? 0) + sourceExcerptChars) / 4);
  const remainingBudget = Math.max(0, TUTOR_V2_CONTEXT_BUDGET - estimatedPromptTokens);
  const retrievedIds = [...new Set([...(baseState.retrievedChunkIds ?? []), ...newChunkIds])].slice(-40);
  const recentEvidenceIds = [...new Set([
    ...(baseState.recentEvidenceIds ?? []),
    ...(evidenceProposal ? [evidenceProposal.id] : []),
  ])].slice(-40);
  const currentConceptIds = targetConceptId ? [targetConceptId] : [...(baseState.currentConceptIds ?? [])];
  const rationale = why.join(' ');
  const state: TutorV2SessionState = {
    sessionId: request.sessionId,
    learnerId: request.learnerId,
    phase: finalPhase,
    intent,
    currentConceptIds,
    recentEvidenceIds,
    retrievedChunkIds: retrievedIds,
    memoryIds: [...(baseState.memoryIds ?? [])],
    remainingTokenBudget: remainingBudget,
    schemaVersion: 2,
    turnCount: turnNo,
    targetConceptId: targetConceptId ?? baseState.targetConceptId ?? null,
    pending: pendingNext,
    lastAction: action,
    lastIntent: intent,
    lastRationale: rationale,
    lastDifficulty: difficulty,
    updatedAt: now.toISOString(),
    ...(narrativeNext ? { narrative: narrativeNext } : {}),
  };
  const masteryBefore = targetConceptId ? stateMap.get(targetConceptId) : undefined;
  const controlOutcome = intent === 'chat'
    && (strategyId === 'chat-refusal-pause' || strategyId === 'chat-switch-activity-unavailable');
  const answerEvaluationV2 = buildTutorAnswerEvaluationV2({
    intent,
    action,
    strategyId,
    controlIntent: controlOutcome,
    uncertaintySource: answerUncertaintySource,
    evidenceProposal,
    evaluation: evaluationV2,
  }) ?? undefined;
  const response: TutorV2TurnResponse = {
    turnId,
    action,
    responseText,
    ...(translation ? { translation } : {}),
    targetConceptIds: targetConceptId ? [targetConceptId] : [],
    difficulty,
    ...(expectedEvidence ? { expectedEvidence } : {}),
    ...(nextStep ? { nextStep } : {}),
    sourceRefs,
    state,
    rationale,
    phaseTrace,
    inputType: request.input.type,
    intent,
    decision: {
      strategyId,
      why,
      retrieval: retrievalInfo,
      graph: { matchedConceptIds: matches.map((match) => match.concept.conceptId), selectedConceptId: targetConceptId },
    token: { providerCalls: evaluationV2?.providerCalls ?? 0, estimatedPromptTokens, sourceExcerptChars, remainingBudget },
    },
    ...(evidenceProposal ? { evidenceProposal } : {}),
    ...(masteryBefore ? {
      masteryBefore: {
        conceptId: masteryBefore.conceptId,
        status: masteryBefore.status,
        masteryEstimate: masteryBefore.masteryEstimate,
        evidenceCount: masteryBefore.evidenceCount,
      },
    } : {}),
    ...(strategyV2 ? { strategyV2 } : {}),
    ...(strategyExecution ? { strategyExecution } : {}),
    ...(activityV2 ? { activityV2 } : {}),
    ...(narrativeV2 ? { narrativeV2 } : {}),
    ...(readAloudV2 ? { readAloudV2 } : {}),
    ...(evaluationV2 ? { evaluationV2 } : {}),
    ...(answerEvaluationV2 ? { answerEvaluationV2 } : {}),
    shadow: true,
  };
  if (options.songSuggestion && intent === 'chat' && SING_CUE.test(text) && !isLearnRefusal(text)) {
    response.songSuggestion = options.songSuggestion;
  }
  return { state, response };
}

/** Minimal shape for applying a proposal to a client-side evidence ledger. */
export function proposalForExposure(input: {
  turnId: string;
  conceptId: string;
  at: string;
  evidenceType?: TutorEvidenceType | 'explanation';
}): TutorV2EvidenceProposal {
  return {
    id: `${input.turnId}:${input.conceptId}:exposure`,
    conceptId: input.conceptId,
    kind: 'exposure',
    evidenceType: input.evidenceType ?? 'explanation',
    outcome: 'exposed',
    countsAsCorrectEvidence: false,
    independent: false,
    supported: false,
    confidence: 0.9,
    at: input.at,
    source: 'tutor_v2',
  };
}

export function validTutorV2Intent(value: unknown): value is TutorV2Intent {
  return INTENTS.includes(value as TutorV2Intent);
}

export function validTutorV2EvidenceType(value: unknown): value is TutorEvidenceType {
  return EVIDENCE_TYPES.includes(value as TutorEvidenceType);
}

// Compile-time reminder that this core produces the frozen TutorTurn superset.
export type _TutorV2TurnCompatibility = TutorV2TurnResponse extends TutorTurn ? true : never;
