import {
  COURSE_PACKAGE_FORMAT,
  COURSE_PACKAGE_VERSION,
  BUILTIN_COURSE_ID,
  type CourseActivity,
  type CoursePackage,
  type CourseUnit,
} from './coursePackage.ts';
import { loadBookManifest } from './books.ts';
import { STAGES, UNITS } from './curriculum.ts';
import { getGuidedLesson } from './guidedLesson.ts';
import { BUILTIN_READING_PROMPTS } from './guidedReadingScripts.ts';

export function createBuiltinCoursePackage(): CoursePackage {
  const books = loadBookManifest().books;
  const units: CourseUnit[] = UNITS.map((unit) => {
    const guided = getGuidedLesson(unit.id);
    const stage = STAGES.find((candidate) => candidate.id === unit.stageId);
    const activities: CourseActivity[] = [
      {
        id: `${unit.id}-live`,
        type: 'live_dialogue',
        title: '实时对话',
        sentences: unit.targetSentences.map((sentence) => ({ ...sentence })),
      },
    ];
    if (guided) {
      activities.push({
        id: `${unit.id}-words`,
        type: 'guided_words',
        title: '听词点图',
        targets: guided.targets.map((target) => ({
          optionId: target.id,
          modelEn: target.modelEn,
          modelZh: target.modelZh,
        })),
      });
    }
    return {
      id: unit.id,
      title: unit.theme,
      ...(stage ? {
        ageMonths: {
          minMonths: stage.fromMonths,
          maxMonths: stage.toMonths >= 36 ? 36 : stage.toMonths - 1,
        },
      } : {}),
      lessons: [{
        id: `${unit.id}-lesson-1`,
        title: unit.theme,
        activities,
      }],
    };
  });

  for (const book of books) {
    const prompts = BUILTIN_READING_PROMPTS[book.slug];
    if (!prompts?.length) continue;
    units.push({
      id: `book-${book.slug}`,
      title: `共读：${book.title}`,
      lessons: [{
        id: `read-${book.slug}`,
        title: book.title,
        activities: [{
          id: `read-${book.slug}-pages`,
          type: 'guided_reading',
          title: `引导共读：${book.title}`,
          prompts: prompts.map((prompt) => ({ ...prompt, choices: prompt.choices.map((choice) => ({ ...choice })) })),
        }],
      }],
    });
  }

  return {
    format: COURSE_PACKAGE_FORMAT,
    version: COURSE_PACKAGE_VERSION,
    id: BUILTIN_COURSE_ID,
    revision: 1,
    title: '芽芽双语启蒙 · 内置课程',
    description: '项目自编的八个生活主题单元，加上四本 Book Dash 授权绘本的短引导共读。',
    language: 'en-zh',
    ageMonths: { minMonths: 23, maxMonths: 36 },
    license: {
      kind: 'project-owned',
      name: '项目方自有内容',
      url: null,
      attribution: '自编教师脚本由芽芽·一起说项目作者提供；随包绘本页按其 CC BY 4.0 署名使用。',
      holder: '芽芽·一起说项目作者',
    },
    credits: books.map((book) => ({
      title: book.title,
      attribution: book.attribution,
      source: book.source,
      license: book.license,
      licenseUrl: book.licenseUrl,
    })),
    units,
  };
}
