import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TEXTBOOK_IMPORT_METADATA, parseTextbookImport } from '../src/lib/textbookImport.ts';
import { validateCoursePackage } from '../src/lib/coursePackage.ts';
import { PDF_TEXTBOOK_SAMPLE_PAGES } from './pdfFixture.ts';

const source = {
  documentId: 'pdf:sha256:test-source',
  linePages: [1, 1, 1, 1, 1, 0, 2, 2, 2, 2, 2],
  pageChunks: [
    { page: 1, chunkId: 'pdf:test:p1', lineStart: 1, lineEnd: 5, charStart: 0, charEnd: 109, textHash: 'fnv1a-11111111' },
    { page: 2, chunkId: 'pdf:test:p2', lineStart: 7, lineEnd: 11, charStart: 111, charEnd: 236, textHash: 'fnv1a-22222222' },
  ],
};
const metadata = { ...DEFAULT_TEXTBOOK_IMPORT_METADATA, rightsConfirmed: true };
const sampleText = [...PDF_TEXTBOOK_SAMPLE_PAGES[0], '', ...PDF_TEXTBOOK_SAMPLE_PAGES[1]].join('\n');

test('PDF 来源选项把活动绑定到页级 chunk：行→页映射、预览来源页、旧文本无来源字段', () => {
  const text = sampleText;
  const result = parseTextbookImport(metadata, text, { source });
  assert.equal(result.package !== null, true, result.errors.join(' | '));
  const live = result.package.units[0].lessons[0].activities[0];
  const words = result.package.units[0].lessons[1].activities[0];
  assert.deepEqual(live.sourceRefs, [{
    documentId: 'pdf:sha256:test-source', chunkId: 'pdf:test:p1', page: 1,
    lineStart: 1, lineEnd: 5, charStart: 0, charEnd: 109, quoteHash: 'fnv1a-11111111',
  }]);
  assert.deepEqual(words.sourceRefs, [{
    documentId: 'pdf:sha256:test-source', chunkId: 'pdf:test:p2', page: 2,
    lineStart: 7, lineEnd: 11, charStart: 111, charEnd: 236, quoteHash: 'fnv1a-22222222',
  }]);
  assert.deepEqual(result.preview.units[0].lessons[0].activities[0].sourcePages, [1]);
  assert.deepEqual(result.preview.units[0].lessons[1].activities[0].sourcePages, [2]);
  assert.deepEqual(result.errors, []);

  // 没有 source 选项（TXT/Markdown）→ 不写 sourceRefs，旧格式与预览保持不变。
  const plain = parseTextbookImport(metadata, text);
  assert.equal(plain.package !== null, true);
  assert.equal(plain.package.units[0].lessons[0].activities[0].sourceRefs, undefined);
  assert.equal(plain.package.units[0].lessons[1].activities[0].sourceRefs, undefined);
  assert.equal(plain.preview.units[0].lessons[0].activities[0].sourcePages, undefined);

  // 页映射缺失（如手动编辑越界）时宁可不加来源，也不伪造页号。
  const noChunks = parseTextbookImport(metadata, text, { source: { ...source, pageChunks: [] } });
  assert.equal(noChunks.package.units[0].lessons[0].activities[0].sourceRefs, undefined);
  const shifted = parseTextbookImport(metadata, text, { source: { ...source, linePages: [] } });
  assert.equal(shifted.package.units[0].lessons[0].activities[0].sourceRefs, undefined);
});

