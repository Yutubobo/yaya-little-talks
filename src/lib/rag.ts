import { apiUrl } from './api.ts';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './access.ts';
import type { DialogueEvent, DialogueScaffoldState, GuideCandidate, GuideQuestionType, Identification } from './types.ts';

export const DEFAULT_DIALOGUE_LEVEL = 2;
export const GUIDE_FETCH_TIMEOUT_MS = 3000;
const GUIDE_QUESTION_TYPES = new Set<GuideQuestionType>(['naming', 'comparing', 'action', 'imagination', 'feeling']);

function isGuideEntry(value: unknown): value is { id: string; text: string; zh_anchor?: unknown } {
  if (!value || typeof value !== 'object') return false;
  const entry = value as { id?: unknown; text?: unknown };
  return typeof entry.id === 'string' && Boolean(entry.id.trim()) && typeof entry.text === 'string' && Boolean(entry.text.trim());
}

export function extractObjectLabel(result: Pick<Identification, 'english'> | string): string {
  // 当前识物结果的 english 已是英文物体标签；若以后改成纯文本描述，这里按正则提取第一个英文词。后续替换为更可靠的实体提取。
  const source = typeof result === 'string' ? result : result.english;
  if (typeof source !== 'string') return '';
  return source.match(/[A-Za-z][A-Za-z'’-]*/)?.[0] || '';
}

export function normalizeGuideCandidates(value: unknown): GuideCandidate[] {
  if (!value || typeof value !== 'object') return [];
  const entries = (value as { entries?: unknown }).entries;
  const scores = (value as { scores?: unknown }).scores;
  if (!Array.isArray(entries) || !Array.isArray(scores)) return [];
  const candidates: GuideCandidate[] = [];
  const length = Math.min(entries.length, scores.length);
  for (let index = 0; index < length; index += 1) {
    const entry = entries[index];
    const score = scores[index];
    if (!isGuideEntry(entry) || typeof score !== 'number' || !Number.isFinite(score) || score < 0.35 || score > 1) continue;
    candidates.push({
      id: entry.id.trim(),
      text: entry.text.trim().slice(0, 80),
      zhAnchor: typeof entry.zh_anchor === 'string' && entry.zh_anchor.trim() ? entry.zh_anchor.trim() : null,
      score,
    });
  }
  return candidates.sort((left, right) => right.score - left.score).slice(0, 5);
}

export function normalizeDialogueScaffold(value: unknown): DialogueScaffoldState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const level = raw.level;
  const noResponse = raw.consecutive_no_response;
  const englishResponses = raw.consecutive_english_responses;
  const effectiveLevel = raw.effective_level;
  const questionType = raw.question_type;
  const degraded = raw.degraded;
  if (typeof level !== 'number' || typeof effectiveLevel !== 'number' || typeof noResponse !== 'number' || typeof englishResponses !== 'number') return null;
  if (!Number.isInteger(level) || !Number.isInteger(effectiveLevel) || !Number.isInteger(noResponse) || !Number.isInteger(englishResponses)) return null;
  if (level < 1 || level > 3 || effectiveLevel < 1 || effectiveLevel > 3) return null;
  if (noResponse < 0 || noResponse > 9999 || englishResponses < 0 || englishResponses > 9999) return null;
  if (typeof degraded !== 'boolean') return null;
  if (!(questionType === null || (typeof questionType === 'string' && GUIDE_QUESTION_TYPES.has(questionType as GuideQuestionType)))) return null;
  const expectedDegraded = noResponse >= 2;
  const expectedLevel = expectedDegraded ? Math.max(1, level - 1) : level;
  const expectedQuestionType = expectedDegraded ? 'naming' : null;
  if (degraded !== expectedDegraded || effectiveLevel !== expectedLevel || questionType !== expectedQuestionType) return null;
  return {
    level,
    consecutiveNoResponse: noResponse,
    consecutiveEnglishResponses: englishResponses,
    effectiveLevel,
    questionType: questionType as GuideQuestionType | null,
    degraded,
  };
}

export function applyGuideCandidate(baseAnswer: string, candidates: GuideCandidate[], options: { includeZhAnchor?: boolean } = {}): string {
  const selected = candidates.find((candidate) => candidate.text.trim().length > 0);
  if (!selected) return baseAnswer;
  const anchor = options.includeZhAnchor && selected.zhAnchor ? `，${selected.zhAnchor}` : '';
  return `${baseAnswer} ${selected.text.trim()}${anchor}`;
}

export interface GuideScaffoldSnapshot {
  level: number;
  consecutiveNoResponse: number;
  consecutiveEnglishResponses: number;
}

export interface GuideFetchResult {
  candidates: GuideCandidate[];
  scaffold: DialogueScaffoldState | null;
}

export interface GuideQueryRequest {
  objectLabel: string;
  level?: number;
  recentChildOutput?: string | null;
  topK?: number;
  scaffold?: GuideScaffoldSnapshot;
  dialogueEvents?: DialogueEvent[];
}

export async function fetchGuideCandidates(request: GuideQueryRequest, signal?: AbortSignal): Promise<GuideFetchResult> {
  const objectLabel = request.objectLabel.trim().slice(0, 60);
  if (!objectLabel || signal?.aborted) return { candidates: [], scaffold: null };
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = window.setTimeout(abort, GUIDE_FETCH_TIMEOUT_MS);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const body: Record<string, unknown> = {
      object_label: objectLabel,
      level: request.level ?? DEFAULT_DIALOGUE_LEVEL,
      recent_child_output: request.recentChildOutput ?? null,
      top_k: request.topK ?? 3,
    };
    if (request.scaffold) {
      body.scaffold = {
        level: request.scaffold.level,
        consecutive_no_response: request.scaffold.consecutiveNoResponse,
        consecutive_english_responses: request.scaffold.consecutiveEnglishResponses,
      };
      body.dialogue_events = (request.dialogueEvents ?? []).map((event) => (
        event.type === 'child_output' ? { type: 'child_output', text: event.text } : { type: 'no_response' }
      ));
    }
    const response = await fetch(apiUrl('/guides'), {
      method: 'POST',
      headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    reportAppPassphraseRejected(response);
    if (!response.ok) return { candidates: [], scaffold: null };
    const data: unknown = await response.json();
    return {
      candidates: normalizeGuideCandidates(data),
      scaffold: normalizeDialogueScaffold((data as { scaffold?: unknown } | null)?.scaffold),
    };
  } catch {
    return { candidates: [], scaffold: null };
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
