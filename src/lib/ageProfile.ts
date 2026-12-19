export const AGE_MONTHS = 23;
export const AGE_LABEL = '1 岁 11 个月';
export const AGE_DESCRIPTION = '极短表达 · 现在时 · 多听多指';

export const AGE_CONTENT_RULES = [
  '每轮只说一句英文',
  '每句英文只含1至3个英文词',
  '使用现在时',
  '只用祈使句或名词短语',
  '不问需要回答的 wh- 问句',
  '不解释语法',
  '不要求整句跟读',
] as const;

export const AGE_INSTRUCTION = `孩子固定为${AGE_LABEL}（${AGE_MONTHS}个月）。${AGE_CONTENT_RULES.join('；')}。多示范、少提问，不扩展到更长的短句和生活化表达。`;
export const AGE_PROMPT_RULES = AGE_INSTRUCTION;

export const PLANNER_CONTENT_RULES = '返回至多20句。日常场景只从吃饭、洗澡、穿衣、玩、看书中选择。句卡必须是家长能立刻在真实生活中重复的短语，例如 More milk.、Time to eat.、Let\'s go.。每句目标为1至3个英文词，硬上限为5个英文词；新句至多5句，其余用于复习。';

export const TALK_STATE_MACHINE_RULES = [
  'model：会话开始或孩子有回应时，从今日句卡选择一句示范；有回应时可重述其意思并最多扩展一个词，示范后由会话循环等待3至5秒（当前固定4秒）。',
  'wait：耐心等待孩子回应，不催促，不追问“听懂了吗”。',
  'recast：等待4秒仍无回应时，用当前句卡的短形式或同义句卡换说法重述，不增加新信息，然后再等待4秒。',
  'next：连续两次无回应才换到今日句卡的下一句。',
] as const;

export const VISION_EXAMPLE_RULE = `example 必须是适合${AGE_LABEL}（${AGE_MONTHS}个月）孩子、贴近日常生活的1至3个英文词的短语，使用现在时，优先祈使句或名词短语。`;

export interface AgeTeachingPolicy {
  maxWords: number;
  allowWh: boolean;
  maxQuestions: 0 | 1;
}

export function teachingPolicyForAge(ageMonths: number): AgeTeachingPolicy {
  const age = Number.isFinite(ageMonths) ? ageMonths : AGE_MONTHS;
  // 5 词是历史硬上限；更小的年龄仍由提示词要求以 1–3 个词为主。
  if (age < 27) return { maxWords: 5, allowWh: false, maxQuestions: 0 };
  return { maxWords: 5, allowWh: true, maxQuestions: 1 };
}

export function countEnglishWords(text: string): number {
  return text.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g)?.length || 0;
}

export function sentenceAllowedForAge(text: string, ageMonths: number): boolean {
  if (typeof text !== 'string') return false;
  const policy = teachingPolicyForAge(ageMonths);
  const words = countEnglishWords(text);
  if (words < 1 || words > policy.maxWords) return false;
  const trimmed = text.trim();
  if (!policy.allowWh && (trimmed.endsWith('?') || /^(?:what|why|how|who|when|which|where)\b/i.test(trimmed))) return false;
  return true;
}

export function agePromptRulesForAge(ageMonths: number): string {
  if (ageMonths === AGE_MONTHS) return AGE_PROMPT_RULES;
  const age = Number.isFinite(ageMonths) ? Math.max(0, Math.floor(ageMonths)) : AGE_MONTHS;
  if (age < 25) return `孩子当前为${age}个月（23–25个月阶段）。每轮只说一句英文；每句英文只含1至3个英文词；使用现在时；只用祈使句或名词短语；不问需要回答的 wh 问句；不解释语法；不要求整句跟读。多示范、少提问，不扩展到更长的短句和生活化表达。`;
  if (age < 27) return `孩子当前为${age}个月（25–27个月阶段）。每轮只说一句英文；每句英文以2至3个英文词为主、硬上限为5个英文词；使用现在时；以祈使句和名词短语示范动作；不问需要回答的 wh 问句；不解释语法；不要求整句跟读。多示范、少提问，在洗澡和穿衣中建立动作联系。`;
  if (age < 30) return `孩子当前为${age}个月（27–30个月阶段）。每轮只说一句英文；每句英文最多5个英文词；使用现在时；允许一个简单的 wh 问句（整轮最多一个问号）；不解释语法；不要求整句跟读。在共读和户外观察中做熟悉的替换和组合。`;
  return `孩子当前为${age}个月（30–36个月阶段）。每轮只说一句英文；每句英文最多5个英文词；使用现在时；允许一个简单的 wh 问句（整轮最多一个问号）和一次轮流回应；不解释语法；不要求整句跟读。鼓励连贯生活表达和日常合作。`;
}

export function plannerContentRulesForAge(ageMonths: number): string {
  if (ageMonths < 25) return PLANNER_CONTENT_RULES;
  if (ageMonths < 27) {
    return `返回至多20句。日常场景只从吃饭、洗澡、穿衣、玩、看书中选择。句卡必须是家长能立刻在真实生活中重复的短语，每句目标为2至3个英文词，硬上限为5个英文词；不使用问句；新句至多5句，其余用于复习。`;
  }
  return `返回至多20句。日常场景只从吃饭、洗澡、穿衣、玩、看书、整理和帮忙中选择。句卡必须是家长能立刻在真实生活中重复的短语，每句目标为2至5个英文词，硬上限为5个英文词；最多一个简单问句；新句至多5句，其余用于复习。`;
}
