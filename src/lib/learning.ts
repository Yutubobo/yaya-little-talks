import { findObjectKnowledge } from './objectLibrary.ts';
import type { Identification, LearningCard, LearningProfile, ObjectKnowledge } from './types';

export const LEARNING_STORAGE_KEY = 'yaya-learning-v1';
const MAX_CARDS = 60;

export function emptyLearningProfile(): LearningProfile {
  return { version: 1, cards: [], currentCardId: null, recentCardIds: [], sessionCount: 0, lastLearningAt: null };
}

function text(value: unknown, max: number) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100_000, Math.floor(value))) : 0;
}

function sanitizeCard(value: unknown): LearningCard | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<LearningCard>;
  const english = text(raw.english, 60);
  const chinese = text(raw.chinese, 30);
  const id = text(raw.id, 80);
  if (!id || !english || !chinese) return null;
  const knowledge = findObjectKnowledge(english) || findObjectKnowledge(id);
  return {
    id,
    english,
    chinese,
    phonetic: text(raw.phonetic, 80) || knowledge?.phonetic,
    example: text(raw.example, 140) || knowledge?.example || '',
    exampleChinese: text(raw.exampleChinese, 80) || knowledge?.exampleChinese || '',
    aliases: Array.isArray(raw.aliases) ? raw.aliases.map((item) => text(item, 40)).filter(Boolean).slice(0, 12) : knowledge?.aliases || [english, chinese],
    category: text(raw.category, 30) || knowledge?.category || '新发现',
    facts: Array.isArray(raw.facts) ? raw.facts.map((item) => text(item, 220)).filter(Boolean).slice(0, 6) : knowledge?.facts || [],
    prompts: Array.isArray(raw.prompts) ? raw.prompts.map((item) => text(item, 160)).filter(Boolean).slice(0, 6) : knowledge?.prompts || [],
    seenCount: count(raw.seenCount),
    practiceCount: count(raw.practiceCount),
    successCount: count(raw.successCount),
    exposureCount: count(raw.exposureCount),
    pointAttempts: count(raw.pointAttempts),
    lastSeenAt: text(raw.lastSeenAt, 40),
    source: raw.source === 'identified' ? 'identified' : 'builtin',
  };
}

function browserStorage() {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function loadLearningProfile(storage: Storage | null = browserStorage()): LearningProfile {
  if (!storage) return emptyLearningProfile();
  try {
    const parsed = JSON.parse(storage.getItem(LEARNING_STORAGE_KEY) || 'null') as Partial<LearningProfile> | null;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cards)) return emptyLearningProfile();
    const cards = parsed.cards.map(sanitizeCard).filter((card): card is LearningCard => Boolean(card)).slice(0, MAX_CARDS);
    const ids = new Set(cards.map((card) => card.id));
    return {
      version: 1,
      cards,
      currentCardId: typeof parsed.currentCardId === 'string' && ids.has(parsed.currentCardId) ? parsed.currentCardId : null,
      recentCardIds: Array.isArray(parsed.recentCardIds)
        ? parsed.recentCardIds.filter((id): id is string => typeof id === 'string' && ids.has(id)).slice(0, 12)
        : [],
      sessionCount: count(parsed.sessionCount),
      lastLearningAt: text(parsed.lastLearningAt, 40) || null,
    };
  } catch {
    return emptyLearningProfile();
  }
}

