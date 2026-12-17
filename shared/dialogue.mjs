import { PLANNER_MODEL, TALKER_MODEL } from './models.mjs';
import { AGE_MONTHS, AGE_PROMPT_RULES, PLANNER_CONTENT_RULES } from '../src/lib/ageProfile.ts';
import { ackActionSentenceCandidates, parseParentThemes, themeSentenceCandidates } from '../src/lib/bookPatterns.ts';
import { UNITS } from '../src/lib/curriculum.ts';
import { GUIDE_SCENES, normalizeGuideLabel, requiresVision } from './guideLibrary.mjs';
import { normalizeAgeMonths, normalizeScaffoldInput, queryDialogueGuides, queryDialogueGuidesAsync } from './guides.mjs';

export const TALK_STATES = ['model', 'action', 'wait', 'recast', 'next'];

// move 是决策主字段，和 TALK_STATES 并存但不再混用：state 只留给老前端，由 move 推回。
export const TALK_MOVES = ['ack', 'model', 'recast', 'expand', 'action', 'next', 'wait', 'end'];

const MOVE_STATES = {
  ack: 'model',
  model: 'model',
  recast: 'recast',
  expand: 'model',
  action: 'model',
  next: 'next',
  wait: 'wait',
  end: 'next',
};

function shortText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function parseJson(content, message) {
  if (typeof content !== 'string') throw new Error(message);
  try {
    return JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    throw new Error(message);
  }
}

export function extractDialogueContent(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((part) => part?.type === 'text').map((part) => part.text).join('');
  }
  throw new Error('对话模型没有返回可读取的内容。');
}

// 课程句与对话句共用同一套字符约束：只允许字母、撇号、空格、逗号和句末标点。
// 逗号必须放行，否则 Open the door, please. 这类自带候选句会让整个 /api/plan 校验失败。
const ENGLISH_SEGMENT = /^[A-Za-z][A-Za-z'’, -]*[.!?]?$/;

function englishWordCount(value) {
  return (value.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) || []).length;
}

function validEnglishSentence(value) {
  if (!value || value.length > 60 || !ENGLISH_SEGMENT.test(value)) return false;
  const words = englishWordCount(value);
  return words > 0 && words <= 5;
}

// 允许句中出现逗号和感叹号，例如 Look, a ball.；最多两小段，先承接再示范。
// 本阶段不做选择式，任何问句都拒；wait / end 不朗读，不设词数上限。
export function validateTalkSentence(en, move) {
  if (typeof en !== 'string') return false;
  const value = en.trim();
  if (!value || value.length > 60 || value.includes('?')) return false;
  const segments = value.split(/(?<=[.!?])\s+/);
  if (segments.length > 2 || !segments.every((segment) => ENGLISH_SEGMENT.test(segment))) return false;
  const words = englishWordCount(value);
  if (words === 0) return false;
  return move === 'wait' || move === 'end' ? true : words <= 6;
}

function normalizePlanValue(value, sentenceCandidates) {
  const scenario = shortText(value?.scenario, 60);
  if (!scenario || !Array.isArray(value?.sentences)) throw new Error('今日句卡格式不完整，请重试。');
  let newCount = 0;
  const sentences = value.sentences.flatMap((item) => {
    const en = shortText(item?.en, 60);
    const zh = shortText(item?.zh, 80);
    if (!validEnglishSentence(en) || !zh) return [];
    const candidate = sentenceCandidates?.find((entry) => entry.en.toLowerCase() === en.toLowerCase());
    if (sentenceCandidates && !candidate) return [];
    const isNew = (candidate ? candidate.isNew : item?.isNew === true) && newCount < 5;
    if (isNew) newCount += 1;
    return [{ ...(candidate ? { id: candidate.id } : {}), en: candidate?.en || en, zh: candidate?.zh || zh, isNew }];
  }).slice(0, 20);
  if (!sentences.length) throw new Error('今日句卡没有合规的英文句子，请重试。');
  const coreWords = (Array.isArray(value?.coreWords) ? value.coreWords : []).flatMap((item) => {
    const en = shortText(item?.en, 60);
    const zh = shortText(item?.zh, 30);
    return en && zh ? [{ en, zh }] : [];
  }).slice(0, 12);
  return { scenario, sentences, coreWords };
}

