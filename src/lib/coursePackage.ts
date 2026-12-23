import { countEnglishWords } from './ageProfile.ts';
import { loadBookManifest, type BookEntry } from './books.ts';
import { POINT_GAME_POOL } from './pointGame.ts';
import { JSON_MAX_NESTING_DEPTH, jsonDepthWithinLimit } from './jsonDepth.ts';

export const COURSE_PACKAGE_FORMAT = 'yaya-course-package' as const;
export const COURSE_PACKAGE_VERSION = 1 as const;
export const COURSE_LIBRARY_STORAGE_KEY = 'yaya-course-library-v1';
export const COURSE_LIBRARY_VERSION = 1 as const;
export const BUILTIN_COURSE_ID = 'yaya-starter-23-36';
export const MAX_IMPORTED_COURSES = 6;
/** 课程包 JSON 导入大小上限：防止单文件/超大 JSON 卡死页面（仅本机导入，不是安全边界）。 */
export const COURSE_PACKAGE_IMPORT_MAX_BYTES = 2 * 1024 * 1024;

export type CourseLicenseKind = 'project-owned' | 'cc-by-4.0' | 'cc-by-sa-4.0' | 'cc0-1.0';

export interface CourseLicense {
  kind: CourseLicenseKind;
  name: string;
  url: string | null;
  attribution: string;
  holder?: string;
  source?: string;
}

export interface CourseCredit {
  title: string;
  attribution: string;
  source: string;
  license: string;
  licenseUrl: string;
}

export interface CourseAgeRange {
  minMonths: number;
  maxMonths: number;
}

export const MAX_COURSE_ACTIVITY_SOURCE_REFS = 24;

/**
 * 活动级来源引用（C-2）：PDF 页级 chunk + 行/字符范围 + quoteHash。
 * 只允许来自本机教材导入的受控元数据；不包含原文/原件。没有此字段的旧课程包保持有效。
 */
export interface CourseSourceRef {
  documentId: string;
  chunkId: string;
  page?: number;
  lineStart?: number;
  lineEnd?: number;
  /** 0-based，包含起始。 */
  charStart?: number;
  /** 0-based，不包含结束（半开区间）。 */
  charEnd?: number;
  quoteHash: string;
}

export interface CourseLiveActivity {
  id: string;
  type: 'live_dialogue';
  title: string;
  sentences: Array<{ id: string; en: string; zh: string }>;
  sourceRefs?: CourseSourceRef[];
}

export interface CourseGuidedWordTarget {
  optionId: string;
  modelEn: string;
  modelZh: string;
}

export interface CourseGuidedWordsActivity {
  id: string;
  type: 'guided_words';
  title: string;
  targets: CourseGuidedWordTarget[];
  sourceRefs?: CourseSourceRef[];
}

export interface CourseReadingChoice {
  id: string;
  labelEn: string;
  labelZh: string;
  emoji?: string;
}

export interface CourseReadingPrompt {
  bookSlug: string;
  pageIndex: number;
  promptEn: string;
  promptZh: string;
  choices: CourseReadingChoice[];
  correctChoiceId: string;
}

export interface CourseGuidedReadingActivity {
  id: string;
  type: 'guided_reading';
  title: string;
  prompts: CourseReadingPrompt[];
  sourceRefs?: CourseSourceRef[];
}

export type CourseActivity = CourseLiveActivity | CourseGuidedWordsActivity | CourseGuidedReadingActivity;

export interface CourseLesson {
  id: string;
  title: string;
  activities: CourseActivity[];
}

export interface CourseUnit {
  id: string;
  title: string;
  ageMonths?: CourseAgeRange;
  lessons: CourseLesson[];
}

export interface CoursePackage {
  format: typeof COURSE_PACKAGE_FORMAT;
  version: typeof COURSE_PACKAGE_VERSION;
  id: string;
  revision: number;
  title: string;
  description: string;
  language: 'en-zh';
  ageMonths: CourseAgeRange;
  license: CourseLicense;
  credits: CourseCredit[];
  units: CourseUnit[];
}

export interface CoursePackageValidation {
  package: CoursePackage | null;
  errors: string[];
  warnings: string[];
}

export interface CourseLibrary {
  version: typeof COURSE_LIBRARY_VERSION;
  activeId: string;
  imported: CoursePackage[];
}

