// 绘本清单的读取与校验：只有署名完整、许可为 CC BY 4.0、句子符合阶段 15 分层规则的页才会进入界面。
import manifestJson from './books.generated.json' with { type: 'json' };
import { stageForAge } from './curriculum.ts';

export const BOOK_LICENSE = 'CC BY 4.0';
export const BOOK_LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
export const BOOK_SOURCE_HOST = 'https://bookdash.org/';
// 读完一页后停留 4 秒，等孩子看图和回应；翻页始终由家长或孩子点。
export const BOOK_PAGE_PAUSE_MS = 4000;
// 单次绘本模式不超过 5 分钟，到点自动收尾。
export const BOOK_SESSION_LIMIT_MS = 5 * 60_000;
export const MAX_BOOK_IMAGE_BYTES = 200 * 1024;

// 阶段 15 分层规则：level 1 只留 1–3 个英文词，level 2 至多 5 个，level 3 至多 8 个。
const LEVEL_WORD_LIMITS = new Map([[1, [1, 3]], [2, [1, 5]], [3, [1, 8]]]);
const ANSWER_REQUIRED_OPENERS = /^(?:what|why|how|who|when|which)\b/i;
const POINTING_QUESTION = /^which\s+one\b/i;
const SLUG_PATTERN = /^[a-z0-9-]+$/;
const IMAGE_PATTERN = /^\/books\/[a-z0-9-]+\/page-\d+\.jpg$/;

export interface BookPage {
  readonly image: string;
  readonly en: string;
  readonly zh: string;
  readonly level: number;
}

export interface BookEntry {
  readonly slug: string;
  readonly title: string;
  readonly author: string;
  readonly illustrator: string;
  readonly designer: string;
  readonly editor: string;
  readonly source: string;
  readonly license: string;
  readonly licenseUrl: string;
  readonly attribution: string;
  readonly pages: readonly BookPage[];
}

export interface BookManifestResult {
  readonly books: readonly BookEntry[];
  readonly warnings: readonly string[];
}

export interface BookManifestOptions {
  // 构建脚本用来确认图片文件真的存在；浏览器运行时不需要。
  readonly imageExists?: (image: string) => boolean;
}

export function countBookWords(text: string): number {
  if (typeof text !== 'string') return 0;
  return text.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)?.length ?? 0;
}

export function bookQuestionNeedsAnswer(text: string): boolean {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed.endsWith('?')) return false;
  if (!ANSWER_REQUIRED_OPENERS.test(trimmed)) return false;
  return !POINTING_QUESTION.test(trimmed);
}

// 月龄上限跟随课程阶段：23–25 月只给 level 1，25–30 月给 level 2，30 月以上才放开 level 3。
export function maxBookLevelForAge(ageMonths: number): number {
  const stage = stageForAge(ageMonths);
  if (stage.fromMonths < 25) return 1;
  if (stage.fromMonths < 30) return 2;
  return 3;
}

export function bookPagesForLevel(book: BookEntry, level: number): readonly BookPage[] {
  return book.pages.filter((page) => page.level <= level);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function validatePage(raw: unknown, label: string, options: BookManifestOptions, warnings: string[]): BookPage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push(`${label}：页格式不正确，已剔除。`);
    return null;
  }
  const page = raw as Record<string, unknown>;
  const image = textOf(page.image);
  const en = textOf(page.en);
  const zh = textOf(page.zh);
  const level = page.level;
  if (!image || !IMAGE_PATTERN.test(image)) {
    warnings.push(`${label}：缺少图片路径或路径不在 /books/<slug>/page-N.jpg 下，已剔除。`);
    return null;
  }
  if (options.imageExists && !options.imageExists(image)) {
    warnings.push(`${label}：图片 ${image} 不存在，已剔除。`);
    return null;
  }
  if (!en) {
    warnings.push(`${label}：缺少英文句子，已剔除。`);
    return null;
  }
  if (!zh) {
    warnings.push(`${label}：缺少中文释义，已剔除。`);
    return null;
  }
  if (typeof level !== 'number' || !LEVEL_WORD_LIMITS.has(level)) {
    warnings.push(`${label}：level 不正确，已剔除。`);
    return null;
  }
  const limits = LEVEL_WORD_LIMITS.get(level) as [number, number];
  const words = countBookWords(en);
  if (words < limits[0] || words > limits[1]) {
    warnings.push(`${label}：level ${level} 句长 ${words} 个词，超出 ${limits[0]}-${limits[1]}，已剔除。`);
    return null;
  }
  if (level !== 3 && bookQuestionNeedsAnswer(en)) {
    warnings.push(`${label}：level ${level} 不允许需要孩子作答的问句，已剔除。`);
    return null;
  }
  return { image, en, zh, level };
}