export function validatePlanInput(body) {
  const ageMonths = body?.ageMonths;
  const date = shortText(body?.date, 10);
  if (ageMonths !== AGE_MONTHS && (!Number.isInteger(ageMonths) || ageMonths < 23 || ageMonths > 36)) {
    throw new Error('孩子月龄不正确。');
  }
  const parsedDate = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
    throw new Error('句卡日期不正确。');
  }
  if (body?.recentSentences !== undefined && !Array.isArray(body.recentSentences)) {
    throw new Error('最近句子格式不正确。');
  }
  const recentInput = body?.recentSentences || [];
  if (recentInput.length > 50 || recentInput.some((text) => typeof text !== 'string')) {
    throw new Error('最近句子格式不正确。');
  }
  if (body?.sentenceCandidates !== undefined && (!Array.isArray(body.sentenceCandidates) || body.sentenceCandidates.length < 1 || body.sentenceCandidates.length > 20)) {
    throw new Error('课程候选句格式不正确。');
  }
  const candidateIds = new Set();
  const candidateEnglish = new Set();
  const curriculumCandidates = body?.sentenceCandidates?.map((item) => {
    const id = shortText(item?.id, 80);
    const en = shortText(item?.en, 60);
    const zh = shortText(item?.zh, 80);
    const normalized = en.toLowerCase();
    if (!id || !validEnglishSentence(en) || !zh || candidateIds.has(id) || candidateEnglish.has(normalized)) {
      throw new Error('课程候选句格式不正确。');
    }
    candidateIds.add(id);
    candidateEnglish.add(normalized);
    return { id, en, zh, isNew: item?.isNew === true };
  });
  const recentSentences = recentInput.map((text) => shortText(text, 140)).filter(Boolean).slice(0, 50);
  if (body?.themes !== undefined && (!Array.isArray(body.themes) || body.themes.length > 3 || body.themes.some((theme) => typeof theme !== 'string'))) {
    throw new Error('本周主题格式不正确。');
  }
  const parsedThemes = parseParentThemes(body?.themes || []);
  const themes = parsedThemes.map((item) => ({
    kind: item.kind,
    theme: item.theme,
    patterns: item.patterns,
    coreWords: item.coreWords,
  }));
  const themeCandidates = themeSentenceCandidates(themes.map((item) => item.theme), recentSentences);
  // 与前端同一条合并顺序：主题句、课程句、共享承接词和动作词；后两者重复时以课程句为准。
  const sharedCandidates = curriculumCandidates ? ackActionSentenceCandidates() : [];
  const sentenceCandidates = [...themeCandidates, ...curriculumCandidates || [], ...sharedCandidates]
    .filter((candidate, index, all) => all.findIndex((item) => item.en.toLowerCase() === candidate.en.toLowerCase()) === index)
    .slice(0, 20);
  return {
    ageMonths,
    date,
    recentSentences,
    ...(themes.length ? { themes } : {}),
    ...(sentenceCandidates.length ? { sentenceCandidates } : {}),
  };
}

function numberedItems(items, render) {
  return items.length ? items.map((item, index) => `${index + 1}. ${render(item)}`).join(' ') : '';
}

// 用户消息用带字段名的结构化文本，小模型比读裸 JSON 稳。
const PLAN_FIELD_RULES = [
  '输入字段说明（用户消息按“字段名：内容”逐行给出，不是 JSON）：',
  '今日日期（date）：今天是哪一天。',
  '孩子月龄（ageMonths）：孩子的月龄。',
  '最近学过的句子（recentSentences）：前几天的句卡句子，优先安排复习。',
  '本周主题（themes）：家长选的本周主题；标“内置绘本”的只用可选句子里的绘本句，标“家长手写主题”的只当主题词。',
  '可选句子（sentenceCandidates）：只能逐字选用其中的英文和中文；[新句] 和 [复习] 就是 isNew，必须原样保留。',
];