export function saveLearningProfile(profile: LearningProfile, storage: Storage | null = browserStorage()) {
  if (!storage) return false;
  try {
    storage.setItem(LEARNING_STORAGE_KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

export function clearLearningProfile(storage: Storage | null = browserStorage()) {
  try {
    storage?.removeItem(LEARNING_STORAGE_KEY);
  } catch {
    // Storage can be unavailable in private browsing; the in-memory profile is still cleared.
  }
  return emptyLearningProfile();
}

function objectId(english: string, knowledge: ObjectKnowledge | null) {
  if (knowledge) return knowledge.id;
  const slug = english.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  if (slug) return slug;
  const hash = Array.from(english).reduce((value, character) => ((value * 31) + (character.codePointAt(0) || 0)) >>> 0, 7);
  return `object-${hash.toString(36)}`;
}

export function recordIdentification(profile: LearningProfile, result: Identification, now = new Date()) {
  if (result.status !== 'ok') return { profile, card: null };
  const knowledge = findObjectKnowledge(result.english) || findObjectKnowledge(result.chinese);
  const id = objectId(result.english, knowledge);
  const previous = profile.cards.find((card) => card.id === id);
  const timestamp = now.toISOString();
  const card: LearningCard = {
    id,
    english: result.english,
    chinese: result.chinese,
    phonetic: knowledge?.phonetic || previous?.phonetic,
    example: knowledge?.example || result.example,
    exampleChinese: knowledge?.exampleChinese || result.exampleChinese,
    aliases: knowledge?.aliases || previous?.aliases || [result.english, result.chinese],
    category: knowledge?.category || previous?.category || '新发现',
    facts: knowledge?.facts || previous?.facts || [],
    prompts: knowledge?.prompts || previous?.prompts || [],
    seenCount: (previous?.seenCount || 0) + 1,
    practiceCount: previous?.practiceCount || 0,
    successCount: previous?.successCount || 0,
    exposureCount: previous?.exposureCount || 0,
    pointAttempts: previous?.pointAttempts || 0,
    lastSeenAt: timestamp,
    source: knowledge ? 'builtin' : 'identified',
  };
  const next: LearningProfile = {
    ...profile,
    cards: [card, ...profile.cards.filter((item) => item.id !== id)].slice(0, MAX_CARDS),
    currentCardId: id,
    recentCardIds: [id, ...profile.recentCardIds.filter((item) => item !== id)].slice(0, 12),
    lastLearningAt: timestamp,
  };
  return { profile: next, card };
}

export function startLearningSession(profile: LearningProfile, now = new Date()): LearningProfile {
  return { ...profile, sessionCount: profile.sessionCount + 1, lastLearningAt: now.toISOString() };
}

export function recordExposure(profile: LearningProfile, cardId: string, now = new Date()): LearningProfile {
  return {
    ...profile,
    cards: profile.cards.map((card) => card.id === cardId ? {
      ...card,
      exposureCount: Math.min(100_000, card.exposureCount + 1),
    } : card),
    lastLearningAt: now.toISOString(),
  };
}

// 只记录“点过几次”，不判断对错，也不改 successCount。
export function recordPointAttempt(profile: LearningProfile, cardId: string, now = new Date()): LearningProfile {
  return {
    ...profile,
    cards: profile.cards.map((card) => card.id === cardId ? {
      ...card,
      pointAttempts: Math.min(100_000, card.pointAttempts + 1),
    } : card),
    lastLearningAt: now.toISOString(),
  };
}

export function recentLearningCards(profile: LearningProfile) {
  return profile.recentCardIds.map((id) => profile.cards.find((card) => card.id === id)).filter((card): card is LearningCard => Boolean(card));
}

export function learningSummary(profile: LearningProfile) {
  const current = profile.cards.find((card) => card.id === profile.currentCardId);
  const recent = recentLearningCards(profile).slice(0, 5).map((card) => `${card.chinese}/${card.english}（见过${card.seenCount}次，例句播放${card.exposureCount}次）`);
  return [
    current ? `当前正在学习：${current.chinese}/${current.english}，已见${current.seenCount}次，例句已播放${current.exposureCount}次。` : '当前还没有识别物品。',
    '本机记录说明：播放次数只表示接触量，不代表孩子说对或掌握；继续以听、看和温和示范为主，孩子主动发声时可以自然重述，不催促。',
    recent.length ? `本机最近物品卡：${recent.join('、')}。` : '本机还没有物品卡。',
    '这些只是物品识别与播放记录，不包含儿童原始音视频或完整对话。',
  ].join('\n');
}

export function lookupLearningObject(profile: LearningProfile, query: string) {
  const normalized = query.trim().toLowerCase();
  const saved = profile.cards.find((card) => [card.id, card.english, card.chinese, ...card.aliases]
    .some((alias) => alias.toLowerCase() === normalized || (normalized.length > 1 && normalized.includes(alias.toLowerCase()))));
  return saved || findObjectKnowledge(query);
}
