import { sentenceAllowedForAge } from '../src/lib/ageProfile.ts';
import { BOOK_PATTERNS, themeSentenceCandidates } from '../src/lib/bookPatterns.ts';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import {
  BUILTIN_COURSE_ID,
  flattenCourseActivities,
  validateCoursePackage,
} from '../src/lib/coursePackage.ts';

const BUILTIN_COURSE = createBuiltinCoursePackage();
const PACKAGE_ID = /^[a-z][a-z0-9-]{2,47}$/;
const ALL_BOOK_PATTERNS = new Set(BOOK_PATTERNS.flatMap((book) => book.patterns.map((pattern) => pattern.en.toLowerCase())));

function shortText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function validateCourseContext(value) {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('课程上下文格式不正确。');
  const source = value.source;
  const packageId = shortText(value.packageId, 48);
  const revision = value.revision;
  const activityKey = shortText(value.activityKey, 260);
  if (source !== 'builtin' && source !== 'local') throw new Error('课程上下文来源不正确。');
  if (!PACKAGE_ID.test(packageId) || !Number.isSafeInteger(revision) || revision < 1 || revision > 100_000 || !activityKey) {
    throw new Error('课程上下文格式不正确。');
  }
  if (source === 'local' && (!value.package || typeof value.package !== 'object' || Array.isArray(value.package))) {
    throw new Error('本机课程包上下文缺少课程包内容。');
  }
  return {
    source,
    packageId,
    revision,
    activityKey,
    ...(source === 'local' ? { package: value.package } : {}),
  };
}

export function resolveCourseActivity(context, ageMonths) {
  let pkg;
  if (context.source === 'builtin') {
    if (context.packageId !== BUILTIN_COURSE_ID || context.revision !== BUILTIN_COURSE.revision) {
      throw new Error('内置课程版本不存在或已过期，请刷新课程目录。');
    }
    pkg = BUILTIN_COURSE;
  } else {
    const validation = validateCoursePackage(context.package);
    if (!validation.package) throw new Error(`本机课程包校验失败：${validation.errors[0] || '格式不正确'}`);
    if (validation.package.id !== context.packageId || validation.package.revision !== context.revision) {
      throw new Error('课程上下文与课程包版本不一致。');
    }
    pkg = validation.package;
  }
  const ref = flattenCourseActivities(pkg).find((item) => item.key === context.activityKey);
  if (!ref) throw new Error('课程上下文中找不到当前活动。');
  if (!Number.isFinite(ageMonths) || ageMonths < ref.minMonths || ageMonths > ref.maxMonths) {
    throw new Error('当前课程活动不适用于孩子月龄，请重新选择课程。');
  }
  return {
    pkg,
    ref,
    descriptor: {
      source: context.source,
      packageId: pkg.id,
      revision: pkg.revision,
      activityKey: ref.key,
      unitTitle: ref.unitTitle,
      lessonTitle: ref.lessonTitle,
      activityTitle: ref.activity.title,
      activityType: ref.activity.type,
    },
  };
}

export function resolveCourseContext(context, ageMonths) {
  const resolved = resolveCourseActivity(context, ageMonths);
  if (resolved.ref.activity.type !== 'live_dialogue') throw new Error('课程上下文只支持实时对话活动。');
  return resolved;
}

export function conceptsForCourseRef(ref) {
  if (ref.activity.type === 'guided_words') return ref.activity.targets.map((target) => `word:${target.optionId}`);
  if (ref.activity.type === 'guided_reading') return ref.activity.prompts.map((prompt) => `reading:${prompt.bookSlug}:${prompt.pageIndex}`);
  return ref.activity.sentences.map((sentence) => `sentence:${sentence.id}`);
}

// 内置课程由服务端目录直接解析；本机导入包在每次请求中重新做完整校验。两者都不读取调用方提供的 sentenceCandidates。
export function applyCourseAuthorityToPlanInput(input) {
  if (!input.courseContext) return input;
  const { pkg, ref, descriptor } = resolveCourseContext(input.courseContext, input.ageMonths);
  const activity = ref.activity;
  const heardEnglish = new Set(input.recentSentences.map((sentence) => sentence.toLowerCase()));
  const heard = activity.sentences.filter((sentence) => heardEnglish.has(sentence.en.toLowerCase()));
  const unseen = activity.sentences.filter((sentence) => !heardEnglish.has(sentence.en.toLowerCase())).slice(0, 5);
  const selected = [...heard, ...unseen];
  if (!selected.length) selected.push(...activity.sentences.slice(0, 5));
  const activityCandidates = selected.map((sentence) => ({
    id: sentence.id,
    en: sentence.en,
    zh: sentence.zh,
    isNew: !heardEnglish.has(sentence.en.toLowerCase()),
  }));
  const themeCandidates = themeSentenceCandidates((input.themes || []).map((theme) => theme.theme), input.recentSentences, input.ageMonths);
  const sentenceCandidates = [...themeCandidates, ...activityCandidates]
    .filter((candidate, index, all) => all.findIndex((item) => item.en.toLowerCase() === candidate.en.toLowerCase()) === index)
    .filter((candidate) => sentenceAllowedForAge(candidate.en, input.ageMonths))
    .slice(0, 20);
  return {
    ...input,
    sentenceCandidates,
    courseContext: { ...descriptor, packageTitle: pkg.title },
  };
}

// Talk 不能绑定到调用方自造句卡；它必须属于服务端解析出的实时活动句，或服务端内置主题参考句型库。
export function applyCourseAuthorityToTalkInput(input) {
  if (!input.courseContext) return input;
  const { pkg, ref, descriptor } = resolveCourseContext(input.courseContext, input.ageMonths);
  const activity = ref.activity;
  const allowed = new Set([
    ...activity.sentences.map((sentence) => sentence.en.toLowerCase()),
    ...ALL_BOOK_PATTERNS,
  ]);
  if (input.plan.sentences.some((sentence) => !allowed.has(sentence.en.toLowerCase()))) {
    throw new Error('对话计划包含课程包之外的内容。');
  }
  return {
    ...input,
    courseContext: { ...descriptor, packageTitle: pkg.title },
  };
}

export function builtinCourseDescriptor() {
  return {
    packageId: BUILTIN_COURSE.id,
    revision: BUILTIN_COURSE.revision,
    title: BUILTIN_COURSE.title,
    units: BUILTIN_COURSE.units.map((unit) => ({
      id: unit.id,
      title: unit.title,
      ...(unit.ageMonths ? { ageMonths: unit.ageMonths } : {}),
      lessons: unit.lessons.map((lesson) => ({
        id: lesson.id,
        title: lesson.title,
        activities: lesson.activities.map((activity) => ({
          id: activity.id,
          type: activity.type,
          title: activity.title,
          ...(activity.type === 'live_dialogue' ? { sentenceIds: activity.sentences.map((sentence) => sentence.id) } : {}),
        })),
      })),
    })),
  };
}
