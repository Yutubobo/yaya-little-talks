import type { DialogueEvent, DialogueScaffoldState, GuideCandidate, GuideQuestionType, Identification } from './types.ts';

export const DEFAULT_DIALOGUE_LEVEL = 2;
const GUIDE_QUESTION_TYPES = new Set<GuideQuestionType>(['naming', 'comparing', 'action', 'imagination', 'feeling']);
const MAX_SCAFFOLD_COUNTER = 9999;
const DOWNGRADE_THRESHOLD = 2;
const UPGRADE_THRESHOLD = 2;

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

// 识物响应里的 guide 是服务端检索出的 top-1，前端只朗读它，不再自己拼句子。
export function normalizeGuideSelection(value: unknown): GuideCandidate | null {
  if (!isGuideEntry(value)) return null;
  const raw = value as { id: string; text: string; zh_anchor?: unknown; score?: unknown };
  const text = raw.text.trim().slice(0, 80);
  if (!text) return null;
  return {
    id: raw.id.trim(),
    text,
    zhAnchor: typeof raw.zh_anchor === 'string' && raw.zh_anchor.trim() ? raw.zh_anchor.trim() : null,
    score: typeof raw.score === 'number' && Number.isFinite(raw.score) ? raw.score : 0,
  };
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

function summarizeScaffold(level: number, consecutiveNoResponse: number, consecutiveEnglishResponses: number): DialogueScaffoldState {
  const degraded = consecutiveNoResponse >= DOWNGRADE_THRESHOLD;
  return {
    level,
    consecutiveNoResponse,
    consecutiveEnglishResponses,
    effectiveLevel: degraded ? Math.max(1, level - 1) : level,
    questionType: degraded ? 'naming' : null,
    degraded,
  };
}

export function createDialogueScaffold(level: number = DEFAULT_DIALOGUE_LEVEL): DialogueScaffoldState {
  return summarizeScaffold(level, 0, 0);
}

// 脚手架状态由前端维护并随请求上报，服务端不存状态；规则与服务端检索保持一致。
export function advanceDialogueScaffold(state: DialogueScaffoldState, event: DialogueEvent): DialogueScaffoldState {
  // 孩子发声本身会清掉“连续无回应”，但只有高置信度目标句文字重合才累积升级，不再按“含英文字母”升级。
  const sufficientEvidence = event.type === 'child_output'
    && event.targetMatch === 'target_phrase_heard'
    && (event.confidence === undefined || event.confidence >= 0.7);
  if (sufficientEvidence) {
    const englishResponses = Math.min(MAX_SCAFFOLD_COUNTER, state.consecutiveEnglishResponses + 1);
    if (englishResponses >= UPGRADE_THRESHOLD) return summarizeScaffold(Math.min(3, state.level + 1), 0, 0);
    return summarizeScaffold(state.level, 0, englishResponses);
  }
  if (event.type === 'child_output') return summarizeScaffold(state.level, 0, 0);
  return summarizeScaffold(state.level, Math.min(MAX_SCAFFOLD_COUNTER, state.consecutiveNoResponse + 1), 0);
}

export interface GuideScaffoldReport {
  level: number;
  consecutive_no_response: number;
  consecutive_english_responses: number;
}

export function reportScaffold(state: DialogueScaffoldState): GuideScaffoldReport {
  return {
    level: state.level,
    consecutive_no_response: state.consecutiveNoResponse,
    consecutive_english_responses: state.consecutiveEnglishResponses,
  };
}
