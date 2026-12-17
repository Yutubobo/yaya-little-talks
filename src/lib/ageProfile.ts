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

export const PLANNER_CONTENT_RULES = '返回至多20句。日常场景只从吃饭、洗澡、穿衣、玩、看书中选择。句卡必须是家长能立刻在真实生活中重复的短语，例如 More milk.、Time to eat.、Let\'s go.。每张句卡要同时给出三类句子：场景句、承接词 3 至 5 句（Yes. / Okay. / Good job. / That\'s right. / I see. 这类先接住孩子的短词）、动作与指物词 2 至 3 句（Look! / Here! / Come here. / Your turn. / Let\'s go. 这类带动作或指物的短句）；可选句子里没有对应句子时跳过这一类，不要为了凑数自己造句。每句目标为1至3个英文词，硬上限为5个英文词；使用现在时，不问需要作答的 wh- 问句；新句至多5句，其余用于复习。';

export const VISION_EXAMPLE_RULE = `example 必须是适合${AGE_LABEL}（${AGE_MONTHS}个月）孩子、贴近日常生活的1至3个英文词的短语，使用现在时，优先祈使句或名词短语。`;
