import { getUnit, unitsForStage, type Unit } from './curriculum.ts';
import { POINT_GAME_POOL, REVEAL_AFTER_MISSES, type PointGameItem } from './pointGame.ts';

export const GUIDED_LESSON_STORAGE_KEY = 'yaya-guided-lessons-v1';
export const GUIDED_LESSON_VERSION = 1 as const;
export const GUIDED_MAX_PASSES_PER_TARGET = 2;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

interface GuidedTargetBlueprint {
  readonly optionId: string;
  readonly modelEn: string;
  readonly modelZh: string;
}

export interface GuidedLessonTarget {
  readonly id: string;
  readonly option: PointGameItem;
  readonly modelEn: string;
  readonly modelZh: string;
}

export interface GuidedLesson {
  readonly unitId: string;
  readonly theme: string;
  readonly title: string;
  readonly targets: readonly GuidedLessonTarget[];
}

export interface GuidedTargetStats {
  passes: number;
  attempts: number;
  misses: number;
  independentHit: boolean;
  supportedHit: boolean;
  revealed: boolean;
}

export interface GuidedLessonState {
  lessonId: string;
  queue: string[];
  currentTargetId: string | null;
  currentPassMisses: number;
  phase: 'active' | 'finished';
  totalAttempts: number;
  stats: Record<string, GuidedTargetStats>;
}

export interface GuidedLessonSummary {
  unitId: string;
  targetCount: number;
  independentCount: number;
  supportedCount: number;
  totalAttempts: number;
  finished: boolean;
}

export interface GuidedAnswer {
  state: GuidedLessonState;
  answeredTargetId: string;
  pickedId: string;
  outcome: 'hit' | 'miss';
  revealed: boolean;
  firstTry: boolean;
  independent: boolean;
  supported: boolean;
  feedback: string;
  nextTargetId: string | null;
  summary: GuidedLessonSummary;
}

export type GuidedLessonEvidence =
  | { kind: 'exposure'; targetId: string }
  | {
    kind: 'selection';
    targetId: string;
    outcome: 'hit' | 'miss';
    independent: boolean;
    supported: boolean;
    revealed: boolean;
  };

export interface GuidedLessonProgress {
  version: typeof GUIDED_LESSON_VERSION;
  completedUnitIds: string[];
  sessionCount: number;
  lastPlayedAt: string | null;
  lastSummary: GuidedLessonSummary | null;
}

// 每个单元三项目标词。句子是本项目为现有课程编写的教师脚本，不冒充出版教材原文。
// 它们在单元主题内复用已有点图素材，让没有实时模型时也能完成一次可观察的导学闭环。
const GUIDED_TARGET_BLUEPRINTS: Record<string, readonly GuidedTargetBlueprint[]> = {
  'unit-23-meals': [
    { optionId: 'milk', modelEn: 'More milk.', modelZh: '再来点牛奶。' },
    { optionId: 'water', modelEn: 'More water.', modelZh: '再来点水。' },
    { optionId: 'mouth', modelEn: 'Open wide.', modelZh: '张开嘴。' },
  ],
  'unit-23-play': [
    { optionId: 'ball', modelEn: 'Roll the ball.', modelZh: '把球滚过来。' },
    { optionId: 'toy', modelEn: 'Put the toy away.', modelZh: '把玩具收起来。' },
    { optionId: 'book', modelEn: 'Look at the book.', modelZh: '看看这本书。' },
  ],
  'unit-25-bath': [
    { optionId: 'duck', modelEn: 'Look at the duck.', modelZh: '看这只小鸭。' },
    { optionId: 'water', modelEn: 'Warm water.', modelZh: '温温的水。' },
    { optionId: 'hand', modelEn: 'Wash your hands.', modelZh: '洗洗你的手。' },
  ],
  'unit-25-dressing': [
    { optionId: 'shoes', modelEn: 'Shoes on.', modelZh: '穿上鞋。' },
    { optionId: 'hat', modelEn: 'Hat on.', modelZh: '戴上帽子。' },
    { optionId: 'door', modelEn: 'Open the door.', modelZh: '打开门。' },
  ],
  'unit-27-books': [
    { optionId: 'book', modelEn: 'Open the book.', modelZh: '打开书。' },
    { optionId: 'dog', modelEn: 'I see a dog.', modelZh: '我看见一只狗。' },
    { optionId: 'cat', modelEn: 'I see a cat.', modelZh: '我看见一只猫。' },
  ],
  'unit-27-outdoors': [
    { optionId: 'bird', modelEn: 'Look at the bird.', modelZh: '看那只鸟。' },
    { optionId: 'tree', modelEn: 'I see a tree.', modelZh: '我看见一棵树。' },
    { optionId: 'flower', modelEn: 'Smell the flower.', modelZh: '闻闻花。' },
  ],
  'unit-30-tidying': [
    { optionId: 'toy', modelEn: 'Put the toy away.', modelZh: '把玩具收起来。' },
    { optionId: 'book', modelEn: 'Put the book away.', modelZh: '把书收起来。' },
    { optionId: 'ball', modelEn: 'Put the ball away.', modelZh: '把球收起来。' },
  ],
  'unit-30-helping': [
    { optionId: 'cup', modelEn: 'Give me the cup.', modelZh: '把杯子给我。' },
    { optionId: 'bowl', modelEn: 'Here is the bowl.', modelZh: '碗在这里。' },
    { optionId: 'door', modelEn: 'Open the door, please.', modelZh: '请把门打开。' },
  ],
};