function planInputText(input) {
  const themes = input.themes || [];
  const candidates = input.sentenceCandidates || [];
  return [
    `今日日期：${input.date}`,
    `孩子月龄：${input.ageMonths}`,
    `最近学过的句子：${numberedItems(input.recentSentences || [], (text) => text) || '（无）'}`,
    `本周主题：${numberedItems(themes, (theme) => `${theme.theme}（${theme.kind === 'book' ? '内置绘本' : '家长手写主题'}）`) || '（无，沿用当前单元场景）'}`,
    `可选句子：${numberedItems(candidates, (candidate) => `${candidate.en}（${candidate.zh}）${candidate.isNew ? '[新句]' : '[复习]'}`) || '（无，按月龄规则自己写）'}`,
  ].join('\n');
}

export function buildPlanRequest(input) {
  return {
    // 规划层固定用 PLANNER_MODEL，调用方不能覆盖。
    model: PLANNER_MODEL,
    messages: [
      {
        role: 'system',
        content: `你是幼儿双语启蒙课程规划师。${AGE_PROMPT_RULES}${PLANNER_CONTENT_RULES}根据最近学过的句子安排复习，中文自然简短，coreWords 提供场景核心词。sentenceCandidates 存在时，sentences 只能逐字选用其中的 en 和对应 zh，并按候选值保留 isNew，不得编造或改写。themes 非空时，句卡必须围绕这些本周主题；内置绘本只使用 themes 中提供的 patterns 和 coreWords，手写主题仅作为主题词，不得把它称为书名，不得编造或引用未提供的书。主题为空时沿用当前单元场景。不要追问，不要输出额外说明。\n${PLAN_FIELD_RULES.join('\n')}\n只输出 JSON：{"scenario":"...","sentences":[{"en":"...","zh":"...","isNew":true}],"coreWords":[{"en":"...","zh":"..."}]}。`,
      },
      { role: 'user', content: planInputText(input) },
    ],
    modalities: ['text'],
    response_format: { type: 'json_object' },
    temperature: 0.2,
    max_tokens: 2400,
  };
}

export function normalizePlan(content, input) {
  return normalizePlanValue(parseJson(content, '今日句卡返回格式异常，请重试。'), input?.sentenceCandidates);
}

