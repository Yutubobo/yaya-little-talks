import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PDF_IMPORT_MAX_BYTES,
  PDF_IMPORT_MAX_DURATION_MS,
  PDF_IMPORT_MAX_ITEMS_PER_PAGE,
  extractPdfTextbook,
  hasPdfEncryptMarker,
  isPdfBytes,
  linesFromPdfTextItems,
  pdfCharLimitExceeded,
  pdfDurationLimitExceeded,
  pdfPageItemLimitExceeded,
  summarizePdfImportJob,
} from '../src/lib/pdfTextImport.ts';
import { DEFAULT_TEXTBOOK_IMPORT_METADATA, MAX_TEXTBOOK_IMPORT_CHARS, parseTextbookImport } from '../src/lib/textbookImport.ts';
import { buildTextPdf, PDF_TEXTBOOK_SAMPLE_PAGES } from './pdfFixture.ts';

const NOW_MS = Date.parse('2026-12-21T15:00:00.000Z');

test('PDF 文本行重建：按 y 自上而下、同 y 内按 x 合并、忽略空项与坏坐标', () => {
  const items = [
    { str: 'second line', transform: [1, 0, 0, 1, 72, 700] },
    { str: 'world', transform: [1, 0, 0, 1, 140, 720] },
    { str: 'Hello', transform: [1, 0, 0, 1, 72, 720] },
    { str: '   ', transform: [1, 0, 0, 1, 72, 680] },
    { str: 'near same line', transform: [1, 0, 0, 1, 90, 721.5] },
    { str: 'bad coords', transform: 'nope' },
    null,
  ];
  const lines = linesFromPdfTextItems(items);
  assert.equal(lines[0], 'Hello near same line world');
  assert.equal(lines[1], 'second line');
  assert.ok(lines.includes('bad coords'), '坏 transform 仍保留文本但坐标按 0 处理');
  assert.equal(lines.length, 3);
  assert.deepEqual(linesFromPdfTextItems([]), []);
  assert.deepEqual(linesFromPdfTextItems([{ str: '  ' }, {}]), []);
});

