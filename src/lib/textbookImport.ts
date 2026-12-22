import { countEnglishWords, sentenceAllowedForAge } from './ageProfile.ts';
import {
  COURSE_PACKAGE_FORMAT,
  COURSE_PACKAGE_VERSION,
  validateCoursePackage,
  type CourseActivity,
  type CourseGuidedWordsActivity,
  type CourseLiveActivity,
  type CoursePackage,
  type CourseSourceRef,
  type CourseUnit,
} from './coursePackage.ts';
import { POINT_GAME_POOL } from './pointGame.ts';

export const TEXTBOOK_IMPORT_FORMAT_VERSION = 1 as const;
export const MAX_TEXTBOOK_IMPORT_CHARS = 128_000;
export const TEXTBOOK_IMPORT_EXTENSIONS = ['.txt', '.md', '.markdown'] as const;

export interface TextbookImportMetadata {
  title: string;
  id: string;
  revision: number;
  ageMonths: { minMonths: number; maxMonths: number };
  holder: string;
  attribution: string;
  sourceUrl?: string;
  rightsConfirmed: boolean;
}

export interface TextbookImportPreview {
  units: Array<{
    title: string;
    lessons: Array<{
      title: string;
      activities: Array<{ type: 'live_dialogue' | 'guided_words'; title: string; itemCount: number; sourcePages?: number[] }>;
    }>;
  }>;
}

/** PDF 导入时由调用方传入的页级来源；parser 只把 PDF 行号映射为页级 chunk 引用，不读文件。 */
export interface TextbookImportPageChunk {
  page: number;
  chunkId: string;
  lineStart: number;
  lineEnd: number;
  charStart: number;
  charEnd: number;
  textHash: string;
}

export interface TextbookImportSourceOptions {
  documentId: string;
  /** 行号(0-based) → 1-based 页码；页间空行/未知为 0。 */
  linePages: readonly number[];
  pageChunks: readonly TextbookImportPageChunk[];
}

export interface TextbookImportOptions {
  source?: TextbookImportSourceOptions;
}

export interface TextbookImportStats {
  units: number;
  lessons: number;
  activities: number;
  sentences: number;
  wordTargets: number;
}

export interface TextbookImportResult {
  package: CoursePackage | null;
  preview: TextbookImportPreview | null;
  errors: string[];
  warnings: string[];
  stats: TextbookImportStats;
}

export const DEFAULT_TEXTBOOK_IMPORT_METADATA: TextbookImportMetadata = {
  title: '我的家庭双语文本课',
  id: 'family-text-course',
  revision: 1,
  ageMonths: { minMonths: 23, maxMonths: 36 },
  holder: '家长本人',
  attribution: '本教材由家长提供并确认拥有使用权限。',
  sourceUrl: '',
  rightsConfirmed: false,
};

export const TEXTBOOK_IMPORT_SAMPLE = [
  '# 早起与睡前',
  '## 起床啦',
  '### 听一听',
  '- Good morning. | 早上好。',
  '- Time to wake up. | 该起床啦。',
  '- I love you. | 我爱你。',
  '',
  '## 晚安',
  '### 听一听',
  '- Good night. | 晚安。',
  '- Sweet dreams. | 做个好梦。',
  '- I love you. | 我爱你。',
  '',
  '# 早餐时间',
  '## 听词点图',
  '### 听词点图',
  '- milk | More milk. | 再来点牛奶。',
  '- water | More water. | 再来点水。',
  '- mouth | Open wide. | 张开嘴。',
].join('\n');

type ActivityDraft =
  | {
    startLine: number;
    title: string;
    type: 'live_dialogue';
    sentences: Array<{ en: string; zh: string; line: number }>;
  }
  | {
    startLine: number;
    title: string;
    type: 'guided_words';
    targets: Array<{ optionId: string; modelEn: string; modelZh: string; line: number }>;
  };

type LessonDraft = { id: string; title: string; line: number; activities: ActivityDraft[] };
type UnitDraft = { id: string; title: string; line: number; lessons: LessonDraft[] };

