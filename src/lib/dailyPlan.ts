import { AGE_MONTHS } from './ageProfile.ts';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './access.ts';
import type { DailyPlanCandidate } from './types.ts';
import { parseParentThemes, themeSentenceCandidates } from './bookPatterns.ts';
import type { CourseContext } from './coursePackage.ts';

export const DAILY_PLAN_STORAGE_KEY = 'yaya-daily-plan-v1';
const MAX_PLANS = 4;
const MAX_SENTENCES = 20;
const MAX_NEW_SENTENCES = 5;
const MAX_RECENT_SENTENCES = 50;

export interface DailySentence {
  id: string;
  en: string;
  zh: string;
  isNew: boolean;
  usedCount: number;
}

export interface DailyPlan {
  date: string;
  scenario: string;
  sentences: DailySentence[];
  coreWords: Array<{ en: string; zh: string }>;
  themes?: string[];
  // 当天的年龄阶段、课程单元、主题和候选句指纹；任一变化都会换一张新句卡。
  scopeKey?: string;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

interface DailyPlanStore {
  version: 1;
  plans: DailyPlan[];
}

export interface GetOrCreatePlanOptions {
  storage?: StorageLike | null;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  endpoint?: string;
  recentSentences?: string[];
  ageMonths?: number;
  themes?: string[];
  unitId?: string;
  courseContext?: CourseContext;
  sentenceCandidates?: DailyPlanCandidate[];
}

function browserStorage(): Storage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

function text(value: unknown, max: number) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100_000, Math.floor(value))) : 0;
}

function validDate(value: unknown) {
  const date = text(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
}

function sanitizePlan(value: unknown): DailyPlan | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<DailyPlan>;
  const date = validDate(raw.date);
  const scenario = text(raw.scenario, 60);
  if (!date || !scenario || !Array.isArray(raw.sentences)) return null;
  const ids = new Set<string>();
  let newCount = 0;
  const sentences = raw.sentences.slice(0, MAX_SENTENCES).flatMap((item, index) => {
    if (!item || typeof item !== 'object') return [];
    const en = text(item.en, 60);
    const zh = text(item.zh, 80);
    const id = text(item.id, 80) || `sentence-${index + 1}`;
    if (!en || !zh || ids.has(id)) return [];
    ids.add(id);
    const isNew = item.isNew === true && newCount < MAX_NEW_SENTENCES;
    if (isNew) newCount += 1;
    return [{ id, en, zh, isNew, usedCount: count(item.usedCount) }];
  });
  if (!sentences.length) return null;
  const coreWords = (Array.isArray(raw.coreWords) ? raw.coreWords : []).flatMap((item) => {
    const en = text(item?.en, 60);
    const zh = text(item?.zh, 30);
    return en && zh ? [{ en, zh }] : [];
  }).slice(0, 12);
  const themes = (Array.isArray(raw.themes) ? raw.themes : []).map((theme) => text(theme, 40)).filter(Boolean).slice(0, 3);
  const scopeKey = text(raw.scopeKey, 8_000);
  return { date, scenario, sentences, coreWords, ...(themes.length ? { themes } : {}), ...(scopeKey ? { scopeKey } : {}) };
}

function dailyPlanScopeKey(input: {
  ageMonths: number;
  unitId: string;
  themes: string[];
  candidates: DailyPlanCandidate[] | null;
  courseContextKey: string;
}): string {
  return JSON.stringify({
    version: 1,
    ageMonths: input.ageMonths,
    unitId: input.unitId,
    themes: input.themes,
    candidates: input.candidates?.map((candidate) => [
      candidate.id,
      candidate.en.trim().toLowerCase(),
      candidate.zh.trim(),
      candidate.isNew === true,
    ]) || null,
    courseContextKey: input.courseContextKey,
  });
}

function loadDailyPlans(storage: StorageLike | null): DailyPlan[] {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(DAILY_PLAN_STORAGE_KEY) || 'null') as Partial<DailyPlanStore> | null;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.plans)) return [];
    const dates = new Set<string>();
    return parsed.plans.flatMap((value) => {
      const plan = sanitizePlan(value);
      if (!plan || dates.has(plan.date)) return [];
      dates.add(plan.date);
      return [plan];
    }).sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_PLANS);
  } catch {
    return [];
  }
}

export function loadDailyPlan(date: string, storage: StorageLike | null = browserStorage()): DailyPlan | null {
  const normalizedDate = validDate(date);
  return normalizedDate ? loadDailyPlans(storage).find((plan) => plan.date === normalizedDate) || null : null;
}

