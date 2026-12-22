import type { GuidedLesson } from './guidedLesson.ts';
import { POINT_GAME_POOL } from './pointGame.ts';
import type { EvidenceEvent } from './evidence.ts';
import {
  flattenCourseActivities,
  type CourseActivityRef,
  type CourseGuidedReadingActivity,
  type CourseGuidedWordsActivity,
  type CoursePackage,
} from './coursePackage.ts';

export const CLASSROOM_STORAGE_KEY = 'yaya-classroom-v1';
export const CLASSROOM_STORE_VERSION = 1 as const;
export const MAX_CLASSROOM_PROGRESSES = 8;

export type ClassroomActivityStatus = 'not_started' | 'in_progress' | 'completed';

export interface ActivityProgress {
  status: ClassroomActivityStatus;
  startedAt: string | null;
  completedAt: string | null;
  lastEvidenceAt: string | null;
  exposures: number;
  vocalizations: number;
  selections: number;
  independentHits: number;
  supportedHits: number;
  reveals: number;
  speechAttempts: number;
  speechTargetHits: number;
  speechPartialHits: number;
  liveSentenceIds: string[];
}

export interface ClassroomProgress {
  version: 1;
  packageId: string;
  packageRevision: number;
  activeKey: string | null;
  activities: Record<string, ActivityProgress>;
}

export interface ClassroomStore {
  version: typeof CLASSROOM_STORE_VERSION;
  progresses: ClassroomProgress[];
}

export interface ClassroomSummary {
  packageId: string;
  packageRevision: number;
  activeRef: CourseActivityRef | null;
  nextRef: CourseActivityRef | null;
  completedActivities: number;
  totalActivities: number;
  allExperienced: boolean;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const MAX_COUNT = 100_000_000;

function emptyActivityProgress(): ActivityProgress {
  return {
    status: 'not_started',
    startedAt: null,
    completedAt: null,
    lastEvidenceAt: null,
    exposures: 0,
    vocalizations: 0,
    selections: 0,
    independentHits: 0,
    supportedHits: 0,
    reveals: 0,
    speechAttempts: 0,
    speechTargetHits: 0,
    speechPartialHits: 0,
    liveSentenceIds: [],
  };
}

function copyActivityProgress(value: ActivityProgress): ActivityProgress {
  return { ...value, liveSentenceIds: [...value.liveSentenceIds] };
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(MAX_COUNT, Math.floor(value))) : 0;
}

function timestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function status(value: unknown): ClassroomActivityStatus {
  return value === 'in_progress' || value === 'completed' ? value : 'not_started';
}

function sanitizeActivityProgress(value: unknown): ActivityProgress {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const liveSentenceIds = Array.isArray(raw.liveSentenceIds)
    ? [...new Set(raw.liveSentenceIds.filter((id): id is string => typeof id === 'string').map((id) => id.slice(0, 80)))].slice(0, 20)
    : [];
  return {
    status: status(raw.status),
    startedAt: timestamp(raw.startedAt),
    completedAt: timestamp(raw.completedAt),
    lastEvidenceAt: timestamp(raw.lastEvidenceAt),
    exposures: count(raw.exposures),
    vocalizations: count(raw.vocalizations),
    selections: count(raw.selections),
    independentHits: count(raw.independentHits),
    supportedHits: count(raw.supportedHits),
    reveals: count(raw.reveals),
    speechAttempts: count(raw.speechAttempts),
    speechTargetHits: count(raw.speechTargetHits),
    speechPartialHits: count(raw.speechPartialHits),
    liveSentenceIds,
  };
}

function sanitizeProgress(value: unknown, pkg?: CoursePackage): ClassroomProgress | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const packageId = typeof raw.packageId === 'string' ? raw.packageId.slice(0, 80) : '';
  const packageRevision = count(raw.packageRevision);
  if (!packageId || packageRevision < 1) return null;
  const rawActivities = raw.activities && typeof raw.activities === 'object' && !Array.isArray(raw.activities)
    ? raw.activities as Record<string, unknown>
    : {};
  const activities: Record<string, ActivityProgress> = {};
  if (pkg) {
    for (const ref of flattenCourseActivities(pkg)) {
      const rawProgress = rawActivities[ref.key] || rawActivities[ref.activity.id];
      if (rawProgress !== undefined) activities[ref.key] = sanitizeActivityProgress(rawProgress);
    }
  } else {
    for (const [key, item] of Object.entries(rawActivities).slice(0, 400)) {
      activities[key.slice(0, 260)] = sanitizeActivityProgress(item);
    }
  }
  const rawActive = typeof raw.activeKey === 'string' ? raw.activeKey.slice(0, 260) : null;
  return {
    version: 1,
    packageId,
    packageRevision,
    activeKey: rawActive,
    activities,
  };
}

