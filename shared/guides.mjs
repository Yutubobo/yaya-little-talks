import { GUIDE_SCENE_IDS, countEnglishWords, guideSearch, screenDependent } from './guideLibrary.mjs';
import { stageForAge } from '../src/lib/curriculum.ts';

const LEVELS = new Set([1, 2, 3]);
const CATEGORIES = new Set(['animal', 'plant', 'nature', 'object', 'weather', 'body', 'family']);
const QUESTION_TYPES = new Set(['naming', 'comparing', 'action', 'imagination', 'feeling']);
const MAX_DIALOGUE_EVENTS = 20;
const MAX_SCAFFOLD_COUNTER = 9999;
const MAX_QUERY_KEYWORDS = 8;
const DOWNGRADE_THRESHOLD = 2;
const UPGRADE_THRESHOLD = 2;
// 默认不限制句型：难度由 level 决定，词表校验保证比较/想象/感受类只出现在 level 3。
const DEFAULT_ALLOWED_QUESTION_TYPES = ['naming', 'comparing', 'action', 'imagination', 'feeling'];
const ENGLISH_PATTERN = /[A-Za-z]+/;

export const GUIDE_SCORE_THRESHOLD = 0.5;
const DIALOGUE_GUIDE_TOP_K = 3;

export function emptyGuideResult() {
  return { entries: [], scores: [] };
}

// 月龄上限跟随课程阶段：23–25 月只给 level 1，25–30 月给 level 2，30 月以上才放开 level 3。
export function maxGuideLevelForAge(ageMonths) {
  const stage = stageForAge(ageMonths);
  if (stage.fromMonths < 25) return 1;
  if (stage.fromMonths < 30) return 2;
  return 3;
}

export function normalizeAgeMonths(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 120) throw new Error('孩子月龄不正确。');
  return value;
}

export function normalizeScaffoldInput(raw) {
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

function normalizeSceneInput(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > GUIDE_SCENE_IDS.length) throw new Error('场景不正确。');
  const scenes = [...new Set(value.map((item) => (typeof item === 'string' ? item.trim() : '')))];
  if (scenes.some((scene) => !GUIDE_SCENE_IDS.includes(scene))) throw new Error('场景不正确。');
  return scenes;
}

function normalizeKeywordInput(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_QUERY_KEYWORDS) throw new Error('关键词不正确。');
  const keywords = value.map((item) => (typeof item === 'string' ? item.trim() : ''));
  if (keywords.some((keyword) => !keyword || keyword.length > 60 || /[\u0000-\u001f]/.test(keyword))) {
    throw new Error('关键词不正确。');
  }
  return [...new Set(keywords)];
}

