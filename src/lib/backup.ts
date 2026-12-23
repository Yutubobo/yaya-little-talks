import {
  isSessionRecord,
  loadSessions,
  MAX_SESSIONS,
  SESSIONS_STORAGE_KEY,
  SESSIONS_VERSION,
} from './sessions.ts';
import type { SessionRecord } from './sessions.ts';
import { GUIDED_LESSON_STORAGE_KEY, migrateGuidedLessonProgress, type GuidedLessonProgress } from './guidedLesson.ts';
import { COURSE_LIBRARY_STORAGE_KEY, migrateCourseLibrary, validateCoursePackage, type CourseLibrary } from './coursePackage.ts';
import { JSON_MAX_NESTING_DEPTH, jsonDepthWithinLimit } from './jsonDepth.ts';
import { CLASSROOM_STORAGE_KEY, migrateClassroomStore, type ClassroomStore } from './classroom.ts';
import { EVIDENCE_STORAGE_KEY, MAX_TOTAL_EVIDENCE_EVENTS, migrateEvidenceLedger, type EvidenceLedger } from './evidence.ts';
import { SAFETY_STORAGE_KEY, migrateSafetyLog, type SafetyLog } from './safety.ts';
import {
  TEACHING_DECISION_STORAGE_KEY,
  migrateTeachingDecisionLog,
  type TeachingDecisionLog,
} from './teachingOrchestrator.ts';
import {
  LESSON_PLAN_HISTORY_STORAGE_KEY,
  MAX_LESSON_PLAN_HISTORY,
  migrateLessonPlanHistory,
  type LessonPlanHistory,
} from './lessonPlanHistory.ts';
import {
  LESSON_PLAN_RUN_STORAGE_KEY,
  MAX_LESSON_PLAN_RUNS,
  migrateLessonPlanRunStore,
  type LessonPlanRunStore,
} from './lessonPlanRun.ts';
import {
  SESSION_REPLAN_USAGE_STORAGE_KEY,
  MAX_REPLAN_USAGE_ENTRIES,
  migrateReplanUsageStore,
  type ReplanUsageStore,
} from './sessionReplanUsage.ts';
import {
  TEXTBOOK_IMPORT_JOBS_STORAGE_KEY,
  validateTextbookImportJobsStore,
  type TextbookImportJobsStore,
} from './textbookImportJobs.ts';
import {
  PARENT_GOAL_STORAGE_KEY,
  migrateParentGoalSelection,
  type ParentGoalSelection,
} from './learningGoal.ts';

export const BACKUP_VERSION = 1 as const;
/** 备份 JSON 导入大小上限：防止误选超大文件卡死页面；真实证据/会话备份通常远小于此。 */
export const BACKUP_IMPORT_MAX_BYTES = 16 * 1024 * 1024;

export function isBackupImportTooLarge(fileSize: number): boolean {
  // 非有限值不是有效 File.size：按超限 fail-closed，避免 Infinity 被当成“未超限”放行。
  return !Number.isFinite(fileSize) || fileSize > BACKUP_IMPORT_MAX_BYTES;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

type JsonObject = Record<string, unknown>;

export interface BackupLearningProfile {
  version: 1;
  cards: JsonObject[];
  currentCardId: string | null;
  recentCardIds: string[];
  sessionCount: number;
  lastLearningAt: string | null;
  [key: string]: unknown;
}

export interface BackupDailyPlanStore {
  version: 1;
  plans: JsonObject[];
  [key: string]: unknown;
}

export interface BackupCurriculum {
  version: 1;
  birthDate: string | null;
  currentUnitId: string;
  records: JsonObject[];
  reviewSentenceIds: string[];
  completedUnitIds: string[];
  totalExposureCount: number;
  milestones: JsonObject;
  lastSelectedSentenceId: string | null;
  [key: string]: unknown;
}

export interface Backup {
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  settings: JsonObject | null;
  learningProfile: BackupLearningProfile;
  dailyPlan: BackupDailyPlanStore;
  curriculum: BackupCurriculum;
  sessions: SessionRecord[];
  guidedLessons?: GuidedLessonProgress;
  courseLibrary?: CourseLibrary;
  classroom?: ClassroomStore;
  evidence?: EvidenceLedger;
  safety?: SafetyLog;
  teachingDecisions?: TeachingDecisionLog;
  lessonPlanHistory?: LessonPlanHistory;
  lessonPlanRuns?: LessonPlanRunStore;
  replanUsage?: ReplanUsageStore;
  textbookImportJobs?: TextbookImportJobsStore;
  parentGoal?: ParentGoalSelection;
}

const SETTINGS_STORAGE_KEY = 'yaya-settings-v1';
const LEARNING_STORAGE_KEY = 'yaya-learning-v1';
const DAILY_PLAN_STORAGE_KEY = 'yaya-daily-plan-v1';
const CURRICULUM_STORAGE_KEY = 'yaya-curriculum-v1';

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function objectValue(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function pathFor(path: string, field: string): string {
  return path ? `${path}.${field}` : field;
}

function required(raw: JsonObject, field: string, path: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(raw, field)) {
    throw new Error(`备份缺少必需字段 ${pathFor(path, field)}。`);
  }
  return raw[field];
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new Error(`备份字段 ${path} 类型错误，应为字符串。`);
  return value;
}

function expectNullableString(value: unknown, path: string): string | null {
  if (value !== null && typeof value !== 'string') {
    throw new Error(`备份字段 ${path} 类型错误，应为字符串或 null。`);
  }
  return value as string | null;
}

function expectNonNegativeInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`备份字段 ${path} 类型错误，应为非负整数。`);
  }
  return value;
}

function expectStringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`备份字段 ${path} 类型错误，应为字符串数组。`);
  }
  return value as string[];
}

function expectObjectArray(value: unknown, path: string): JsonObject[] {
  if (!Array.isArray(value)) throw new Error(`备份字段 ${path} 类型错误，应为数组。`);
  return value.map((item, index) => {
    const object = objectValue(item);
    if (!object) throw new Error(`备份字段 ${path}[${index}] 类型错误，应为对象。`);
    return object;
  });
}

function expectVersion(raw: JsonObject, path: string): void {
  const fieldPath = pathFor(path, 'version');
  const version = required(raw, 'version', path);
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw new Error(`备份字段 ${fieldPath} 类型错误，应为整数版本号。`);
  }
  if (version !== 1) throw new Error(`备份版本不符，仅支持 ${fieldPath}=1。`);
}

function isIsoTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function optionalString(raw: JsonObject, field: string, path: string): void {
  if (Object.prototype.hasOwnProperty.call(raw, field)) expectString(raw[field], pathFor(path, field));
}

function validateSettings(value: unknown): void {
  if (value === null) return;
  const settings = objectValue(value);
  if (!settings) throw new Error('备份字段 settings 类型错误，应为对象或 null。');
  for (const field of ['voice', 'speed', 'ageBand', 'birthDate']) optionalString(settings, field, 'settings');
  if (Object.prototype.hasOwnProperty.call(settings, 'sessionMinutes')) {
    const value = settings.sessionMinutes;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('备份字段 settings.sessionMinutes 类型错误，应为有限数字。');
    }
  }
  if (Object.prototype.hasOwnProperty.call(settings, 'weeklyThemes')) {
    expectStringArray(settings.weeklyThemes, 'settings.weeklyThemes');
  }
  if (Object.prototype.hasOwnProperty.call(settings, 'soundSafetyEnabled') && typeof settings.soundSafetyEnabled !== 'boolean') {
    throw new Error('备份字段 settings.soundSafetyEnabled 类型错误，应为布尔值。');
  }
  if (Object.prototype.hasOwnProperty.call(settings, 'voiceOnlyMode') && typeof settings.voiceOnlyMode !== 'boolean') {
    throw new Error('备份字段 settings.voiceOnlyMode 类型错误，应为布尔值。');
  }
  if (!Object.prototype.hasOwnProperty.call(settings, 'persona')) return;
  const persona = objectValue(settings.persona);
  if (!persona) throw new Error('备份字段 settings.persona 类型错误，应为对象。');
  for (const field of ['id', 'name', 'opening', 'guidance']) optionalString(persona, field, 'settings.persona');
  for (const field of ['schemaVersion', 'version', 'knowledgeVersion']) {
    if (Object.prototype.hasOwnProperty.call(persona, field)) {
      expectNonNegativeInteger(persona[field], `settings.persona.${field}`);
    }
  }
  if (!Object.prototype.hasOwnProperty.call(persona, 'tags')) return;
  const tags = expectObjectArray(persona.tags, 'settings.persona.tags');
  tags.forEach((tag, index) => {
    const path = `settings.persona.tags[${index}]`;
    expectString(required(tag, 'id', path), `${path}.id`);
    expectString(required(tag, 'label', path), `${path}.label`);
    expectNonNegativeInteger(required(tag, 'version', path), `${path}.version`);
  });
}

function validateLearningCard(card: JsonObject, path: string): void {
  for (const field of ['id', 'english', 'chinese']) expectString(required(card, field, path), `${path}.${field}`);
  for (const field of ['phonetic', 'example', 'exampleChinese', 'category', 'lastSeenAt', 'source']) {
    optionalString(card, field, path);
  }
  for (const field of ['aliases', 'facts', 'prompts']) {
    if (Object.prototype.hasOwnProperty.call(card, field)) expectStringArray(card[field], `${path}.${field}`);
  }
  for (const field of ['seenCount', 'practiceCount', 'successCount', 'exposureCount', 'pointAttempts']) {
    if (Object.prototype.hasOwnProperty.call(card, field)) {
      expectNonNegativeInteger(card[field], `${path}.${field}`);
    }
  }
}

