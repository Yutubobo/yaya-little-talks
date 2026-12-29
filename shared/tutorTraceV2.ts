/**
 * V2.5 Phase 6 observability slice: deterministic, content-free lineage for a
 * Tutor V2 turn. IDs are derived from the validated turnId; learnerId is only
 * represented by a non-reversible display pseudonym. Never store raw child
 * input, prompts, audio, API keys or provider payloads in the trace.
 */
import type { TutorV2TurnResponse } from './tutorV2.ts';

export const TUTOR_TRACE_V2_POLICY_VERSION = 'yaya-tutor-trace-v2-v1';

export interface TutorTraceV2 {
  policyVersion: typeof TUTOR_TRACE_V2_POLICY_VERSION;
  requestId: string;
  sessionId: string;
  turnId: string;
  /** FNV-1a 64-bit display pseudonym; not an authentication identifier. */
  learnerRef: string;
  planId: string;
  retrievalId: string | null;
  /** Real approved Knowledge generation ID returned for this turn, or null. */
  retrievalGenerationId: string | null;
  /** Service-reported retrieval latency in milliseconds, or null when unavailable. */
  retrievalServiceLatencyMs: number | null;
  modelCallIds: string[];
  evaluationId: string | null;
  /** Read-only independent verdict when an answer/control evaluation was produced. */
  answerEvaluationVerdict: string | null;
  evidenceId: string | null;
  contextBundlePolicyVersion: string | null;
  knowledgeUnavailable: boolean;
  providerCalls: number;
  containsRawInput: false;
}

function learnerPseudonym(learnerId: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < learnerId.length; index += 1) {
    const code = learnerId.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `learner:${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildTutorTraceV2(
  response: Pick<
    TutorV2TurnResponse,
    'turnId' | 'state' | 'decision' | 'evidenceProposal' | 'generationV2' | 'evaluationV2' | 'contextBundleV2' | 'answerEvaluationV2'
  >,
  options: { requestId?: string } = {},
): TutorTraceV2 {
  const turnId = response.turnId;
  const modelCallIds: string[] = [];
  if ((response.generationV2?.providerCalls ?? 0) > 0) modelCallIds.push(`${turnId}:model:generative`);
  if ((response.evaluationV2?.providerCalls ?? 0) > 0) modelCallIds.push(`${turnId}:model:evaluator`);
  return {
    policyVersion: TUTOR_TRACE_V2_POLICY_VERSION,
    requestId: options.requestId || turnId,
    sessionId: response.state.sessionId,
    turnId,
    learnerRef: learnerPseudonym(response.state.learnerId),
    planId: `${turnId}:plan:${response.decision.strategyId}`,
    retrievalId: response.decision.retrieval.attempted ? `${turnId}:retrieval` : null,
    retrievalGenerationId: typeof response.decision.retrieval.generationId === 'string'
      ? response.decision.retrieval.generationId
      : null,
    retrievalServiceLatencyMs: typeof response.decision.retrieval.serviceLatencyMs === 'number'
      && Number.isFinite(response.decision.retrieval.serviceLatencyMs)
      ? response.decision.retrieval.serviceLatencyMs
      : null,
    modelCallIds,
    evaluationId: response.evaluationV2 ? `${turnId}:evaluation` : null,
    answerEvaluationVerdict: response.answerEvaluationV2?.verdict ?? null,
    evidenceId: response.evidenceProposal?.id ?? null,
    contextBundlePolicyVersion: response.contextBundleV2?.policyVersion ?? null,
    knowledgeUnavailable: response.contextBundleV2?.knowledgeUnavailable ?? false,
    providerCalls: (response.generationV2?.providerCalls ?? 0) + (response.evaluationV2?.providerCalls ?? 0),
    containsRawInput: false,
  };
}