const POINT_OPTION_IDS = new Set(POINT_GAME_POOL.map((item) => item.id));
const ENGLISH_PATTERN = /^[A-Za-z][A-Za-z'’ ,.!?-]*$/;
const H1 = /^#\s+(.+)$/;
const H2 = /^##\s+(.+)$/;
const H3 = /^###\s+(.+)$/;
const BULLET = /^[-*]\s+(.+)$/;
const SECTION_TYPES: Record<string, ActivityDraft['type']> = {
  听一听: 'live_dialogue',
  实时对话: 'live_dialogue',
  听词点图: 'guided_words',
  // PDF/ASCII 友好别名；仍只接受受控的这几种小节标题，不改变 TXT/Markdown 规则。
  Listen: 'live_dialogue',
  'Live Dialogue': 'live_dialogue',
  Point: 'guided_words',
  'Listen and Point': 'guided_words',
};

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[ \t]+/g, ' ').trim().slice(0, max)
    : '';
}

function plain(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function looksLikeHtml(text: string): boolean {
  return /<\s*\/?\s*[a-zA-Z][^>]*>/i.test(text);
}

function issue(line: number | null, message: string): string {
  return line === null ? message : `第 ${line} 行：${message}`;
}

function validEnglish(value: string): boolean {
  return Boolean(value) && value.length <= 80 && ENGLISH_PATTERN.test(value)
    && countEnglishWords(value) >= 1 && countEnglishWords(value) <= 5;
}

function splitPayload(value: string, count: number): string[] | null {
  const parts = value.split(/[|｜]/).map((part) => plain(part));
  return parts.length === count && parts.every(Boolean) ? parts : null;
}

function emptyStats(): TextbookImportStats {
  return { units: 0, lessons: 0, activities: 0, sentences: 0, wordTargets: 0 };
}

function makePreview(units: CourseUnit[]): TextbookImportPreview {
  return {
    units: units.map((unit) => ({
      title: unit.title,
      lessons: unit.lessons.map((lesson) => ({
        title: lesson.title,
        activities: lesson.activities.map((activity) => ({
          type: activity.type === 'live_dialogue' ? 'live_dialogue' : 'guided_words',
          title: activity.title,
          itemCount: activity.type === 'live_dialogue' ? activity.sentences.length : activity.type === 'guided_words' ? activity.targets.length : 0,
          ...(activity.sourceRefs?.length
            ? { sourcePages: [...new Set(activity.sourceRefs.map((ref) => ref.page).filter((page): page is number => typeof page === 'number'))].sort((a, b) => a - b) }
            : {}),
        })),
      })),
    })),
  };
}

function buildActivitySourceRefs(activity: ActivityDraft, source: TextbookImportSourceOptions | undefined): CourseSourceRef[] {
  if (!source) return [];
  const lines = [activity.startLine, ...(activity.type === 'live_dialogue'
    ? activity.sentences.map((sentence) => sentence.line)
    : activity.targets.map((target) => target.line))];
  const pages = [...new Set(lines
    .map((line) => source.linePages[line - 1] || 0)
    .filter((page) => page > 0))]
    .sort((a, b) => a - b);
  return pages
    .map((page) => source.pageChunks.find((chunk) => chunk.page === page))
    .filter((chunk): chunk is TextbookImportPageChunk => Boolean(chunk))
    .map((chunk) => ({
      documentId: source.documentId,
      chunkId: chunk.chunkId,
      page: chunk.page,
      lineStart: chunk.lineStart,
      lineEnd: chunk.lineEnd,
      charStart: chunk.charStart,
      charEnd: chunk.charEnd,
      quoteHash: chunk.textHash,
    }));
}

// 安全、确定性的 TXT/Markdown 教材试读解析：只识别受控标题与列表，不接受 HTML/脚本，不静默丢弃错误行。
export function parseTextbookImport(metadata: TextbookImportMetadata, text: string, options: TextbookImportOptions = {}): TextbookImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const stats = emptyStats();
  const fail = (result: Partial<TextbookImportResult> = {}): TextbookImportResult => ({
    package: null,
    preview: null,
    errors: [...new Set(errors)],
    warnings,
    stats,
    ...result,
  });

  const title = cleanText(metadata?.title, 100);
  const id = cleanText(metadata?.id, 48).toLowerCase();
  const holder = cleanText(metadata?.holder, 120);
  const attribution = cleanText(metadata?.attribution, 260);
  const sourceUrl = cleanText(metadata?.sourceUrl, 500);
  const minMonths = metadata?.ageMonths?.minMonths;
  const maxMonths = metadata?.ageMonths?.maxMonths;
  const revision = metadata?.revision;
  if (!title) errors.push('教材标题不能为空。');
  if (!/^[a-z][a-z0-9-]{2,47}$/.test(id)) errors.push('课程 ID 须为 3–48 位小写字母、数字或连字符。');
  if (id === 'yaya-starter-23-36') errors.push('课程 ID 不能占用内置课程 ID。');
  if (!Number.isSafeInteger(revision) || (revision as number) < 1 || (revision as number) > 100_000) errors.push('版本号须为 1–100000 的整数。');
  if (!Number.isInteger(minMonths) || !Number.isInteger(maxMonths) || (minMonths as number) < 23 || (maxMonths as number) > 36 || (minMonths as number) > (maxMonths as number)) {
    errors.push('适用月龄须在 23–36 个月之间，且起始月龄不大于结束月龄。');
  }
  if (!holder) errors.push('权利人不能为空。');
  if (!attribution) errors.push('署名/授权说明不能为空。');
  if (sourceUrl) {
    try {
      if (new URL(sourceUrl).protocol !== 'https:') errors.push('来源链接只能使用 HTTPS。');
    } catch {
      errors.push('来源链接不是有效的 HTTPS 地址。');
    }
  }
  if (metadata?.rightsConfirmed !== true) errors.push('请先确认拥有该文本的使用或改编权。');
  if (typeof text !== 'string' || !text.trim()) {
    errors.push('教材正文不能为空。');
    return fail();
  }
  if (text.length > MAX_TEXTBOOK_IMPORT_CHARS) errors.push(`教材正文过长，最多 ${MAX_TEXTBOOK_IMPORT_CHARS} 个字符。`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) errors.push('教材正文包含无法识别的控制字符，请另存为 UTF-8 文本后重试。');
  if (looksLikeHtml(text)) errors.push('教材正文包含 HTML 标签；请只使用 Markdown 标题（# / ## / ###）和列表（- 条目）。');
  if (errors.length) return fail();

  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const units: UnitDraft[] = [];
  let unit: UnitDraft | null = null;
  let lesson: LessonDraft | null = null;
  let activity: ActivityDraft | null = null;

  const closeActivity = () => {
    if (!activity) return;
    if (activity.type === 'live_dialogue') {
      if (activity.sentences.length < 1) errors.push(issue(activity.startLine, '“听一听”小节至少需要 1 条“English | 中文”句子。'));
      if (activity.sentences.length > 12) errors.push(issue(activity.startLine, '“听一听”小节最多 12 句。'));
      const seen = new Set<string>();
      for (const sentence of activity.sentences) {
        const key = sentence.en.toLowerCase();
        if (seen.has(key)) errors.push(issue(sentence.line, `同一句“${sentence.en}”重复出现；请删除重复项。`));
        seen.add(key);
      }
    } else {
      if (activity.targets.length < 3) errors.push(issue(activity.startLine, '“听词点图”小节至少需要 3 个目标词（optionId | modelEn | 中文）。'));
      if (activity.targets.length > 6) errors.push(issue(activity.startLine, '“听词点图”小节最多 6 个目标词。'));
      const seen = new Set<string>();
      for (const target of activity.targets) {
        if (seen.has(target.optionId)) errors.push(issue(target.line, `目标词“${target.optionId}”重复；同一活动内必须唯一。`));
        seen.add(target.optionId);
      }
    }
    activity = null;
  };
  const closeLesson = () => {
    closeActivity();
    if (lesson) {
      if (lesson.activities.length < 1) errors.push(issue(lesson.line, `课“${lesson.title}”至少需要一个小节（### 听一听 或 ### 听词点图；英文别名 ### Listen / ### Point 亦可）。`));
      if (lesson.activities.length > 12) errors.push(issue(lesson.line, '每课最多 12 个活动。'));
    }
    lesson = null;
  };
  const closeUnit = () => {
    closeLesson();
    if (unit) {
      if (unit.lessons.length < 1) errors.push(issue(unit.line, `单元“${unit.title}”至少需要一课（## 课标题）。`));
      if (unit.lessons.length > 8) errors.push(issue(unit.line, '每个单元最多 8 课。'));
    }
    unit = null;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = index + 1;
    const raw = lines[index].trim();
    if (!raw) continue;
    try {
      const h1 = raw.match(H1);
      const h2 = raw.match(H2);
      const h3 = raw.match(H3);
      if (h1 && !h2) {
        closeUnit();
        if (units.length >= 16) { errors.push(issue(line, '最多支持 16 个单元。')); continue; }
        const unitTitle = cleanText(h1[1], 100);
        if (!unitTitle) { errors.push(issue(line, '单元标题不能为空。')); continue; }
        unit = { id: `u${units.length + 1}`, title: unitTitle, line, lessons: [] };
        units.push(unit);
        continue;
      }
      if (h2 && !h3) {
        if (!unit) { errors.push(issue(line, '“##”课标题前必须先有“#”单元标题。')); continue; }
        closeLesson();
        if (unit.lessons.length >= 8) { errors.push(issue(line, '每个单元最多 8 课。')); continue; }
        const lessonTitle = cleanText(h2[1], 100);
        if (!lessonTitle) { errors.push(issue(line, '课标题不能为空。')); continue; }
        lesson = { id: `${unit.id}-l${unit.lessons.length + 1}`, title: lessonTitle, line, activities: [] };
        unit.lessons.push(lesson);
        continue;
      }
      if (h3) {
        if (!lesson) { errors.push(issue(line, '“###”活动小节前必须先有“##”课标题。')); continue; }
        closeActivity();
        const label = cleanText(h3[1], 40);
        const type = Object.hasOwn(SECTION_TYPES, label) ? SECTION_TYPES[label] : undefined;
        if (!type) { errors.push(issue(line, `不支持的小节“${label}”；只支持“听一听”“实时对话”“听词点图”或其英文别名 Listen / Live Dialogue / Point / Listen and Point。`)); continue; }
        if (lesson.activities.length >= 12) { errors.push(issue(line, '每课最多 12 个活动。')); continue; }
        const baseTitle = type === 'live_dialogue' ? `听一听：${lesson.title}` : `听词点图：${lesson.title}`;
        activity = type === 'live_dialogue'
          ? { startLine: line, title: baseTitle.slice(0, 100), type, sentences: [] }
          : { startLine: line, title: baseTitle.slice(0, 100), type, targets: [] };
        lesson.activities.push(activity);
        continue;
      }
      const bullet = raw.match(BULLET);
      if (bullet) {
      if (!activity) { errors.push(issue(line, '列表条目必须放在活动小节（### 听一听 或 ### 听词点图；英文别名 Listen / Point）下面。')); continue; }
        const payload = bullet[1].trim();
        if (activity.type === 'live_dialogue') {
          const parts = splitPayload(payload, 2);
          if (!parts) { errors.push(issue(line, '句子格式应为“English | 中文释义”，例如：More milk. | 再来点牛奶。')); continue; }
          const [en, zh] = parts;
          if (!validEnglish(en)) { errors.push(issue(line, `英文“${en}”不合规：需为 1–5 个英文词的一句话，且不含中文或控制字符。`)); continue; }
          if (zh.length > 80) { errors.push(issue(line, '中文释义最多 80 个字符。')); continue; }
          if (!sentenceAllowedForAge(en, metadata.ageMonths.minMonths)) {
            warnings.push(issue(line, `“${en}”在最小月龄 ${metadata.ageMonths.minMonths} 个月可能被课堂月龄规则过滤；请确认适合此阶段。`));
          }
          activity.sentences.push({ en, zh, line });
        } else {
          const parts = splitPayload(payload, 3);
          if (!parts) { errors.push(issue(line, '目标词格式应为“optionId | English | 中文”，例如：milk | More milk. | 再来点牛奶。')); continue; }
          const [optionId, modelEn, modelZh] = parts;
          if (!POINT_OPTION_IDS.has(optionId)) { errors.push(issue(line, `optionId“${optionId}”不在内置点图词库中；请查看示例文本或课程包模板。`)); continue; }
          if (!validEnglish(modelEn)) { errors.push(issue(line, `英文“${modelEn}”不合规：需为 1–5 个英文词的一句话。`)); continue; }
          if (modelZh.length > 80) { errors.push(issue(line, '中文释义最多 80 个字符。')); continue; }
          activity.targets.push({ optionId, modelEn, modelZh, line });
        }
        continue;
      }
      errors.push(issue(line, '无法识别这一行；请使用“# 单元”“## 课”“### 听一听/听词点图（或 Listen/Point）”或“- 条目”，不要直接粘贴普通段落。'));
    } catch {
      errors.push(issue(line, '该行解析失败，请检查标点与分隔符。'));
    }
  }
  closeUnit();
  if (!units.length) errors.push('正文没有“# 单元标题”，请按示例格式编写。');
  if (errors.length) return fail();

  const courseUnits: CourseUnit[] = units.map((unitDraft) => ({
    id: unitDraft.id,
    title: unitDraft.title,
    lessons: unitDraft.lessons.map((lessonDraft) => ({
      id: lessonDraft.id,
      title: lessonDraft.title,
      activities: lessonDraft.activities.map((activityDraft, activityIndex): CourseActivity => {
        const sourceRefs = buildActivitySourceRefs(activityDraft, options.source);
        if (activityDraft.type === 'live_dialogue') {
          const live: CourseLiveActivity = {
            id: `${lessonDraft.id}-live${activityIndex > 0 ? `-${activityIndex + 1}` : ''}`,
            type: 'live_dialogue',
            title: activityDraft.title,
            sentences: activityDraft.sentences.map((sentence, sentenceIndex) => ({
              id: `${lessonDraft.id}-s${sentenceIndex + 1}`,
              en: sentence.en,
              zh: sentence.zh,
            })),
            ...(sourceRefs.length ? { sourceRefs } : {}),
          };
          return live;
        }
        const words: CourseGuidedWordsActivity = {
          id: `${lessonDraft.id}-words${activityIndex > 0 ? `-${activityIndex + 1}` : ''}`,
          type: 'guided_words',
          title: activityDraft.title,
          targets: activityDraft.targets.map((target) => ({ optionId: target.optionId, modelEn: target.modelEn, modelZh: target.modelZh })),
          ...(sourceRefs.length ? { sourceRefs } : {}),
        };
        return words;
      }),
    })),
  }));

  const rawPackage = {
    format: COURSE_PACKAGE_FORMAT,
    version: COURSE_PACKAGE_VERSION,
    id,
    revision,
    title,
    description: '由 TXT/Markdown 教材文本在本机解析生成；内容为数据，不执行脚本，不上传。',
    language: 'en-zh',
    ageMonths: { minMonths, maxMonths },
    license: {
      kind: 'project-owned',
      name: '项目方自有内容',
      url: null,
      attribution,
      holder,
      ...(sourceUrl ? { source: sourceUrl } : {}),
    },
    credits: [],
    units: courseUnits,
  };
  const validation = validateCoursePackage(rawPackage);
  if (!validation.package) {
    errors.push(...validation.errors);
    return fail();
  }
  warnings.push(...validation.warnings);
  const pkg = validation.package;
  for (const ref of pkg.units.flatMap((unit) => unit.lessons.flatMap((lesson) => lesson.activities.map((activity) => ({ unit, lesson, activity }))))) {
    stats.activities += 1;
    if (ref.activity.type === 'live_dialogue') stats.sentences += ref.activity.sentences.length;
    if (ref.activity.type === 'guided_words') stats.wordTargets += ref.activity.targets.length;
  }
  stats.units = pkg.units.length;
  stats.lessons = pkg.units.reduce((sum, unit) => sum + unit.lessons.length, 0);
  if (!stats.activities) {
    errors.push('教材没有生成任何活动。');
    return fail();
  }
  return {
    package: pkg,
    preview: makePreview(pkg.units),
    errors: [],
    warnings: [...new Set(warnings)],
    stats,
  };
}
