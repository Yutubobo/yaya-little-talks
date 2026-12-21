import { expect, test } from '@playwright/test';
import { DEFAULT_TEXTBOOK_IMPORT_METADATA, TEXTBOOK_IMPORT_SAMPLE, parseTextbookImport } from '../src/lib/textbookImport';
import { installRealtimeHarness, startRealtime } from './realtimeHarness';

test('家长可粘贴或读取 TXT/Markdown 教材、预览确认后安装为版本化课程并自动递增版本', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const region = settings.getByRole('region', { name: '教材与课程包' });
  await region.locator('summary').filter({ hasText: '从 TXT / Markdown 导入教材' }).click();
  await expect(region.getByRole('button', { name: '确认并导入为课程包' })).toBeDisabled();

  await region.getByRole('button', { name: '填入示例文本' }).click();
  await expect(region.getByRole('alert')).toContainText('使用或改编权');
  await expect(region.getByRole('button', { name: '确认并导入为课程包' })).toBeDisabled();
  await region.getByLabel('教材名称').fill('家庭睡前与早餐课');
  await region.getByLabel('课程 ID').fill('family-night-breakfast');
  await region.getByRole('checkbox', { name: /我确认拥有这份文本/ }).check();
  await expect(region.getByRole('alert')).toHaveCount(0);
  await expect(region.getByRole('region', { name: '教材解析预览' })).toContainText('2 个单元 · 3 课 · 3 个活动 · 6 句 · 3 个目标词');
  await expect(region.getByRole('button', { name: '确认并导入为课程包' })).toBeEnabled();

  await region.getByRole('button', { name: '确认并导入为课程包' }).click();
  await expect(page.locator('.toast')).toContainText('已校验并导入《家庭睡前与早餐课》r1');
  await expect(region.getByLabel('当前教材')).toHaveValue('family-night-breakfast');
  await expect(region).toContainText('家庭睡前与早餐课');
  await expect(region.getByRole('status')).toContainText('已导入《家庭睡前与早餐课》r1');
  await expect(region.getByLabel('版本号')).toHaveValue('2');

  let library = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-course-library-v1') || '{}'));
  expect(library.activeId).toBe('family-night-breakfast');
  expect(library.imported[0]).toMatchObject({ title: '家庭睡前与早餐课', revision: 1 });
  expect(library.imported[0].units[0].lessons[0].activities[0]).toMatchObject({ type: 'live_dialogue', title: '听一听：起床啦' });
  expect(library.imported[0].license).toMatchObject({ holder: '家长本人', attribution: '本教材由家长提供并确认拥有使用权限。' });

  const customText = '# 公园散步\n## 看鸭子\n### 听一听\n- Look at the ducks. | 看那些鸭子。\n- Let us feed them. | 我们来喂它们吧。\n';
  await region.getByLabel('选择 TXT、Markdown 或 PDF 教材文件').setInputFiles({
    name: 'park-walk.txt', mimeType: 'text/plain', buffer: Buffer.from(customText, 'utf8'),
  });
  await expect(region).toContainText('已读取：park-walk.txt');
  await expect(region.getByRole('alert')).toContainText('使用或改编权');
  await region.getByRole('checkbox', { name: /我确认拥有这份文本/ }).check();
  await expect(region.getByRole('region', { name: '教材解析预览' })).toContainText('1 个单元 · 1 课 · 1 个活动 · 2 句');
  await region.getByRole('button', { name: '确认并导入为课程包' }).click();
  await expect(page.locator('.toast')).toContainText('已校验并导入《家庭睡前与早餐课》r2');
  library = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-course-library-v1') || '{}'));
  expect(library.imported).toHaveLength(1);
  expect(library.imported[0]).toMatchObject({ revision: 2 });
  expect(library.imported[0].units).toHaveLength(1);
  expect(library.imported[0].units[0]).toMatchObject({ title: '公园散步' });
  expect(library.imported[0].units[0].lessons[0].activities[0].sentences).toEqual([
    { id: 'u1-l1-s1', en: 'Look at the ducks.', zh: '看那些鸭子。' },
    { id: 'u1-l1-s2', en: 'Let us feed them.', zh: '我们来喂它们吧。' },
  ]);

  await region.getByRole('checkbox', { name: /我确认拥有这份文本/ }).check();
  await region.getByLabel(/教材正文/).fill('无法识别的普通段落。');
  await expect(region.getByRole('alert')).toContainText('第 1 行');
  await expect(region.getByRole('button', { name: '确认并导入为课程包' })).toBeDisabled();
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByRole('region', { name: '教材进度' })).toContainText('公园散步');
});

test('从本机导入的文本课程进入实时课堂时会携带完整课程包上下文供服务端重新校验', async ({ page }) => {
  const draft = parseTextbookImport({ ...DEFAULT_TEXTBOOK_IMPORT_METADATA, rightsConfirmed: true }, TEXTBOOK_IMPORT_SAMPLE);
  expect(draft.package).not.toBeNull();
  await installRealtimeHarness(page);
  const planInputs: Array<Record<string, unknown>> = [];
  await page.route('**/api/plan', async (route) => {
    const input = route.request().postDataJSON() as { sentenceCandidates?: Array<{ id: string; en: string; zh: string; isNew: boolean }> };
    planInputs.push(input);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ scenario: '家庭文本课', sentences: input.sentenceCandidates?.slice(0, 2) || [], coreWords: [] }),
    });
  });
  await page.addInitScript((packageValue) => {
    localStorage.setItem('yaya-course-library-v1', JSON.stringify({ version: 1, activeId: packageValue.id, imported: [packageValue] }));
  }, draft.package);
  await startRealtime(page);
  expect(planInputs).toHaveLength(1);
  expect(planInputs[0].courseContext).toMatchObject({
    source: 'local',
    packageId: 'family-text-course',
    revision: 1,
    activityKey: 'u1::u1-l1::u1-l1-live',
  });
  const localContext = planInputs[0].courseContext as { package?: { title?: string; units?: unknown[] } };
  expect(localContext.package).toMatchObject({ title: '我的家庭双语文本课' });
  expect(localContext.package?.units).toHaveLength(2);
});