const OBJECT_BY_ID = new Map(POINT_GAME_POOL.map((item) => [item.id, item]));

function buildGuidedLesson(unit: Unit): GuidedLesson | null {
  const blueprint = GUIDED_TARGET_BLUEPRINTS[unit.id];
  if (!blueprint) return null;
  const targets = blueprint.flatMap((target) => {
    const option = OBJECT_BY_ID.get(target.optionId);
    return option ? [{ ...target, id: option.id, option }] : [];
  });
  if (targets.length < 3 || targets.length !== blueprint.length) return null;
  return {
    unitId: unit.id,
    theme: unit.theme,
    title: `${unit.theme} · 导学小课堂`,
    targets,
  };
}

export function getGuidedLesson(unitId: string): GuidedLesson | null {
  const unit = getUnit(unitId);
  return unit ? buildGuidedLesson(unit) : null;
}

function emptyTargetStats(): GuidedTargetStats {
  return {
    passes: 0,
    attempts: 0,
    misses: 0,
    independentHit: false,
    supportedHit: false,
    revealed: false,
  };
}

function copyStats(stats: Record<string, GuidedTargetStats>): Record<string, GuidedTargetStats> {
  return Object.fromEntries(Object.entries(stats).map(([id, value]) => [id, { ...value }]));
}

function activateFirst(queue: string[], stats: Record<string, GuidedTargetStats>): string | null {
  const first = queue[0] || null;
  if (first && stats[first]) stats[first].passes += 1;
  return first;
}

export function createGuidedLessonState(lesson: GuidedLesson): GuidedLessonState {
  const queue = lesson.targets.map((target) => target.id);
  const stats = Object.fromEntries(queue.map((id) => [id, emptyTargetStats()]));
  const currentTargetId = activateFirst(queue, stats);
  return {
    lessonId: lesson.unitId,
    queue,
    currentTargetId,
    currentPassMisses: 0,
    phase: currentTargetId ? 'active' : 'finished',
    totalAttempts: 0,
    stats,
  };
}

export function getGuidedTarget(lesson: GuidedLesson, targetId: string | null): GuidedLessonTarget | null {
  return targetId ? lesson.targets.find((target) => target.id === targetId) || null : null;
}

function capitalized(value: string): string {
  return value ? `${value[0].toUpperCase()}${value.slice(1)}` : value;
}

export function guidedPrompt(target: GuidedLessonTarget): string {
  return `${target.modelEn} Find the ${target.option.english}!`;
}

export function guidedFeedback(
  target: GuidedLessonTarget,
  pickedEnglish: string,
  outcome: 'hit' | 'miss',
  revealed: boolean,
): string {
  if (outcome === 'hit') return `Yes! ${capitalized(target.option.english)}. ${target.modelEn}`;
  if (revealed) return `Here! ${capitalized(target.option.english)}. ${target.modelEn}`;
  return `Look! ${capitalized(pickedEnglish)}. ${target.modelEn} Find the ${target.option.english}!`;
}

export function answerGuidedPick(state: GuidedLessonState, pickedId: string, lesson: GuidedLesson): GuidedAnswer | null {
  if (state.phase !== 'active' || state.lessonId !== lesson.unitId) return null;
  const target = getGuidedTarget(lesson, state.currentTargetId);
  if (!target || !state.stats[target.id]) return null;
  const picked = lesson.targets.find((item) => item.id === pickedId);
  if (!picked) return null;

  const stats = copyStats(state.stats);
  const current = stats[target.id];
  const outcome = pickedId === target.id ? 'hit' : 'miss';
  current.attempts += 1;
  const misses = state.currentPassMisses + (outcome === 'miss' ? 1 : 0);
  current.misses += outcome === 'miss' ? 1 : 0;
  const totalAttempts = state.totalAttempts + 1;
  const base = { ...state, stats, totalAttempts };

  if (outcome === 'miss' && misses < REVEAL_AFTER_MISSES) {
    const nextState: GuidedLessonState = { ...base, currentPassMisses: misses };
    return {
      state: nextState,
      answeredTargetId: target.id,
      pickedId,
      outcome,
      revealed: false,
      firstTry: false,
      independent: false,
      supported: false,
      feedback: guidedFeedback(target, picked.option.english, outcome, false),
      nextTargetId: target.id,
      summary: summarizeGuidedLesson(nextState, lesson),
    };
  }

  const revealed = outcome === 'miss';
  let firstTry = false;
  let independent = false;
  let supported = false;
  if (outcome === 'hit') {
    if (misses === 0) current.independentHit = true;
    else current.supportedHit = true;
    firstTry = current.passes === 1 && misses === 0;
    independent = misses === 0;
    supported = misses > 0;
  } else {
    current.revealed = true;
  }

  const remaining = state.queue.slice(1);
  const repeat = !current.independentHit && current.passes < GUIDED_MAX_PASSES_PER_TARGET;
  if (repeat) remaining.push(target.id);
  const nextTargetId = activateFirst(remaining, stats);
  const nextState: GuidedLessonState = {
    ...base,
    queue: remaining,
    currentTargetId: nextTargetId,
    currentPassMisses: 0,
    phase: nextTargetId ? 'active' : 'finished',
  };
  return {
    state: nextState,
    answeredTargetId: target.id,
    pickedId,
    outcome,
    revealed,
    firstTry,
    independent,
    supported: supported || revealed,
    feedback: guidedFeedback(target, picked.option.english, outcome, revealed),
    nextTargetId,
    summary: summarizeGuidedLesson(nextState, lesson),
  };
}

