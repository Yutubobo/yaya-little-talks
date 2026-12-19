import praiseJson from '../../content/praise.json' with { type: 'json' };
import { extractChildEnglishWords } from './quickReply.ts';

export const PRAISE_CATEGORIES = ['said_target', 'said_other', 'vocalized', 'pointed', 'persisted'] as const;
export type PraiseCategory = typeof PRAISE_CATEGORIES[number];

export interface PraiseEntry {
  readonly id: string;
  readonly text: string;
}

export type PraiseLibrary = Readonly<Record<PraiseCategory, readonly PraiseEntry[]>>;

export const PRAISE_LIBRARY = praiseJson as PraiseLibrary;

// 每个 id 的出现次数就是它已经完成的轮次；始终从次数最少的一组里随机，下一轮自然重新打乱。
export function pickPraise(
  category: string,
  usedIds: readonly string[],
  random: () => number = Math.random,
): PraiseEntry | null {
  const requested = PRAISE_LIBRARY[category as PraiseCategory];
  const entries = requested?.length ? requested : PRAISE_LIBRARY.vocalized;
  if (!entries?.length) return null;

  const counts = new Map<string, number>();
  for (const id of usedIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  const fewestUsed = Math.min(...entries.map((entry) => counts.get(entry.id) ?? 0));
  const candidates = entries.filter((entry) => (counts.get(entry.id) ?? 0) === fewestUsed);
  return candidates[Math.floor(random() * candidates.length)];
}

export function formatPraise(entry: PraiseEntry, word = ''): string {
  const cleanWord = word.trim().toLowerCase();
  if (entry.text.includes('{word}') && !cleanWord) return '';
  return entry.text.replaceAll('{word}', cleanWord);
}

export function pickSpeechPraise(
  childUtterance: string,
  targetWords: readonly string[],
  usedIds: readonly string[],
  random: () => number = Math.random,
): (PraiseEntry & { category: PraiseCategory; text: string }) | null {
  const childWords = extractChildEnglishWords(childUtterance);
  const targets = new Set(targetWords.flatMap((word) => extractChildEnglishWords(word)));
  const targetWord = childWords.find((word) => targets.has(word));
  const category: PraiseCategory = targetWord ? 'said_target' : childWords.length ? 'said_other' : 'vocalized';
  const praise = pickPraise(category, usedIds, random);
  if (!praise) return null;
  const text = formatPraise(praise, targetWord ?? childWords[0]);
  return text ? { id: praise.id, category, text } : null;
}