export function emptyClassroomStore(): ClassroomStore {
  return { version: CLASSROOM_STORE_VERSION, progresses: [] };
}

export function createClassroomProgress(pkg: CoursePackage): ClassroomProgress {
  const refs = flattenCourseActivities(pkg);
  return {
    version: 1,
    packageId: pkg.id,
    packageRevision: pkg.revision,
    activeKey: refs[0]?.key || null,
    activities: {},
  };
}

function eligibleForAge(ref: CourseActivityRef, ageMonths?: number): boolean {
  return ageMonths === undefined || (ageMonths >= ref.minMonths && ageMonths <= ref.maxMonths);
}

export function focusClassroomForAge(progress: ClassroomProgress, pkg: CoursePackage, ageMonths?: number): ClassroomProgress {
  if (ageMonths === undefined) return progress;
  const eligible = flattenCourseActivities(pkg).filter((ref) => eligibleForAge(ref, ageMonths));
  if (!eligible.length) return progress;
  const active = findActivityRef(pkg, progress.activeKey);
  const activeEligible = active ? eligible.some((ref) => ref.key === active.key) : false;
  if (activeEligible && progress.activities[active?.key || '']?.status !== 'completed') return progress;
  const next = eligible.find((ref) => progress.activities[ref.key]?.status !== 'completed') || eligible[0];
  return next.key === progress.activeKey ? progress : { ...progress, activeKey: next.key };
}

export function getClassroomProgress(store: ClassroomStore, pkg: CoursePackage, ageMonths?: number): ClassroomProgress {
  const existing = store.progresses.find((item) => item.packageId === pkg.id && item.packageRevision === pkg.revision);
  const sanitized = existing ? sanitizeProgress(existing, pkg) : null;
  if (!sanitized) return createClassroomProgress(pkg);
  const refs = flattenCourseActivities(pkg);
  const validKeys = new Set(refs.map((ref) => ref.key));
  const active = sanitized.activeKey && validKeys.has(sanitized.activeKey) ? sanitized.activeKey : null;
  const firstIncomplete = refs.find((ref) => sanitized.activities[ref.key]?.status !== 'completed')?.key || null;
  const activeCompleted = active ? sanitized.activities[active]?.status === 'completed' : false;
  return focusClassroomForAge(
    { ...sanitized, activeKey: active && !(activeCompleted && firstIncomplete) ? active : firstIncomplete },
    pkg,
    ageMonths,
  );
}

export function setClassroomProgress(store: ClassroomStore, progress: ClassroomProgress): ClassroomStore {
  const remaining = store.progresses.filter((item) => !(item.packageId === progress.packageId && item.packageRevision === progress.packageRevision));
  return { version: CLASSROOM_STORE_VERSION, progresses: [...remaining, progress].slice(-MAX_CLASSROOM_PROGRESSES) };
}

export function migrateClassroomStore(input: unknown): ClassroomStore {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return emptyClassroomStore();
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyClassroomStore();
  const raw = value as Record<string, unknown>;
  if (raw.version !== CLASSROOM_STORE_VERSION || !Array.isArray(raw.progresses)) return emptyClassroomStore();
  const progresses: ClassroomProgress[] = [];
  for (const item of raw.progresses.slice(-MAX_CLASSROOM_PROGRESSES)) {
    const progress = sanitizeProgress(item);
    if (!progress || progresses.some((existing) => existing.packageId === progress.packageId && existing.packageRevision === progress.packageRevision)) continue;
    progresses.push(progress);
  }
  return { version: CLASSROOM_STORE_VERSION, progresses };
}

export function findActivityRef(pkg: CoursePackage, key: string | null | undefined): CourseActivityRef | null {
  if (!key) return null;
  return flattenCourseActivities(pkg).find((ref) => ref.key === key) || null;
}

export function firstIncompleteActivity(pkg: CoursePackage, progress: ClassroomProgress): CourseActivityRef | null {
  return flattenCourseActivities(pkg).find((ref) => progress.activities[ref.key]?.status !== 'completed') || null;
}