const MAX_RECENT_CHILD_WORDS = 3;
const ENGLISH_WORD = /^[a-z]+(?:['’][a-z]+)?$/;

function normalizeLastSentence(value) {
  if (value === undefined || value === null) return null;
  const en = shortText(value?.en, 60);
  const zh = shortText(value?.zh, 80);
  if (!en || !zh) throw new Error('上一句格式不正确。');
  return { en, zh };
}

function normalizeRecastCount(value) {
  if (value === undefined || value === null) return 0;
  if (!Number.isInteger(value) || value < 0 || value > 9) throw new Error('重述次数不正确。');
  return value;
}

function normalizeRecentChildWords(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_RECENT_CHILD_WORDS) throw new Error('孩子最近说的词格式不正确。');
  const words = value.map((item) => shortText(item, 30).toLowerCase());
  if (words.some((word) => !ENGLISH_WORD.test(word))) throw new Error('孩子最近说的词格式不正确。');
  return [...new Set(words)];
}

function normalizeAckWord(value) {
  const word = shortText(value, 30).toLowerCase();
  if (word && !ENGLISH_WORD.test(word)) throw new Error('承接词格式不正确。');
  return word;
}

function normalizeListenOnly(value) {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw new Error('只听模式设置不正确。');
  return value;
}

export function validateTalkInput(body) {
  const plan = normalizePlanValue(body?.plan);
  if (!Array.isArray(body?.history) || body.history.length > 20) throw new Error('对话历史格式不正确。');
  const history = body.history.map((item) => {
    const role = item?.role;
    const text = shortText(item?.text, 500);
    const zh = shortText(item?.zh, 500);
    if (!['child', 'assistant'].includes(role) || !text) throw new Error('对话历史格式不正确。');
    return zh ? { role, text, zh } : { role, text };
  });
  const childUtterance = shortText(body?.childUtterance, 500);
  const state = body?.state ?? 'model';
  if (!TALK_STATES.includes(state)) throw new Error('对话状态不正确。');
  const objectLabel = shortText(body?.objectLabel, 60);
  if (/[\u0000-\u001f]/.test(objectLabel)) throw new Error('物体标签不正确。');
  const ageMonths = normalizeAgeMonths(body?.ageMonths) ?? AGE_MONTHS;
  const scaffold = body?.scaffold === undefined || body?.scaffold === null ? null : normalizeScaffoldInput(body.scaffold);
  return {
    plan,
    history,
    childUtterance,
    state,
    objectLabel,
    ageMonths,
    scaffold,
    lastSentence: normalizeLastSentence(body?.lastSentence),
    recastCount: normalizeRecastCount(body?.recastCount),
    recentChildWords: normalizeRecentChildWords(body?.recentChildWords),
    lastAckWord: normalizeAckWord(body?.lastAckWord),
    listenOnly: normalizeListenOnly(body?.listenOnly),
  };
}

// 候选由服务端自己检索，不接受前端传来的候选文本。
export function buildTalkGuide(input, search) {
  return queryDialogueGuides({
    objectLabel: input.objectLabel || '',
    ageMonths: input.ageMonths ?? AGE_MONTHS,
    scaffold: input.scaffold ?? null,
    topK: 3,
    listenOnly: input.listenOnly === true,
    ...planGuideKeys(input.plan),
  }, search);
}

// 传入向量兜底检索时走异步版本；search 缺省时与同步版本结果一致。
export function buildTalkGuideAsync(input, search) {
  return queryDialogueGuidesAsync({
    objectLabel: input.objectLabel || '',
    ageMonths: input.ageMonths ?? AGE_MONTHS,
    scaffold: input.scaffold ?? null,
    topK: 3,
    listenOnly: input.listenOnly === true,
    ...planGuideKeys(input.plan),
  }, search);
}

const MAX_PLAN_KEYWORDS = 8;
// 只滤掉永远不会成为检索词的虚词；实词留着，命中与否由词表的别名、标签和类别决定。
const PLAN_KEYWORD_STOP_WORDS = new Set([
  'a', 'an', 'the', 'i', 'you', 'we', 'he', 'she', 'it', 'they', 'me', 'my', 'your', 'our', 'his', 'her',
  'is', 'am', 'are', 'was', 'were', 'be', 'do', 'does', 'did', 'can', 'could', 'will', 'would',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'and', 'or', 'but', 'so', 'not', 'no', 'yes',
  'this', 'that', 'these', 'those', 'here', 'there', 'now', 'then', 'up', 'down', 'out', 'off',
  'again', 'very', 'too', 'all', 'some', 'more', 'please', 'let', 'lets', 'hello', 'hi', 'bye', 'okay', 'ok',
]);

function unitThemesForPlan(plan) {
  const sentences = Array.isArray(plan?.sentences) ? plan.sentences : [];
  const english = new Set(sentences.map((sentence) => (typeof sentence?.en === 'string' ? sentence.en.trim().toLowerCase() : '')).filter(Boolean));
  if (!english.size) return [];
  return UNITS.filter((unit) => unit.targetSentences.some((sentence) => english.has(sentence.en.toLowerCase()))).map((unit) => unit.theme);
}

// 对话路径的检索键：句卡场景和课程单元主题映射到五个日常场景，核心词和句卡英文词作为关键词。
export function planGuideKeys(plan) {
  const texts = [typeof plan?.scenario === 'string' ? plan.scenario : '', ...unitThemesForPlan(plan)].filter(Boolean);
  const scenes = GUIDE_SCENES
    .filter((scene) => texts.some((text) => scene.keywords.some((keyword) => text.includes(keyword))))
    .map((scene) => scene.id);
  const keywords = [];
  const addKeyword = (value) => {
    if (keywords.length >= MAX_PLAN_KEYWORDS) return;
    const keyword = normalizeGuideLabel(value);
    if (!keyword || PLAN_KEYWORD_STOP_WORDS.has(keyword) || keywords.includes(keyword)) return;
    keywords.push(keyword);
  };
  for (const word of Array.isArray(plan?.coreWords) ? plan.coreWords : []) addKeyword(word?.en);
  for (const sentence of Array.isArray(plan?.sentences) ? plan.sentences : []) {
    for (const word of (typeof sentence?.en === 'string' ? sentence.en : '').match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? []) addKeyword(word);
  }
  return { scenes, keywords };
}

// 只有能直接读出口的句子才算来源：带问号的候选不进提示词，也不出现在服务端校验的白名单里。
function speakableCandidates(guide) {
  const candidates = Array.isArray(guide?.candidates) ? guide.candidates : [];
  return candidates.filter((candidate) => typeof candidate?.text === 'string' && validateTalkSentence(candidate.text, 'model'));
}

function speakablePlanSentences(plan) {
  const sentences = Array.isArray(plan?.sentences) ? plan.sentences : [];
  return sentences.filter((sentence) => typeof sentence?.en === 'string' && validateTalkSentence(sentence.en, 'model'));
}

function sceneNames(guide) {
  const scenes = Array.isArray(guide?.scenes) ? guide.scenes : [];
  return GUIDE_SCENES.filter((scene) => scenes.includes(scene.id)).map((scene) => scene.zh);
}

function guidePromptSection(guide) {
  const candidates = speakableCandidates(guide).slice(0, 3);
  const noResponse = guide?.scaffold?.consecutive_no_response ?? 0;
  const level = guide?.level;
  const names = sceneNames(guide);
  const lines = candidates.length
    ? candidates.map((candidate, index) => `${index + 1}. ${candidate.text}（level ${candidate.level}，${candidate.question_type}）`).join('\n')
    : `当前场景可用动作${names.length ? `（${names.join('、')}）` : ''}：先示范今日句卡里的一句，再配一个不用看屏幕的动作提示（拍拍手、挥挥手、敲一敲）。`;
  return `\n引导句候选（服务端按孩子月龄、当前场景和句卡关键词检索，前端不能改写）：\n${lines}\n引导句规则：必须从候选或今日句卡里选一句，逐字使用英文；需要先接住孩子时，在前面加一个不超过 3 个词的承接短语；不要自己造新句子，本轮不输出任何问句；level 越低句子越短；连续无回应 ≥2 次时只用最短的命名类短语。`
    + (Number.isInteger(level) ? `当前可用难度：level ${level}；` : '')
    + `当前连续无回应：${noResponse} 次。`;
}

// 输入里显式给出上一句、重述次数、孩子最近说的词和上一轮承接词；规则只写进提示词，服务端不替模型做决定。
export const LISTEN_ONLY_RULE = '当前处于不看屏幕模式时，不得使用任何需要孩子看见的指物、展示类表达；动作回合只能用声音可感知的动作。';

export const TALK_CONTEXT_RULES = [
  'lastSentence 是上一轮已经说过的英文和中文：不要重复上一句，除非 move 是 recast。',
  'recastCount 是当前这一句已经重述过的次数：recastCount ≥ 2 时必须换到今日句卡的下一句，move 用 next，不得再重述同一句。',
  'recentChildWords 是孩子最近说的英文词：孩子连续两次说同一个词时，顺着这个词回应（重复它并最多扩展一个词），不要换句卡。',
  'lastAckWord 是上一轮用过的承接词：非空时不要连续两轮用同一个承接词，换一个同义短词。',
  '孩子说中文时，zh 先写一句中文回应接住意思，en 仍要从候选或今日句卡里选一句，不要把整句翻译成英文。',
  '会话第一轮（history 为空且没有 lastSentence）必须先打招呼再立刻示范：en 写成两段，第一段是 Hello!，第二段照抄今日句卡里的一句，不要只读句卡。',
  LISTEN_ONLY_RULE,
];

export const TALK_MOVE_RULES = [
  'ack：先接住孩子，重复或确认孩子说的词，不引入新词。',
  'recast：换说法重述同一句，不加新信息。',
  'expand：顺着孩子说的词扩展，最多加一个词。',
  'model：示范一句，孩子没说话或刚换场景时用。',
  'action：孩子没出声时的轻提示——一句 1 到 3 个词的短语配一个动作提示（例如 "Look!"），句子照常读。',
  'next：连续无回应时换到句卡的下一句。',
  'wait：这一轮不出声，把时间留给孩子。',
  'end：孩子说再见或已经收尾时结束会话。',
];

const TALK_FIELD_RULES = [
  '输入字段说明（用户消息按“字段名：内容”逐行给出，不是 JSON）：',
  '今日句卡 scenario：今天的生活场景。',
  '可选句子（plan.sentences）：今天可以用的句子，英文和中文成对；[新句] 和 [复习] 表示今天是不是第一次出现。',
  '今日句卡核心词（plan.coreWords）：场景里的核心词。',
  '对话历史（history，最近 10 条，孩子在前）：按时间先后排列，孩子的话在前、芽芽的回答在后，芽芽的条目带中文。',
  '孩子刚刚说的话（childUtterance）：这一轮孩子说的话；空表示孩子没有说话。',
  '当前需要做的动作（state）：系统给这一轮的起点，model 示范、action 轻提示、recast 重述、next 换下一句、wait 等待超时。',
  '当前看到的物体（objectLabel）：孩子正在看的物体，空表示没有。',
  '孩子月龄（ageMonths）：孩子的月龄。',
  '连续无回应次数（scaffold.consecutive_no_response）：孩子连续没有回应了多少次。',
  '上一句（lastSentence）：上一轮已经说过的英文和中文。',
  '这一句已经重述的次数（recastCount）：同一句已经重述过几次。',
  '孩子最近说的英文词（recentChildWords）：孩子最近说过的英文词。',
  '上一轮用过的承接词（lastAckWord）：上一轮接住孩子时用过的词。',
  '只听模式（listenOnly）：是表示不看屏幕，否表示正常。',
];

function talkInputText(input) {
  const plan = input.plan;
  return [
    `今日句卡 scenario：${plan.scenario}`,
    `可选句子：${numberedItems(plan.sentences, (sentence) => `${sentence.en}（${sentence.zh}）${sentence.isNew ? '[新句]' : '[复习]'}`) || '（无）'}`,
    `今日句卡核心词：${numberedItems(plan.coreWords, (word) => `${word.en}（${word.zh}）`) || '（无）'}`,
    `对话历史（最近 10 条，孩子在前）：${numberedItems(input.history.slice(-10), (item) => item.role === 'child' ? `孩子：${item.text}` : `芽芽：${item.text}${item.zh ? `（${item.zh}）` : ''}`) || '（无）'}`,
    `孩子刚刚说的话：${input.childUtterance || '（空表示孩子没有说话）'}`,
    `当前需要做的动作：${input.state}`,
    `当前看到的物体：${input.objectLabel || '（空表示没有）'}`,
    `孩子月龄：${input.ageMonths}`,
    `连续无回应次数：${input.scaffold?.consecutive_no_response ?? 0}`,
    `上一句：${input.lastSentence ? `${input.lastSentence.en}（${input.lastSentence.zh}）` : '（无）'}`,
    `这一句已经重述的次数：${input.recastCount}`,
    `孩子最近说的英文词：${input.recentChildWords.length ? input.recentChildWords.join('、') : '（无）'}`,
    `上一轮用过的承接词：${input.lastAckWord || '（无）'}`,
    `只听模式：${input.listenOnly ? '是' : '否'}`,
  ].join('\n');
}

function talkExample(move, en, zh) {
  return `{"move":${JSON.stringify(move)},"en":${JSON.stringify(en)},"zh":${JSON.stringify(zh)}}`;
}

// 例子里的句子全部来自今日句卡和候选，模型照着抄就不会越出白名单。
function talkExamples(input, guide) {
  const first = speakablePlanSentences(input.plan)[0];
  if (!first) return '（今日句卡没有可以直接读的句子。）';
  const action = speakableCandidates(guide).find((candidate) => candidate.question_type === 'action');
  const lead = input.plan.coreWords.find((word) => typeof word?.en === 'string' && /^[A-Za-z][A-Za-z'’-]*$/.test(word.en.trim()) && typeof word.zh === 'string' && word.zh);
  const leadWord = lead ? lead.en.trim() : '';
  const leadText = leadWord ? `${leadWord.charAt(0).toUpperCase()}${leadWord.slice(1)}.` : '';
  return [
    `接住孩子 → ${talkExample('ack', `Yes! ${first.en}`, `对！${first.zh}`)}`,
    ...(lead ? [`扩展一个词 → ${talkExample('expand', `${leadText} ${first.en}`, `${lead.zh}。${first.zh}`)}`] : []),
    `孩子没说话 → ${talkExample('model', first.en, first.zh)}`,
    `会话第一轮 → ${talkExample('model', `Hello! ${first.en}`, `你好！${first.zh}`)}`,
    `等待超时给轻提示 → ${talkExample('action', action?.text ?? first.en, action?.zh_anchor ?? first.zh)}`,
  ].join('\n');
}

export function buildTalkRequest(input, guide = null, model = TALKER_MODEL, options = {}) {
  const listenOnlyLine = input.listenOnly === true
    ? '\n当前模式：不看屏幕（只听模式），listenOnly 为 true；en 不得出现 Look!、Here!、This one. 这类需要孩子看见的表达。'
    : '';
  const childLine = input.childUtterance
    ? '\n这一轮孩子说了话：第一优先级是先接住（ack 或 recast，能自然扩展时用 expand），不要无视孩子的话去读下一张句卡。'
    : '';
  const correctionLine = options.correction
    ? `\n上一次回答不合规：${JSON.stringify({ en: options.correction.en, zh: options.correction.zh })} 的英文不在候选或今日句卡里。这一次 en 的最后一段必须逐字照抄候选或 plan.sentences 里的一句。`
    : '';
  return {
    model,
    messages: [
      {
        role: 'system',
        content: `你是“芽芽”的幼儿英语老师，目标是让孩子愿意听、愿意出声。${AGE_PROMPT_RULES}\n本轮回复的硬上限按这里执行：最多两小段（先承接再示范，例如 "Yes! Ball."），合计不超过 6 个英文词；其余月龄规则照旧。\n动作（move）：${TALK_MOVE_RULES.join('\n')}\n怎么选 move（从上到下，命中就停）：\n1. childUtterance 非空：先接住孩子，用 ack（重复或确认孩子说的词）或 recast（换说法重述）；孩子说的词能自然扩展时用 expand。接住之后再示范，不要无视孩子的话直接读下一张句卡。\n2. childUtterance 为空且是等待超时：按 state 给的级别走——state 是 action 就用 action，state 是 recast 就用 recast，state 是 next 就用 next，不要跳级，也不要提前换句。\n3. 会话刚开始或孩子没说话：用 model。\n4. 适合做一个声音可感知的动作时：用 action。\n5. 孩子明确说再见，或连续多轮无回应且句卡已经走完：用 end；拿不准就选 wait。\n句子来源：必须从引导句候选或今日句卡（plan.sentences）里选一句，逐字使用 en 和对应 zh；需要先接住孩子时，在前面加一个不超过 3 个词的承接短语。每轮英文不超过 6 个词、现在时、不问需要孩子作答的 wh- 问句。\n句子格式：最多两小段，总词数不超过 6；只用英文字母、空格、撇号、连字符和 . ! ,，不要出现问号。zh 用所选句卡或候选的中文。\nchildUtterance 为空表示系统主动开始或等待超时，不要虚构孩子说过话。不要夸奖膨胀，不解释决策。\n例子：\n${talkExamples(input, guide)}${childLine}\n上下文规则：\n${TALK_CONTEXT_RULES.join('\n')}\n${guidePromptSection(guide)}${listenOnlyLine}\n${TALK_FIELD_RULES.join('\n')}${correctionLine}\n只输出 JSON：{"move":"ack","en":"...","zh":"..."}。`,
      },
      { role: 'user', content: talkInputText(input) },
    ],
    modalities: ['text'],
    response_format: { type: 'json_object' },
    temperature: 0.2,
    max_tokens: 300,
  };
}

export function normalizeTalk(content, options = {}) {
  const value = parseJson(content, '对话模型返回格式异常。');
  const move = value?.move;
  if (!TALK_MOVES.includes(move)) throw new Error('对话模型没有返回合规的动作。');
  const en = shortText(value?.en, 60);
  const zh = shortText(value?.zh, 80);
  if (move === 'wait' || move === 'end') {
    // 这两个动作不朗读：模型给了文本也只做宽松校验，返回时清空，前端不会读出不该读的内容。
    if (en && !validateTalkSentence(en, move)) throw new Error('对话模型没有返回合规的一句话。');
    return { move, en: '', zh: '', state: MOVE_STATES[move] };
  }
  if (!validateTalkSentence(en, move) || !zh) {
    throw new Error('对话模型没有返回合规的一句话。');
  }
  if (options.listenOnly === true && requiresVision(en)) {
    throw new Error('只听模式下不能使用需要孩子看屏幕的句子。');
  }
  return { move, en, zh, state: MOVE_STATES[move] };
}

export function fallbackTalk(plan, history = [], options = {}) {
  const lastAssistant = [...history].reverse().find((item) => item.role === 'assistant');
  const currentIndex = lastAssistant
    ? plan.sentences.findIndex((sentence) => lastAssistant.text.includes(sentence.en))
    : -1;
  const sentences = options.listenOnly === true
    ? plan.sentences.filter((sentence) => !requiresVision(sentence.en))
    : plan.sentences;
  const usable = sentences.length ? sentences : plan.sentences;
  const sentence = usable[(currentIndex + 1) % usable.length];
  return { move: 'next', en: sentence.en, zh: sentence.zh, state: 'next', fallback: true };
}

function sourceKey(text) {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

// 服务端核对这一轮英文确实来自候选或今日句卡：最后一段必须逐字命中，前面的承接短语不超过 3 个词。
export function talkSourceSatisfied(result, guide, plan) {
  if (!result || result.move === 'wait' || result.move === 'end') return true;
  const en = typeof result.en === 'string' ? result.en.trim() : '';
  if (!en) return false;
  const allowed = new Set([
    ...speakableCandidates(guide).map((candidate) => sourceKey(candidate.text)),
    ...speakablePlanSentences(plan).map((sentence) => sourceKey(sentence.en)),
  ].filter(Boolean));
  const segments = en.split(/(?<=[.!?])\s+/);
  if (!allowed.has(sourceKey(segments[segments.length - 1]))) return false;
  return segments.slice(0, -1).every((segment) => englishWordCount(segment) <= 3);
}

// 一次请求内最多两次上游调用：第一次越出白名单就带上纠正提示重试一次，仍越界就回退到句卡并标记 fallback。
// 模型返回格式异常或上游失败都不重试，异常直接抛出：上游失败由调用方回 503 / 502，格式异常由调用方走句卡兜底。
export async function decideTalk(input, guide, model, send) {
  const listenOnly = input.listenOnly === true;
  const first = normalizeTalk(await send(buildTalkRequest(input, guide, model)), { listenOnly });
  if (talkSourceSatisfied(first, guide, input.plan)) return first;
  const corrected = normalizeTalk(await send(buildTalkRequest(input, guide, model, { correction: first })), { listenOnly });
  return talkSourceSatisfied(corrected, guide, input.plan)
    ? corrected
    : fallbackTalk(input.plan, input.history, { listenOnly });
}

export const TALK_TIMEOUT_MS = 12_000;

// 上游失败说明"模型没被成功调用"，必须和"模型被调用了但这一句不能用"分开：前者由调用方回 503 / 502，后者才走句卡兜底。
export class TalkUpstreamError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'TalkUpstreamError';
    this.status = options.status ?? 0;
    this.timeout = options.timeout === true;
    this.retryAfter = options.retryAfter ?? 0;
  }
}

function upstreamRetryAfter(response) {
  const header = Number(response.headers?.get?.('Retry-After'));
  if (Number.isFinite(header) && header > 0) return Math.min(300, Math.ceil(header));
  return 60;
}

// 两个后端入口共用这一段：上游地址固定是百炼兼容模式接口，模型名只在请求体里。
export async function requestTalkUpstream(fetchImpl, config, payload) {
  let response;
  try {
    response = await fetchImpl(`https://${config.workspaceId}.${config.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TALK_TIMEOUT_MS),
    });
  } catch (cause) {
    const timeout = cause?.name === 'TimeoutError';
    throw new TalkUpstreamError(timeout ? '对话决策超时，请稍后再试。' : '无法连接对话模型，请检查网络后重试。', { timeout });
  }
  if (!response.ok) {
    throw new TalkUpstreamError(`对话模型暂时不可用（HTTP ${response.status}）。`, {
      status: response.status,
      retryAfter: response.status === 429 ? upstreamRetryAfter(response) : 0,
    });
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new TalkUpstreamError('对话模型返回的内容无法解析。', { status: response.status });
  }
  return extractDialogueContent(data);
}

// 上游 429 和超时带 retryAfter 回 503，其它上游错误回 502；模型输出不合格返回 null，由调用方走句卡兜底。
export function talkUpstreamFailure(error) {
  if (!(error instanceof TalkUpstreamError)) return null;
  if (error.timeout) return { status: 503, retryAfter: 5, message: error.message };
  if (error.status === 429) return { status: 503, retryAfter: error.retryAfter || 60, message: error.message };
  return { status: 502, retryAfter: 0, message: error.message };
}