export interface CourseContext {
  source: 'builtin' | 'local';
  packageId: string;
  revision: number;
  activityKey: string;
  // 仅本机导入的课程包需要携带完整信封；服务端会重新校验，内置课程只接受目录 ID。
  package?: CoursePackage;
}

export interface CourseActivityRef {
  key: string;
  packageId: string;
  revision: number;
  unitId: string;
  unitIndex: number;
  unitTitle: string;
  minMonths: number;
  maxMonths: number;
  lessonId: string;
  lessonIndex: number;
  lessonTitle: string;
  activity: CourseActivity;
  activityIndex: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const LICENSE_RULES: Record<CourseLicenseKind, { label: string; url: string | null; name: string }> = {
  'project-owned': { label: '项目方自有内容', url: null, name: '项目方自有内容' },
  'cc-by-4.0': { label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', name: 'Creative Commons Attribution 4.0' },
  'cc-by-sa-4.0': { label: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/', name: 'Creative Commons Attribution ShareAlike 4.0' },
  'cc0-1.0': { label: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/', name: 'Creative Commons Zero 1.0' },
};

const PACKAGE_ID = /^[a-z][a-z0-9-]{2,47}$/;
const ITEM_ID = /^[a-z0-9][a-z0-9-]{1,79}$/;
const ENGLISH_SENTENCE = /^[A-Za-z][A-Za-z'’ ,.!?-]*$/;
const OPTION_IDS = new Set(POINT_GAME_POOL.map((item) => item.id));

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function validSentence(value: string): boolean {
  const words = countEnglishWords(value);
  return Boolean(value) && value.length <= 80 && ENGLISH_SENTENCE.test(value) && words >= 1 && words <= 5;
}

function validUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateLicense(raw: unknown, path: string, errors: string[]): CourseLicense | null {
  const value = objectValue(raw);
  if (!value) {
    errors.push(`${path}：缺少许可信息。`);
    return null;
  }
  const kind = text(value.kind, 30) as CourseLicenseKind;
  const rule = LICENSE_RULES[kind];
  if (!rule) {
    errors.push(`${path}.kind：只支持 project-owned、cc-by-4.0、cc-by-sa-4.0 或 cc0-1.0。`);
    return null;
  }
  const attribution = text(value.attribution, 260);
  const holder = text(value.holder, 120);
  const source = text(value.source, 500);
  if (!attribution) errors.push(`${path}.attribution：必须署名。`);
  if (kind === 'project-owned' && !holder) errors.push(`${path}.holder：自有内容必须声明权利人。`);
  const expectedUrl = rule.url;
  const suppliedUrl = text(value.url, 500) || null;
  if (expectedUrl && suppliedUrl !== expectedUrl) errors.push(`${path}.url：${rule.label} 必须使用标准许可链接。`);
  if (!expectedUrl && suppliedUrl && !validUrl(suppliedUrl)) errors.push(`${path}.url：必须为空或 HTTPS 链接。`);
  if (source && !validUrl(source)) errors.push(`${path}.source：来源必须是 HTTPS 链接。`);
  if (errors.length) return null;
  return {
    kind,
    name: rule.name,
    url: expectedUrl || suppliedUrl,
    attribution,
    ...(holder ? { holder } : {}),
    ...(source ? { source } : {}),
  };
}

function validateCredit(raw: unknown, index: number, errors: string[]): CourseCredit | null {
  const path = `credits[${index}]`;
  const value = objectValue(raw);
  if (!value) {
    errors.push(`${path}：应为对象。`);
    return null;
  }
  const title = text(value.title, 120);
  const attribution = text(value.attribution, 300);
  const source = text(value.source, 500);
  const rawLicense = text(value.license, 30);
  const licenseAliases: Record<string, CourseLicenseKind> = {
    'CC BY 4.0': 'cc-by-4.0',
    'CC BY-SA 4.0': 'cc-by-sa-4.0',
    'CC0 1.0': 'cc0-1.0',
  };
  const license = licenseAliases[rawLicense] || rawLicense;
  const licenseUrl = text(value.licenseUrl, 500);
  const rule = LICENSE_RULES[license as CourseLicenseKind];
  if (!title) errors.push(`${path}.title：不能为空。`);
  if (!attribution) errors.push(`${path}.attribution：必须保留署名。`);
  if (!validUrl(source)) errors.push(`${path}.source：来源必须是 HTTPS 链接。`);
  if (!rule || license === 'project-owned') errors.push(`${path}.license：第三方素材须声明开放许可。`);
  if (!rule || rule.url !== licenseUrl) errors.push(`${path}.licenseUrl：与许可不匹配。`);
  if (/[\u0000-\u001f]/.test(String(value.attribution || ''))) errors.push(`${path}.attribution：包含控制字符。`);
  if (!title || !attribution || !rule || license === 'project-owned' || rule.url !== licenseUrl || !validUrl(source)) return null;
  return { title, attribution, source, license: rule.label, licenseUrl };
}

function validateChoice(raw: unknown, path: string, errors: string[]): CourseReadingChoice | null {
  const value = objectValue(raw);
  if (!value) {
    errors.push(`${path}：应为对象。`);
    return null;
  }
  const id = text(value.id, 40);
  const labelEn = text(value.labelEn, 40);
  const labelZh = text(value.labelZh, 40);
  const emoji = text(value.emoji, 12);
  if (!ITEM_ID.test(id)) errors.push(`${path}.id：必须是小写字母、数字和连字符组成的稳定 ID。`);
  if (!labelEn || !labelZh) errors.push(`${path}：必须同时提供 labelEn 和 labelZh。`);
  if (!id || !labelEn || !labelZh) return null;
  return { id, labelEn, labelZh, ...(emoji ? { emoji } : {}) };
}

function validateSourceRefs(raw: unknown, path: string, errors: string[]): CourseSourceRef[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_COURSE_ACTIVITY_SOURCE_REFS) {
    errors.push(`${path}：如有来源，需要 1–${MAX_COURSE_ACTIVITY_SOURCE_REFS} 项。`);
    return undefined;
  }
  const refs: CourseSourceRef[] = [];
  raw.slice(0, MAX_COURSE_ACTIVITY_SOURCE_REFS).forEach((item, index) => {
    const refPath = `${path}[${index}]`;
    const entry = objectValue(item);
    if (!entry) {
      errors.push(`${refPath}：应为对象。`);
      return;
    }
    const documentId = text(entry.documentId, 240);
    const chunkId = text(entry.chunkId, 160);
    const quoteHash = text(entry.quoteHash, 100);
    if (!documentId || !chunkId || !quoteHash) {
      errors.push(`${refPath}：documentId、chunkId、quoteHash 不能为空。`);
      return;
    }
    const page = entry.page;
    if (page !== undefined && (!Number.isInteger(page) || (page as number) < 1 || (page as number) > 10_000)) {
      errors.push(`${refPath}.page：须为 1–10000 的整数。`);
      return;
    }
    const lineStart = entry.lineStart;
    const lineEnd = entry.lineEnd;
    if ((lineStart !== undefined || lineEnd !== undefined)
      && (!Number.isInteger(lineStart) || !Number.isInteger(lineEnd) || (lineStart as number) < 1 || (lineEnd as number) < (lineStart as number))) {
      errors.push(`${refPath}：lineStart/lineEnd 须为有效的 1-based 行范围。`);
      return;
    }
    const charStart = entry.charStart;
    const charEnd = entry.charEnd;
    if ((charStart !== undefined || charEnd !== undefined)
      && (!Number.isInteger(charStart) || !Number.isInteger(charEnd) || (charStart as number) < 0 || (charEnd as number) < (charStart as number))) {
      errors.push(`${refPath}：charStart/charEnd 须为有效的 0-based 半开区间。`);
      return;
    }
    refs.push({
      documentId,
      chunkId,
      quoteHash,
      ...(page !== undefined ? { page: page as number } : {}),
      ...(lineStart !== undefined ? { lineStart: lineStart as number, lineEnd: lineEnd as number } : {}),
      ...(charStart !== undefined ? { charStart: charStart as number, charEnd: charEnd as number } : {}),
    });
  });
  if (refs.length !== raw.length) return undefined;
  const keys = new Set(refs.map((ref) => `${ref.documentId}|${ref.chunkId}|${ref.page ?? ''}|${ref.quoteHash}`));
  if (keys.size !== refs.length) {
    errors.push(`${path}：来源引用不能重复。`);
    return undefined;
  }
  return refs;
}

function validateActivity(
  raw: unknown,
  path: string,
  books: readonly BookEntry[],
  credits: readonly CourseCredit[],
  errors: string[],
  warnings: string[],
): CourseActivity | null {
  const value = objectValue(raw);
  if (!value) {
    errors.push(`${path}：活动应为对象。`);
    return null;
  }
  const id = text(value.id, 80);
  const title = text(value.title, 100);
  const type = text(value.type, 30);
  if (!ITEM_ID.test(id)) errors.push(`${path}.id：必须是小写字母、数字和连字符组成的稳定 ID。`);
  if (!title) errors.push(`${path}.title：不能为空。`);
  if (!id || !title) return null;
  const sourceRefs = validateSourceRefs(value.sourceRefs, `${path}.sourceRefs`, errors);

  if (type === 'live_dialogue') {
    const rawSentences = Array.isArray(value.sentences) ? value.sentences : [];
    if (rawSentences.length < 1 || rawSentences.length > 12) errors.push(`${path}.sentences：需要 1–12 句。`);
    const ids = new Set<string>();
    const sentences: Array<{ id: string; en: string; zh: string }> = [];
    rawSentences.slice(0, 12).forEach((item, index) => {
      const sentencePath = `${path}.sentences[${index}]`;
      const entry = objectValue(item);
      if (!entry) {
        errors.push(`${sentencePath}：应为对象。`);
        return;
      }
      const sentenceId = text(entry.id, 80);
      const en = text(entry.en, 80);
      const zh = text(entry.zh, 80);
      if (!ITEM_ID.test(sentenceId) || ids.has(sentenceId)) errors.push(`${sentencePath}.id：ID 必须唯一且稳定。`);
      if (!validSentence(en)) errors.push(`${sentencePath}.en：英文需为 1–5 个词的一句话。`);
      if (!zh) errors.push(`${sentencePath}.zh：必须提供中文释义。`);
      if (ids.has(sentenceId)) return;
      ids.add(sentenceId);
      if (ITEM_ID.test(sentenceId) && validSentence(en) && zh) sentences.push({ id: sentenceId, en, zh });
    });
    if (sentences.length < 1 || errors.length) return null;
    warnings.push(`${path}：实时活动中的问句与词长仍会按孩子实际月龄再次过滤。`);
    return { id, type, title, sentences, ...(sourceRefs ? { sourceRefs } : {}) };
  }

  if (type === 'guided_words') {
    const rawTargets = Array.isArray(value.targets) ? value.targets : [];
    if (rawTargets.length < 3 || rawTargets.length > 6) errors.push(`${path}.targets：需要 3–6 个目标词。`);
    const options = new Set<string>();
    const targets: CourseGuidedWordTarget[] = [];
    rawTargets.slice(0, 6).forEach((item, index) => {
      const targetPath = `${path}.targets[${index}]`;
      const entry = objectValue(item);
      if (!entry) {
        errors.push(`${targetPath}：应为对象。`);
        return;
      }
      const optionId = text(entry.optionId, 40);
      const modelEn = text(entry.modelEn, 80);
      const modelZh = text(entry.modelZh, 80);
      if (!OPTION_IDS.has(optionId)) errors.push(`${targetPath}.optionId：不在内置点图词库中。`);
      if (options.has(optionId)) errors.push(`${targetPath}.optionId：目标词重复。`);
      if (!validSentence(modelEn)) errors.push(`${targetPath}.modelEn：英文需为 1–5 个词的一句话。`);
      if (!modelZh) errors.push(`${targetPath}.modelZh：必须提供中文。`);
      if (!OPTION_IDS.has(optionId) || options.has(optionId) || !validSentence(modelEn) || !modelZh) return;
      options.add(optionId);
      targets.push({ optionId, modelEn, modelZh });
    });
    if (targets.length < 3 || errors.length) return null;
    return { id, type, title, targets, ...(sourceRefs ? { sourceRefs } : {}) };
  }

  if (type === 'guided_reading') {
    const rawPrompts = Array.isArray(value.prompts) ? value.prompts : [];
    if (rawPrompts.length < 1 || rawPrompts.length > 8) errors.push(`${path}.prompts：需要 1–8 个共读任务。`);
    const seenPages = new Set<string>();
    const prompts: CourseReadingPrompt[] = [];
    rawPrompts.slice(0, 8).forEach((item, index) => {
      const promptPath = `${path}.prompts[${index}]`;
      const entry = objectValue(item);
      if (!entry) {
        errors.push(`${promptPath}：应为对象。`);
        return;
      }
      const bookSlug = text(entry.bookSlug, 80);
      const pageIndex = entry.pageIndex;
      const promptEn = text(entry.promptEn, 140);
      const promptZh = text(entry.promptZh, 80);
      const book = books.find((candidate) => candidate.slug === bookSlug);
      const page = book && typeof pageIndex === 'number' && Number.isInteger(pageIndex) ? book.pages[pageIndex] : null;
      if (!book || !page) errors.push(`${promptPath}：bookSlug 或 pageIndex 不在随包授权绘本中。`);
      const pageKey = `${bookSlug}:${String(pageIndex)}`;
      if (seenPages.has(pageKey)) errors.push(`${promptPath}：同一活动不能重复引用同一页。`);
      const promptWords = countEnglishWords(promptEn);
      if (!promptEn || promptWords < 1 || promptWords > 12 || promptEn.length > 140 || /[\u0000-\u001f]/.test(promptEn)) {
        errors.push(`${promptPath}.promptEn：需要 1–12 个英文词，且不含控制字符。`);
      }
      if (!promptZh) errors.push(`${promptPath}.promptZh：必须提供中文。`);
      const rawChoices = Array.isArray(entry.choices) ? entry.choices : [];
      if (rawChoices.length < 2 || rawChoices.length > 4) errors.push(`${promptPath}.choices：需要 2–4 个选项。`);
      const choices = rawChoices.slice(0, 4).map((choice, choiceIndex) => validateChoice(choice, `${promptPath}.choices[${choiceIndex}]`, errors)).filter((choice): choice is CourseReadingChoice => Boolean(choice));
      if (new Set(choices.map((choice) => choice.id)).size !== choices.length) errors.push(`${promptPath}.choices：选项 ID 必须唯一。`);
      const correctChoiceId = text(entry.correctChoiceId, 40);
      if (!choices.some((choice) => choice.id === correctChoiceId)) errors.push(`${promptPath}.correctChoiceId：必须指向一个选项。`);
      if (book && page && seenPages.has(pageKey) === false && promptEn && promptZh && choices.length >= 2 && choices.some((choice) => choice.id === correctChoiceId)) {
        const credit = credits.find((item) => item.source === book.source || item.title === book.title);
        if (!credit) errors.push(`${promptPath}：引用《${book.title}》必须在 credits 保留其署名、来源和许可。`);
        else if (credit.license !== book.license || credit.licenseUrl !== book.licenseUrl) errors.push(`${promptPath}：credits 中《${book.title}》的许可与随包绘本不一致。`);
        seenPages.add(pageKey);
        prompts.push({ bookSlug, pageIndex: pageIndex as number, promptEn, promptZh, choices, correctChoiceId });
      }
    });
    if (prompts.length < 1 || errors.length) return null;
    return { id, type, title, prompts, ...(sourceRefs ? { sourceRefs } : {}) };
  }

  errors.push(`${path}.type：只支持 live_dialogue、guided_words 或 guided_reading。`);
  return null;
}

export function validateCoursePackage(raw: unknown, books: readonly BookEntry[] = loadBookManifest().books): CoursePackageValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const value = objectValue(raw);
  if (!value) return { package: null, errors: ['课程包必须是 JSON 对象。'], warnings };
  if (value.format !== COURSE_PACKAGE_FORMAT) errors.push('format：必须是 yaya-course-package。');
  if (value.version !== COURSE_PACKAGE_VERSION) errors.push('version：仅支持课程包版本 1。');
  const id = text(value.id, 48);
  if (!PACKAGE_ID.test(id)) errors.push('id：须为 3–48 位小写字母/数字/连字符。');
  const revision = value.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || revision > 100_000) errors.push('revision：必须是 1–100000 的整数。');
  const title = text(value.title, 100);
  if (!title) errors.push('title：不能为空。');
  if (value.language !== 'en-zh') errors.push('language：目前只支持 en-zh。');
  const age = objectValue(value.ageMonths);
  const minMonths = age?.minMonths;
  const maxMonths = age?.maxMonths;
  if (typeof minMonths !== 'number' || typeof maxMonths !== 'number' || !Number.isInteger(minMonths) || !Number.isInteger(maxMonths) || minMonths < 23 || maxMonths > 36 || minMonths > maxMonths) {
    errors.push('ageMonths：须为 23–36 个月内的整数区间，且 min 不大于 max。');
  }
  const license = validateLicense(value.license, 'license', errors);
  const credits: CourseCredit[] = [];
  const rawCredits = Array.isArray(value.credits) ? value.credits : [];
  if (rawCredits.length > 20) errors.push('credits：最多 20 条署名。');
  rawCredits.slice(0, 20).forEach((credit, index) => {
    const normalized = validateCredit(credit, index, errors);
    if (normalized) credits.push(normalized);
  });
  const units: CourseUnit[] = [];
  const rawUnits = Array.isArray(value.units) ? value.units : [];
  if (rawUnits.length < 1 || rawUnits.length > 16) errors.push('units：课程包需要 1–16 个单元。');
  const unitIds = new Set<string>();
  rawUnits.slice(0, 16).forEach((rawUnit, unitIndex) => {
    const unitPath = `units[${unitIndex}]`;
    const unit = objectValue(rawUnit);
    if (!unit) {
      errors.push(`${unitPath}：应为对象。`);
      return;
    }
    const unitId = text(unit.id, 80);
    const unitTitle = text(unit.title, 100);
    let unitAge: CourseAgeRange | undefined;
    if (unit.ageMonths !== undefined) {
      const rawAge = objectValue(unit.ageMonths);
      const unitMin = rawAge?.minMonths;
      const unitMax = rawAge?.maxMonths;
      if (!rawAge || typeof unitMin !== 'number' || typeof unitMax !== 'number' || !Number.isInteger(unitMin) || !Number.isInteger(unitMax)
        || unitMin < 23 || unitMax > 36 || unitMin > unitMax
        || (typeof minMonths === 'number' && unitMin < minMonths) || (typeof maxMonths === 'number' && unitMax > maxMonths)) {
        errors.push(`${unitPath}.ageMonths：须为课程包年龄范围内的整数区间。`);
      } else {
        unitAge = { minMonths: unitMin, maxMonths: unitMax };
      }
    }
    if (!ITEM_ID.test(unitId) || unitIds.has(unitId)) errors.push(`${unitPath}.id：必须唯一且由小写字母、数字、连字符组成。`);
    if (!unitTitle) errors.push(`${unitPath}.title：不能为空。`);
    if (!ITEM_ID.test(unitId) || unitIds.has(unitId) || !unitTitle) return;
    unitIds.add(unitId);
    const rawLessons = Array.isArray(unit.lessons) ? unit.lessons : [];
    if (rawLessons.length < 1 || rawLessons.length > 8) errors.push(`${unitPath}.lessons：需要 1–8 课。`);
    const lessonIds = new Set<string>();
    const lessons: CourseLesson[] = [];
    rawLessons.slice(0, 8).forEach((rawLesson, lessonIndex) => {
      const lessonPath = `${unitPath}.lessons[${lessonIndex}]`;
      const lesson = objectValue(rawLesson);
      if (!lesson) {
        errors.push(`${lessonPath}：应为对象。`);
        return;
      }
      const lessonId = text(lesson.id, 80);
      const lessonTitle = text(lesson.title, 100);
      if (!ITEM_ID.test(lessonId) || lessonIds.has(lessonId)) errors.push(`${lessonPath}.id：课 ID 必须在单元内唯一。`);
      if (!lessonTitle) errors.push(`${lessonPath}.title：不能为空。`);
      if (!ITEM_ID.test(lessonId) || lessonIds.has(lessonId) || !lessonTitle) return;
      lessonIds.add(lessonId);
      const rawActivities = Array.isArray(lesson.activities) ? lesson.activities : [];
      if (rawActivities.length < 1 || rawActivities.length > 12) errors.push(`${lessonPath}.activities：需要 1–12 个活动。`);
      const activityIds = new Set<string>();
      const activities: CourseActivity[] = [];
      rawActivities.slice(0, 12).forEach((rawActivity, activityIndex) => {
        const activityPath = `${lessonPath}.activities[${activityIndex}]`;
        const activityId = objectValue(rawActivity)?.id;
        if (typeof activityId === 'string' && activityIds.has(activityId)) {
          errors.push(`${activityPath}.id：活动 ID 在课内必须唯一。`);
          return;
        }
        const before = errors.length;
        const activity = validateActivity(rawActivity, activityPath, books, credits, errors, warnings);
        if (activity) {
          activityIds.add(activity.id);
          if (errors.length === before) activities.push(activity);
        }
      });
      if (activities.length !== rawActivities.length || activities.length < 1) return;
      lessons.push({ id: lessonId, title: lessonTitle, activities });
    });
    if (lessons.length !== rawLessons.length || lessons.length < 1) return;
    units.push({ id: unitId, title: unitTitle, ...(unitAge ? { ageMonths: unitAge } : {}), lessons });
  });
  if (errors.length || !license || units.length !== rawUnits.length || units.length < 1) {
    return { package: null, errors: errors.length ? errors : ['课程包未通过许可或结构校验。'], warnings };
  }
  return {
    package: {
      format: COURSE_PACKAGE_FORMAT,
      version: COURSE_PACKAGE_VERSION,
      id,
      revision: revision as number,
      title,
      description: text(value.description, 400),
      language: 'en-zh',
      ageMonths: { minMonths: minMonths as number, maxMonths: maxMonths as number },
      license,
      credits,
      units,
    },
    errors: [],
    warnings,
  };
}

export function parseCoursePackage(json: string, books: readonly BookEntry[] = loadBookManifest().books): CoursePackageValidation {
  if (json.length > COURSE_PACKAGE_IMPORT_MAX_BYTES) {
    return { package: null, errors: ['课程包文件过大：最多 2 MB。'], warnings: [] };
  }
  if (!jsonDepthWithinLimit(json, JSON_MAX_NESTING_DEPTH)) {
    return { package: null, errors: [`课程包 JSON 嵌套过深（最多 ${JSON_MAX_NESTING_DEPTH} 层）。`], warnings: [] };
  }
  try {
    return validateCoursePackage(JSON.parse(json) as unknown, books);
  } catch {
    return { package: null, errors: ['课程包不是有效的 JSON。'], warnings: [] };
  }
}

export function courseActivityKey(ref: Pick<CourseActivityRef, 'unitId' | 'lessonId' | 'activity'>): string {
  return `${ref.unitId}::${ref.lessonId}::${ref.activity.id}`;
}

export function flattenCourseActivities(coursePackage: CoursePackage): CourseActivityRef[] {
  const references: CourseActivityRef[] = [];
  coursePackage.units.forEach((unit, unitIndex) => {
    unit.lessons.forEach((lesson, lessonIndex) => {
      lesson.activities.forEach((activity, activityIndex) => {
        references.push({
          key: courseActivityKey({ unitId: unit.id, lessonId: lesson.id, activity }),
          packageId: coursePackage.id,
          revision: coursePackage.revision,
          unitId: unit.id,
          unitIndex,
          unitTitle: unit.title,
          minMonths: unit.ageMonths?.minMonths ?? coursePackage.ageMonths.minMonths,
          maxMonths: unit.ageMonths?.maxMonths ?? coursePackage.ageMonths.maxMonths,
          lessonId: lesson.id,
          lessonIndex,
          lessonTitle: lesson.title,
          activity,
          activityIndex,
        });
      });
    });
  });
  return references;
}

export function emptyCourseLibrary(): CourseLibrary {
  return { version: COURSE_LIBRARY_VERSION, activeId: BUILTIN_COURSE_ID, imported: [] };
}

export function getActiveCoursePackage(library: CourseLibrary, builtin: CoursePackage): CoursePackage {
  return library.imported.find((item) => item.id === library.activeId) || builtin;
}

export function installCoursePackage(library: CourseLibrary, raw: unknown, books: readonly BookEntry[] = loadBookManifest().books): {
  library: CourseLibrary;
  package: CoursePackage | null;
  errors: string[];
  warnings: string[];
} {
  const validation = validateCoursePackage(raw, books);
  if (!validation.package) return { library, package: null, errors: validation.errors, warnings: validation.warnings };
  const candidate = validation.package;
  if (candidate.id === BUILTIN_COURSE_ID) {
    return { library, package: null, errors: ['内置课程 ID 已被占用，请更换课程包 id。'], warnings: validation.warnings };
  }
  const existing = library.imported.find((item) => item.id === candidate.id);
  if (existing && candidate.revision <= existing.revision) {
    return { library, package: null, errors: [`${candidate.id} 已安装 r${existing.revision}，新课程包 revision 必须更大。`], warnings: validation.warnings };
  }
  const imported = [...library.imported.filter((item) => item.id !== candidate.id), candidate].slice(-MAX_IMPORTED_COURSES);
  return {
    library: { version: COURSE_LIBRARY_VERSION, activeId: candidate.id, imported },
    package: candidate,
    errors: [],
    warnings: validation.warnings,
  };
}

export function setActiveCourse(library: CourseLibrary, id: string): CourseLibrary {
  if (id !== BUILTIN_COURSE_ID && !library.imported.some((item) => item.id === id)) return library;
  return { ...library, activeId: id };
}

export function migrateCourseLibrary(input: unknown, books: readonly BookEntry[] = loadBookManifest().books): CourseLibrary {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return emptyCourseLibrary();
    }
  }
  const raw = objectValue(value);
  if (!raw || raw.version !== COURSE_LIBRARY_VERSION || !Array.isArray(raw.imported)) return emptyCourseLibrary();
  const imported: CoursePackage[] = [];
  for (const item of raw.imported.slice(-MAX_IMPORTED_COURSES)) {
    const validation = validateCoursePackage(item, books);
    if (!validation.package || imported.some((existing) => existing.id === validation.package?.id)) continue;
    imported.push(validation.package);
  }
  const activeId = typeof raw.activeId === 'string' && (raw.activeId === BUILTIN_COURSE_ID || imported.some((item) => item.id === raw.activeId))
    ? raw.activeId
    : BUILTIN_COURSE_ID;
  return { version: COURSE_LIBRARY_VERSION, activeId, imported };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadCourseLibrary(storage: StorageLike | null = browserStorage()): CourseLibrary {
  if (!storage) return emptyCourseLibrary();
  try {
    return migrateCourseLibrary(storage.getItem(COURSE_LIBRARY_STORAGE_KEY));
  } catch {
    return emptyCourseLibrary();
  }
}

export function saveCourseLibrary(library: CourseLibrary, storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(COURSE_LIBRARY_STORAGE_KEY, JSON.stringify(migrateCourseLibrary(library)));
    return true;
  } catch {
    return false;
  }
}

