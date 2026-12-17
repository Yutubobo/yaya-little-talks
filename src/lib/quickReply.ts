import type { SpeechSpeed } from './types.ts';

// 快路径的模板集中在这里，家长可以直接改：只接住孩子，不问问题、不判断对错、不夸奖膨胀。
export const QUICK_REPLY_TEMPLATES = {
  // 孩子说里提得出英文词：自然语速只接一次。
  withWord: 'Yes, {word}!',
  // 慢速和很慢语速把词再说一遍，孩子听得更清楚。
  withWordSlow: '{word}! {word}.',
  // 只有中文或提不出英文词时的兜底。
  withoutWord: 'Yes!',
} as const;

// 一次最多留三个词；模板只用第一个，句子因此不超过三个英文词。
export const QUICK_REPLY_MAX_WORDS = 3;

// 语气词和应答词不算孩子说出的词，提取时直接丢掉。
const FILLER_WORDS = new Set(['um', 'uh', 'er', 'ah', 'oh', 'hmm', 'mm', 'eh', 'hm', 'yes', 'yeah', 'yep', 'ok', 'okay', 'no', 'nope']);

// 只取英文词，中文和标点自然被忽略；统一小写、去重后保留前三个。
export function extractChildEnglishWords(text: string): string[] {
  const words = (text.toLowerCase().match(/[a-z]+(?:['’][a-z]+)?/g) || []).filter((word) => !FILLER_WORDS.has(word));
  return [...new Set(words)].slice(0, QUICK_REPLY_MAX_WORDS);
}

export function buildQuickReply(childUtterance: string, speed: SpeechSpeed): string {
  const [word] = extractChildEnglishWords(childUtterance);
  if (!word) return QUICK_REPLY_TEMPLATES.withoutWord;
  const template = speed === 'natural' ? QUICK_REPLY_TEMPLATES.withWord : QUICK_REPLY_TEMPLATES.withWordSlow;
  return template.replaceAll('{word}', word);
}
