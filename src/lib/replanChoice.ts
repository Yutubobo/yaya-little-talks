import type { TeachingChoiceOutcome } from './teachingChoice.ts';
import { runPlannerTeachingChoice } from './plannerAgent.ts';
import { conceptsForActivityRef, type TeachingCandidate, type TeachingDecision, type TeachingDecisionSelection } from './teachingOrchestrator.ts';
import type { CourseActivityRef, CourseContext } from './coursePackage.ts';
import { getTeachingStrategy, strategyExpectedEvidence } from './teachingStrategies.ts';
import type { SessionReplanDecision } from './sessionReplan.ts';

export const REPLAN_CHOICE_MAX_CANDIDATES = 4;

export interface BuildReplanTeachingCandidatesResult {
  candidates: TeachingCandidate[];
  strategies: string[];
}

/**
 * 把重规划策略候选转换为既有 TeachingCandidate 形状；仍由 /api/teaching/choose 的服务端重验。
 * 只接受 supported、活动类型匹配、期望证据非空且经由注册表给出的策略；从不复制计划/掌握。
 */
export function buildReplanTeachingCandidates(
  advice: SessionReplanDecision | null | undefined,
  baseDecision: TeachingDecision,
  activityRef: CourseActivityRef,
): BuildReplanTeachingCandidatesResult {
  if (!advice || advice.action !== 'change_strategy') return { candidates: [], strategies: [] };
  if (advice.activityKey !== activityRef.key) return { candidates: [], strategies: [] };
  const conceptIds = conceptsForActivityRef(activityRef);
  if (conceptIds.length === 0) return { candidates: [], strategies: [] };
  const seen = new Set<string>();
  const candidates: TeachingCandidate[] = [];
  const strategies: string[] = [];
  for (const raw of advice.candidates) {
    if (candidates.length >= REPLAN_CHOICE_MAX_CANDIDATES) break;
    const strategyId = raw.strategyId;
    if (seen.has(strategyId)) continue;
    if (!getTeachingStrategy(strategyId)?.supported) continue;
    const expectedEvidence = strategyExpectedEvidence(strategyId, activityRef.activity.type);
    if (expectedEvidence.length === 0) continue;
    seen.add(strategyId);
    strategies.push(strategyId);
    candidates.push({
      candidateId: `c${candidates.length + 1}`,
      decision: {
        objectiveId: baseDecision.objectiveId,
        conceptIds: [...conceptIds],
        action: 'change_strategy',
        strategyId,
        contentIds: [...baseDecision.contentIds],
        activityKey: activityRef.key,
        expectedEvidence,
        difficulty: 'easier',
        rationale: `${advice.rationale}（策略：${raw.label}）`.slice(0, 500),
        safetyFlags: [],
        decisionVersion: baseDecision.decisionVersion,
        evidenceIds: [...baseDecision.evidenceIds],
        policyVersion: baseDecision.policyVersion,
      },
    });
  }
  return { candidates, strategies };
}

export interface ChooseReplanStrategyInput {
  advice: SessionReplanDecision;
  baseDecision: TeachingDecision;
  activityRef: CourseActivityRef;
  courseContext: CourseContext | null;
  ageMonths: number;
  remainingMs?: number;
  configured: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface ChooseReplanStrategyResult {
  strategyId: string;
  selection: TeachingDecisionSelection;
  candidateStrategyIds: string[];
}

function fallback(candidates: TeachingCandidate[], strategies: string[], reason: string): ChooseReplanStrategyResult {
  return {
    strategyId: strategies[0],
    candidateStrategyIds: strategies,
    selection: {
      mode: 'fallback',
      candidateIds: candidates.map((candidate) => candidate.candidateId),
      chosenCandidateId: candidates[0].candidateId,
      fallbackReason: reason,
    },
  };
}

/**
 * 仅在规则产生多个合法重规划策略、模型已配置且课程上下文存在时询问模型；
 * 模型只能返回候选 ID，非法/超时/网络失败统一回退规则首选 c1，不自定义策略。
 */
export async function chooseReplanStrategy(input: ChooseReplanStrategyInput): Promise<ChooseReplanStrategyResult | null> {
  const built = buildReplanTeachingCandidates(input.advice, input.baseDecision, input.activityRef);
  const { candidates, strategies } = built;
  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    return {
      strategyId: strategies[0],
      candidateStrategyIds: strategies,
      selection: { mode: 'rule-only', candidateIds: ['c1'], chosenCandidateId: 'c1' },
    };
  }
  if (!input.configured) return fallback(candidates, strategies, 'not_configured');
  if (!input.courseContext) return fallback(candidates, strategies, 'missing_course_context');
  const outcome: TeachingChoiceOutcome = (await runPlannerTeachingChoice({
    candidates,
    courseContext: input.courseContext,
    ageMonths: input.ageMonths,
    ...(input.remainingMs !== undefined ? { remainingMs: input.remainingMs } : {}),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
  })).outcome;
  const chosen = candidates.find((candidate) => candidate.candidateId === outcome.selection.chosenCandidateId);
  if (!chosen) return fallback(candidates, strategies, 'invalid_choice_response');
  const strategyId = strategies[candidates.indexOf(chosen)];
  if (!strategyId) return fallback(candidates, strategies, 'invalid_choice_response');
  return {
    strategyId,
    candidateStrategyIds: strategies,
    selection: outcome.selection,
  };
}
