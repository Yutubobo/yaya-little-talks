import { MAX_TEXTBOOK_IMPORT_CHARS } from './textbookImport.ts';

export const PDF_IMPORT_MAX_BYTES = 8 * 1024 * 1024;
export const PDF_IMPORT_MAX_PAGES = 80;
export const PDF_IMPORT_MAX_DURATION_MS = 30_000;
export const PDF_IMPORT_MAX_ITEMS_PER_PAGE = 20_000;
export const PDF_IMPORT_EXTENSIONS = ['.pdf'] as const;
export const PDF_IMPORT_MIME = 'application/pdf' as const;

export function pdfPageItemLimitExceeded(count: number, max = PDF_IMPORT_MAX_ITEMS_PER_PAGE): boolean {
  return !Number.isFinite(count) || count > max;
}

export function pdfCharLimitExceeded(totalChars: number, max = MAX_TEXTBOOK_IMPORT_CHARS): boolean {
  return !Number.isFinite(totalChars) || totalChars > max;
}

export function pdfDurationLimitExceeded(elapsedMs: number, max = PDF_IMPORT_MAX_DURATION_MS): boolean {
  return !Number.isFinite(elapsedMs) || elapsedMs > max;
}

export interface PdfTextItemLike {
  str?: unknown;
  transform?: unknown;
  hasEOL?: unknown;
}

export interface PdfExtractedPage {
  pageNumber: number;
  /** 仅用于预览/定位的前 180 字符；全文不写进 ImportJob。 */
  preview: string;
  charCount: number;
  textHash: string;
  hasText: boolean;
}

export interface PdfChunk {
  chunkId: string;
  page: number;
  /** 1-based 行号（对应拼接后的提取文本）。 */
  lineStart: number;
  lineEnd: number;
  /** 0-based，包含起始字符。 */
  charStart: number;
  /** 0-based，不包含结束字符（半开区间）。 */
  charEnd: number;
  textHash: string;
}

/**
 * 本机 PDF 文本导入任务（MVP）。当前只在内存中返回，不上传、不写私有存储；
 * 不保存 PDF 原件或完整页面文本，只保存元数据/page/chunk 定位。
 */
export interface PdfImportJob {
  jobId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  contentHash: string;
  pageCount: number;
  pages: PdfExtractedPage[];
  chunks: PdfChunk[];
  textChars: number;
  lineCount: number;
  status: 'extracted' | 'rejected';
  createdAt: string;
  warnings: string[];
  errors: string[];
}

export interface PdfTextbookExtraction {
  job: PdfImportJob;
  /** 从 PDF 提取的纯文本；仅在本次导入面板内存中使用，未持久化。 */
  text: string;
  /** 行号(0-based) → PDF 页码(1-based)，供预览/来源定位；页间分隔空行记为 0。 */
  pageByLine: number[];
  warnings: string[];
  errors: string[];
}

export interface ExtractPdfOptions {
  nowMs?: number;
  maxBytes?: number;
  maxPages?: number;
  maxChars?: number;
  maxItemsPerPage?: number;
  maxDurationMs?: number;
  /** 仅测试/受控嵌入用：注入 pdf.js 兼容的假文档；默认走 pdfjs-dist + worker 动态导入。 */
  loadDocument?: () => Promise<PdfDocumentLike>;
}

