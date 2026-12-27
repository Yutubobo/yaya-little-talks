import type { ConceptGraph } from './conceptGraph';
import type { EvidenceDraft, EvidenceEvent, EvidenceLedger } from './evidence.ts';
import { appendEvidence } from './evidence.ts';
import type { KnowledgeState } from './learningEvidence.ts';
import type {
  TutorV2Concept,
  TutorV2Context,
  TutorV2EvidenceProposal,
  TutorV2InputType,
  TutorV2RequestMode,
  TutorV2TurnResponse,
} from '../../shared/tutorV2.ts';
import { apiUrl } from './api.ts';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './access.ts';

export const TUTOR_V2_LOCAL_LEARNER_ID = 'local-learner';

export function createTutorV2TurnId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `turn-v2-${random}`;
}

export class TutorV2ApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'TutorV2ApiError';
    this.code = code;
  }
}

function isTutorV2TurnResponse(value: unknown): value is TutorV2TurnResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const turn = value as Partial<TutorV2TurnResponse>;
  return typeof turn.turnId === 'string'
    && typeof turn.action === 'string'
    && typeof turn.responseText === 'string'
    && Array.isArray(turn.targetConceptIds)
    && Array.isArray(turn.sourceRefs)
    && typeof turn.rationale === 'string'
    && typeof turn.decision === 'object'
    && turn.state !== null && typeof turn.state === 'object';
}

export function buildTutorV2Context(input: {
  conceptGraph: ConceptGraph;
  knowledgeStates: readonly KnowledgeState[];
  ageMonths: number;
  activeConceptId?: string | null;
  limit?: number;
}): TutorV2Context {
  const limit = Math.max(1, Math.min(60, Math.floor(input.limit ?? 48)));
  const byId = new Map(input.conceptGraph.concepts.map((concept) => [concept.conceptId, concept]));
  const prioritized: string[] = [];
  const add = (conceptId: string | null | undefined) => {
    if (conceptId && byId.has(conceptId) && !prioritized.includes(conceptId)) prioritized.push(conceptId);
  };
  add(input.activeConceptId);
  for (const state of input.knowledgeStates) add(state.conceptId);
  for (const kind of ['word', 'sentence', 'reading'] as const) {
    for (const concept of input.conceptGraph.concepts) if (concept.kind === kind) add(concept.conceptId);
  }
  for (const concept of input.conceptGraph.concepts) add(concept.conceptId);
  const concepts: TutorV2Concept[] = prioritized.slice(0, limit).flatMap((conceptId) => {
    const concept = byId.get(conceptId);
    if (!concept) return [];
    return [{
      conceptId: concept.conceptId,
      title: concept.title.slice(0, 240),
      kind: concept.kind,
      ...(concept.labels.en || concept.labels.zh ? {
        labels: {
          ...(concept.labels.en ? { en: concept.labels.en.slice(0, 240) } : {}),
          ...(concept.labels.zh ? { zh: concept.labels.zh.slice(0, 240) } : {}),
        },
      } : {}),
    }];
  });
  const knowledgeStates = input.knowledgeStates
    .filter((state) => concepts.some((concept) => concept.conceptId === state.conceptId))
    .slice(0, 60)
    .map((state) => ({
      conceptId: state.conceptId,
      status: state.status,
      masteryEstimate: state.masteryEstimate,
      evidenceCount: state.evidenceCount,
      ...(state.nextReviewAt ? { nextReviewAt: state.nextReviewAt } : {}),
    }));
  return {
    courseId: input.conceptGraph.courseId.slice(0, 120),
    ...(input.activeConceptId && byId.has(input.activeConceptId) ? { conceptId: input.activeConceptId } : {}),
    ageMonths: Math.max(0, Math.min(120, Math.round(input.ageMonths))),
    concepts,
    knowledgeStates,
  };
}

export async function requestTutorV2Turn(input: {
  sessionId: string;
  learnerId?: string;
  turnId?: string;
  input: { type: TutorV2InputType; text: string };
  mode?: TutorV2RequestMode;
  context: TutorV2Context;
  signal?: AbortSignal;
}): Promise<TutorV2TurnResponse> {
  const response = await fetch(apiUrl('/teaching/turn'), {
    method: 'POST',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    signal: input.signal,
    body: JSON.stringify({
      learnerId: input.learnerId ?? TUTOR_V2_LOCAL_LEARNER_ID,
      sessionId: input.sessionId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      input: input.input,
      mode: input.mode ?? 'interactive',
      context: input.context,
    }),
  });
  reportAppPassphraseRejected(response);
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const raw = body?.error;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const error = raw as { code?: unknown; message?: unknown };
      throw new TutorV2ApiError(
        typeof error.code === 'string' ? error.code : `http_${response.status}`,
        typeof error.message === 'string' && error.message ? error.message : 'V2 教学回合请求失败。',
      );
    }
    throw new TutorV2ApiError(`http_${response.status}`, 'V2 教学回合请求失败。');
  }
  if (!isTutorV2TurnResponse(body)) throw new TutorV2ApiError('bad_response', 'V2 教学回合返回了无法识别的结果。');
  return body;
}

function proposalDraft(proposal: TutorV2EvidenceProposal): EvidenceDraft | null {
  const separator = proposal.conceptId.indexOf(':');
  if (separator < 0) return null;
  const prefix = proposal.conceptId.slice(0, separator);
  const targetId = proposal.conceptId.slice(separator + 1);
  if (!targetId || !['word', 'sentence', 'reading'].includes(prefix)) return null;
  const context = prefix === 'word' ? 'guided_words' : prefix === 'sentence' ? 'live' : 'guided_reading';
  if (proposal.kind === 'exposure') {
    return { kind: 'exposure', context, targetId: targetId.slice(0, 100) };
  }
  if (prefix === 'sentence') {
    const match = proposal.outcome === 'correct' ? 'target_phrase_heard'
      : proposal.outcome === 'partial' ? 'partial_target' : 'other_speech';
    return { kind: 'speech_target', context: 'live', targetId: targetId.slice(0, 100), match };
  }
  if (proposal.outcome === 'incorrect') {
    return { kind: 'selection', context, targetId: targetId.slice(0, 100), outcome: 'miss', independent: false, supported: false, revealed: false };
  }
  const independent = proposal.outcome === 'correct' && proposal.independent;
  if (proposal.outcome === 'correct') {
    return {
      kind: 'selection', context, targetId: targetId.slice(0, 100), outcome: 'hit',
      independent, supported: proposal.supported || !independent, revealed: false,
    };
  }
  return { kind: 'selection', context, targetId: targetId.slice(0, 100), outcome: 'hit', independent: false, supported: true, revealed: false };
}

/**
 * Apply one V2 evidence proposal to the existing client-side LearningEvidence
 * ledger. Only word/sentence/reading IDs map to the existing V1 evidence model.
 * It never sets a mastery field: mastery remains derived by deriveKnowledgeStates.
 */
export function applyTutorEvidenceProposal(
  ledger: EvidenceLedger,
  proposal: TutorV2EvidenceProposal,
): { ledger: EvidenceLedger; applied: boolean; event?: EvidenceEvent; reason?: string } {
  const draft = proposalDraft(proposal);
  if (!draft) return { ledger, applied: false, reason: 'unsupported_concept' };
  const at = new Date(proposal.at);
  const result = appendEvidence(ledger, draft, Number.isNaN(at.getTime()) ? new Date() : at);
  if (!result) return { ledger, applied: false, reason: 'invalid_timestamp' };
  return { ledger: result.ledger, applied: true, event: result.event };
}