function validateLearningProfile(value: unknown): void {
  const profile = objectValue(value);
  if (!profile) throw new Error('备份字段 learningProfile 类型错误，应为对象。');
  expectVersion(profile, 'learningProfile');
  const cards = expectObjectArray(required(profile, 'cards', 'learningProfile'), 'learningProfile.cards');
  cards.forEach((card, index) => validateLearningCard(card, `learningProfile.cards[${index}]`));
  expectNullableString(required(profile, 'currentCardId', 'learningProfile'), 'learningProfile.currentCardId');
  expectStringArray(required(profile, 'recentCardIds', 'learningProfile'), 'learningProfile.recentCardIds');
  expectNonNegativeInteger(required(profile, 'sessionCount', 'learningProfile'), 'learningProfile.sessionCount');
  expectNullableString(required(profile, 'lastLearningAt', 'learningProfile'), 'learningProfile.lastLearningAt');
}

function validateDailyPlan(value: unknown): void {
  const store = objectValue(value);
  if (!store) throw new Error('备份字段 dailyPlan 类型错误，应为对象。');
  expectVersion(store, 'dailyPlan');
  const plans = expectObjectArray(required(store, 'plans', 'dailyPlan'), 'dailyPlan.plans');
  plans.forEach((plan, index) => {
    const path = `dailyPlan.plans[${index}]`;
    expectString(required(plan, 'date', path), `${path}.date`);
    expectString(required(plan, 'scenario', path), `${path}.scenario`);
    const sentences = expectObjectArray(required(plan, 'sentences', path), `${path}.sentences`);
    sentences.forEach((sentence, sentenceIndex) => {
      const sentencePath = `${path}.sentences[${sentenceIndex}]`;
      for (const field of ['id', 'en', 'zh']) {
        expectString(required(sentence, field, sentencePath), `${sentencePath}.${field}`);
      }
      if (typeof required(sentence, 'isNew', sentencePath) !== 'boolean') {
        throw new Error(`备份字段 ${sentencePath}.isNew 类型错误，应为布尔值。`);
      }
      expectNonNegativeInteger(required(sentence, 'usedCount', sentencePath), `${sentencePath}.usedCount`);
    });
    const coreWords = expectObjectArray(required(plan, 'coreWords', path), `${path}.coreWords`);
    coreWords.forEach((word, wordIndex) => {
      const wordPath = `${path}.coreWords[${wordIndex}]`;
      expectString(required(word, 'en', wordPath), `${wordPath}.en`);
      expectString(required(word, 'zh', wordPath), `${wordPath}.zh`);
    });
    if (Object.prototype.hasOwnProperty.call(plan, 'themes')) expectStringArray(plan.themes, `${path}.themes`);
  });
}

function validateCurriculum(value: unknown): void {
  const curriculum = objectValue(value);
  if (!curriculum) throw new Error('备份字段 curriculum 类型错误，应为对象。');
  expectVersion(curriculum, 'curriculum');
  expectNullableString(required(curriculum, 'birthDate', 'curriculum'), 'curriculum.birthDate');
  expectString(required(curriculum, 'currentUnitId', 'curriculum'), 'curriculum.currentUnitId');
  const records = expectObjectArray(required(curriculum, 'records', 'curriculum'), 'curriculum.records');
  records.forEach((record, index) => {
    const path = `curriculum.records[${index}]`;
    for (const field of ['sentenceId', 'en', 'zh']) expectString(required(record, field, path), `${path}.${field}`);
    for (const field of ['exposureCount', 'childRespondedCount']) {
      expectNonNegativeInteger(required(record, field, path), `${path}.${field}`);
    }
    for (const field of ['firstHeardAt', 'lastHeardAt']) {
      expectNullableString(required(record, field, path), `${path}.${field}`);
    }
    expectStringArray(required(record, 'heardDates', path), `${path}.heardDates`);
  });
  expectStringArray(required(curriculum, 'reviewSentenceIds', 'curriculum'), 'curriculum.reviewSentenceIds');
  expectStringArray(required(curriculum, 'completedUnitIds', 'curriculum'), 'curriculum.completedUnitIds');
  expectNonNegativeInteger(required(curriculum, 'totalExposureCount', 'curriculum'), 'curriculum.totalExposureCount');
  const milestones = objectValue(required(curriculum, 'milestones', 'curriculum'));
  if (!milestones) throw new Error('备份字段 curriculum.milestones 类型错误，应为对象。');
  for (const field of ['firstUtteranceAt', 'firstTwoWordUtteranceAt', 'hundredExposuresAt', 'firstUnitCompletedAt']) {
    expectNullableString(required(milestones, field, 'curriculum.milestones'), `curriculum.milestones.${field}`);
  }
  expectNullableString(
    required(curriculum, 'lastSelectedSentenceId', 'curriculum'),
    'curriculum.lastSelectedSentenceId',
  );
}

