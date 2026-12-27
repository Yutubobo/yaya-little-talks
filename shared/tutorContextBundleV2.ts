/**
 * V2.5 Phase 1 context-bundle slice: deterministic, bounded assembly for the
 * Tutor V2 response and generative Tutor context handoff. The bundle never
 * contains raw learner input, provider prompts or audio, and never writes
 * mastery. It only summarizes what the rule core and memory service already
 * produced for this turn.
 */
import type { MemoryRecallItem, TutorV2MemoryInfo } from './memoryV2.ts';
import type {
  TutorV2KnowledgeState,
  TutorV2Request,
  TutorV2RetrievalInfo,
  TutorV2TurnResponse,
} from './tutorV2.ts';

export const TUTOR_CONTEXT_BUNDLE_V2_POLICY_VERSION = 'yaya-tutor-context-bundle-v2-v1';
export const TUTOR_CONTEXT_BUNDLE_V2_MAX_MEMORY_ITEMS = 3;
export const TUTOR_CONTEXT_BUNDLE_V2_MAX_MEMORY_CHARS = 160;
export const TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_REFS = 3;
export const TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_CHARS = 260;
export const TUTOR_CONTEXT_BUNDLE_V2_MAX_TARGETS = 4;

export interface TutorContextBundleV2Memory {
  id: string;
  type: string;
  content: string;
  matchedBy: string[];
  score?: number;
}

export interface TutorContextBundleV2Knowledge {
  sourceId: string;
  sourceTitle: string;
  sourceType: string;
  chunkId: string;
  headingPath: string[];
  page?: number;
  excerpt: string;
}

export interface TutorContextBundleV2 {
  policyVersion: typeof TUTOR_CONTEXT_BUNDLE_V2_POLICY_VERSION;
  targetConceptIds: string[];
  learnerState: {
    conceptId: string;
    status: TutorV2KnowledgeState['status'];
    masteryEstimate: number;
    evidenceCount: number;
    nextReviewAt?: string | null;
  } | null;
  knowledge: TutorContextBundleV2Knowledge[];
  memory: TutorContextBundleV2Memory[];
  retrieval: TutorV2RetrievalInfo;
  limits: {
    memoryItems: number;
    memoryCharsPerItem: number;
    sourceRefs: number;
    sourceCharsPerRef: number;
  };
  counts: {
    memoryCandidates: number;
    memoryIncluded: number;
    memoryTruncated: number;
    knowledgeCandidates: number;
    knowledgeIncluded: number;
    knowledgeTruncated: number;
  };
  budget: {
    estimatedContextTokens: number;
    remainingTokenBudget: number;
  };
  includesLearnerInput: false;
  writesMastery: false;
  providerCalls: 0;
}

function singleLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function memoryType(value: unknown): string {
  return typeof value === 'string' && value.length > 0 && value.length <= 40 ? value : 'unknown';
}

export function buildTutorContextBundleV2(input: {
  request: TutorV2Request;
  response: Pick<TutorV2TurnResponse, 'targetConceptIds' | 'sourceRefs' | 'decision'>;
  memory?: Pick<TutorV2MemoryInfo, 'recall'> | null;
}): TutorContextBundleV2 {
  const { request, response } = input;
  const context = request.context ?? {};
  const targetConceptIds = [...new Set(response.targetConceptIds)].slice(0, TUTOR_CONTEXT_BUNDLE_V2_MAX_TARGETS);
  const targetConceptId = targetConceptIds[0];
  const rawState = targetConceptId
    ? context.knowledgeStates?.find((state) => state.conceptId === targetConceptId)
    : undefined;
  const learnerState = rawState ? {
    conceptId: rawState.conceptId,
    status: rawState.status,
    masteryEstimate: rawState.masteryEstimate,
    evidenceCount: rawState.evidenceCount,
    ...(rawState.nextReviewAt !== undefined ? { nextReviewAt: rawState.nextReviewAt } : {}),
  } : null;

  const allRefs = response.sourceRefs ?? [];
  const knowledge = allRefs.slice(0, TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_REFS).map((ref) => ({
    sourceId: ref.sourceId,
    sourceTitle: singleLine(ref.sourceTitle, 120),
    sourceType: ref.sourceType,
    chunkId: ref.chunkId,
    headingPath: (ref.headingPath ?? []).slice(0, 6).map((item) => singleLine(item, 120)).filter(Boolean),
    ...(typeof ref.page === 'number' && Number.isInteger(ref.page) ? { page: ref.page } : {}),
    excerpt: singleLine(ref.excerpt, TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_CHARS),
  }));

  const allMemory = Array.isArray(input.memory?.recall?.items) ? input.memory.recall.items : [];
  const memory = allMemory
    .slice(0, TUTOR_CONTEXT_BUNDLE_V2_MAX_MEMORY_ITEMS)
    .map((item: MemoryRecallItem) => ({
      id: singleLine(item.id, 80),
      type: memoryType(item.type),
      content: singleLine(item.content, TUTOR_CONTEXT_BUNDLE_V2_MAX_MEMORY_CHARS),
      matchedBy: Array.isArray(item.matchedBy)
        ? item.matchedBy.filter((entry) => typeof entry === 'string').slice(0, 4)
        : [],
      ...(typeof item.score === 'number' && Number.isFinite(item.score) ? { score: item.score } : {}),
    }))
    .filter((item) => item.id.length > 0 && item.content.length > 0);

  const memoryChars = memory.reduce((sum, item) => sum + item.content.length, 0);
  const knowledgeChars = knowledge.reduce((sum, item) => sum + item.excerpt.length, 0);
  return {
    policyVersion: TUTOR_CONTEXT_BUNDLE_V2_POLICY_VERSION,
    targetConceptIds,
    learnerState,
    knowledge,
    memory,
    retrieval: response.decision.retrieval,
    limits: {
      memoryItems: TUTOR_CONTEXT_BUNDLE_V2_MAX_MEMORY_ITEMS,
      memoryCharsPerItem: TUTOR_CONTEXT_BUNDLE_V2_MAX_MEMORY_CHARS,
      sourceRefs: TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_REFS,
      sourceCharsPerRef: TUTOR_CONTEXT_BUNDLE_V2_MAX_SOURCE_CHARS,
    },
    counts: {
      memoryCandidates: allMemory.length,
      memoryIncluded: memory.length,
      memoryTruncated: Math.max(0, allMemory.length - memory.length),
      knowledgeCandidates: allRefs.length,
      knowledgeIncluded: knowledge.length,
      knowledgeTruncated: Math.max(0, allRefs.length - knowledge.length),
    },
    budget: {
      estimatedContextTokens: Math.ceil((memoryChars + knowledgeChars) / 4),
      remainingTokenBudget: response.decision.token.remainingBudget,
    },
    includesLearnerInput: false,
    writesMastery: false,
    providerCalls: 0,
  };
}
