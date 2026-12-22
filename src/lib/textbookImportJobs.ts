import type { PdfChunk, PdfExtractedPage, PdfImportJob } from './pdfTextImport.ts';

export const TEXTBOOK_IMPORT_JOBS_STORAGE_KEY = 'yaya-textbook-import-jobs-v1';
export const TEXTBOOK_IMPORT_JOBS_VERSION = 1 as const;
export const MAX_TEXTBOOK_IMPORT_JOBS = 20;

/** 已导入 PDF 的来源记录（本机）：只保存元数据/页级定位/hash/课程关联；不保存 PDF 原件与页面文本。 */
export interface TextbookImportJobRecord {
  recordId: string;
  jobId: string;
  fileName: string;
  fileSize: number;
  contentHash: string;
  pageCount: number;
  textChars: number;
  lineCount: number;
  pages: Array<Omit<PdfExtractedPage, 'preview'>>;
  chunks: PdfChunk[];
  warnings: string[];
  createdAt: string;
  importedAt: string;
  courseId: string;
  courseRevision: number;
  activityCount: number;
  sourceRefCount: number;
  textEdited: boolean;
}

export interface TextbookImportJobsStore {
  version: typeof TEXTBOOK_IMPORT_JOBS_VERSION;
  jobs: TextbookImportJobRecord[];
}

export interface TextbookImportJobMeta {
  courseId: string;
  courseRevision: number;
  activityCount: number;
  sourceRefCount: number;
  textEdited: boolean;
  importedAt?: string;
}

export function emptyTextbookImportJobsStore(): TextbookImportJobsStore {
  return { version: TEXTBOOK_IMPORT_JOBS_VERSION, jobs: [] };
}

function recordIdFor(job: Pick<PdfImportJob, 'jobId'>, meta: Pick<TextbookImportJobMeta, 'courseId' | 'courseRevision'>): string {
  return `${job.jobId}|${meta.courseId}|r${meta.courseRevision}`;
}

export function createTextbookImportJobRecord(job: PdfImportJob, meta: TextbookImportJobMeta, now = new Date()): TextbookImportJobRecord {
  const importedAt = meta.importedAt || (Number.isNaN(now.getTime()) ? new Date().toISOString() : now.toISOString());
  return {
    recordId: recordIdFor(job, meta),
    jobId: job.jobId,
    fileName: job.fileName,
    fileSize: job.fileSize,
    contentHash: job.contentHash,
    pageCount: job.pageCount,
    textChars: job.textChars,
    lineCount: job.lineCount,
    // 不持久化页面正文预览片段；只保留定位/hash 元数据。
    pages: job.pages.map((page) => ({
      pageNumber: page.pageNumber,
      charCount: page.charCount,
      textHash: page.textHash,
      hasText: page.hasText,
    })),
    chunks: job.chunks.map((chunk) => ({ ...chunk })),
    warnings: [...job.warnings],
    createdAt: job.createdAt,
    importedAt,
    courseId: meta.courseId,
    courseRevision: meta.courseRevision,
    activityCount: meta.activityCount,
    sourceRefCount: meta.sourceRefCount,
    textEdited: meta.textEdited,
  };
}

/** 同 jobId+课程+revision 去重并置顶；最多保留 20 条（新导入优先）。 */
export function upsertTextbookImportJob(
  store: TextbookImportJobsStore,
  job: PdfImportJob,
  meta: TextbookImportJobMeta,
  now = new Date(),
): TextbookImportJobsStore {
  const record = createTextbookImportJobRecord(job, meta, now);
  return {
    version: TEXTBOOK_IMPORT_JOBS_VERSION,
    jobs: [record, ...store.jobs.filter((item) => item.recordId !== record.recordId)].slice(0, MAX_TEXTBOOK_IMPORT_JOBS),
  };
}

