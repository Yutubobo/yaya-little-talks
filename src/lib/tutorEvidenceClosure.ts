import type { EvidenceEvent, EvidenceLedger } from './evidence.ts';
import type { TutorV2TurnResponse } from '../../shared/tutorV2.ts';
import { applyTutorEvidenceProposal } from './tutorV2Client.ts';

export type TutorEvidenceClosureReason =
  | 'applied'
  | 'disabled'
  | 'no_proposal'
  | 'session_mismatch'
  | 'invalid_proposal'
  | 'unsupported_concept'
  | 'uncertain_not_recorded'
  | 'duplicate'
  | 'error';

export interface TutorEvidenceClosureResult {
  ledger: EvidenceLedger;
  applied: boolean;
  reason: TutorEvidenceClosureReason;
  event?: EvidenceEvent;
}

/**
 * Phase 1D rule-evidence closure for the Tutor V2 realtime mainline only.
 *
 * The caller is responsible for the feature-flag decision (tutor +
 * tutorMainline + tutorEvidence). This helper adds the server-session/learner
 * binding guard and reuses the existing rule evidence adapter; it never adds a
 * model call, never writes mastery directly and leaves the ledger untouched on
 * every rejection or error.
 */
export function applyTutorV2MainlineEvidence(input: {
  enabled: boolean;
  ledger: EvidenceLedger;
  turn: Pick<TutorV2TurnResponse, 'state' | 'evidenceProposal'> | null | undefined;
  sessionId: string;
  learnerId: string;
}): TutorEvidenceClosureResult {
  const { ledger, turn } = input;
  if (!input.enabled) return { ledger, applied: false, reason: 'disabled' };
  if (!turn || !turn.evidenceProposal) return { ledger, applied: false, reason: 'no_proposal' };
  if (!turn.state || turn.state.sessionId !== input.sessionId || turn.state.learnerId !== input.learnerId) {
    return { ledger, applied: false, reason: 'session_mismatch' };
  }
  try {
    const applied = applyTutorEvidenceProposal(ledger, turn.evidenceProposal);
    if (applied.applied && applied.event) {
      return { ledger: applied.ledger, applied: true, reason: 'applied', event: applied.event };
    }
    const reason = applied.reason === 'duplicate'
      || applied.reason === 'invalid_proposal'
      || applied.reason === 'unsupported_concept'
      || applied.reason === 'uncertain_not_recorded'
      ? applied.reason
      : 'invalid_proposal';
    return { ledger: applied.ledger, applied: false, reason };
  } catch {
    return { ledger, applied: false, reason: 'error' };
  }
}
