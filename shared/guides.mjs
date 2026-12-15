const LEVELS = new Set([1, 2, 3]);
const CATEGORIES = new Set(['animal', 'plant', 'nature', 'object', 'weather', 'body']);
const QUESTION_TYPES = new Set(['naming', 'comparing', 'action', 'imagination', 'feeling']);
const MAX_DIALOGUE_EVENTS = 20;
const MAX_SCAFFOLD_COUNTER = 9999;

export const GUIDE_SCORE_THRESHOLD = 0.35;

export function emptyGuideResult() {
  return { entries: [], scores: [] };
}

function normalizeScaffoldInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('对话脚手架格式不正确。');
  if (!LEVELS.has(raw.level)) throw new Error('对话脚手架级别不正确。');
  const noResponse = raw.consecutive_no_response;
  const englishResponses = raw.consecutive_english_responses;
  if (!Number.isInteger(noResponse) || noResponse < 0 || noResponse > MAX_SCAFFOLD_COUNTER) {
    throw new Error('连续无回应计数不正确。');
  }
  if (!Number.isInteger(englishResponses) || englishResponses < 0 || englishResponses > MAX_SCAFFOLD_COUNTER) {
    throw new Error('连续英语输出计数不正确。');
  }
  return {
    level: raw.level,
    consecutive_no_response: noResponse,
    consecutive_english_responses: englishResponses,
  };
}

function normalizeDialogueEvents(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_DIALOGUE_EVENTS) throw new Error('对话事件格式不正确。');
  return raw.map((event) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('对话事件格式不正确。');
    if (event.type === 'no_response') return { type: 'no_response' };
    if (event.type === 'child_output') {
      if (typeof event.text !== 'string') throw new Error('孩子输出事件格式不正确。');
      const text = event.text.trim();
      if (!text || text.length > 200) throw new Error('孩子输出事件内容不正确。');
      return { type: 'child_output', text };
    }
    throw new Error('对话事件类型不正确。');
  });
}

function normalizeScaffoldResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!LEVELS.has(value.level) || !LEVELS.has(value.effective_level)) return null;
  if (!Number.isInteger(value.consecutive_no_response) || value.consecutive_no_response < 0 || value.consecutive_no_response > MAX_SCAFFOLD_COUNTER) return null;
  if (!Number.isInteger(value.consecutive_english_responses) || value.consecutive_english_responses < 0 || value.consecutive_english_responses > MAX_SCAFFOLD_COUNTER) return null;
  if (typeof value.degraded !== 'boolean') return null;
  if (!(value.question_type === null || QUESTION_TYPES.has(value.question_type))) return null;
  const expectedDegraded = value.consecutive_no_response >= 2;
  const expectedLevel = expectedDegraded ? Math.max(1, value.level - 1) : value.level;
  const expectedQuestionType = expectedDegraded ? 'naming' : null;
  if (value.degraded !== expectedDegraded || value.effective_level !== expectedLevel || value.question_type !== expectedQuestionType) return null;
  return {
    level: value.level,
    consecutive_no_response: value.consecutive_no_response,
    consecutive_english_responses: value.consecutive_english_responses,
    effective_level: value.effective_level,
    question_type: value.question_type,
    degraded: value.degraded,
  };
}

export function validateGuideQueryInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('检索请求格式不正确。');
  const objectLabel = typeof body.object_label === 'string' ? body.object_label.trim() : '';
  if (!objectLabel || objectLabel.length > 60 || /[\u0000-\u001f]/.test(objectLabel)) {
    throw new Error('物体标签不正确。');
  }
  const level = body.level === undefined ? 2 : body.level;
  if (!LEVELS.has(level)) throw new Error('难度级别不正确。');
  const topK = body.top_k === undefined ? 3 : body.top_k;
  if (!Number.isInteger(topK) || topK < 1 || topK > 5) throw new Error('候选数量不正确。');
  let recentChildOutput = null;
  if (body.recent_child_output !== undefined && body.recent_child_output !== null) {
    if (typeof body.recent_child_output !== 'string') throw new Error('孩子最近输出格式不正确。');
    const trimmed = body.recent_child_output.trim();
    if (trimmed.length > 200) throw new Error('孩子最近输出太长了。');
    recentChildOutput = trimmed || null;
  }
  let questionType = null;
  if (body.question_type !== undefined && body.question_type !== null && body.question_type !== '') {
    if (typeof body.question_type !== 'string' || !QUESTION_TYPES.has(body.question_type)) {
      throw new Error('引导句类型不正确。');
    }
    questionType = body.question_type;
  }
  const result = {
    object_label: objectLabel,
    level,
    recent_child_output: recentChildOutput,
    top_k: topK,
    question_type: questionType,
  };
  if (body.scaffold !== undefined) result.scaffold = normalizeScaffoldInput(body.scaffold);
  if (body.dialogue_events !== undefined) result.dialogue_events = normalizeDialogueEvents(body.dialogue_events);
  return result;
}

export function normalizeGuideResult(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.entries) || !Array.isArray(value.scores)) {
    return emptyGuideResult();
  }
  const pairs = [];
  const length = Math.min(value.entries.length, value.scores.length);
  for (let index = 0; index < length; index += 1) {
    const entry = value.entries[index];
    const score = value.scores[index];
    if (!entry || typeof entry !== 'object' || typeof score !== 'number' || !Number.isFinite(score)) continue;
    if (score < GUIDE_SCORE_THRESHOLD || typeof entry.id !== 'string' || typeof entry.text !== 'string') continue;
    const text = entry.text.trim();
    if (!entry.id.trim() || !text || text.length > 80 || !CATEGORIES.has(entry.object_category) || !QUESTION_TYPES.has(entry.question_type)) continue;
    if (!Number.isInteger(entry.level) || !LEVELS.has(entry.level)) continue;
    pairs.push({
      score,
      entry: {
        id: entry.id.trim(),
        object_category: entry.object_category,
        level: entry.level,
        question_type: entry.question_type,
        text,
        zh_anchor: typeof entry.zh_anchor === 'string' && entry.zh_anchor.trim() ? entry.zh_anchor.trim().slice(0, 80) : null,
        tags: Array.isArray(entry.tags) ? entry.tags.filter((tag) => typeof tag === 'string').map((tag) => tag.trim()).filter(Boolean).slice(0, 12) : [],
      },
    });
  }
  pairs.sort((left, right) => right.score - left.score);
  const limited = pairs.slice(0, 5);
  const result = {
    entries: limited.map((item) => item.entry),
    scores: limited.map((item) => item.score),
  };
  if (value.scaffold !== undefined) {
    const scaffold = normalizeScaffoldResult(value.scaffold);
    if (scaffold) result.scaffold = scaffold;
  }
  return result;
}