export function createCoursePackageTemplate(): CoursePackage {
  return {
    format: COURSE_PACKAGE_FORMAT,
    version: COURSE_PACKAGE_VERSION,
    id: 'my-first-course',
    revision: 1,
    title: '我的第一套幼儿双语课',
    description: '可修改后导入。内容使用内置点图词库和随包 Book Dash 绘本页，不包含任意脚本或外部图片地址。',
    language: 'en-zh',
    ageMonths: { minMonths: 23, maxMonths: 36 },
    license: {
      kind: 'project-owned',
      name: '项目方自有内容',
      url: null,
      attribution: '由课程包作者提供并承担内容与授权责任。',
      holder: '课程包作者',
    },
    credits: [
      {
        title: 'Baby Babble',
        attribution: 'Baby Babble — written by Katherine Graham, illustrated by Nicola Anne Smith, designed by Sarah Slater, edited by Nicola Rijsdijk. Published by Book Dash (bookdash.org) under CC BY 4.0.',
        source: 'https://bookdash.org/books/baby-babble/',
        license: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      },
    ],
    units: [
      {
        id: 'unit-example',
        title: '生活启蒙示例',
        lessons: [
          {
            id: 'lesson-example',
            title: '第一课：听一听，找一找',
            activities: [
              {
                id: 'live-example',
                type: 'live_dialogue',
                title: '实时对话：More milk.',
                sentences: [
                  { id: 'example-more-milk', en: 'More milk.', zh: '再来点牛奶。' },
                  { id: 'example-more-water', en: 'More water.', zh: '再来点水。' },
                ],
              },
              {
                id: 'words-example',
                type: 'guided_words',
                title: '听词点图：milk / water / mouth',
                targets: [
                  { optionId: 'milk', modelEn: 'More milk.', modelZh: '再来点牛奶。' },
                  { optionId: 'water', modelEn: 'More water.', modelZh: '再来点水。' },
                  { optionId: 'mouth', modelEn: 'Open wide.', modelZh: '张开嘴。' },
                ],
              },
              {
                id: 'reading-example',
                type: 'guided_reading',
                title: '共读：Baby Babble',
                prompts: [
                  {
                    bookSlug: 'baby-babble',
                    pageIndex: 0,
                    promptEn: 'Find the peas!',
                    promptZh: '找一找豌豆。',
                    choices: [
                      { id: 'peas', labelEn: 'peas', labelZh: '豌豆', emoji: '🫛' },
                      { id: 'milk', labelEn: 'milk', labelZh: '牛奶', emoji: '🥛' },
                      { id: 'apple', labelEn: 'apple', labelZh: '苹果', emoji: '🍎' },
                    ],
                    correctChoiceId: 'peas',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}