test('课程包校验接受并保留合法 sourceRefs，拒绝坏页码/行/字符范围/空来源/非对象', () => {
  const base = parseTextbookImport(metadata, sampleText, { source });
  assert.equal(base.package !== null, true);
  const valid = validateCoursePackage(base.package);
  assert.equal(valid.package !== null, true, valid.errors.join(' | '));
  assert.deepEqual(valid.package.units[0].lessons[0].activities[0].sourceRefs, base.package.units[0].lessons[0].activities[0].sourceRefs);
  assert.deepEqual(valid.package.units[0].lessons[1].activities[0].sourceRefs, base.package.units[0].lessons[1].activities[0].sourceRefs);

  const tamper = (mutate) => {
    const clone = structuredClone(base.package);
    mutate(clone.units[0].lessons[0].activities[0].sourceRefs);
    return validateCoursePackage(clone);
  };
  assert.equal(tamper((refs) => { refs[0].page = 0; }).package, null);
  assert.match(tamper((refs) => { refs[0].page = 0; }).errors.join(' '), /page/);
  assert.equal(tamper((refs) => { refs[0].lineStart = 9; refs[0].lineEnd = 2; }).package, null);
  assert.match(tamper((refs) => { refs[0].charStart = 10; refs[0].charEnd = 9; }).errors.join(' '), /charStart/);
  assert.equal(tamper((refs) => { refs[0].quoteHash = ''; }).package, null);
  assert.equal(tamper((refs) => { refs[0].documentId = ''; }).package, null);
  assert.equal(tamper((refs) => { refs.length = 0; }).package, null);
  const nonArray = structuredClone(base.package);
  nonArray.units[0].lessons[0].activities[0].sourceRefs = 'src';
  assert.equal(validateCoursePackage(nonArray).package, null);
  const duplicate = structuredClone(base.package);
  duplicate.units[0].lessons[0].activities[0].sourceRefs.push({ ...base.package.units[0].lessons[0].activities[0].sourceRefs[0] });
  assert.equal(validateCoursePackage(duplicate).package, null);
  assert.match(validateCoursePackage(duplicate).errors.join(' '), /不能重复/);
  const tooMany = structuredClone(base.package);
  tooMany.units[0].lessons[0].activities[0].sourceRefs = Array.from({ length: 25 }, (_, index) => ({
    ...base.package.units[0].lessons[0].activities[0].sourceRefs[0], page: index + 1, chunkId: `pdf:test:p${index + 1}`,
  }));
  assert.equal(validateCoursePackage(tooMany).package, null);
  // 12 句分布在标题页+12 个内容页时会有 13 条来源；上限 24 不应误拒原有的最长实时活动。
  const thirteen = structuredClone(base.package);
  thirteen.units[0].lessons[0].activities[0].sourceRefs = Array.from({ length: 13 }, (_, index) => ({
    ...base.package.units[0].lessons[0].activities[0].sourceRefs[0], page: index + 1, chunkId: `pdf:test:p${index + 1}`,
  }));
  const thirteenValid = validateCoursePackage(thirteen);
  assert.equal(thirteenValid.package !== null, true, thirteenValid.errors.join(' | '));
  assert.equal(thirteenValid.package.units[0].lessons[0].activities[0].sourceRefs.length, 13, '13 条合法来源必须保留而不是被 slice 静默丢弃');

  // 端到端：标题页 + 12 句各占一页 → 13 条来源，解析与校验全程保留。
  const numbers = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  const longLines = ['# Long Unit', '## Many Pages', '### Listen', ...numbers.map((word) => `- I see ${word}. | 看见${word}。`)];
  const linePages = [1, 1, 1, ...numbers.map((_, index) => index + 2)];
  const lineOffsets = [];
  let cursor = 0;
  for (const line of longLines) { lineOffsets.push(cursor); cursor += line.length + 1; }
  const pageChunks = [1, ...numbers.map((_, index) => index + 2)].map((page, index) => {
    const first = index === 0 ? 0 : 3 + index - 1;
    const last = index === 0 ? 2 : 3 + index - 1;
    return {
      page, chunkId: `pdf:test:p${page}`, lineStart: first + 1, lineEnd: last + 1,
      charStart: lineOffsets[first], charEnd: lineOffsets[last] + longLines[last].length, textHash: `fnv1a-${String(page).padStart(8, '0')}`,
    };
  });
  const longResult = parseTextbookImport(metadata, longLines.join('\n'), {
    source: { documentId: 'pdf:sha256:long', linePages, pageChunks },
  });
  assert.equal(longResult.package !== null, true, longResult.errors.join(' | '));
  const longActivity = longResult.package.units[0].lessons[0].activities[0];
  assert.equal(longActivity.sourceRefs.length, 13);
  assert.deepEqual(longActivity.sourceRefs.map((ref) => ref.page), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(longResult.preview.units[0].lessons[0].activities[0].sourcePages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  const longValid = validateCoursePackage(longResult.package);
  assert.equal(longValid.package !== null, true, longValid.errors.join(' | '));
  assert.equal(longValid.package.units[0].lessons[0].activities[0].sourceRefs.length, 13);
});
