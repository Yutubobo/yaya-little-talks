import { apiUrl } from './api.ts';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './access.ts';
import type { CourseContext } from './coursePackage.ts';
import type {
  TeachingCandidate,
  TeachingDecision,
  TeachingDecisionSelection,
} from './teachingOrchestrator.ts';

export const TEACHING_CHOICE_TIMEOUT_MS = 7000;

export interface ChooseTeachingDecisionOptions {
  candidates: readonly TeachingCandidate[];
  courseContext: CourseContext | null;
  ageMonths: number;
  remainingMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** 可选外部取消信号（供统一 AgentTask 超时/取消使用）；与内部 7s 超时共同生效。 */
  signal?: AbortSignal;
}

export interface TeachingChoiceOutcome {
  decision: TeachingDecision;
  selection: TeachingDecisionSelection;
}

interface TeachingChoiceResponse {
  candidateId?: string;
  selectedBy?: 'model' | 'rule' | 'fallback';
  promptVersion?: string;
  fallbackReason?: string;
  reason?: string;
  model?: string;
}

export function fallbackTeachingChoice(candidates: readonly TeachingCandidate[], reason: string): TeachingChoiceOutcome {
  const candidateIds = candidates.map((candidate) => candidate.candidateId);
  return {
    decision: candidates[0].decision,
    selection: {
      mode: 'fallback',
      candidateIds,
      chosenCandidateId: candidateIds[0],
      fallbackReason: reason,
    },
  };
}

// 只把规则生成的合法候选交给服务端让模型选择；网络/超时/非法返回一律回退 c1，绝不让模型自造动作。
export async function chooseTeachingDecision(options: ChooseTeachingDecisionOptions): Promise<TeachingChoiceOutcome> {
  const { candidates, courseContext, ageMonths, remainingMs } = options;
  const candidateIds = candidates.map((candidate) => candidate.candidateId);
  if (candidates.length <= 1) {
    return {
      decision: candidates[0].decision,
      selection: { mode: 'rule-only', candidateIds, chosenCandidateId: candidateIds[0] },
    };
  }
  if (!courseContext) return fallbackTeachingChoice(candidates, 'missing_course_context');

  const fetchImpl = options.fetchImpl || fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs ?? TEACHING_CHOICE_TIMEOUT_MS);
  const externalSignal = options.signal;
  const abortFromExternal = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
  }
  try {
    const response = await fetchImpl(apiUrl('/teaching/choose'), {
      method: 'POST',
      headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        courseContext,
        ageMonths,
        ...(remainingMs !== undefined ? { remainingMs } : {}),
        candidates: candidates.map((candidate) => ({ ...candidate.decision, candidateId: candidate.candidateId })),
      }),
      signal: controller.signal,
    });
    reportAppPassphraseRejected(response);
    const data = await response.json().catch(() => ({})) as TeachingChoiceResponse;
    if (!response.ok) return fallbackTeachingChoice(candidates, `http_${response.status}`);
    const chosen = candidates.find((candidate) => candidate.candidateId === data.candidateId);
    if (!chosen || !['model', 'rule', 'fallback'].includes(String(data.selectedBy))) {
      return fallbackTeachingChoice(candidates, 'invalid_choice_response');
    }
    const mode = data.selectedBy === 'model' ? 'model' : data.selectedBy === 'rule' ? 'rule-only' : 'fallback';
    return {
      decision: chosen.decision,
      selection: {
        mode,
        candidateIds,
        chosenCandidateId: chosen.candidateId,
        ...(data.promptVersion ? { promptVersion: data.promptVersion } : {}),
        ...(data.model ? { model: data.model } : {}),
        ...(data.fallbackReason || data.reason ? { fallbackReason: data.fallbackReason || data.reason } : {}),
      },
    };
  } catch (error) {
    const reason = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError') ? 'timeout' : 'network_error';
    return fallbackTeachingChoice(candidates, reason);
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) externalSignal.removeEventListener('abort', abortFromExternal);
  }
}
