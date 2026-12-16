import { emojiForObject } from './emojiMap.ts';

export interface PointGameItem {
  id: string;
  english: string;
  category: string;
  emoji: string;
}

export interface PointRound {
  target: PointGameItem;
  options: PointGameItem[];
}

export type PickOutcome = 'hit' | 'miss';

export interface PointPrompt {
  text: string;
  reveal: boolean;
}

export const RECENT_TARGET_LIMIT = 3;
export const REVEAL_AFTER_MISSES = 2;
export const ROUND_OPTION_COUNT = 3;

// 与 shared/guideLibrary.mjs 的 COURSE_OBJECTS 的 key、category 保持一致；tests/pointGame.test.mjs 会校验。
const COURSE_POINT_WORDS: Array<{ id: string; english: string; category: string }> = [
  { id: 'dog', english: 'dog', category: 'animal' },
  { id: 'cat', english: 'cat', category: 'animal' },
  { id: 'bird', english: 'bird', category: 'animal' },
  { id: 'duck', english: 'duck', category: 'animal' },
  { id: 'fish', english: 'fish', category: 'animal' },
  { id: 'apple', english: 'apple', category: 'plant' },
  { id: 'banana', english: 'banana', category: 'plant' },
  { id: 'tree', english: 'tree', category: 'plant' },
  { id: 'flower', english: 'flower', category: 'plant' },
  { id: 'bread', english: 'bread', category: 'object' },
  { id: 'milk', english: 'milk', category: 'object' },
  { id: 'water', english: 'water', category: 'object' },
  { id: 'cup', english: 'cup', category: 'object' },
  { id: 'spoon', english: 'spoon', category: 'object' },
  { id: 'bowl', english: 'bowl', category: 'object' },
  { id: 'ball', english: 'ball', category: 'object' },
  { id: 'book', english: 'book', category: 'object' },
  { id: 'shoes', english: 'shoes', category: 'object' },
  { id: 'hat', english: 'hat', category: 'object' },
  { id: 'door', english: 'door', category: 'object' },
  { id: 'bed', english: 'bed', category: 'object' },
  { id: 'light', english: 'light', category: 'object' },
  { id: 'car', english: 'car', category: 'object' },
  { id: 'towel', english: 'towel', category: 'object' },
  { id: 'toothbrush', english: 'toothbrush', category: 'object' },
  { id: 'toy', english: 'toy', category: 'object' },
  { id: 'sun', english: 'sun', category: 'weather' },
  { id: 'rain', english: 'rain', category: 'weather' },
  { id: 'hand', english: 'hand', category: 'body' },
  { id: 'foot', english: 'foot', category: 'body' },
  { id: 'nose', english: 'nose', category: 'body' },
  { id: 'mouth', english: 'mouth', category: 'body' },
  { id: 'eye', english: 'eye', category: 'body' },
  { id: 'ear', english: 'ear', category: 'body' },
  { id: 'mommy', english: 'mommy', category: 'family' },
  { id: 'daddy', english: 'daddy', category: 'family' },
];

export const POINT_GAME_POOL: PointGameItem[] = COURSE_POINT_WORDS
  .map((word) => ({ ...word, emoji: emojiForObject(word.id) }))
  .filter((item): item is PointGameItem => Boolean(item.emoji));

function shuffle<T>(items: T[], random: () => number): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.min(index, Math.floor(random() * (index + 1)));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

function uniqueItems(pool: PointGameItem[]): PointGameItem[] {
  const seen = new Set<string>();
  return pool.filter((item) => {
    if (!item?.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function capitalize(word: string) {
  return word ? `${word[0].toUpperCase()}${word.slice(1)}` : word;
}

export function pickRound(
  target: PointGameItem | null,
  pool: PointGameItem[],
  recentTargets: string[] = [],
  random: () => number = Math.random,
): PointRound | null {
  const items = uniqueItems(pool);
  if (items.length < ROUND_OPTION_COUNT) return null;
  const recent = new Set(recentTargets.slice(-RECENT_TARGET_LIMIT));
  const fresh = items.filter((item) => !recent.has(item.id));
  const candidates = fresh.length ? fresh : items;
  const preferred = target ? candidates.find((item) => item.id === target.id) : undefined;
  const chosen = preferred || shuffle(candidates, random)[0];
  const others = items.filter((item) => item.id !== chosen.id);
  const sameCategory = shuffle(others.filter((item) => item.category === chosen.category), random);
  const differentCategory = shuffle(others.filter((item) => item.category !== chosen.category), random);
  const distractors = [...sameCategory, ...differentCategory].slice(0, ROUND_OPTION_COUNT - 1);
  return { target: chosen, options: shuffle([chosen, ...distractors], random) };
}

export function judgePick(round: PointRound, pickedId: string): PickOutcome {
  return round.target.id === pickedId ? 'hit' : 'miss';
}

export function roundPrompt(round: PointRound): string {
  return `Find the ${round.target.english}!`;
}

export function pointPrompt(round: PointRound, pickedId: string, consecutiveMisses: number): PointPrompt {
  const target = round.target.english;
  if (judgePick(round, pickedId) === 'hit') return { text: `Yes! ${capitalize(target)}.`, reveal: false };
  if (consecutiveMisses >= REVEAL_AFTER_MISSES) return { text: `Here! ${capitalize(target)}.`, reveal: true };
  const picked = round.options.find((option) => option.id === pickedId)?.english || target;
  return { text: `This is a ${picked}. Find the ${target}!`, reveal: false };
}