function validateSessions(value: unknown): void {
  if (!Array.isArray(value)) throw new Error('备份字段 sessions 类型错误，应为会话记录数组。');
  if (value.length > MAX_SESSIONS) throw new Error(`备份字段 sessions 超过 ${MAX_SESSIONS} 条上限。`);
  value.forEach((record, index) => {
    if (!isSessionRecord(record)) {
      throw new Error(`备份字段 sessions[${index}] 的会话记录损坏、缺少字段或字段类型错误。`);
    }
  });
}

function validateGuidedLessons(value: unknown): void {
  const progress = objectValue(value);
  if (!progress) throw new Error('备份字段 guidedLessons 类型错误，应为对象。');
  expectVersion(progress, 'guidedLessons');
  expectStringArray(required(progress, 'completedUnitIds', 'guidedLessons'), 'guidedLessons.completedUnitIds');
  expectNonNegativeInteger(required(progress, 'sessionCount', 'guidedLessons'), 'guidedLessons.sessionCount');
  if (required(progress, 'lastPlayedAt', 'guidedLessons') !== null) {
    const playedAt = expectString(progress.lastPlayedAt, 'guidedLessons.lastPlayedAt');
    if (!isIsoTimestamp(playedAt)) throw new Error('备份字段 guidedLessons.lastPlayedAt 必须是有效的 ISO 时间字符串。');
  }
  const summary = progress.lastSummary;
  if (summary === null) return;
  const raw = objectValue(summary);
  if (!raw) throw new Error('备份字段 guidedLessons.lastSummary 类型错误，应为对象或 null。');
  expectString(required(raw, 'unitId', 'guidedLessons.lastSummary'), 'guidedLessons.lastSummary.unitId');
  for (const field of ['targetCount', 'independentCount', 'supportedCount', 'totalAttempts']) {
    expectNonNegativeInteger(required(raw, field, 'guidedLessons.lastSummary'), `guidedLessons.lastSummary.${field}`);
  }
  if (typeof required(raw, 'finished', 'guidedLessons.lastSummary') !== 'boolean') {
    throw new Error('备份字段 guidedLessons.lastSummary.finished 类型错误，应为布尔值。');
  }
}

function validateCourseLibraryBackup(value: unknown): void {
  const library = objectValue(value);
  if (!library) throw new Error('备份字段 courseLibrary 类型错误，应为对象。');
  expectVersion(library, 'courseLibrary');
  expectString(required(library, 'activeId', 'courseLibrary'), 'courseLibrary.activeId');
  const imported = required(library, 'imported', 'courseLibrary');
  if (!Array.isArray(imported) || imported.length > 6) throw new Error('备份字段 courseLibrary.imported 类型错误，应为不超过 6 项的数组。');
  imported.forEach((item, index) => {
    const validation = validateCoursePackage(item);
    if (!validation.package) throw new Error(`备份字段 courseLibrary.imported[${index}] 校验失败：${validation.errors[0] || '课程包无效'}`);
  });
}

function validateClassroomBackup(value: unknown): void {
  const store = objectValue(value);
  if (!store) throw new Error('备份字段 classroom 类型错误，应为对象。');
  expectVersion(store, 'classroom');
  const progresses = required(store, 'progresses', 'classroom');
  if (!Array.isArray(progresses) || progresses.length > 8) throw new Error('备份字段 classroom.progresses 类型错误，应为不超过 8 项的数组。');
  progresses.forEach((item, index) => {
    const path = `classroom.progresses[${index}]`;
    const progress = objectValue(item);
    if (!progress) throw new Error(`备份字段 ${path} 类型错误，应为对象。`);
    expectString(required(progress, 'packageId', path), `${path}.packageId`);
    expectNonNegativeInteger(required(progress, 'packageRevision', path), `${path}.packageRevision`);
    expectNullableString(required(progress, 'activeKey', path), `${path}.activeKey`);
    const activities = objectValue(required(progress, 'activities', path));
    if (!activities) throw new Error(`备份字段 ${path}.activities 类型错误，应为对象。`);
  });
}

function validateEvidenceBackup(value: unknown): void {
  const ledger = objectValue(value);
  if (!ledger) throw new Error('备份字段 evidence 类型错误，应为对象。');
  expectVersion(ledger, 'evidence');
  expectNonNegativeInteger(required(ledger, 'nextSeq', 'evidence'), 'evidence.nextSeq');
  const events = required(ledger, 'events', 'evidence');
  if (!Array.isArray(events) || events.length > MAX_TOTAL_EVIDENCE_EVENTS) {
    throw new Error(`备份字段 evidence.events 类型错误，应为不超过 ${MAX_TOTAL_EVIDENCE_EVENTS} 项的数组。`);
  }
  events.forEach((item, index) => {
    const event = objectValue(item);
    if (!event || typeof event.id !== 'string' || typeof event.at !== 'string' || typeof event.kind !== 'string' || typeof event.context !== 'string') {
      throw new Error(`备份字段 evidence.events[${index}] 类型错误。`);
    }
  });
}

