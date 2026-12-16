// 课程词表（shared/guideLibrary.mjs 的 COURSE_OBJECTS）里适合用图表示的高频物品。
// 没有合适 emoji 的词不收录：towel 没有毛巾 emoji，mommy/daddy 只有通用人物 emoji，容易认错。
export const EMOJI_BY_OBJECT: Record<string, string> = {
  dog: '🐶',
  cat: '🐱',
  bird: '🐦',
  duck: '🦆',
  fish: '🐟',
  apple: '🍎',
  banana: '🍌',
  tree: '🌳',
  flower: '🌸',
  bread: '🍞',
  milk: '🥛',
  water: '💧',
  cup: '🥤',
  spoon: '🥄',
  bowl: '🥣',
  ball: '⚽',
  book: '📘',
  shoes: '👟',
  hat: '🧢',
  door: '🚪',
  bed: '🛏️',
  light: '💡',
  car: '🚗',
  toothbrush: '🪥',
  toy: '🧸',
  sun: '☀️',
  rain: '🌧️',
  hand: '✋',
  foot: '🦶',
  nose: '👃',
  mouth: '👄',
  eye: '👀',
  ear: '👂',
};

export function emojiForObject(id: string): string | null {
  if (typeof id !== 'string') return null;
  return EMOJI_BY_OBJECT[id.trim().toLowerCase()] || null;
}