export function nextIncompleteAfter(pkg: CoursePackage, progress: ClassroomProgress, key: string, ageMonths?: number): CourseActivityRef | null {
  const refs = flattenCourseActivities(pkg).filter((ref) => eligibleForAge(ref, ageMonths));
  const index = refs.findIndex((ref) => ref.key === key);
  const ordered = index >= 0 ? [...refs.slice(index + 1), ...refs.slice(0, index)] : refs;
  return ordered.find((ref) => progress.activities[ref.key]?.status !== 'completed') || null;
}

export function completeClassroomActivity(
  progress: ClassroomProgress,
  pkg: CoursePackage,
  key: string,
  now = new Date(),
  ageMonths?: number,
): ClassroomProgress {
  if (Number.isNaN(now.getTime()) || progress.packageId !== pkg.id || progress.packageRevision !== pkg.revision) return progress;
  const ref = findActivityRef(pkg, key);
  if (!ref) return progress;
  const current = copyActivityProgress(progress.activities[key] || emptyActivityProgress());
  if (current.status === 'completed') return progress;
  const at = now.toISOString();
  const nextActivities = {
    ...progress.activities,
    [key]: {
      ...current,
      status: 'completed' as const,
      startedAt: current.startedAt || at,
      completedAt: at,
      lastEvidenceAt: current.lastEvidenceAt || at,
    },
  };
  const updated = { ...progress, activities: nextActivities };
  const activeWasOpen = !progress.activeKey || !findActivityRef(pkg, progress.activeKey) || progress.activeKey === key;
  return {
    ...updated,
    activeKey: activeWasOpen ? nextIncompleteAfter(pkg, updated, key, ageMonths)?.key || null : progress.activeKey,
  };
}

/**
 * 家长跳过时撤销“本次自动完成”：如果活动不是本次开始时已完成（调用方判断），
 * 仅把状态从 completed 退回 in_progress、清 completedAt，并让 activeKey 回到该活动。
 * 保留已发生的 exposures/liveSentenceIds 等事实；之后新的证据仍可再次完成它。
 */
export function reopenClassroomActivity(
  progress: ClassroomProgress,
  pkg: CoursePackage,
  key: string,
): ClassroomProgress {
  if (progress.packageId !== pkg.id || progress.packageRevision !== pkg.revision) return progress;
  const ref = findActivityRef(pkg, key);
  const current = progress.activities[key];
  if (!ref || !current || current.status !== 'completed') return progress;
  return {
    ...progress,
    activeKey: key,
    activities: {
      ...progress.activities,
      [key]: { ...copyActivityProgress(current), status: 'in_progress', completedAt: null },
    },
  };
}

export function applyEvidenceToProgress(
  progress: ClassroomProgress,
  pkg: CoursePackage,
  event: EvidenceEvent,
): ClassroomProgress {
  if (progress.packageId !== pkg.id || progress.packageRevision !== pkg.revision || !event.activityKey) return progress;
  const ref = findActivityRef(pkg, event.activityKey);
  if (!ref) return progress;
  const at = timestamp(event.at);
  if (!at) return progress;
  const current = copyActivityProgress(progress.activities[ref.key] || emptyActivityProgress());
  if (event.kind === 'exposure') {
    current.exposures += 1;
    if (ref.activity.type === 'live_dialogue' && event.targetId && ref.activity.sentences.some((sentence) => sentence.id === event.targetId)) {
      current.liveSentenceIds = [...new Set([...current.liveSentenceIds, event.targetId])].slice(0, 20);
    }
  } else if (event.kind === 'vocalization') {
    current.vocalizations += 1;
  } else if (event.kind === 'selection') {
    current.selections += 1;
    if (event.outcome === 'hit') {
      if (event.independent) current.independentHits += 1;
      else if (event.supported) current.supportedHits += 1;
    }
    if (event.revealed) current.reveals += 1;
  } else if (event.kind === 'speech_target') {
    current.speechAttempts += 1;
    if (event.match === 'target_phrase_heard') current.speechTargetHits += 1;
    else if (event.match === 'partial_target') current.speechPartialHits += 1;
  }
  if (current.status === 'not_started') current.status = 'in_progress';
  current.startedAt = current.startedAt || at;
  current.lastEvidenceAt = at;
  const updated: ClassroomProgress = {
    ...progress,
    activities: { ...progress.activities, [ref.key]: current },
    activeKey: progress.activeKey || ref.key,
  };
  if (ref.activity.type === 'live_dialogue' && ref.activity.sentences.every((sentence) => current.liveSentenceIds.includes(sentence.id))) {
    return completeClassroomActivity(updated, pkg, ref.key, new Date(at));
  }
  return updated;
}