function validateSafetyBackup(value: unknown): void {
  const log = objectValue(value);
  if (!log) throw new Error('备份字段 safety 类型错误，应为对象。');
  expectVersion(log, 'safety');
  expectNonNegativeInteger(required(log, 'nextSeq', 'safety'), 'safety.nextSeq');
  const events = required(log, 'events', 'safety');
  if (!Array.isArray(events) || events.length > 60) throw new Error('备份字段 safety.events 类型错误，应为不超过 60 项的数组。');
  events.forEach((item, index) => {
    const event = objectValue(item);
    if (!event || typeof event.id !== 'string' || typeof event.at !== 'string' || typeof event.kind !== 'string') {
      throw new Error(`备份字段 safety.events[${index}] 类型错误。`);
    }
  });
}

function validateTeachingDecisionsBackup(value: unknown): void {
  const log = objectValue(value);
  if (!log) throw new Error('备份字段 teachingDecisions 类型错误，应为对象。');
  expectVersion(log, 'teachingDecisions');
  expectNonNegativeInteger(required(log, 'nextSeq', 'teachingDecisions'), 'teachingDecisions.nextSeq');
  const entries = required(log, 'entries', 'teachingDecisions');
  if (!Array.isArray(entries) || entries.length > 60) throw new Error('备份字段 teachingDecisions.entries 类型错误，应为不超过 60 项的数组。');
  entries.forEach((item, index) => {
    const entry = objectValue(item);
    const decision = objectValue(entry?.decision);
    if (!entry || typeof entry.id !== 'string' || typeof entry.recordedAt !== 'string' || !decision || typeof decision.action !== 'string') {
      throw new Error(`备份字段 teachingDecisions.entries[${index}] 类型错误。`);
    }
  });
}

function validateLessonPlanHistoryBackup(value: unknown): void {
  const history = objectValue(value);
  if (!history) throw new Error('备份字段 lessonPlanHistory 类型错误，应为对象。');
  if (history.version !== 1) throw new Error('备份字段 lessonPlanHistory 版本不符，应为 1。');
  const plans = history.plans;
  if (!Array.isArray(plans) || plans.length > MAX_LESSON_PLAN_HISTORY) {
    throw new Error(`备份字段 lessonPlanHistory.plans 类型错误，应为不超过 ${MAX_LESSON_PLAN_HISTORY} 项的数组。`);
  }
  plans.forEach((entry, index) => {
    const migrated = migrateLessonPlanHistory({ version: 1, plans: [entry] });
    if (migrated.plans.length !== 1) {
      throw new Error(`备份字段 lessonPlanHistory.plans[${index}] 类型错误或计划无效。`);
    }
  });
}

function validateLessonPlanRunsBackup(value: unknown): void {
  const store = objectValue(value);
  if (!store) throw new Error('备份字段 lessonPlanRuns 类型错误，应为对象。');
  if (store.version !== 1) throw new Error('备份字段 lessonPlanRuns 版本不符，应为 1。');
  const runs = store.runs;
  if (!Array.isArray(runs) || runs.length > MAX_LESSON_PLAN_RUNS) {
    throw new Error(`备份字段 lessonPlanRuns.runs 类型错误，应为不超过 ${MAX_LESSON_PLAN_RUNS} 项的数组。`);
  }
  runs.forEach((run, index) => {
    const migrated = migrateLessonPlanRunStore({ version: 1, runs: [run] });
    if (migrated.runs.length !== 1) {
      throw new Error(`备份字段 lessonPlanRuns.runs[${index}] 类型错误或执行记录无效。`);
    }
  });
}

function validateReplanUsageBackup(value: unknown): void {
  const store = objectValue(value);
  if (!store) throw new Error('备份字段 replanUsage 类型错误，应为对象。');
  if (store.version !== 1) throw new Error('备份字段 replanUsage 版本不符，应为 1。');
  const entries = store.entries;
  if (!Array.isArray(entries) || entries.length > MAX_REPLAN_USAGE_ENTRIES) {
    throw new Error(`备份字段 replanUsage.entries 类型错误，应为不超过 ${MAX_REPLAN_USAGE_ENTRIES} 项的数组。`);
  }
  const migrated = migrateReplanUsageStore({ version: 1, entries });
  if (migrated.entries.length !== entries.length) {
    throw new Error('备份字段 replanUsage.entries 含无效策略使用记录。');
  }
}