export function removeTextbookImportJob(store: TextbookImportJobsStore, recordId: string): TextbookImportJobsStore {
  return { version: TEXTBOOK_IMPORT_JOBS_VERSION, jobs: store.jobs.filter((item) => item.recordId !== recordId) };
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isString(value: unknown, max = 500): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function validateRecord(raw: unknown): TextbookImportJobRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (!isString(value.recordId, 500) || !isString(value.jobId, 500) || !isString(value.fileName, 300)) return null;
  if (!isString(value.contentHash, 200) || !isString(value.courseId, 80)) return null;
  if (value.recordId !== `${value.jobId}|${value.courseId}|r${value.courseRevision}`) return null;
  if (!isPositiveInt(value.courseRevision) || !isNonNegativeInt(value.fileSize)
    || !isNonNegativeInt(value.pageCount) || !isNonNegativeInt(value.textChars)
    || !isNonNegativeInt(value.lineCount) || !isNonNegativeInt(value.activityCount)
    || !isNonNegativeInt(value.sourceRefCount) || typeof value.textEdited !== 'boolean') return null;
  if (!isString(value.createdAt, 50) || Number.isNaN(Date.parse(value.createdAt))) return null;
  if (!isString(value.importedAt, 50) || Number.isNaN(Date.parse(value.importedAt))) return null;
  if (!Array.isArray(value.pages) || !Array.isArray(value.chunks) || !Array.isArray(value.warnings)
    || value.warnings.length > 200
    || value.warnings.some((warning) => typeof warning !== 'string' || warning.length > 500)) return null;
  if (value.pages.length > 500 || value.chunks.length > 500) return null;

  const pages: Array<Omit<PdfExtractedPage, 'preview'>> = [];
  for (const item of value.pages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const page = item as Record<string, unknown>;
    if (!isPositiveInt(page.pageNumber) || !isNonNegativeInt(page.charCount)
      || !isString(page.textHash, 100) || typeof page.hasText !== 'boolean') return null;
    pages.push({ pageNumber: page.pageNumber, charCount: page.charCount, textHash: page.textHash, hasText: page.hasText });
  }
  if (pages.length !== value.pageCount) return null;
  const pageNumbers = new Set(pages.map((page) => page.pageNumber));
  if (pageNumbers.size !== pages.length) return null;
  if (pages.some((page, index) => page.pageNumber !== index + 1)) return null;

  const chunks: PdfChunk[] = [];
  const chunkIds = new Set<string>();
  for (const item of value.chunks) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const chunk = item as Record<string, unknown>;
    if (!isString(chunk.chunkId, 200) || !isPositiveInt(chunk.page)
      || !isPositiveInt(chunk.lineStart) || !isPositiveInt(chunk.lineEnd) || chunk.lineEnd < chunk.lineStart
      || !isNonNegativeInt(chunk.charStart) || !isNonNegativeInt(chunk.charEnd) || chunk.charEnd < chunk.charStart
      || !isString(chunk.textHash, 100)) return null;
    if (!pageNumbers.has(chunk.page)) return null;
    if (chunkIds.has(chunk.chunkId)) return null;
    chunkIds.add(chunk.chunkId);
    chunks.push({
      chunkId: chunk.chunkId,
      page: chunk.page,
      lineStart: chunk.lineStart,
      lineEnd: chunk.lineEnd,
      charStart: chunk.charStart,
      charEnd: chunk.charEnd,
      textHash: chunk.textHash,
    });
  }
  return {
    recordId: value.recordId,
    jobId: value.jobId,
    fileName: value.fileName,
    fileSize: value.fileSize,
    contentHash: value.contentHash,
    pageCount: value.pageCount,
    textChars: value.textChars,
    lineCount: value.lineCount,
    pages,
    chunks,
    warnings: value.warnings as string[],
    createdAt: value.createdAt,
    importedAt: value.importedAt,
    courseId: value.courseId,
    courseRevision: value.courseRevision,
    activityCount: value.activityCount,
    sourceRefCount: value.sourceRefCount,
    textEdited: value.textEdited,
  };
}

/** 严格校验 + 去重 + 上限；任何损坏记录都会使整份 store 无效（调用方回退为空/拒绝备份）。 */
export function validateTextbookImportJobsStore(raw: unknown): TextbookImportJobsStore | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.version !== TEXTBOOK_IMPORT_JOBS_VERSION || !Array.isArray(value.jobs) || value.jobs.length > MAX_TEXTBOOK_IMPORT_JOBS) return null;
  const jobs: TextbookImportJobRecord[] = [];
  const ids = new Set<string>();
  for (const item of value.jobs) {
    const record = validateRecord(item);
    if (!record || ids.has(record.recordId)) return null;
    ids.add(record.recordId);
    jobs.push(record);
  }
  return { version: TEXTBOOK_IMPORT_JOBS_VERSION, jobs };
}

function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadTextbookImportJobs(): TextbookImportJobsStore {
  const storage = browserStorage();
  if (!storage) return emptyTextbookImportJobsStore();
  try {
    const raw = storage.getItem(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY);
    if (!raw) return emptyTextbookImportJobsStore();
    return validateTextbookImportJobsStore(JSON.parse(raw)) || emptyTextbookImportJobsStore();
  } catch {
    return emptyTextbookImportJobsStore();
  }
}

export function saveTextbookImportJobs(store: TextbookImportJobsStore): boolean {
  const storage = browserStorage();
  if (!storage) return false;
  try {
    storage.setItem(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

/** 记录一次成功导入；返回写入后的 store 或 null（存储失败/输入无效）。不修改已导入课程包。 */
export function recordTextbookImportJob(
  job: PdfImportJob,
  meta: TextbookImportJobMeta,
  now = new Date(),
): TextbookImportJobsStore | null {
  if (job.status !== 'extracted') return null;
  const next = upsertTextbookImportJob(loadTextbookImportJobs(), job, meta, now);
  return saveTextbookImportJobs(next) ? next : null;
}

export function deleteTextbookImportJobRecord(recordId: string): TextbookImportJobsStore | null {
  const next = removeTextbookImportJob(loadTextbookImportJobs(), recordId);
  return saveTextbookImportJobs(next) ? next : null;
}