// 优先保留当前课上同类型的活动；当前课没有时，顺序找后面第一项未体验的同类活动。
export function findActivityForMode(
  pkg: CoursePackage,
  progress: ClassroomProgress,
  mode: CourseActivityRef['activity']['type'],
  ageMonths?: number,
): CourseActivityRef | null {
  const refs = flattenCourseActivities(pkg).filter((ref) => eligibleForAge(ref, ageMonths));
  if (!refs.length) return null;
  const storedActive = findActivityRef(pkg, progress.activeKey);
  const active = (storedActive && refs.some((ref) => ref.key === storedActive.key) ? storedActive : null)
    || refs.find((ref) => progress.activities[ref.key]?.status !== 'completed')
    || refs[0];
  if (active.activity.type === mode) return active;
  const sameLesson = refs.filter((ref) => ref.lessonId === active.lessonId && ref.activity.type === mode);
  if (sameLesson.length) {
    const freshSameLesson = sameLesson.find((ref) => progress.activities[ref.key]?.status !== 'completed');
    if (freshSameLesson) return freshSameLesson;
  }
  const activeIndex = refs.findIndex((ref) => ref.key === active.key);
  const ordered = [...refs.slice(activeIndex + 1), ...refs.slice(0, activeIndex + 1)];
  return ordered.find((ref) => ref.activity.type === mode && progress.activities[ref.key]?.status !== 'completed')
    || ordered.find((ref) => ref.activity.type === mode)
    || sameLesson[0]
    || null;
}

export function guidedActivityForBook(
  pkg: CoursePackage,
  progress: ClassroomProgress,
  bookSlug: string,
): CourseActivityRef | null {
  const refs = flattenCourseActivities(pkg).filter((ref) => ref.activity.type === 'guided_reading'
    && (ref.activity as CourseGuidedReadingActivity).prompts.some((prompt) => prompt.bookSlug === bookSlug));
  if (!refs.length) return null;
  const active = findActivityRef(pkg, progress.activeKey);
  return refs.find((ref) => ref.key === active?.key)
    || refs.find((ref) => progress.activities[ref.key]?.status !== 'completed')
    || refs[0];
}

export function guidedLessonFromActivity(ref: CourseActivityRef): GuidedLesson | null {
  if (ref.activity.type !== 'guided_words') return null;
  const activity = ref.activity as CourseGuidedWordsActivity;
  const optionById = new Map(POINT_GAME_POOL.map((item) => [item.id, item]));
  const targets = activity.targets.flatMap((target) => {
    const option = optionById.get(target.optionId);
    return option ? [{ id: option.id, option, modelEn: target.modelEn, modelZh: target.modelZh }] : [];
  });
  if (targets.length < 3 || targets.length !== activity.targets.length) return null;
  return {
    unitId: ref.key,
    theme: ref.unitTitle,
    title: `${ref.unitTitle} · ${activity.title}`,
    targets,
  };
}

export function guidedReadingRefFromActivity(ref: CourseActivityRef): CourseGuidedReadingActivity | null {
  return ref.activity.type === 'guided_reading' ? ref.activity : null;
}

export function classroomSummary(pkg: CoursePackage, progress: ClassroomProgress, ageMonths?: number): ClassroomSummary {
  const refs = flattenCourseActivities(pkg);
  const eligible = refs.filter((ref) => eligibleForAge(ref, ageMonths));
  const nextRef = eligible.find((ref) => progress.activities[ref.key]?.status !== 'completed') || null;
  const storedActive = findActivityRef(pkg, progress.activeKey);
  const activeRef = (storedActive && eligible.some((ref) => ref.key === storedActive.key) && progress.activities[storedActive.key]?.status !== 'completed' ? storedActive : null)
    || nextRef;
  const completedActivities = refs.filter((ref) => progress.activities[ref.key]?.status === 'completed').length;
  return {
    packageId: pkg.id,
    packageRevision: pkg.revision,
    activeRef,
    nextRef,
    completedActivities,
    totalActivities: refs.length,
    allExperienced: refs.length > 0 && completedActivities === refs.length,
  };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadClassroomStore(storage: StorageLike | null = browserStorage()): ClassroomStore {
  if (!storage) return emptyClassroomStore();
  try {
    return migrateClassroomStore(storage.getItem(CLASSROOM_STORAGE_KEY));
  } catch {
    return emptyClassroomStore();
  }
}

export function saveClassroomStore(store: ClassroomStore, storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(CLASSROOM_STORAGE_KEY, JSON.stringify(migrateClassroomStore(store)));
    return true;
  } catch {
    return false;
  }
}