export function summarizeGuidedLesson(state: GuidedLessonState, lesson: GuidedLesson): GuidedLessonSummary {
  const values = lesson.targets.map((target) => state.stats[target.id]).filter(Boolean);
  const independentCount = values.filter((item) => item.independentHit).length;
  return {
    unitId: lesson.unitId,
    targetCount: lesson.targets.length,
    independentCount,
    supportedCount: values.filter((item) => !item.independentHit && (item.supportedHit || item.revealed)).length,
    totalAttempts: state.totalAttempts,
    finished: state.phase === 'finished',
  };
}

export function emptyGuidedLessonProgress(): GuidedLessonProgress {
  return {
    version: GUIDED_LESSON_VERSION,
    completedUnitIds: [],
    sessionCount: 0,
    lastPlayedAt: null,
    lastSummary: null,
  };
}

function validIsoDate(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function cleanCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100_000_000, Math.floor(value))) : 0;
}

function sanitizeSummary(value: unknown): GuidedLessonSummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Partial<GuidedLessonSummary>;
  const unitId = typeof raw.unitId === 'string' ? raw.unitId.trim().slice(0, 100) : '';
  const lesson = unitId ? getGuidedLesson(unitId) : null;
  if (!lesson) return null;
  const targetCount = lesson.targets.length;
  const independentCount = Math.min(targetCount, cleanCount(raw.independentCount));
  const supportedCount = Math.min(targetCount - independentCount, cleanCount(raw.supportedCount));
  return {
    unitId,
    targetCount,
    independentCount,
    supportedCount,
    totalAttempts: cleanCount(raw.totalAttempts),
    finished: raw.finished === true,
  };
}

export function migrateGuidedLessonProgress(input: unknown): GuidedLessonProgress {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return emptyGuidedLessonProgress();
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyGuidedLessonProgress();
  const raw = value as Partial<GuidedLessonProgress>;
  const completedUnitIds = [...new Set(Array.isArray(raw.completedUnitIds) ? raw.completedUnitIds : [])]
    .filter((id): id is string => typeof id === 'string' && Boolean(getGuidedLesson(id)));
  return {
    version: GUIDED_LESSON_VERSION,
    completedUnitIds,
    sessionCount: cleanCount(raw.sessionCount),
    lastPlayedAt: validIsoDate(raw.lastPlayedAt),
    lastSummary: sanitizeSummary(raw.lastSummary),
  };
}

export function recordGuidedLessonProgress(
  progress: GuidedLessonProgress,
  summary: GuidedLessonSummary,
  now: Date = new Date(),
): GuidedLessonProgress {
  if (!summary.finished || Number.isNaN(now.getTime())) return progress;
  const advanced = summary.targetCount > 0 && summary.independentCount === summary.targetCount;
  const completedUnitIds = advanced && !progress.completedUnitIds.includes(summary.unitId)
    ? [...progress.completedUnitIds, summary.unitId]
    : progress.completedUnitIds;
  return {
    version: GUIDED_LESSON_VERSION,
    completedUnitIds,
    sessionCount: progress.sessionCount + 1,
    lastPlayedAt: now.toISOString(),
    lastSummary: { ...summary },
  };
}

// 只在本单元阶段内按课程顺序找第一课尚未完成独立点选的课；不跨龄抢跑。
export function selectGuidedLessonUnit(stageId: string, progress: GuidedLessonProgress): string | null {
  const units = unitsForStage(stageId);
  if (!units.length) return null;
  return (units.find((unit) => !progress.completedUnitIds.includes(unit.id)) || units[0]).id;
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadGuidedLessonProgress(storage: StorageLike | null = browserStorage()): GuidedLessonProgress {
  if (!storage) return emptyGuidedLessonProgress();
  try {
    return migrateGuidedLessonProgress(storage.getItem(GUIDED_LESSON_STORAGE_KEY));
  } catch {
    return emptyGuidedLessonProgress();
  }
}

export function saveGuidedLessonProgress(
  progress: GuidedLessonProgress,
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(GUIDED_LESSON_STORAGE_KEY, JSON.stringify(migrateGuidedLessonProgress(progress)));
    return true;
  } catch {
    return false;
  }
}
