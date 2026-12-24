/** Structured TutorTurn and serializable teaching-session state contracts. */

import type { SourceCitation } from './knowledge.ts';
import { validateMemoryCandidate, type MemoryCandidate } from './memory.ts';

export const TUTOR_ACTIONS = [
  'explain', 'ask', 'demonstrate', 'hint', 'practice', 'roleplay', 'story',
  'sing', 'review', 'encourage', 'clarify',
] as const;
export type TutorAction = (typeof TUTOR_ACTIONS)[number];
export const TEACHING_PHASES = ['observe', 'retrieve', 'plan', 'teach', 'evaluate', 'persist', 'complete'] as const;
export type TeachingPhase = (typeof TEACHING_PHASES)[number];
export const TUTOR_DIFFICULTIES = ['easy', 'normal', 'challenge'] as const;
export type TutorDifficulty = (typeof TUTOR_DIFFICULTIES)[number];
export const TUTOR_EVIDENCE_TYPES = ['spoken_answer', 'choice', 'repeat', 'action', 'recall'] as const;
export type TutorEvidenceType = (typeof TUTOR_EVIDENCE_TYPES)[number];
export const TUTOR_VOICE_MODES = ['speech', 'song', 'sound_effect'] as const;

export interface ExpectedEvidence {
  evidenceType: TutorEvidenceType;
  expectedConceptId: string;
}

export interface TutorVoice {
  mode: (typeof TUTOR_VOICE_MODES)[number];
  provider: string;
  assetId?: string;
}

export interface TutorTurn {
  responseText: string;
  action: TutorAction;
  targetConceptIds: string[];
  difficulty: TutorDifficulty;
  expectedEvidence?: ExpectedEvidence;
  nextStep?: TutorAction;
  sourceRefs?: SourceCitation[];
  memoryWrites?: MemoryCandidate[];
  voice?: TutorVoice;
}

export interface TeachingSessionState {
  sessionId: string;
  learnerId: string;
  phase: TeachingPhase;
  intent: string;
  currentConceptIds: string[];
  recentEvidenceIds: string[];
  retrievedChunkIds: string[];
  memoryIds: string[];
  remainingTokenBudget: number;
  abortSignal?: AbortSignal;
}

export interface TutorTurnResponse {
  turnId: string;
  action: TutorAction;
  responseText: string;
  targetConceptIds: string[];
  sourceRefs: SourceCitation[];
  nextStep?: TutorAction;
  state: Pick<TeachingSessionState, 'phase'>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value: unknown, maxItems: number): value is string[] {
  return Array.isArray(value)
    && value.length <= maxItems
    && value.every((item) => typeof item === 'string' && item.length > 0 && item.length <= 160)
    && new Set(value).size === value.length;
}

export function validateTutorTurn(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ['turn_not_object'] };
  if (typeof input.responseText !== 'string' || !input.responseText.trim() || input.responseText.length > 1200) errors.push('responseText_invalid');
  if (!TUTOR_ACTIONS.includes(input.action as TutorAction)) errors.push('action_invalid');
  if (!isStringArray(input.targetConceptIds, 12)) errors.push('targetConceptIds_invalid');
  if (!TUTOR_DIFFICULTIES.includes(input.difficulty as TutorDifficulty)) errors.push('difficulty_invalid');
  if (input.expectedEvidence !== undefined) {
    if (!isRecord(input.expectedEvidence)) errors.push('expectedEvidence_invalid');
    else {
      if (!TUTOR_EVIDENCE_TYPES.includes(input.expectedEvidence.evidenceType as TutorEvidenceType)) errors.push('expectedEvidence.evidenceType_invalid');
      if (typeof input.expectedEvidence.expectedConceptId !== 'string' || !input.expectedEvidence.expectedConceptId) errors.push('expectedEvidence.expectedConceptId_invalid');
    }
  }
  if (input.nextStep !== undefined && !TUTOR_ACTIONS.includes(input.nextStep as TutorAction)) errors.push('nextStep_invalid');
  if (input.sourceRefs !== undefined && (!Array.isArray(input.sourceRefs) || input.sourceRefs.length > 10)) errors.push('sourceRefs_invalid');
  if (input.memoryWrites !== undefined) {
    if (!Array.isArray(input.memoryWrites) || input.memoryWrites.length > 5) errors.push('memoryWrites_invalid');
    else {
      for (const [index, candidate] of input.memoryWrites.entries()) {
        const checked = validateMemoryCandidate(candidate);
        if (!checked.ok) errors.push(`memoryWrites[${index}]:${checked.errors.join(',')}`);
      }
    }
  }
  if (input.voice !== undefined) {
    if (!isRecord(input.voice) || !TUTOR_VOICE_MODES.includes(input.voice.mode as (typeof TUTOR_VOICE_MODES)[number]) || typeof input.voice.provider !== 'string' || !input.voice.provider) errors.push('voice_invalid');
    else if (input.voice.assetId !== undefined && (typeof input.voice.assetId !== 'string' || !input.voice.assetId)) errors.push('voice.assetId_invalid');
  }
  return { ok: errors.length === 0, errors };
}

export function validateTeachingSessionState(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ['state_not_object'] };
  for (const key of ['sessionId', 'learnerId'] as const) {
    if (typeof input[key] !== 'string' || !input[key] || input[key].length > 160) errors.push(`${key}_invalid`);
  }
  if (!TEACHING_PHASES.includes(input.phase as TeachingPhase)) errors.push('phase_invalid');
  if (typeof input.intent !== 'string' || input.intent.length > 200) errors.push('intent_invalid');
  for (const key of ['currentConceptIds', 'recentEvidenceIds', 'retrievedChunkIds', 'memoryIds'] as const) {
    if (!isStringArray(input[key], 160)) errors.push(`${key}_invalid`);
  }
  if (!Number.isInteger(input.remainingTokenBudget) || (input.remainingTokenBudget as number) < 0 || (input.remainingTokenBudget as number) > 1_000_000) errors.push('remainingTokenBudget_invalid');
  return { ok: errors.length === 0, errors };
}