function validateTextbookImportJobsBackup(value: unknown): void {
  if (!validateTextbookImportJobsStore(value)) {
    throw new Error('备份字段 textbookImportJobs 类型错误，应为有效的 PDF 导入来源记录（最多 20 条）。');
  }
}

function validateParentGoalBackup(value: unknown): void {
  if (!migrateParentGoalSelection(value)) throw new Error('备份字段 parentGoal 类型错误或不完整。');
}

function validateBackup(value: unknown): Backup {
  const backup = objectValue(value);
  if (!backup) throw new Error('备份内容必须是 JSON 对象。');
  expectVersion(backup, '');
  const exportedAt = expectString(required(backup, 'exportedAt', ''), 'exportedAt');
  if (!isIsoTimestamp(exportedAt)) throw new Error('备份字段 exportedAt 必须是有效的 ISO 时间字符串。');
  validateSettings(required(backup, 'settings', ''));
  validateLearningProfile(required(backup, 'learningProfile', ''));
  validateDailyPlan(required(backup, 'dailyPlan', ''));
  validateCurriculum(required(backup, 'curriculum', ''));
  validateSessions(required(backup, 'sessions', ''));
  if (Object.prototype.hasOwnProperty.call(backup, 'guidedLessons')) validateGuidedLessons(backup.guidedLessons);
  if (Object.prototype.hasOwnProperty.call(backup, 'courseLibrary')) validateCourseLibraryBackup(backup.courseLibrary);
  if (Object.prototype.hasOwnProperty.call(backup, 'classroom')) validateClassroomBackup(backup.classroom);
  if (Object.prototype.hasOwnProperty.call(backup, 'evidence')) validateEvidenceBackup(backup.evidence);
  if (Object.prototype.hasOwnProperty.call(backup, 'safety')) validateSafetyBackup(backup.safety);
  if (Object.prototype.hasOwnProperty.call(backup, 'teachingDecisions')) validateTeachingDecisionsBackup(backup.teachingDecisions);
  if (Object.prototype.hasOwnProperty.call(backup, 'lessonPlanHistory')) validateLessonPlanHistoryBackup(backup.lessonPlanHistory);
  if (Object.prototype.hasOwnProperty.call(backup, 'lessonPlanRuns')) validateLessonPlanRunsBackup(backup.lessonPlanRuns);
  if (Object.prototype.hasOwnProperty.call(backup, 'replanUsage')) validateReplanUsageBackup(backup.replanUsage);
  if (Object.prototype.hasOwnProperty.call(backup, 'textbookImportJobs')) validateTextbookImportJobsBackup(backup.textbookImportJobs);
  if (Object.prototype.hasOwnProperty.call(backup, 'parentGoal')) validateParentGoalBackup(backup.parentGoal);
  return backup as unknown as Backup;
}

function defaultLearningProfile(): BackupLearningProfile {
  return { version: 1, cards: [], currentCardId: null, recentCardIds: [], sessionCount: 0, lastLearningAt: null };
}

function defaultDailyPlan(): BackupDailyPlanStore {
  return { version: 1, plans: [] };
}

function defaultCurriculum(): BackupCurriculum {
  return {
    version: 1,
    birthDate: null,
    currentUnitId: 'unit-23-meals',
    records: [],
    reviewSentenceIds: [],
    completedUnitIds: [],
    totalExposureCount: 0,
    milestones: {
      firstUtteranceAt: null,
      firstTwoWordUtteranceAt: null,
      hundredExposuresAt: null,
      firstUnitCompletedAt: null,
    },
    lastSelectedSentenceId: null,
  };
}

