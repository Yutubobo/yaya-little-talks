import { directPrerequisiteIds, type ConceptGraph } from './conceptGraph.ts';
import type { EvidenceDraft, EvidenceEvent, EvidenceLedger } from './evidence.ts';
import { appendEvidence } from './evidence.ts';
import type { KnowledgeState } from './learningEvidence.ts';
import { TUTOR_V2_MAX_CONCEPT_PREREQUISITES } from '../../shared/tutorV2.ts';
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

export function createTutorV2SessionBindingKey(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `tutor-bind-${random}`;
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
  conceptIds?: readonly string[];
  limit?: number;
}): TutorV2Context {
  const limit = Math.max(1, Math.min(60, Math.floor(input.limit ?? 48)));
  const byId = new Map(input.conceptGraph.concepts.map((concept) => [concept.conceptId, concept]));
  const conceptIds = [...new Set((input.conceptIds ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= 120 && !/[\u0000-\u001f\u007f]/.test(item)))]
    .slice(0, 20);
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
    const prerequisiteIds = directPrerequisiteIds(input.conceptGraph, concept.conceptId)
      .filter((prerequisiteId) => prerequisiteId !== concept.conceptId)
      .slice(0, TUTOR_V2_MAX_CONCEPT_PREREQUISITES);
    return [{
      conceptId: concept.conceptId,
      title: concept.title.slice(0, 240),
      kind: concept.kind,
      ...(prerequisiteIds.length > 0 ? { prerequisiteIds } : {}),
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
    ...(conceptIds.length > 0 ? { conceptIds } : {}),
  };
}

export async function requestTutorV2Turn(input: {
  sessionId: string;
  learnerId?: string;
  turnId?: string;
  sessionBindingKey?: string;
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
      ...(input.sessionBindingKey ? { sessionBindingKey: input.sessionBindingKey } : {}),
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

async function postTutorSessionBindingAction(
  path: '/teaching/session/bindings/rotate' | '/teaching/session/bindings/revoke',
  input: {
    sessionId: string;
    learnerId?: string;
    sessionBindingKey: string;
    newSessionBindingKey?: string;
    signal?: AbortSignal;
  },
): Promise<Record<string, unknown>> {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    signal: input.signal,
    body: JSON.stringify({
      learnerId: input.learnerId ?? TUTOR_V2_LOCAL_LEARNER_ID,
      sessionId: input.sessionId,
      sessionBindingKey: input.sessionBindingKey,
      ...(input.newSessionBindingKey ? { newSessionBindingKey: input.newSessionBindingKey } : {}),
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
        typeof error.message === 'string' && error.message ? error.message : 'Tutor V2 会话绑定操作失败。',
      );
    }
    throw new TutorV2ApiError(`http_${response.status}`, 'Tutor V2 会话绑定操作失败。');
  }
  if (!body || body.ok !== true) throw new TutorV2ApiError('bad_response', 'Tutor V2 会话绑定操作返回了无法识别的结果。');
  return body;
}

export async function rotateTutorV2SessionBinding(input: {
  sessionId: string;
  learnerId?: string;
  sessionBindingKey: string;
  newSessionBindingKey: string;
  signal?: AbortSignal;
}): Promise<{ changed: boolean }> {
  const body = await postTutorSessionBindingAction('/teaching/session/bindings/rotate', input);
  if (body.rotated !== true) throw new TutorV2ApiError('bad_response', 'Tutor V2 会话绑定轮换返回了无法识别的结果。');
  return { changed: body.changed !== false };
}

export async function revokeTutorV2SessionBinding(input: {
  sessionId: string;
  learnerId?: string;
  sessionBindingKey: string;
  signal?: AbortSignal;
}): Promise<{ changed: boolean; alreadyRevoked: boolean }> {
  const body = await postTutorSessionBindingAction('/teaching/session/bindings/revoke', input);
  if (body.revoked !== true) throw new TutorV2ApiError('bad_response', 'Tutor V2 会话绑定撤销返回了无法识别的结果。');
  return { changed: body.changed !== false, alreadyRevoked: body.alreadyRevoked === true };
}

function proposalDraft(proposal: TutorV2EvidenceProposal): EvidenceDraft | null {
  if (typeof proposal.conceptId !== 'string') return null;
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

export interface TutorEvidenceApplyResult {
  ledger: EvidenceLedger;
  applied: boolean;
  event?: EvidenceEvent;
  reason?: string;
}

const TUTOR_V2_EVIDENCE_EVENT_PREFIX = 'tutor-v2-';

// 64-bit-ish stable FNV-1a pair over the proposal id (<= 80 char persisted id).
function tutorV2ProposalEventId(proposalId: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < proposalId.length; index += 1) {
    const code = proposalId.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `${TUTOR_V2_EVIDENCE_EVENT_PREFIX}${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}

function isTutorEvidenceProposal(value: unknown): value is TutorV2EvidenceProposal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proposal = value as Record<string, unknown>;
  if (typeof proposal.id !== 'string' || !proposal.id.trim() || proposal.id.length > 400) return false;
  if (typeof proposal.conceptId !== 'string' || !proposal.conceptId || proposal.conceptId.length > 200) return false;
  if (proposal.kind !== 'exposure' && proposal.kind !== 'attempt') return false;
  if (!['exposed', 'correct', 'partial', 'incorrect', 'uncertain'].includes(String(proposal.outcome))) return false;
  if (typeof proposal.countsAsCorrectEvidence !== 'boolean'
    || typeof proposal.independent !== 'boolean'
    || typeof proposal.supported !== 'boolean') return false;
  if (typeof proposal.confidence !== 'number' || !Number.isFinite(proposal.confidence)
    || proposal.confidence < 0 || proposal.confidence > 1) return false;
  if (typeof proposal.at !== 'string' || !Number.isFinite(Date.parse(proposal.at))) return false;
  return proposal.source === 'tutor_v2';
}

/**
 * Apply one V2 evidence proposal to the existing client-side LearningEvidence
 * ledger. Only word/sentence/reading IDs map to the existing V1 evidence model.
 * It never sets a mastery field: mastery remains derived by deriveKnowledgeStates.
 * The evidence event id is deterministically derived from proposal.id, so
 * repeating the same proposal (retry/replay/reload) is a duplicate, not a new
 * evidence event or a new FSRS review.
 */
export function applyTutorEvidenceProposal(
  ledger: EvidenceLedger,
  proposal: TutorV2EvidenceProposal,
): TutorEvidenceApplyResult {
  if (!isTutorEvidenceProposal(proposal)) return { ledger, applied: false, reason: 'invalid_proposal' };
  if (proposal.outcome === 'uncertain') {
    return { ledger, applied: false, reason: 'uncertain_not_recorded' };
  }
  const draft = proposalDraft(proposal);
  if (!draft) return { ledger, applied: false, reason: 'unsupported_concept' };
  const eventId = tutorV2ProposalEventId(proposal.id);
  if (ledger.events.some((event) => event.id === eventId)) {
    return { ledger, applied: false, reason: 'duplicate' };
  }
  const result = appendEvidence(ledger, draft, new Date(proposal.at), eventId);
  if (!result) return { ledger, applied: false, reason: 'duplicate' };
  return { ledger: result.ledger, applied: true, event: result.event };
}
