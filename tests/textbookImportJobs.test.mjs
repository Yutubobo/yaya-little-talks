import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TEXTBOOK_IMPORT_JOBS,
  TEXTBOOK_IMPORT_JOBS_STORAGE_KEY,
  createTextbookImportJobRecord,
  removeTextbookImportJob,
  upsertTextbookImportJob,
  validateTextbookImportJobsStore,
} from '../src/lib/textbookImportJobs.ts';
import { createBackup, importAll } from '../src/lib/backup.ts';

const NOW = new Date('2026-12-22T02:00:00.000Z');

function makeJob(index = 0) {
  const hash = `sha256:${String(index).padStart(64, 'a')}`;
  return {
    jobId: `pdfjob:job-${index}:2`,
    fileName: `lesson-${index}.pdf`,
    fileSize: 1234 + index,
    mimeType: 'application/pdf',
    contentHash: hash,
    pageCount: 2,
    pages: [
      { pageNumber: 1, preview: 'SECRET PAGE ONE TEXT', charCount: 20, textHash: 'fnv1a-11111111', hasText: true },
      { pageNumber: 2, preview: 'SECRET PAGE TWO TEXT', charCount: 25, textHash: 'fnv1a-22222222', hasText: true },
    ],
    chunks: [
      { chunkId: `pdf:${hash.slice(7, 19)}:p1`, page: 1, lineStart: 1, lineEnd: 2, charStart: 0, charEnd: 20, textHash: 'fnv1a-11111111' },
      { chunkId: `pdf:${hash.slice(7, 19)}:p2`, page: 2, lineStart: 3, lineEnd: 4, charStart: 21, charEnd: 46, textHash: 'fnv1a-22222222' },
    ],
    textChars: 46,
    lineCount: 4,
    status: 'extracted',
    createdAt: '2026-12-22T01:00:00.000Z',
    warnings: [],
    errors: [],
  };
}

const meta = { courseId: 'pdf-morning-course', courseRevision: 1, activityCount: 2, sourceRefCount: 2, textEdited: false };

test('来源记录只保存元数据/定位（无正文预览），按 job+课程+revision 去重并最多 20 条', () => {
  const job = makeJob(0);
  const record = createTextbookImportJobRecord(job, meta, NOW);
  assert.equal(record.recordId, 'pdfjob:job-0:2|pdf-morning-course|r1');
  assert.equal(record.importedAt, NOW.toISOString());
  assert.equal(record.pages.length, 2);
  assert.equal(record.pages[0].preview, undefined);
  assert.equal(record.sourceRefCount, 2);
  const serialized = JSON.stringify(record);
  assert.equal(serialized.includes('SECRET PAGE'), false);
  assert.equal(serialized.includes('SECRET PAGE ONE TEXT'), false);

  let store = upsertTextbookImportJob({ version: 1, jobs: [] }, job, meta, NOW);
  assert.equal(store.jobs.length, 1);
  store = upsertTextbookImportJob(store, job, meta, new Date('2026-12-22T02:05:00.000Z'));
  assert.equal(store.jobs.length, 1, '同一 job+课程+revision 去重');
  assert.equal(store.jobs[0].importedAt, '2026-12-22T02:05:00.000Z');
  store = upsertTextbookImportJob(store, job, { ...meta, courseRevision: 2 }, NOW);
  assert.equal(store.jobs.length, 2, '不同 revision 是不同记录');
  assert.equal(store.jobs[0].recordId, 'pdfjob:job-0:2|pdf-morning-course|r2');

  for (let index = 1; index <= 24; index += 1) {
    store = upsertTextbookImportJob(store, makeJob(index), meta, new Date(NOW.getTime() + index * 1000));
  }
  assert.equal(store.jobs.length, MAX_TEXTBOOK_IMPORT_JOBS);
  assert.equal(store.jobs[0].jobId, 'pdfjob:job-24:2');
  assert.equal(store.jobs.some((item) => item.jobId === 'pdfjob:job-0:2'), false, '超出上限的旧记录被淘汰');
  assert.equal(validateTextbookImportJobsStore(store)?.jobs.length, 20);

  const removed = removeTextbookImportJob(store, store.jobs[0].recordId);
  assert.equal(removed.jobs.length, 19);
  assert.equal(removed.jobs.some((item) => item.jobId === 'pdfjob:job-24:2'), false);
});