test('PDF 文件前置校验：只接受真实 PDF、拒绝空/伪造/过大/错误扩展名并给出内容指纹', async () => {
  assert.equal(isPdfBytes(Buffer.from('%PDF-1.7\n...', 'latin1')), true);
  assert.equal(isPdfBytes(Buffer.from('not a pdf', 'latin1')), false);
  assert.equal(isPdfBytes(new Uint8Array(2)), false);
  assert.equal(hasPdfEncryptMarker(Buffer.from('%PDF-1.4\n<< /Encrypt 9 0 R >>', 'latin1')), true);
  assert.equal(hasPdfEncryptMarker(buildTextPdf(PDF_TEXTBOOK_SAMPLE_PAGES)), false);

  const wrongExtension = await extractPdfTextbook({ fileName: 'lesson.txt', bytes: Buffer.from('%PDF-1.4\n') }, { nowMs: NOW_MS });
  assert.equal(wrongExtension.job.status, 'rejected');
  assert.match(wrongExtension.errors[0], /只支持 \.pdf/);
  assert.equal(wrongExtension.text, '');

  const empty = await extractPdfTextbook({ fileName: 'empty.pdf', bytes: new Uint8Array() }, { nowMs: NOW_MS });
  assert.equal(empty.job.status, 'rejected');
  assert.match(empty.errors[0], /文件为空/);

  const fake = await extractPdfTextbook({ fileName: 'fake.pdf', bytes: Buffer.from('not a pdf') }, { nowMs: NOW_MS });
  assert.equal(fake.job.status, 'rejected');
  assert.match(fake.errors[0], /缺少 %PDF- 文件头/);
  assert.match(fake.job.contentHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(fake.job.createdAt, new Date(NOW_MS).toISOString());

  const big = await extractPdfTextbook({ fileName: 'big.pdf', bytes: Buffer.from('%PDF-1.4\n') }, { maxBytes: 4, nowMs: NOW_MS });
  assert.equal(big.job.status, 'rejected');
  assert.match(big.errors[0], /文件过大/);

  const encrypted = await extractPdfTextbook({
    fileName: 'locked.pdf', bytes: Buffer.from('%PDF-1.4\n1 0 obj << /Encrypt 2 0 R >> endobj\n', 'latin1'),
  }, { nowMs: NOW_MS });
  assert.equal(encrypted.job.status, 'rejected');
  assert.match(encrypted.errors[0], /已加密/);

  const summary = summarizePdfImportJob(fake.job);
  assert.equal(summary.status, 'rejected');
  assert.equal(summary.pageCount, 0);
  assert.equal(summary.chunkCount, 0);
  assert.match(summary.contentHash, /^sha256:/);
  assert.equal(summary.errors[0], fake.errors[0]);
  assert.equal(PDF_IMPORT_MAX_BYTES, 8 * 1024 * 1024);
});

test('PDF 提取复杂资源边界：每页 2 万文本项、总字符 128k 与 30 秒预算 fail-closed', () => {
  assert.equal(PDF_IMPORT_MAX_ITEMS_PER_PAGE, 20_000);
  assert.equal(PDF_IMPORT_MAX_DURATION_MS, 30_000);
  assert.equal(pdfPageItemLimitExceeded(PDF_IMPORT_MAX_ITEMS_PER_PAGE), false);
  assert.equal(pdfPageItemLimitExceeded(PDF_IMPORT_MAX_ITEMS_PER_PAGE + 1), true);
  assert.equal(pdfPageItemLimitExceeded(Number.POSITIVE_INFINITY), true);
  assert.equal(pdfPageItemLimitExceeded(Number.NaN), true);
  assert.equal(pdfCharLimitExceeded(MAX_TEXTBOOK_IMPORT_CHARS), false);
  assert.equal(pdfCharLimitExceeded(MAX_TEXTBOOK_IMPORT_CHARS + 1), true);
  assert.equal(pdfCharLimitExceeded(Number.POSITIVE_INFINITY), true);
  assert.equal(pdfCharLimitExceeded(Number.NaN), true);
  assert.equal(pdfDurationLimitExceeded(PDF_IMPORT_MAX_DURATION_MS), false);
  assert.equal(pdfDurationLimitExceeded(PDF_IMPORT_MAX_DURATION_MS + 1), true);
  assert.equal(pdfDurationLimitExceeded(Number.NaN), true);
  assert.equal(pdfDurationLimitExceeded(Number.POSITIVE_INFINITY), true);
});

test('PDF 提取资源预算在真实提取路径生效：正常提取、字符早停、每页项数上限、超时与 destroy', async () => {
  function fakeDoc(pages, options = {}) {
    const state = { destroyed: false, accessed: [] };
    return {
      state,
      doc: {
        numPages: pages.length,
        async getPage(pageNumber) {
          state.accessed.push(pageNumber);
          return {
            async getTextContent() {
              if (options.hangContent) await new Promise(() => {});
              return { items: pages[pageNumber - 1] || [] };
            },
          };
        },
        async destroy() { state.destroyed = true; },
      },
    };
  }
  const input = { fileName: 'fake.pdf', mimeType: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n') };
  const item = (str) => ({ str, transform: [1, 0, 0, 1, 72, 700] });

  const normal = fakeDoc([[item('Hello')], [item('World')]]);
  const ok = await extractPdfTextbook(input, { nowMs: NOW_MS, loadDocument: async () => normal.doc });
  assert.equal(ok.job.status, 'extracted');
  assert.equal(ok.job.pageCount, 2);
  assert.equal(ok.text, 'Hello\n\nWorld');
  assert.deepEqual(normal.state.accessed, [1, 2]);
  assert.equal(normal.state.destroyed, true);

  const tooLong = fakeDoc([[item('abcdefghij')], [item('never-read')], [item('never-read-2')]]);
  const long = await extractPdfTextbook(input, { nowMs: NOW_MS, maxChars: 5, loadDocument: async () => tooLong.doc });
  assert.equal(long.job.status, 'rejected');
  assert.match(long.errors[0], /文本过长/);
  assert.deepEqual(tooLong.state.accessed, [1], '字符超限后不得继续提取后续页');
  assert.equal(tooLong.state.destroyed, true);

  const tooManyItems = fakeDoc([[item('a'), item('b'), item('c')], [item('never-read')]]);
  const many = await extractPdfTextbook(input, { nowMs: NOW_MS, maxItemsPerPage: 2, loadDocument: async () => tooManyItems.doc });
  assert.equal(many.job.status, 'rejected');
  assert.match(many.errors[0], /文本元素过多/);
  assert.deepEqual(tooManyItems.state.accessed, [1]);
  assert.equal(tooManyItems.state.destroyed, true);

  const hanging = fakeDoc([[item('never-resolves')]], { hangContent: true });
  const timeout = await extractPdfTextbook(input, { nowMs: NOW_MS, maxDurationMs: 25, loadDocument: async () => hanging.doc });
  assert.equal(timeout.job.status, 'rejected');
  assert.match(timeout.errors[0], /提取超时/);
  assert.equal(hanging.state.destroyed, true);

  const loadingTimeout = await extractPdfTextbook(input, {
    nowMs: NOW_MS,
    maxDurationMs: 25,
    loadDocument: () => new Promise(() => {}),
  });
  assert.equal(loadingTimeout.job.status, 'rejected');
  assert.match(loadingTimeout.errors[0], /提取超时/);
});

test('PDF 友好英文小节别名进入原受控解析：Listen/Point 映射为 live_dialogue/guided_words', () => {
  const text = PDF_TEXTBOOK_SAMPLE_PAGES.flat().join('\n');
  const result = parseTextbookImport({ ...DEFAULT_TEXTBOOK_IMPORT_METADATA, rightsConfirmed: true }, text);
  assert.equal(result.package !== null, true, result.errors.join(' | '));
  assert.equal(result.stats.units, 1);
  assert.equal(result.stats.lessons, 2);
  assert.equal(result.stats.activities, 2);
  assert.equal(result.stats.sentences, 2);
  assert.equal(result.stats.wordTargets, 3);
  assert.equal(result.package.units[0].lessons[0].activities[0].type, 'live_dialogue');
  assert.equal(result.package.units[0].lessons[1].activities[0].type, 'guided_words');
  assert.equal(result.package.units[0].lessons[1].activities[0].targets[0].optionId, 'milk');
  // 原型链属性不能冒充小节标题（既有的受控标题绕过风险，本轮顺手修）。
  const proto = parseTextbookImport({ ...DEFAULT_TEXTBOOK_IMPORT_METADATA, rightsConfirmed: true },
    '# Unit\n## Lesson\n### constructor\n- milk | More milk. | More milk.\n- water | More water. | More water.\n- mouth | Open wide. | Open wide.\n');
  assert.equal(proto.package, null);
  assert.ok(proto.errors.some((error) => error.includes('不支持的小节')));
  // 生成的测试 PDF 确实是合法 PDF 字节，供浏览器验收用。
  assert.equal(isPdfBytes(buildTextPdf(PDF_TEXTBOOK_SAMPLE_PAGES)), true);
});