function readJson(storage: StorageLike | null, key: string): unknown {
  if (!storage) return undefined;
  try {
    const value = storage.getItem(key);
    return value === null ? undefined : JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function compatible<T>(value: unknown, fallback: () => T, validate: (value: unknown) => void): T {
  try {
    validate(value);
    return value as T;
  } catch {
    return fallback();
  }
}

function learningForBackup(value: unknown): BackupLearningProfile {
  const raw = objectValue(value);
  if (!raw || raw.version !== 1 || !Array.isArray(raw.cards)) return defaultLearningProfile();
  const candidate = {
    ...raw,
    version: 1,
    cards: raw.cards,
    currentCardId: typeof raw.currentCardId === 'string' || raw.currentCardId === null ? raw.currentCardId : null,
    recentCardIds: Array.isArray(raw.recentCardIds) && raw.recentCardIds.every((id) => typeof id === 'string')
      ? raw.recentCardIds
      : [],
    sessionCount: typeof raw.sessionCount === 'number' && Number.isSafeInteger(raw.sessionCount) && raw.sessionCount >= 0
      ? raw.sessionCount
      : 0,
    lastLearningAt: typeof raw.lastLearningAt === 'string' || raw.lastLearningAt === null ? raw.lastLearningAt : null,
  };
  return compatible(candidate, defaultLearningProfile, validateLearningProfile);
}

export function createBackup(storage: StorageLike | null, now = new Date()): Backup {
  if (Number.isNaN(now.getTime())) throw new Error('导出时间无效，无法创建备份。');
  const rawGuided = readJson(storage, GUIDED_LESSON_STORAGE_KEY);
  const rawCourseLibrary = readJson(storage, COURSE_LIBRARY_STORAGE_KEY);
  const rawClassroom = readJson(storage, CLASSROOM_STORAGE_KEY);
  const rawEvidence = readJson(storage, EVIDENCE_STORAGE_KEY);
  const rawSafety = readJson(storage, SAFETY_STORAGE_KEY);
  const rawTeachingDecisions = readJson(storage, TEACHING_DECISION_STORAGE_KEY);
  const rawLessonPlanHistory = readJson(storage, LESSON_PLAN_HISTORY_STORAGE_KEY);
  const rawLessonPlanRuns = readJson(storage, LESSON_PLAN_RUN_STORAGE_KEY);
  const rawReplanUsage = readJson(storage, SESSION_REPLAN_USAGE_STORAGE_KEY);
  const rawTextbookImportJobs = readJson(storage, TEXTBOOK_IMPORT_JOBS_STORAGE_KEY);
  const rawParentGoal = readJson(storage, PARENT_GOAL_STORAGE_KEY);
  const backup: Backup = {
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    settings: compatible(readJson(storage, SETTINGS_STORAGE_KEY) ?? null, () => null, validateSettings),
    learningProfile: learningForBackup(readJson(storage, LEARNING_STORAGE_KEY)),
    dailyPlan: compatible(readJson(storage, DAILY_PLAN_STORAGE_KEY), defaultDailyPlan, validateDailyPlan),
    curriculum: compatible(readJson(storage, CURRICULUM_STORAGE_KEY), defaultCurriculum, validateCurriculum),
    sessions: loadSessions(storage),
  };
  // 旧版本没有这项数据时保持旧备份形状；存在时随备份一起导出、校验与恢复。
  if (rawGuided !== undefined) backup.guidedLessons = migrateGuidedLessonProgress(rawGuided);
  if (rawCourseLibrary !== undefined) backup.courseLibrary = migrateCourseLibrary(rawCourseLibrary);
  if (rawClassroom !== undefined) backup.classroom = migrateClassroomStore(rawClassroom);
  if (rawEvidence !== undefined) backup.evidence = migrateEvidenceLedger(rawEvidence);
  if (rawSafety !== undefined) backup.safety = migrateSafetyLog(rawSafety);
  if (rawTeachingDecisions !== undefined) backup.teachingDecisions = migrateTeachingDecisionLog(rawTeachingDecisions);
  if (rawLessonPlanHistory !== undefined) backup.lessonPlanHistory = migrateLessonPlanHistory(rawLessonPlanHistory);
  if (rawLessonPlanRuns !== undefined) backup.lessonPlanRuns = migrateLessonPlanRunStore(rawLessonPlanRuns);
  if (rawReplanUsage !== undefined) backup.replanUsage = migrateReplanUsageStore(rawReplanUsage);
  if (rawTextbookImportJobs !== undefined) {
    const jobs = validateTextbookImportJobsStore(rawTextbookImportJobs);
    if (jobs) backup.textbookImportJobs = jobs;
  }
  if (rawParentGoal !== undefined) {
    const parentGoal = migrateParentGoalSelection(rawParentGoal);
    if (parentGoal) backup.parentGoal = parentGoal;
  }
  return backup;
}

function serialized(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    throw new Error('备份包含无法序列化的数据，导入已取消。');
  }
}

export function importAll(json: string | unknown, storage: StorageLike): Backup {
  let value: unknown = json;
  if (typeof json === 'string') {
    if (!jsonDepthWithinLimit(json, JSON_MAX_NESTING_DEPTH)) {
      throw new Error(`备份 JSON 嵌套过深（最多 ${JSON_MAX_NESTING_DEPTH} 层），导入已取消。`);
    }
    try {
      value = JSON.parse(json) as unknown;
    } catch {
      throw new Error('备份 JSON 损坏或格式不正确，无法导入。');
    }
  }
  const backup = validateBackup(value);
  const values: Array<readonly [string, string]> = [
    [SETTINGS_STORAGE_KEY, serialized(backup.settings)],
    [LEARNING_STORAGE_KEY, serialized(backup.learningProfile)],
    [DAILY_PLAN_STORAGE_KEY, serialized(backup.dailyPlan)],
    [CURRICULUM_STORAGE_KEY, serialized(backup.curriculum)],
    [SESSIONS_STORAGE_KEY, serialized({ version: SESSIONS_VERSION, sessions: backup.sessions })],
  ];
  if (backup.guidedLessons) values.push([GUIDED_LESSON_STORAGE_KEY, serialized(backup.guidedLessons)]);
  if (backup.courseLibrary) values.push([COURSE_LIBRARY_STORAGE_KEY, serialized(backup.courseLibrary)]);
  if (backup.classroom) values.push([CLASSROOM_STORAGE_KEY, serialized(backup.classroom)]);
  if (backup.evidence) values.push([EVIDENCE_STORAGE_KEY, serialized(backup.evidence)]);
  if (backup.safety) values.push([SAFETY_STORAGE_KEY, serialized(backup.safety)]);
  if (backup.teachingDecisions) values.push([TEACHING_DECISION_STORAGE_KEY, serialized(backup.teachingDecisions)]);
  if (backup.lessonPlanHistory) values.push([LESSON_PLAN_HISTORY_STORAGE_KEY, serialized(backup.lessonPlanHistory)]);
  if (backup.lessonPlanRuns) values.push([LESSON_PLAN_RUN_STORAGE_KEY, serialized(backup.lessonPlanRuns)]);
  if (backup.replanUsage) values.push([SESSION_REPLAN_USAGE_STORAGE_KEY, serialized(backup.replanUsage)]);
  if (backup.textbookImportJobs) {
    // 写回严格校验后的规范化 store（剥离手改备份可能夹带的 preview/未知字段）。
    const jobs = validateTextbookImportJobsStore(backup.textbookImportJobs);
    if (jobs) values.push([TEXTBOOK_IMPORT_JOBS_STORAGE_KEY, serialized(jobs)]);
  }
  if (backup.parentGoal) values.push([PARENT_GOAL_STORAGE_KEY, serialized(backup.parentGoal)]);
  if (!storage) throw new Error('当前环境无法写入本机存储，导入已取消。');
  // V1.0 备份恢复采用“替换”语义：备份未包含的可选本机记录必须清除，不能残留旧数据。
  const optionalManagedKeys = [
    GUIDED_LESSON_STORAGE_KEY,
    COURSE_LIBRARY_STORAGE_KEY,
    CLASSROOM_STORAGE_KEY,
    EVIDENCE_STORAGE_KEY,
    SAFETY_STORAGE_KEY,
    TEACHING_DECISION_STORAGE_KEY,
    LESSON_PLAN_HISTORY_STORAGE_KEY,
    LESSON_PLAN_RUN_STORAGE_KEY,
    SESSION_REPLAN_USAGE_STORAGE_KEY,
    TEXTBOOK_IMPORT_JOBS_STORAGE_KEY,
    PARENT_GOAL_STORAGE_KEY,
  ];
  const presentKeys = new Set(values.map(([key]) => key));
  const removals = optionalManagedKeys.filter((key) => !presentKeys.has(key));
  const originals = [...values.map(([key]) => key), ...removals].map((key) => [key, storage.getItem(key)] as const);
  const touched: string[] = [];
  try {
    for (const [key, value] of values) {
      storage.setItem(key, value);
      touched.push(key);
    }
    for (const key of removals) {
      if (storage.getItem(key) === null) continue;
      if (typeof storage.removeItem === 'function') {
        storage.removeItem(key);
      } else {
        storage.setItem(key, '');
      }
      touched.push(key);
    }
  } catch (error) {
    let rollbackFailed = false;
    for (const key of [...touched].reverse()) {
      const previous = originals.find(([candidate]) => candidate === key)?.[1] ?? null;
      try {
        if (previous === null) {
          if (typeof storage.removeItem === 'function') storage.removeItem(key);
          else storage.setItem(key, '');
        } else {
          storage.setItem(key, previous);
        }
      } catch {
        rollbackFailed = true;
      }
    }
    if (rollbackFailed) throw new Error('本机存储写入失败，部分数据回滚失败；请勿继续使用并检查浏览器存储。', { cause: error });
    throw new Error('本机存储写入失败，已回滚到导入前状态。', { cause: error });
  }
  // 通知同页家长面板刷新本机来源记录等只读列表（storage 事件只在其他标签页触发）。
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('yaya-backup-restored'));
    }
  } catch {
    // 通知失败不影响已完成的备份恢复。
  }
  return backup;
}

export function exportAll(storage: StorageLike | null = browserStorage(), now = new Date()): string {
  const backup = createBackup(storage, now);
  const json = JSON.stringify(backup, null, 2);
  if (typeof document === 'undefined'
    || typeof Blob === 'undefined'
    || typeof URL === 'undefined'
    || typeof URL.createObjectURL !== 'function') return json;

  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = `yaya-backup-${backup.exportedAt.slice(0, 10)}.json`;
    link.style.display = 'none';
    document.body?.appendChild(link);
    link.click();
    link.remove();
  } finally {
    if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
  }
  return json;
}