export interface PdfDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<{ getTextContent(): Promise<{ items?: unknown[] }> }>;
  destroy(): Promise<unknown>;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, '0')}`;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
      return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    }
  } catch {
    // 非安全上下文/无 SubtleCrypto 时退回非加密指纹；仍可用于本地去重。
  }
  let text = '';
  for (let index = 0; index < bytes.length; index += 1) text += String.fromCharCode(bytes[index]);
  return `fnv1a:${fnv1a(text).slice(6)}`;
}

function cleanLine(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * 纯函数：把 PDF.js 的 text items 按 y 坐标聚合为行（自顶向下），同 y 内按 x 排序。
 * 这是文本 PDF 的启发式版式重建；多栏/复杂排版可能顺序不完美，需家长审核。
 */
export function linesFromPdfTextItems(items: readonly PdfTextItemLike[]): string[] {
  const rows: Array<{ y: number; cells: Array<{ x: number; str: string }> }> = [];
  for (const item of items) {
    if (!item || typeof item.str !== 'string' || !item.str.trim()) continue;
    const transform = Array.isArray(item.transform) ? item.transform : [];
    const x = typeof transform[4] === 'number' && Number.isFinite(transform[4]) ? transform[4] : 0;
    const y = typeof transform[5] === 'number' && Number.isFinite(transform[5]) ? transform[5] : 0;
    let row = rows.find((candidate) => Math.abs(candidate.y - y) <= 2.5);
    if (!row) {
      row = { y, cells: [] };
      rows.push(row);
    }
    row.cells.push({ x, str: item.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((row) => cleanLine(row.cells.sort((a, b) => a.x - b.x).map((cell) => cell.str).join(' ')))
    .filter(Boolean);
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  const head = new TextDecoder('latin1').decode(bytes.slice(0, Math.min(bytes.length, 1024)));
  return head.includes('%PDF-');
}

/** `/Encrypt` 出现在 PDF trailer/加密字典；这里保守拒绝所有带加密标记的文件（含空用户密码的权限加密）。 */
export function hasPdfEncryptMarker(bytes: Uint8Array): boolean {
  const latin = new TextDecoder('latin1').decode(bytes);
  return /\/Encrypt\b/.test(latin);
}

function rejectedJob(
  base: Pick<PdfImportJob, 'fileName' | 'fileSize' | 'mimeType' | 'contentHash' | 'createdAt'>,
  errors: string[],
): PdfImportJob {
  return {
    jobId: `pdfjob:${base.contentHash.replace(/[^a-z0-9]/gi, '').slice(0, 16)}:rejected`,
    fileName: base.fileName,
    fileSize: base.fileSize,
    mimeType: base.mimeType,
    contentHash: base.contentHash,
    pageCount: 0,
    pages: [],
    chunks: [],
    textChars: 0,
    lineCount: 0,
    status: 'rejected',
    createdAt: base.createdAt,
    warnings: [],
    errors,
  };
}

/**
 * 本机 PDF 文本 MVP：文件/MIME/大小/魔数/页数检查 → pdfjs-dist 逐页取文本 →
 * 按页保留页码、行范围、char 范围和 textHash；不执行上传/OCR/脚本。
 * 图片扫描页没有文本层，会被如实 warning（不把空文本当成教材）。
 */
export async function extractPdfTextbook(
  input: { fileName: string; mimeType?: string; bytes: ArrayBuffer | Uint8Array },
  options: ExtractPdfOptions = {},
): Promise<PdfTextbookExtraction> {
  const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const bytes = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes);
  const fileName = (input.fileName || '').slice(0, 200);
  const mimeType = (input.mimeType || '').slice(0, 80);
  const maxBytes = options.maxBytes ?? PDF_IMPORT_MAX_BYTES;
  const maxPages = options.maxPages ?? PDF_IMPORT_MAX_PAGES;
  const maxChars = options.maxChars ?? MAX_TEXTBOOK_IMPORT_CHARS;
  const maxItemsPerPage = options.maxItemsPerPage ?? PDF_IMPORT_MAX_ITEMS_PER_PAGE;
  const maxDurationMs = options.maxDurationMs ?? PDF_IMPORT_MAX_DURATION_MS;
  const contentHash = await sha256Hex(bytes);
  const base = { fileName, fileSize: bytes.byteLength, mimeType, contentHash, createdAt };

  const fail = (message: string): PdfTextbookExtraction => {
    const job = rejectedJob(base, [message]);
    return { job, text: '', pageByLine: [], warnings: [], errors: [message] };
  };

  if (!fileName.toLowerCase().endsWith('.pdf')) return fail('只支持 .pdf 文件；TXT/Markdown 仍走文本导入。');
  if (bytes.byteLength === 0) return fail('PDF 文件为空。');
  if (bytes.byteLength > maxBytes) return fail(`PDF 文件过大，最多 ${Math.round(maxBytes / 1024 / 1024)} MB。`);
  if (!isPdfBytes(bytes)) return fail('文件不是有效的 PDF（缺少 %PDF- 文件头）。');
  if (hasPdfEncryptMarker(bytes)) return fail('PDF 已加密（含权限加密）；当前不支持加密 PDF，请先移除加密后重试。');

  const extractionStartedAt = Date.now();
  const remainingMs = () => maxDurationMs - (Date.now() - extractionStartedAt);
  const withDeadline = async <T>(promise: Promise<T>): Promise<T> => {
    const budget = remainingMs();
    if (budget <= 0) throw new Error('PDF_TIMEOUT');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('PDF_TIMEOUT')), budget);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  let loadingTask: { promise: Promise<any>; destroy: () => Promise<unknown> } | null = null;
  let pdf: PdfDocumentLike | null = null;
  try {
    if (options.loadDocument) {
      pdf = await withDeadline(options.loadDocument());
    } else {
      const pdfjs = await import('pdfjs-dist');
      // 用 ?url 只取 worker 资源地址（不把 1MB worker 打进主 chunk）；放在动态分支里让 Node 纯函数测试无需解析 Vite 查询。
      const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
      loadingTask = pdfjs.getDocument({
        data: new Uint8Array(bytes),
        isEvalSupported: false,
        disableFontFace: true,
        useSystemFonts: false,
      });
      pdf = await withDeadline(loadingTask.promise as Promise<any>) as PdfDocumentLike;
    }
    const doc = pdf;
    try {
      if (doc.numPages < 1) return fail('PDF 没有页面。');
      if (doc.numPages > maxPages) return fail(`PDF 页数过多（${doc.numPages} 页），最多支持 ${maxPages} 页。`);

      const pageTexts: string[] = [];
      const pages: PdfExtractedPage[] = [];
      const warnings: string[] = [];
      let totalChars = 0;
      for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
        if (pdfDurationLimitExceeded(maxDurationMs - remainingMs(), maxDurationMs)) return fail(`PDF 提取超时（超过 ${maxDurationMs} 毫秒），请拆分文件或换一份 PDF。`);
        const page = await withDeadline(doc.getPage(pageNumber) as Promise<any>);
        const content = await withDeadline(page.getTextContent() as Promise<any>);
        const items = (content.items || []) as unknown as PdfTextItemLike[];
        if (pdfPageItemLimitExceeded(items.length, maxItemsPerPage)) {
          return fail(`第 ${pageNumber} 页文本元素过多（${items.length}），超过 ${maxItemsPerPage} 上限；请拆分或简化 PDF。`);
        }
        const lines = linesFromPdfTextItems(items);
        const pageText = lines.join('\n').trim();
        totalChars += pageText.length;
        if (pdfCharLimitExceeded(totalChars, maxChars)) {
          return fail(`PDF 提取文本过长（已超过 ${maxChars} 字符上限），请拆分文件。`);
        }
        pageTexts.push(pageText);
        const hasText = pageText.length > 0;
        pages.push({
          pageNumber,
          preview: pageText.replace(/\s+/g, ' ').slice(0, 180),
          charCount: pageText.length,
          textHash: fnv1a(pageText),
          hasText,
        });
        if (!hasText) warnings.push(`第 ${pageNumber} 页没有可提取文字（可能是图片/扫描页，或字体缺少 Unicode 映射）；OCR/自定义 CMap 暂不支持，已跳过。`);
      }
      // 最后一段拼装/chunk 构建同样受预算约束（若最后一页处理后已超时，不再返回成功）。
      if (pdfDurationLimitExceeded(Date.now() - extractionStartedAt, maxDurationMs)) {
        return fail(`PDF 提取超时（超过 ${maxDurationMs} 毫秒），请拆分文件或换一份 PDF。`);
      }

      // 以\n连接页面；页间留空行避免相邻页标题粘在一起。pageByLine 与 text.split('\n') 一一对应。
      const textLines: string[] = [];
      const pageByLine: number[] = [];
      pageTexts.forEach((pageText, pageIndex) => {
        const pageNumber = pageIndex + 1;
        const lines = pageText ? pageText.split('\n') : [];
        if (textLines.length > 0 && lines.length > 0) {
          textLines.push('');
          pageByLine.push(0);
        }
        for (const line of lines) {
          textLines.push(line);
          pageByLine.push(pageNumber);
        }
      });
      const text = textLines.join('\n');
      if (!text.trim()) return fail('PDF 中没有可提取的文本（可能是扫描图片，或字体缺少 Unicode 映射）；当前不支持 OCR/自定义 CMap。');
      if (pdfCharLimitExceeded(text.length, maxChars)) {
        return fail(`PDF 提取文本过长（${text.length} 字符），超过 ${maxChars} 字符上限；请拆分文件。`);
      }

      const lineOffsets: number[] = [];
      let cursor = 0;
      for (const line of textLines) {
        lineOffsets.push(cursor);
        cursor += line.length + 1;
      }
      const chunks: PdfChunk[] = [];
      pages.forEach((pageInfo) => {
        const indexes = pageByLine.map((page, index) => (page === pageInfo.pageNumber ? index : -1)).filter((index) => index >= 0);
        if (!indexes.length) return;
        const first = indexes[0];
        const last = indexes[indexes.length - 1];
        chunks.push({
          chunkId: `pdf:${contentHash.replace(/[^a-z0-9]/gi, '').slice(0, 12)}:p${pageInfo.pageNumber}`,
          page: pageInfo.pageNumber,
          lineStart: first + 1,
          lineEnd: last + 1,
          charStart: lineOffsets[first],
          charEnd: lineOffsets[last] + textLines[last].length,
          textHash: fnv1a(textLines.slice(first, last + 1).join('\n')),
        });
      });

      const job: PdfImportJob = {
        jobId: `pdfjob:${contentHash.replace(/[^a-z0-9]/gi, '').slice(0, 16)}:${pages.length}`,
        fileName,
        fileSize: bytes.byteLength,
        mimeType,
        contentHash,
        pageCount: pages.length,
        pages,
        chunks,
        textChars: text.length,
        lineCount: textLines.length,
        status: 'extracted',
        createdAt,
        warnings: [...new Set(warnings)],
        errors: [],
      };
      return { job, text, pageByLine, warnings: job.warnings, errors: [] };
    } finally {
      await doc.destroy().catch(() => undefined);
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'PDF_TIMEOUT') {
      if (loadingTask) await loadingTask.destroy().catch(() => undefined);
      return fail(`PDF 提取超时（超过 ${maxDurationMs} 毫秒），请拆分文件或换一份 PDF。`);
    }
    const name = error && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name) : '';
    if (name === 'PasswordException') return fail('PDF 已加密或需要密码；当前不支持加密 PDF，请先移除密码后重试。');
    return fail('PDF 解析失败：文件可能损坏、加密或包含不支持的内部结构。');
  }
}

export interface PdfImportSummary {
  jobId: string;
  fileName: string;
  fileSize: number;
  contentHash: string;
  pageCount: number;
  textChars: number;
  chunkCount: number;
  status: PdfImportJob['status'];
  warnings: string[];
  errors: string[];
}

export function summarizePdfImportJob(job: PdfImportJob): PdfImportSummary {
  return {
    jobId: job.jobId,
    fileName: job.fileName,
    fileSize: job.fileSize,
    contentHash: job.contentHash,
    pageCount: job.pageCount,
    textChars: job.textChars,
    chunkCount: job.chunks.length,
    status: job.status,
    warnings: job.warnings,
    errors: job.errors,
  };
}
