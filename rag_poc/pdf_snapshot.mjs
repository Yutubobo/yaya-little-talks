#!/usr/bin/env node
/**
 * Produce a local RAG POC snapshot from a parent-approved text PDF.
 *
 * Extraction reuses the V1.0 pdfTextImport budgets and line/page mapping.
 * The snapshot contains plain text and provenance metadata; it never contains
 * the PDF bytes and is meant to stay in the ignored local POC data directory.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  PDF_IMPORT_MAX_BYTES,
  extractPdfTextbook,
} from '../src/lib/pdfTextImport.ts';

export const POC_SNAPSHOT_SCHEMA_VERSION = 1;
const SOURCE_ID_PATTERN = /^pdf:[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const LANGUAGES = new Set(['zh', 'en', 'mixed', 'unknown']);

export function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

function normalizedTitle(input, fileName) {
  const fallback = basename(fileName).replace(/\.pdf$/i, '').trim();
  const title = String(input ?? fallback).trim();
  if (!title || title.length > 200) throw new Error('标题不能为空，且不能超过 200 字符。');
  return title;
}

function optionalAge(value, name) {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 120) {
    throw new Error(`${name} 必须是 0–120 的整数。`);
  }
  return number;
}

export async function buildPdfSnapshot({
  fileName,
  mimeType = 'application/pdf',
  bytes,
  title,
  language = 'unknown',
  ageMinMonths = null,
  ageMaxMonths = null,
  rightsConfirmed,
  rightsNote = null,
  sourceId = null,
  collectionIds = [],
}) {
  if (rightsConfirmed !== true) {
    throw new Error('必须确认拥有该资料的使用权（--rights-confirmed）。');
  }
  if (!LANGUAGES.has(language)) throw new Error('language 只能是 zh、en、mixed 或 unknown。');
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw new Error('bytes 必须是字节数组。');
  if (bytes.byteLength === 0) throw new Error('PDF 文件为空。');
  if (bytes.byteLength > PDF_IMPORT_MAX_BYTES) throw new Error('PDF 文件超过 8MB 上限。');
  const safeFileName = basename(String(fileName || '')).slice(0, 240);
  if (!safeFileName.toLowerCase().endsWith('.pdf')) throw new Error('只支持 .pdf 文件。');
  const safeTitle = normalizedTitle(title, safeFileName);
  const minAge = optionalAge(ageMinMonths, 'age_min_months');
  const maxAge = optionalAge(ageMaxMonths, 'age_max_months');
  if (minAge !== null && maxAge !== null && minAge > maxAge) {
    throw new Error('age_min_months 不能大于 age_max_months。');
  }
  const note = rightsNote === null || rightsNote === undefined ? null : String(rightsNote).trim();
  if (note && note.length > 500) throw new Error('rights_note 不能超过 500 字符。');

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
  });
  let document;
  try {
    document = await loadingTask.promise;
  } catch (error) {
    await loadingTask.destroy().catch(() => undefined);
    throw new Error(`PDF.js 无法加载文件：${error instanceof Error ? error.message : String(error)}`);
  }
  const extraction = await extractPdfTextbook(
    { fileName: safeFileName, mimeType: mimeType || 'application/pdf', bytes },
    { loadDocument: async () => document },
  );
  if (extraction.job.status !== 'extracted') {
    throw new Error(extraction.errors[0] || 'PDF 没有可提取的正文。');
  }
  const text = extraction.text;
  const lineCount = text.split('\n').length;
  if (!Array.isArray(extraction.pageByLine) || extraction.pageByLine.length !== lineCount) {
    throw new Error('PDF 提取结果缺少一致的逐行页码映射。');
  }
  const candidateSourceId = sourceId || `pdf:${extraction.job.contentHash}`;
  if (!SOURCE_ID_PATTERN.test(candidateSourceId)) {
    throw new Error('source_id 格式不正确；必须以 pdf: 开头，只含字母数字 . _ : -。');
  }
  if (
    !Array.isArray(collectionIds)
    || collectionIds.length > 20
    || collectionIds.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id))
  ) {
    throw new Error('collectionIds 最多 20 项，每项只含字母数字 . _ -。');
  }

  return {
    schema_version: POC_SNAPSHOT_SCHEMA_VERSION,
    kind: 'pdf',
    source_id: candidateSourceId,
    title: safeTitle,
    language,
    age_min_months: minAge,
    age_max_months: maxAge,
    rights_confirmed: true,
    rights_note: note || null,
    original_file_name: safeFileName,
    source_hash: extraction.job.contentHash,
    page_count: extraction.job.pageCount,
    page_by_line: [...extraction.pageByLine],
    text,
    text_hash: sha256Text(text),
    extraction_warnings: extraction.job.warnings,
    collection_ids: [...new Set(collectionIds)],
  };
}

function printHelp() {
  console.log([
    '用法：',
    '  node rag_poc/pdf_snapshot.mjs --input book.pdf --output book.json --rights-confirmed',
    '',
    '选项：',
    '  --input <pdf>             要提取的本地 PDF',
    '  --output <json>           本机快照输出路径（建议放在被忽略的 POC 数据目录）',
    '  --rights-confirmed        必填，确认拥有资料使用权',
    '  --title <text>            可选标题，默认文件名',
    '  --language zh|en|mixed|unknown',
    '  --age-min <months> / --age-max <months>',
    '  --source-id <pdf:...>     可选；默认由 PDF 内容 hash 生成',
    '  --rights-note <text>      可选使用权备注',
    '  --collection-id <id>      可选资料集合，可重复；默认同时归入 default 集合',
  ].join('\n'));
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      strict: true,
      allowPositionals: false,
      options: {
        input: { type: 'string' },
        output: { type: 'string' },
        title: { type: 'string' },
        language: { type: 'string', default: 'unknown' },
        'age-min': { type: 'string' },
        'age-max': { type: 'string' },
        'source-id': { type: 'string' },
        'rights-note': { type: 'string' },
        'collection-id': { type: 'string', multiple: true },
        'rights-confirmed': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    console.error(`参数错误：${error instanceof Error ? error.message : String(error)}`);
    printHelp();
    process.exitCode = 2;
    return;
  }
  const values = parsed.values;
  if (values.help) {
    printHelp();
    return;
  }
  if (!values.input || !values.output) throw new Error('必须提供 --input 和 --output。');
  if (!values['rights-confirmed']) throw new Error('必须提供 --rights-confirmed。');
  const inputPath = resolve(values.input);
  const outputPath = resolve(values.output);
  const info = await stat(inputPath);
  if (!info.isFile()) throw new Error('--input 不是文件。');
  if (info.size > PDF_IMPORT_MAX_BYTES) throw new Error('PDF 文件超过 8MB 上限。');
  if (extname(inputPath).toLowerCase() !== '.pdf') throw new Error('只支持 .pdf 文件。');
  const bytes = await readFile(inputPath);
  const snapshot = await buildPdfSnapshot({
    fileName: basename(inputPath),
    mimeType: 'application/pdf',
    bytes,
    title: values.title,
    language: values.language,
    ageMinMonths: values['age-min'],
    ageMaxMonths: values['age-max'],
    rightsConfirmed: true,
    rightsNote: values['rights-note'] ?? null,
    sourceId: values['source-id'] ?? null,
    collectionIds: values['collection-id'] ?? [],
  });
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  console.log(JSON.stringify({
    output: outputPath,
    source_id: snapshot.source_id,
    title: snapshot.title,
    page_count: snapshot.page_count,
    text_chars: snapshot.text.length,
    warnings: snapshot.extraction_warnings.length,
  }, null, 2));
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(`生成快照失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
