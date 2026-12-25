// Shared safe visual vocabulary used by the existing point-game UI and the
// default-off V2 visual-choice activity. Only unambiguous course objects are
// included; no image/audio URLs or external assets live here.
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
