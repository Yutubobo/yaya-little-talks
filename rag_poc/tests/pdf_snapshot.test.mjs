import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPdfSnapshot, sha256Text } from '../pdf_snapshot.mjs';
import { buildTextPdf, PDF_TEXTBOOK_SAMPLE_PAGES } from '../../tests/pdfFixture.ts';

test('buildPdfSnapshot reuses PDF extraction and records provenance', async () => {
  const bytes = buildTextPdf(PDF_TEXTBOOK_SAMPLE_PAGES);
  const snapshot = await buildPdfSnapshot({
    fileName: 'C:\\private\\Morning Routine.pdf',
    bytes,
    title: '晨间流程',
    language: 'en',
    ageMinMonths: 23,
    ageMaxMonths: 36,
    rightsConfirmed: true,
    rightsNote: '自编测试资料',
    collectionIds: ['morning', 'morning', 'home'],
  });
  assert.equal(snapshot.schema_version, 1);
  assert.equal(snapshot.kind, 'pdf');
  assert.equal(snapshot.source_id, `pdf:${snapshot.source_hash}`);
  assert.equal(snapshot.original_file_name, 'Morning Routine.pdf');
  assert.equal(snapshot.page_count, 2);
  assert.equal(snapshot.page_by_line.length, snapshot.text.split('\n').length);
  assert.equal(snapshot.text_hash, sha256Text(snapshot.text));
  assert.match(snapshot.text, /Good morning/);
  assert.match(snapshot.text, /Breakfast/);
  assert.equal(snapshot.rights_confirmed, true);
  assert.equal(snapshot.extraction_warnings.length, 0);
  assert.deepEqual(snapshot.collection_ids, ['morning', 'home']);
  assert.equal(JSON.stringify(snapshot).includes('C:\\private'), false);
});

test('buildPdfSnapshot requires rights confirmation and a valid source id', async () => {
  const bytes = buildTextPdf(PDF_TEXTBOOK_SAMPLE_PAGES);
  await assert.rejects(
    buildPdfSnapshot({ fileName: 'sample.pdf', bytes, rightsConfirmed: false }),
    /使用权/,
  );
  await assert.rejects(
    buildPdfSnapshot({
      fileName: 'sample.pdf',
      bytes,
      rightsConfirmed: true,
      sourceId: 'explanation:nope',
    }),
    /source_id/,
  );
});