export function validateGuideQueryInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('检索请求格式不正确。');
  const objectLabel = typeof body.object_label === 'string' ? body.object_label.trim() : '';
  const scenes = normalizeSceneInput(body.scene);
  const keywords = normalizeKeywordInput(body.keywords);
  if (!objectLabel && !scenes.length && !keywords.length) {
    throw new Error('物体标签、场景和关键词不能同时为空。');
  }
  if (objectLabel && (objectLabel.length > 60 || /[\u0000-\u001f]/.test(objectLabel))) {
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
  if (scenes.length) result.scene = scenes;
  if (keywords.length) result.keywords = keywords;
  const ageMonths = normalizeAgeMonths(body.age_months);
  if (ageMonths !== null) result.age_months = ageMonths;
  if (body.scaffold !== undefined) result.scaffold = normalizeScaffoldInput(body.scaffold);
  if (body.dialogue_events !== undefined) result.dialogue_events = normalizeDialogueEvents(body.dialogue_events);
  if (body.listen_only !== undefined) {
    if (typeof body.listen_only !== 'boolean') throw new Error('只听模式设置不正确。');
    result.listen_only = body.listen_only;
  }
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

function recordNoResponse(state) {
  state.consecutive_no_response = Math.min(MAX_SCAFFOLD_COUNTER, state.consecutive_no_response + 1);
  state.consecutive_english_responses = 0;
}

function applyDialogueEvent(state, event) {
  if (event.type === 'no_response') {
    recordNoResponse(state);
    return;
  }
  if (!ENGLISH_PATTERN.test(event.text)) {
    recordNoResponse(state);
    return;
  }
  state.consecutive_no_response = 0;
  state.consecutive_english_responses = Math.min(MAX_SCAFFOLD_COUNTER, state.consecutive_english_responses + 1);
  if (state.consecutive_english_responses >= UPGRADE_THRESHOLD) {
    state.level = Math.min(3, state.level + 1);
    state.consecutive_english_responses = 0;
  }
}

function summarizeScaffold(state) {
  const degraded = state.consecutive_no_response >= DOWNGRADE_THRESHOLD;
  return {
    level: state.level,
    consecutive_no_response: state.consecutive_no_response,
    consecutive_english_responses: state.consecutive_english_responses,
    effective_level: degraded ? Math.max(1, state.level - 1) : state.level,
    question_type: degraded ? 'naming' : null,
    degraded,
  };
}

function retrievalLevel(input, scaffold) {
  const requested = scaffold ? scaffold.effective_level : input.level;
  const ageMonths = input.age_months;
  if (ageMonths === undefined || ageMonths === null) return requested;
  return Math.min(requested, maxGuideLevelForAge(ageMonths));
}

function planGuideQuery(input) {
  const tracksScaffold = input.scaffold !== undefined || input.dialogue_events !== undefined;
  let scaffold = null;
  if (tracksScaffold) {
    const state = {
      level: input.scaffold?.level ?? input.level,
      consecutive_no_response: input.scaffold?.consecutive_no_response ?? 0,
      consecutive_english_responses: input.scaffold?.consecutive_english_responses ?? 0,
    };
    for (const event of input.dialogue_events ?? []) applyDialogueEvent(state, event);
    scaffold = summarizeScaffold(state);
  }
  const allowedQuestionTypes = scaffold?.degraded
    ? ['naming']
    : input.question_type ? [input.question_type] : DEFAULT_ALLOWED_QUESTION_TYPES;
  return {
    scaffold,
    query: {
      objectLabel: input.object_label,
      level: retrievalLevel(input, scaffold),
      allowedQuestionTypes,
      topK: input.top_k,
      listenOnly: input.listen_only === true,
      scenes: input.scene ?? [],
      keywords: input.keywords ?? [],
    },
  };
}

function guideQueryResult(scaffold, candidates) {
  const result = {
    entries: candidates.map(({ score, ...entry }) => entry),
    scores: candidates.map((candidate) => candidate.score),
  };
  if (scaffold) result.scaffold = scaffold;
  return result;
}

// 检索实现可能来自远程服务或向量兜底，所以过滤统一放在这里：动作回合和只听模式都不返回需要看屏幕的句子。
function screenSafeCandidates(candidates, listenOnly) {
  if (!Array.isArray(candidates)) return [];
  return candidates.filter((candidate) => !screenDependent(candidate, listenOnly));
}

export function filterScreenSafeResult(result, listenOnly = false) {
  if (!result || !Array.isArray(result.entries) || !Array.isArray(result.scores)) return result;
  const entries = [];
  const scores = [];
  result.entries.forEach((entry, index) => {
    if (index >= result.scores.length || screenDependent(entry, listenOnly)) return;
    entries.push(entry);
    scores.push(result.scores[index]);
  });
  const filtered = { entries, scores };
  if (result.scaffold !== undefined) filtered.scaffold = result.scaffold;
  return filtered;
}

export function queryGuides(input, search = guideSearch) {
  const { scaffold, query } = planGuideQuery(input);
  return guideQueryResult(scaffold, screenSafeCandidates(search(query), input.listen_only === true));
}

async function queryGuidesAsync(input, search) {
  const { scaffold, query } = planGuideQuery(input);
  return guideQueryResult(scaffold, screenSafeCandidates(await search(query), input.listen_only === true));
}

function shortestNamingCandidates(candidates) {
  const naming = candidates.filter((candidate) => candidate.question_type === 'naming');
  if (!naming.length) return [];
  // 物体标签命中的分数永远高于场景兜底：先收窄到最高分那一档，避免更短的场景句把正在看的物体挤掉。
  const best = Math.max(...naming.map((candidate) => candidate.score));
  const top = naming.filter((candidate) => candidate.score === best);
  const shortest = Math.min(...top.map((candidate) => countEnglishWords(candidate.text)));
  return top.filter((candidate) => countEnglishWords(candidate.text) === shortest);
}

function emptyDialogueResult() {
  return { candidates: [], scaffold: null, level: null, scenes: [] };
}

function dialogueQueryInput(options = {}) {
  const {
    objectLabel = '',
    ageMonths = null,
    scaffold = null,
    topK = DIALOGUE_GUIDE_TOP_K,
    listenOnly = false,
    scenes = [],
    keywords = [],
  } = options;
  const label = typeof objectLabel === 'string' ? objectLabel.trim() : '';
  const sceneList = Array.isArray(scenes) ? scenes : [];
  const keywordList = Array.isArray(keywords) ? keywords : [];
  if (!label && !sceneList.length && !keywordList.length) return null;
  try {
    return validateGuideQueryInput({
      object_label: label,
      level: scaffold?.level ?? 2,
      top_k: topK,
      ...(sceneList.length ? { scene: sceneList } : {}),
      ...(keywordList.length ? { keywords: keywordList } : {}),
      ...(ageMonths === null || ageMonths === undefined ? {} : { age_months: ageMonths }),
      ...(scaffold ? { scaffold } : {}),
      ...(listenOnly === true ? { listen_only: true } : {}),
    });
  } catch {
    return null;
  }
}

function dialogueGuideResult(input, result) {
  const candidates = result.entries.map((entry, index) => ({ ...entry, score: result.scores[index] }));
  const scaffoldResult = result.scaffold ?? null;
  return {
    candidates: scaffoldResult?.degraded ? shortestNamingCandidates(candidates) : candidates,
    scaffold: scaffoldResult,
    level: retrievalLevel(input, scaffoldResult),
    scenes: input.scene ?? [],
  };
}

// 对话层统一检索：服务端按月龄上限和脚手架状态取候选，任何异常都退回空候选，不阻塞对话。
export function queryDialogueGuides(options = {}, search = guideSearch) {
  const input = dialogueQueryInput(options);
  if (!input) return emptyDialogueResult();
  try {
    return dialogueGuideResult(input, queryGuides(input, search));
  } catch {
    return emptyDialogueResult();
  }
}

// 向量兜底检索是异步的；search 缺省时行为与同步版本完全一致。
export async function queryDialogueGuidesAsync(options = {}, search = guideSearch) {
  const input = dialogueQueryInput(options);
  if (!input) return emptyDialogueResult();
  try {
    const searchImpl = typeof search === 'function' ? search : guideSearch;
    return dialogueGuideResult(input, await queryGuidesAsync(input, searchImpl));
  } catch {
    return emptyDialogueResult();
  }
}
