import { PLANNER_MODEL, TALKER_MODEL } from './models.mjs';
import {
  AGE_MONTHS,
  TALK_STATE_MACHINE_RULES,
  agePromptRulesForAge,
  plannerContentRulesForAge,
  sentenceAllowedForAge,
  teachingPolicyForAge,
} from '../src/lib/ageProfile.ts';
import { parseParentThemes, themeSentenceCandidates } from '../src/lib/bookPatterns.ts';
import { normalizeAgeMonths, normalizeScaffoldInput, queryDialogueGuides, queryDialogueGuidesAsync } from './guides.mjs';
import { validateCourseContext } from './courseAuthority.mjs';

export const TALK_STATES = ['model', 'wait', 'recast', 'next'];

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

function validEnglishSentence(value) {
  if (!value || value.length > 60 || !/^[A-Za-z][A-Za-z'’ -]*[.!?]?$/.test(value)) return false;
  const words = value.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) || [];
  return words.length > 0 && words.length <= 5;
}

function normalizePlanValue(value, sentenceCandidates, ageMonths = AGE_MONTHS) {
  const scenario = shortText(value?.scenario, 60);
  if (!scenario || !Array.isArray(value?.sentences)) throw new Error('今日句卡格式不完整，请重试。');
  let newCount = 0;
  const sentences = value.sentences.flatMap((item) => {
    const en = shortText(item?.en, 60);
    const zh = shortText(item?.zh, 80);
    if (!validEnglishSentence(en) || !sentenceAllowedForAge(en, ageMonths) || !zh) return [];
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
  const courseContext = validateCourseContext(body?.courseContext);
  if (!courseContext && body?.sentenceCandidates !== undefined && (!Array.isArray(body.sentenceCandidates) || body.sentenceCandidates.length < 1 || body.sentenceCandidates.length > 20)) {
    throw new Error('课程候选句格式不正确。');
  }
  const candidateIds = new Set();
  const candidateEnglish = new Set();
  const curriculumCandidates = !courseContext && body?.sentenceCandidates?.map((item) => {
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
  const themeCandidates = themeSentenceCandidates(themes.map((item) => item.theme), recentSentences, ageMonths);
  const sentenceCandidates = [...themeCandidates, ...curriculumCandidates || []]
    .filter((candidate, index, all) => all.findIndex((item) => item.en.toLowerCase() === candidate.en.toLowerCase()) === index)
    .filter((candidate) => sentenceAllowedForAge(candidate.en, ageMonths))
    .slice(0, 20);
  return {
    ageMonths,
    date,
    recentSentences,
    ...(themes.length ? { themes } : {}),
    ...(sentenceCandidates.length ? { sentenceCandidates } : {}),
    ...(courseContext ? { courseContext } : {}),
  };
}

export function buildPlanRequest(input) {
  return {
    model: PLANNER_MODEL,
    messages: [
      {
        role: 'system',
        content: `你是幼儿双语启蒙课程规划师。${agePromptRulesForAge(input.ageMonths)}${plannerContentRulesForAge(input.ageMonths)}根据最近学过的句子安排复习，中文自然简短，coreWords 提供场景核心词。sentenceCandidates 存在时，sentences 只能逐字选用其中的 en 和对应 zh，并按候选值保留 isNew，不得编造或改写。themes 非空时，句卡必须围绕这些本周主题；内置绘本只使用 themes 中提供的 patterns 和 coreWords，手写主题仅作为主题词，不得把它称为书名，不得编造或引用未提供的书。主题为空时沿用当前单元场景。不要追问，不要输出额外说明。只输出 JSON：{"scenario":"...","sentences":[{"en":"...","zh":"...","isNew":true}],"coreWords":[{"en":"...","zh":"..."}]}。`,
      },
      { role: 'user', content: JSON.stringify(input) },
    ],
    modalities: ['text'],
    response_format: { type: 'json_object' },
    temperature: 0.2,
    max_tokens: 2400,
  };
}

export function normalizePlan(content, input) {
  return normalizePlanValue(parseJson(content, '今日句卡返回格式异常，请重试。'), input?.sentenceCandidates, input?.ageMonths ?? AGE_MONTHS);
}

export function validateTalkInput(body) {
  const ageMonths = normalizeAgeMonths(body?.ageMonths) ?? AGE_MONTHS;
  const courseContext = validateCourseContext(body?.courseContext);
  const plan = normalizePlanValue(body?.plan, undefined, ageMonths);
  if (!Array.isArray(body?.history) || body.history.length > 20) throw new Error('对话历史格式不正确。');
  const history = body.history.map((item) => {
    const role = item?.role;
    const text = shortText(item?.text, 500);
    if (!['child', 'assistant'].includes(role) || !text) throw new Error('对话历史格式不正确。');
    return { role, text };
  });
  const childUtterance = shortText(body?.childUtterance, 500);
  const state = body?.state ?? 'model';
  if (!TALK_STATES.includes(state)) throw new Error('对话状态不正确。');
  const objectLabel = shortText(body?.objectLabel, 60);
  if (/[\u0000-\u001f]/.test(objectLabel)) throw new Error('物体标签不正确。');
  const scaffold = body?.scaffold === undefined || body?.scaffold === null ? null : normalizeScaffoldInput(body.scaffold);
  return { plan, history, childUtterance, state, objectLabel, ageMonths, scaffold, ...(courseContext ? { courseContext } : {}) };
}

// 候选由服务端自己检索，不接受前端传来的候选文本。
export function buildTalkGuide(input, search) {
  return queryDialogueGuides({
    objectLabel: input.objectLabel || '',
    ageMonths: input.ageMonths ?? AGE_MONTHS,
    scaffold: input.scaffold ?? null,
    topK: 3,
  }, search);
}

// 传入向量兜底检索时走异步版本；search 缺省时与同步版本结果一致。
export function buildTalkGuideAsync(input, search) {
  return queryDialogueGuidesAsync({
    objectLabel: input.objectLabel || '',
    ageMonths: input.ageMonths ?? AGE_MONTHS,
    scaffold: input.scaffold ?? null,
    topK: 3,
  }, search);
}

function guidePromptSection(guide, policy) {
  const candidates = Array.isArray(guide?.candidates) ? guide.candidates.slice(0, 3) : [];
  const noResponse = guide?.scaffold?.consecutive_no_response ?? 0;
  const level = guide?.level;
  const lines = candidates.length
    ? candidates.map((candidate, index) => `${index + 1}. ${candidate.text}（level ${candidate.level}，${candidate.question_type}）`).join('\n')
    : '（本轮没有可用候选，只从今日句卡里选。）';
  const questionRule = policy.allowWh ? '整段回复最多一个问号，也可以没有问号' : '整段回复不使用问号，也不把参考句改写成问句';
  return `\n引导句参考（服务端按孩子月龄和脚手架检索，只用于帮助选择今日句卡）：\n${lines}\n引导句规则：优先选择与参考最接近的今日句卡句子；参考句不是最终输出，不得把参考句改写成新句；最终输出的 en 和 zh 都必须逐字来自今日句卡 plan.sentences；${questionRule}；连续无回应 ≥2 次时只用最短的命名类短语。`
    + (Number.isInteger(level) ? `当前可用难度：level ${level}；` : '')
    + `当前连续无回应：${noResponse} 次。`;
}

export function buildTalkRequest(input, guide = null) {
  const policy = teachingPolicyForAge(input.ageMonths ?? AGE_MONTHS);
  return {
    model: TALKER_MODEL,
    messages: [
      {
        role: 'system',
        content: `你是“芽芽”的幼儿双语启蒙对话决策器，只决定下一句，不生成语音。${agePromptRulesForAge(input.ageMonths)}\n状态机：${TALK_STATE_MACHINE_RULES.join('\n')}\nchildUtterance 为空表示系统主动开始或等待超时，不要虚构孩子说过话。model 和 next 只从今日句卡 plan.sentences 选择 en 和对应 zh，不编造；recast 只能缩短当前句卡或选择同义句卡，不增加新信息，不追加第二个句子。不要夸奖膨胀，不解释决策。zh 必须逐字使用所选句卡的中文。state 只能是 model、wait、recast、next。${guidePromptSection(guide, policy)}只输出 JSON：{"en":"...","zh":"...","state":"model"}。`,
      },
      { role: 'user', content: JSON.stringify(input) },
    ],
    modalities: ['text'],
    response_format: { type: 'json_object' },
    temperature: 0.2,
    max_tokens: 300,
  };
}

export function normalizeTalk(content, input) {
  const value = parseJson(content, '对话模型返回格式异常。');
  const en = shortText(value?.en, 60);
  const zh = shortText(value?.zh, 80);
  if (!validEnglishSentence(en) || !zh || !TALK_STATES.includes(value?.state)) {
    throw new Error('对话模型没有返回合规的一句话。');
  }
  const plan = normalizePlanValue(input?.plan, undefined, input?.ageMonths ?? AGE_MONTHS);
  const normalized = en.toLowerCase().replace(/\s+/g, ' ');
  const sentence = plan.sentences.find((item) => item.en.toLowerCase().replace(/\s+/g, ' ') === normalized);
  if (!sentence) throw new Error('对话模型返回了今日句卡之外的句子。');
  // 教学阶段由确定性会话/课堂控制器决定。模型只能从当前句卡里提议内容，不能借 state 字段改教学动作。
  return { en: sentence.en, zh: sentence.zh, state: input.state };
}

export function fallbackTalk(plan, history = []) {
  const lastAssistant = [...history].reverse().find((item) => item.role === 'assistant');
  const currentIndex = lastAssistant
    ? plan.sentences.findIndex((sentence) => lastAssistant.text.includes(sentence.en))
    : -1;
  const sentence = plan.sentences[(currentIndex + 1) % plan.sentences.length];
  return { en: sentence.en, zh: sentence.zh, state: 'next' };
}
