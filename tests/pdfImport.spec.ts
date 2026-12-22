import { expect, test } from '@playwright/test';
import { buildTextPdf, PDF_TEXTBOOK_SAMPLE_PAGES } from './pdfFixture';

test('可搜索文本 PDF：本机提取页码/chunk/内容指纹，审核预览后导入版本化课程', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const region = settings.getByRole('region', { name: '教材与课程包' });
  await region.locator('summary').filter({ hasText: '从 TXT / Markdown 导入教材' }).click();
  await expect(region.getByRole('button', { name: '确认并导入为课程包' })).toBeDisabled();

  await region.getByLabel('选择 TXT、Markdown 或 PDF 教材文件').setInputFiles({
    name: 'morning-routine.pdf',
    mimeType: 'application/pdf',
    buffer: buildTextPdf(PDF_TEXTBOOK_SAMPLE_PAGES),
  });
  const source = region.getByRole('region', { name: 'PDF 提取来源' });
  await expect(source).toBeVisible({ timeout: 20_000 });
  await expect(source).toContainText('PDF 提取任务');
  await expect(source).toContainText('2 页');
  await expect(source).toContainText('2 个页级来源块');
  await expect(source).toContainText('状态 extracted');
  await expect(source).toContainText('未上传、未保存 PDF 原件');
  await expect(source.locator('.pdf-import-hash')).toContainText('sha256:');
  const contentHash = (await source.locator('.pdf-import-hash code').first().innerText()).trim();
  await source.locator('.pdf-import-sources summary').click();
  await expect(source).toContainText('pdf:');
  await expect(source).toContainText('第 1 页');
  await expect(source).toContainText('行 1–5');
  await expect(source).toContainText('# Morning Routine');
  await expect(source).toContainText('第 2 页');
  await expect(source).toContainText('行 7–11');
  await expect(source).toContainText('字符 0–109');
  await expect(source).toContainText('字符 111–236');
  // 页间空行不归属任何页；页级 textHash 与对应 chunk（行/字符半开区间）hash 一致。
  const pageHashes = await source.locator('[data-page-hash]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-page-hash')));
  const chunkHashes = await source.locator('[data-chunk-hash]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-chunk-hash')));
  expect(pageHashes).toHaveLength(2);
  expect(chunkHashes).toEqual(pageHashes);

  // 提取文本进入原审核流程：可读、可改、预览受控解析。
  const textarea = region.getByLabel(/教材正文/);
  await expect(textarea).toHaveValue(/^# Morning Routine\n## Wake Up\n### Listen\n- Good morning\. \| Good morning\./);
  await expect(textarea).toHaveValue(/- milk \| More milk\. \| More milk\./);
  await expect(region.getByRole('alert')).toContainText('使用或改编权');
  await region.getByLabel('教材名称').fill('PDF 早晨课');
  await region.getByLabel('课程 ID').fill('pdf-morning-course');
  await region.getByRole('checkbox', { name: /我确认拥有这份文本/ }).check();
  await expect(region.getByRole('region', { name: '教材解析预览' })).toContainText('1 个单元 · 2 课 · 2 个活动 · 2 句 · 3 个目标词');
  await expect(region.getByRole('region', { name: '教材解析预览' })).toContainText('来源页 1');
  await expect(region.getByRole('region', { name: '教材解析预览' })).toContainText('来源页 2');
  await expect(region.getByRole('button', { name: '确认并导入为课程包' })).toBeEnabled();
  await region.getByRole('button', { name: '确认并导入为课程包' }).click();
  await expect(page.locator('.toast')).toContainText('已校验并导入《PDF 早晨课》r1');
  await expect(region.getByRole('status')).toContainText('已导入《PDF 早晨课》r1');
  await expect(region.getByRole('region', { name: 'PDF 提取来源' })).toHaveCount(0);

  const library = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-course-library-v1') || '{}'));
  expect(library.activeId).toBe('pdf-morning-course');
  expect(library.imported[0]).toMatchObject({ title: 'PDF 早晨课', revision: 1 });
  expect(library.imported[0].units[0].lessons[0].activities[0]).toMatchObject({ type: 'live_dialogue' });
  expect(library.imported[0].units[0].lessons[1].activities[0]).toMatchObject({ type: 'guided_words' });
  // 活动来源随课程包持久化：documentId/hash 来自原始 PDF，页码/行/字符范围与 chunk 一致。
  const live = library.imported[0].units[0].lessons[0].activities[0];
  const words = library.imported[0].units[0].lessons[1].activities[0];
  expect(live.sourceRefs).toHaveLength(1);
  expect(live.sourceRefs[0]).toMatchObject({
    documentId: `pdf:${contentHash}`, page: 1, lineStart: 1, lineEnd: 5, charStart: 0, charEnd: 109, quoteHash: pageHashes[0],
  });
  expect(words.sourceRefs).toHaveLength(1);
  expect(words.sourceRefs[0]).toMatchObject({
    documentId: `pdf:${contentHash}`, page: 2, lineStart: 7, lineEnd: 11, charStart: 111, charEnd: 236, quoteHash: pageHashes[1],
  });

  // 导入来源记录只保存元数据/定位，不保存 PDF 原件或正文。
  const jobStore = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-textbook-import-jobs-v1') || '{}'));
  expect(jobStore).toMatchObject({ version: 1 });
  expect(jobStore.jobs).toHaveLength(1);
  expect(jobStore.jobs[0]).toMatchObject({
    fileName: 'morning-routine.pdf', contentHash, courseId: 'pdf-morning-course', courseRevision: 1,
    activityCount: 2, sourceRefCount: 2, textEdited: false, pageCount: 2,
  });
  expect(jobStore.jobs[0].chunks).toHaveLength(2);
  expect(jobStore.jobs[0].pages[0]).not.toHaveProperty('preview');
  expect(JSON.stringify(jobStore)).not.toContain('Good morning');
  expect(JSON.stringify(jobStore)).not.toContain('More milk');

  const history = region.getByRole('region', { name: 'PDF 导入来源记录' });
  await expect(history).toBeVisible();
  await expect(history).toContainText('morning-routine.pdf');
  await expect(history).toContainText('pdf-morning-course r1');
  await expect(history).toContainText('2 个活动 · 2 条活动来源');
  await expect(history).toContainText(contentHash);

  // 刷新后来源记录仍在；可按文件名/课程/指纹筛选、删除记录且不影响已导入课程。
  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  const reloadedRegion = page.getByRole('dialog').getByRole('region', { name: '教材与课程包' });
  await reloadedRegion.locator('summary').filter({ hasText: '从 TXT / Markdown 导入教材' }).click();
  const reloadedHistory = reloadedRegion.getByRole('region', { name: 'PDF 导入来源记录' });
  await expect(reloadedHistory).toContainText('morning-routine.pdf');
  const filter = reloadedHistory.getByLabel('筛选导入记录');
  await filter.fill('no-such-pdf');
  await expect(reloadedHistory).toContainText('没有匹配的导入记录');
  await filter.fill('morning-routine');
  await expect(reloadedHistory).toContainText('morning-routine.pdf');
  await reloadedHistory.getByRole('button', { name: '删除来源记录：morning-routine.pdf r1' }).click();
  await expect(reloadedRegion.getByRole('region', { name: 'PDF 导入来源记录' })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-textbook-import-jobs-v1') || '{}').jobs)).toEqual([]);
  const libraryAfterDelete = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-course-library-v1') || '{}'));
  expect(libraryAfterDelete.activeId).toBe('pdf-morning-course');
  expect(libraryAfterDelete.imported[0].units[0].lessons[0].activities[0].sourceRefs).toHaveLength(1);
});

test('扫描/空白 PDF 与伪造 PDF 被拒绝：不把无文本层当教材', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const region = settings.getByRole('region', { name: '教材与课程包' });
  await region.locator('summary').filter({ hasText: '从 TXT / Markdown 导入教材' }).click();
  const input = region.getByLabel('选择 TXT、Markdown 或 PDF 教材文件');

  await input.setInputFiles({
    name: 'scan.pdf', mimeType: 'application/pdf', buffer: buildTextPdf([[]]),
  });
  await expect(region.getByRole('alert')).toContainText('没有可提取的文本', { timeout: 20_000 });
  await expect(region.getByRole('button', { name: '确认并导入为课程包' })).toBeDisabled();
  await expect(region.getByRole('region', { name: 'PDF 提取来源' })).toContainText('状态 rejected');

  await input.setInputFiles({
    name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('this is not a pdf', 'utf8'),
  });
  await expect(region.getByRole('alert')).toContainText('缺少 %PDF- 文件头');
  await expect(region.getByRole('button', { name: '确认并导入为课程包' })).toBeDisabled();
});
