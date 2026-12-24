/** Shared learner-memory contract. Mastery remains owned by learning evidence. */

export const LEARNER_MEMORY_TYPES = ['profile', 'episodic', 'semantic', 'procedural'] as const;
export type LearnerMemoryType = (typeof LEARNER_MEMORY_TYPES)[number];
export const LEARNER_MEMORY_STATUSES = ['candidate', 'confirmed', 'superseded', 'deleted'] as const;
export type LearnerMemoryStatus = (typeof LEARNER_MEMORY_STATUSES)[number];

export interface LearnerMemory {
  id: string;
  learnerId: string;
  type: LearnerMemoryType;
  content: string;
  structuredData?: Record<string, unknown>;
  sourceSessionId?: string;
  sourceEvidenceIds?: string[];
  confidence: number;
  importance: number;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt?: string;
  expiresAt?: string;
  status: LearnerMemoryStatus;
}

export interface MemoryCandidate {
  type: LearnerMemoryType;
  content: string;
  structuredData?: Record<string, unknown>;
  sourceEvidenceIds?: string[];
  confidence: number;
  importance: number;
  rationale?: string;
}

function isFiniteUnit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function validateMemoryCandidate(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['candidate_not_object'] };
  const candidate = input as Partial<MemoryCandidate>;
  if (!candidate.type || !LEARNER_MEMORY_TYPES.includes(candidate.type)) errors.push('type_invalid');
  if (typeof candidate.content !== 'string' || !candidate.content.trim() || candidate.content.length > 1000) errors.push('content_invalid');
  if (!isFiniteUnit(candidate.confidence)) errors.push('confidence_invalid');
  if (!isFiniteUnit(candidate.importance)) errors.push('importance_invalid');
  if (candidate.rationale !== undefined && (typeof candidate.rationale !== 'string' || candidate.rationale.length > 500)) errors.push('rationale_invalid');
  if (candidate.sourceEvidenceIds !== undefined && (!Array.isArray(candidate.sourceEvidenceIds) || candidate.sourceEvidenceIds.length > 50 || candidate.sourceEvidenceIds.some((item) => typeof item !== 'string'))) errors.push('sourceEvidenceIds_invalid');
  return { ok: errors.length === 0, errors };
}