function validateBook(raw: unknown, warnings: string[], options: BookManifestOptions, seenSlugs: Set<string>): BookEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push('有一本绘本的格式不正确，已剔除。');
    return null;
  }
  const book = raw as Record<string, unknown>;
  const slug = textOf(book.slug);
  const label = slug || '未命名绘本';
  if (!slug || !SLUG_PATTERN.test(slug)) {
    warnings.push(`${label}：slug 不正确，已剔除整本。`);
    return null;
  }
  if (seenSlugs.has(slug)) {
    warnings.push(`${label}：slug 重复，已剔除整本。`);
    return null;
  }
  const title = textOf(book.title);
  const author = textOf(book.author);
  const illustrator = textOf(book.illustrator);
  const attribution = textOf(book.attribution);
  const source = textOf(book.source);
  const license = textOf(book.license);
  const licenseUrl = textOf(book.licenseUrl);
  if (!title) warnings.push(`${label}：缺少标题，已剔除整本。`);
  if (!author || !illustrator || !attribution) warnings.push(`${label}：缺少作者、插画师或署名说明，已剔除整本。`);
  if (!source.startsWith(BOOK_SOURCE_HOST)) warnings.push(`${label}：来源链接不是 Book Dash 地址，已剔除整本。`);
  if (license !== BOOK_LICENSE) warnings.push(`${label}：许可为「${license || '空'}」，必须是 ${BOOK_LICENSE}，已剔除整本。`);
  if (licenseUrl !== BOOK_LICENSE_URL) warnings.push(`${label}：许可链接不正确，已剔除整本。`);
  if (!title || !author || !illustrator || !attribution || !source.startsWith(BOOK_SOURCE_HOST) || license !== BOOK_LICENSE || licenseUrl !== BOOK_LICENSE_URL) {
    return null;
  }
  seenSlugs.add(slug);

  const rawPages = Array.isArray(book.pages) ? book.pages : [];
  if (!rawPages.length) warnings.push(`${label}：没有页，已剔除整本。`);
  const pages = rawPages
    .map((page, index) => validatePage(page, `${label} 第 ${index + 1} 页`, options, warnings))
    .filter((page): page is BookPage => page !== null);
  if (!pages.length) {
    if (rawPages.length) warnings.push(`${label}：没有任何合规的页，已剔除整本。`);
    return null;
  }
  return {
    slug,
    title,
    author,
    illustrator,
    designer: textOf(book.designer),
    editor: textOf(book.editor),
    source,
    license,
    licenseUrl,
    attribution,
    pages,
  };
}

export function validateBookManifest(raw: unknown, options: BookManifestOptions = {}): BookManifestResult {
  const warnings: string[] = [];
  const rawBooks = raw && typeof raw === 'object' && Array.isArray((raw as { books?: unknown }).books)
    ? (raw as { books: unknown[] }).books
    : [];
  if (!rawBooks.length) warnings.push('绘本清单里没有书。');
  const seenSlugs = new Set<string>();
  const books = rawBooks
    .map((book) => validateBook(book, warnings, options, seenSlugs))
    .filter((book): book is BookEntry => book !== null);
  return { books, warnings };
}

export function loadBookManifest(): BookManifestResult {
  return validateBookManifest(manifestJson as unknown);
}