export function saveDailyPlan(plan: DailyPlan, storage: StorageLike | null = browserStorage()) {
  if (!storage) return false;
  const sanitized = sanitizePlan(plan);
  if (!sanitized) return false;
  const plans = [sanitized, ...loadDailyPlans(storage).filter((item) => item.date !== sanitized.date)]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, MAX_PLANS);
  try {
    const value: DailyPlanStore = { version: 1, plans };
    storage.setItem(DAILY_PLAN_STORAGE_KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function recentDailyPlanSentences(date: string, storage: StorageLike | null = browserStorage()) {
  const normalizedDate = validDate(date);
  if (!normalizedDate) return [];
  const seen = new Set<string>();
  const sentences: string[] = [];
  const plans = loadDailyPlans(storage).filter((plan) => plan.date < normalizedDate).slice(0, 3);
  for (const plan of plans) {
    for (const sentence of plan.sentences) {
      const normalized = sentence.en.toLowerCase();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      sentences.push(sentence.en);
      if (sentences.length === MAX_RECENT_SENTENCES) return sentences;
    }
  }
  return sentences;
}

export async function getOrCreatePlan(date: string, options: GetOrCreatePlanOptions = {}): Promise<DailyPlan> {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const normalizedDate = validDate(date);
  if (!normalizedDate) throw new Error('句卡日期不正确。');
  const ageMonths = options.ageMonths ?? AGE_MONTHS;
  const recentSentences = options.recentSentences || recentDailyPlanSentences(normalizedDate, storage);
  const themes = parseParentThemes(options.themes || []).map((theme) => theme.theme);
  const curriculumCandidates = options.sentenceCandidates?.length ? options.sentenceCandidates.slice(0, MAX_SENTENCES) : null;
  const unitId = text(options.unitId, 260);
  const courseContext = options.courseContext;
  const courseContextKey = courseContext
    ? `${courseContext.source}:${courseContext.packageId}@${courseContext.revision}:${courseContext.activityKey}`
    : '';
  const scopeKey = dailyPlanScopeKey({ ageMonths, unitId, themes, candidates: curriculumCandidates, courseContextKey });
  const existing = loadDailyPlan(normalizedDate, storage);
  if (existing && existing.scopeKey === scopeKey) return existing;
  const candidates = [...themeSentenceCandidates(themes, recentSentences, ageMonths), ...curriculumCandidates || []]
    .filter((candidate, index, all) => all.findIndex((item) => item.en.toLowerCase() === candidate.en.toLowerCase()) === index)
    .slice(0, MAX_SENTENCES);
  const allowedCandidates = candidates.length ? candidates : null;
  const response = await (options.fetchImpl || fetch)(options.endpoint || '/api/plan', {
    method: 'POST',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      ageMonths,
      date: normalizedDate,
      recentSentences,
      ...(themes.length ? { themes } : {}),
      ...(curriculumCandidates ? { sentenceCandidates: curriculumCandidates } : {}),
      ...(courseContext ? { courseContext } : {}),
    }),
    signal: options.signal,
  });
  reportAppPassphraseRejected(response);
  const data = await response.json() as Partial<DailyPlan> & { error?: string };
  if (!response.ok) throw new Error(data.error || '今日句卡暂时没有准备好，请再试一次。');
  const plan = sanitizePlan({ ...data, date: normalizedDate, themes, scopeKey });
  if (!plan) throw new Error('今日句卡格式不完整，请再试一次。');
  const alignedPlan = allowedCandidates ? (() => {
    const usedIds = new Set<string>();
    const usedEnglish = new Set<string>();
    let newCount = 0;
    const sentences = plan.sentences.flatMap((sentence) => {
      const candidate = allowedCandidates.find((item) => item.en.toLowerCase() === sentence.en.toLowerCase());
      if (!candidate || usedIds.has(candidate.id) || usedEnglish.has(candidate.en.toLowerCase())) return [];
      usedIds.add(candidate.id);
      usedEnglish.add(candidate.en.toLowerCase());
      const isNew = candidate.isNew && newCount < MAX_NEW_SENTENCES;
      if (isNew) newCount += 1;
      return [{ ...sentence, id: candidate.id, en: candidate.en, zh: candidate.zh, isNew }];
    });
    return { ...plan, sentences };
  })() : plan;
  if (!alignedPlan.sentences.length) throw new Error('今日句卡没有采用当前课程句子，请再试一次。');
  saveDailyPlan(alignedPlan, storage);
  return alignedPlan;
}

export function selectNextSentence(plan: DailyPlan, previousSentenceId: string | null = null): DailySentence | null {
  const available = plan.sentences.filter((sentence) => sentence.id !== previousSentenceId);
  const candidates = available.length ? available : plan.sentences;
  return candidates.reduce<DailySentence | null>((selected, sentence) => {
    if (!selected) return sentence;
    if (sentence.usedCount !== selected.usedCount) return sentence.usedCount < selected.usedCount ? sentence : selected;
    if (sentence.isNew !== selected.isNew) return sentence.isNew ? selected : sentence;
    return selected;
  }, null);
}

export function markSentenceUsed(plan: DailyPlan, id: string, storage: StorageLike | null = browserStorage()): DailyPlan {
  if (!plan.sentences.some((sentence) => sentence.id === id)) return plan;
  const next = {
    ...plan,
    sentences: plan.sentences.map((sentence) => sentence.id === id
      ? { ...sentence, usedCount: Math.min(100_000, sentence.usedCount + 1) }
      : sentence),
  };
  saveDailyPlan(next, storage);
  return next;
}