test('来源记录校验拒绝坏页数/行范围/字符范围/hash/重复 recordId/版本与超限', () => {
  const store = upsertTextbookImportJob({ version: 1, jobs: [] }, makeJob(0), meta, NOW);
  assert.equal(validateTextbookImportJobsStore(store)?.jobs.length, 1);
  const tamper = (mutate) => {
    const clone = structuredClone(store);
    mutate(clone);
    return validateTextbookImportJobsStore(clone);
  };
  assert.equal(tamper((value) => { value.version = 2; }), null);
  assert.equal(tamper((value) => { value.jobs[0].pageCount = 9; }), null);
  assert.equal(tamper((value) => { value.jobs[0].pages.pop(); value.jobs[0].pageCount = 1; }), null, 'pageCount 与 pages 长度不一致');
  assert.equal(tamper((value) => { value.jobs[0].chunks[0].lineEnd = 0; }), null);
  assert.equal(tamper((value) => { value.jobs[0].chunks[0].charStart = 10; value.jobs[0].chunks[0].charEnd = 5; }), null);
  assert.equal(tamper((value) => { value.jobs[0].chunks[0].textHash = ''; }), null);
  assert.equal(tamper((value) => { value.jobs[0].chunks.push({ ...value.jobs[0].chunks[0] }); }), null, '重复 chunkId');
  assert.equal(tamper((value) => { value.jobs[0].recordId = 'arbitrary-id'; }), null, 'recordId 必须与 job/课程/revision 一致');
  assert.equal(tamper((value) => { value.jobs[0].pages[0].pageNumber = 8; }), null);
  assert.equal(tamper((value) => { value.jobs[0].sourceRefCount = -1; }), null);
  assert.equal(tamper((value) => { value.jobs[0].textEdited = 'no'; }), null);
  assert.equal(tamper((value) => { value.jobs[0].createdAt = 'not-date'; }), null);
  assert.equal(tamper((value) => { value.jobs.push(structuredClone(value.jobs[0])); }), null, '重复 recordId');
  assert.equal(tamper((value) => { value.jobs = Array.from({ length: 21 }, (_, index) => ({
    ...structuredClone(value.jobs[0]), recordId: `r-${index}`, jobId: `job-${index}`,
  })); }), null);
  assert.equal(validateTextbookImportJobsStore(null), null);
  assert.equal(validateTextbookImportJobsStore({ version: 1, jobs: [] })?.jobs.length, 0);
});

test('备份包含并校验 textbookImportJobs；导入可往返，坏记录使整个备份被拒绝', () => {
  const map = new Map();
  const storage = {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
  };
  const store = upsertTextbookImportJob({ version: 1, jobs: [] }, makeJob(0), meta, NOW);
  storage.setItem(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY, JSON.stringify(store));
  const backup = createBackup(storage, new Date('2026-12-22T03:00:00.000Z'));
  assert.equal(backup.textbookImportJobs?.jobs.length, 1);
  assert.equal(backup.textbookImportJobs.jobs[0].courseId, 'pdf-morning-course');
  assert.equal(JSON.stringify(backup).includes('SECRET PAGE'), false);

  const target = new Map();
  const targetStorage = {
    getItem(key) { return target.has(key) ? target.get(key) : null; },
    setItem(key, value) { target.set(key, String(value)); },
    removeItem(key) { target.delete(key); },
  };
  let restoredEvents = 0;
  const eventTarget = new EventTarget();
  eventTarget.addEventListener('yaya-backup-restored', () => { restoredEvents += 1; });
  const previousWindow = globalThis.window;
  globalThis.window = eventTarget;
  let imported;
  try {
    imported = importAll(JSON.parse(JSON.stringify(backup)), targetStorage);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  assert.equal(restoredEvents, 1, '备份恢复成功后应通知同页面板刷新来源记录');
  assert.equal(imported.textbookImportJobs?.jobs[0].recordId, store.jobs[0].recordId);
  assert.equal(validateTextbookImportJobsStore(JSON.parse(target.get(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY)))?.jobs.length, 1);

  // 手改备份夹带未知 preview 字段：校验通过但写入前必须按 sanitize 后 store 落盘，不泄漏原文。
  const withExtra = structuredClone(backup);
  withExtra.textbookImportJobs.jobs[0].pages[0].preview = 'LEAKED PAGE PREVIEW';
  const sanitizedTarget = new Map();
  const sanitizedStorage = {
    getItem(key) { return sanitizedTarget.has(key) ? sanitizedTarget.get(key) : null; },
    setItem(key, value) { sanitizedTarget.set(key, String(value)); },
    removeItem(key) { sanitizedTarget.delete(key); },
  };
  importAll(withExtra, sanitizedStorage);
  const storedJobs = JSON.parse(sanitizedTarget.get(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY));
  assert.equal(JSON.stringify(storedJobs).includes('LEAKED PAGE PREVIEW'), false);
  assert.equal(storedJobs.jobs[0].pages[0].preview, undefined);

  const corrupt = structuredClone(backup);
  corrupt.textbookImportJobs.jobs[0].pageCount = 99;
  assert.throws(() => importAll(corrupt, targetStorage), /textbookImportJobs/);
  const legacy = structuredClone(backup);
  delete legacy.textbookImportJobs;
  assert.equal(importAll(legacy, targetStorage).textbookImportJobs, undefined);
});
