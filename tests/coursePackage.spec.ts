import { expect, test } from './fixtures';

function courseFixture() {
  return {
    format: 'yaya-course-package',
    version: 1,
    id: 'mini-course',
    revision: 1,
    title: '迷你课程包',
    description: '用于验证教材导入与课堂活动。',
    language: 'en-zh',
    ageMonths: { minMonths: 23, maxMonths: 36 },
    license: {
      kind: 'project-owned',
      name: '项目方自有内容',
      url: null,
      attribution: '测试作者自编课程。',
      holder: '测试作者',
    },
    credits: [{
      title: 'Baby Babble',
      attribution: 'Baby Babble — written by Katherine Graham, illustrated by Nicola Anne Smith, designed by Sarah Slater, edited by Nicola Rijsdijk. Published by Book Dash (bookdash.org) under CC BY 4.0.',
      source: 'https://bookdash.org/books/baby-babble/',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    }],
    units: [{
      id: 'unit-mini',
      title: '示例单元A',
      lessons: [{
        id: 'lesson-mini',
        title: '第一课',
        activities: [
          {
            id: 'live-mini',
            type: 'live_dialogue',
            title: '实时对话',
            sentences: [
              { id: 'mini-hello', en: 'Hello baby.', zh: '你好，宝宝。' },
              { id: 'mini-bye', en: 'Bye-bye.', zh: '再见。' },
            ],
          },
          {
            id: 'words-mini',
            type: 'guided_words',
            title: '听词点图：mini',
            targets: [
              { optionId: 'milk', modelEn: 'More milk.', modelZh: '再来点牛奶。' },
              { optionId: 'water', modelEn: 'More water.', modelZh: '再来点水。' },
              { optionId: 'mouth', modelEn: 'Open wide.', modelZh: '张开嘴。' },
            ],
          },
          {
            id: 'reading-mini',
            type: 'guided_reading',
            title: '共读：Baby Babble',
            prompts: [{
              bookSlug: 'baby-babble',
              pageIndex: 0,
              promptEn: 'Find the peas!',
              promptZh: '找一找豌豆。',
              choices: [
                { id: 'peas', labelEn: 'peas', labelZh: '豌豆', emoji: '🫛' },
                { id: 'milk', labelEn: 'milk', labelZh: '牛奶', emoji: '🥛' },
                { id: 'apple', labelEn: 'apple', labelZh: '苹果', emoji: '🍎' },
              ],
              correctChoiceId: 'peas',
            }],
          },
        ],
      }],
    }],
  };
}

test('家长能下载模板、导入版本化课程包；错误许可被拒绝，有效包立即驱动导学与课堂进度', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const courseRegion = settings.getByRole('region', { name: '教材与课程包' });
  await expect(courseRegion.getByLabel('当前教材')).toHaveValue('yaya-starter-23-36');
  await expect(courseRegion).toContainText('已体验 0 / 20');

  const downloadPromise = page.waitForEvent('download');
  await courseRegion.getByRole('button', { name: '下载示例课程包' }).click();
  expect((await downloadPromise).suggestedFilename()).toBe('yaya-course-package-template.json');

  await courseRegion.getByLabel('导入课程包文件').setInputFiles({
    name: 'too-big.json',
    mimeType: 'application/json',
    buffer: Buffer.alloc(2 * 1024 * 1024 + 1, 0x20),
  });
  await expect(page.locator('.toast')).toContainText('导入失败');
  await expect(page.locator('.toast')).toContainText('课程包文件过大');
  await expect(courseRegion.getByLabel('当前教材')).toHaveValue('yaya-starter-23-36');

  await courseRegion.getByLabel('导入课程包文件').setInputFiles({
    name: 'deep.json',
    mimeType: 'application/json',
    buffer: Buffer.from(`${'['.repeat(50000)}${']'.repeat(50000)}`),
  });
  await expect(page.locator('.toast')).toContainText('课程包 JSON 嵌套过深');
  await expect(courseRegion.getByLabel('当前教材')).toHaveValue('yaya-starter-23-36');

  const badLicense = courseFixture();
  badLicense.license.kind = 'cc-by-4.0';
  badLicense.license.url = 'https://example.com/not-a-license';
  await courseRegion.getByLabel('导入课程包文件').setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(badLicense)),
  });
  await expect(page.locator('.toast')).toContainText('导入失败');
  await expect(page.locator('.toast')).toContainText('标准许可链接');
  await expect(courseRegion.getByLabel('当前教材')).toHaveValue('yaya-starter-23-36');

  const good = courseFixture();
  await courseRegion.getByLabel('导入课程包文件').setInputFiles({
    name: 'mini.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(good)),
  });
  await expect(page.locator('.toast')).toContainText('已校验并导入《迷你课程包》r1');
  await expect(courseRegion.getByLabel('当前教材')).toHaveValue('mini-course');
  await expect(courseRegion).toContainText('迷你课程包');
  await expect(courseRegion).toContainText('示例单元A · 第一课 · 实时对话');
  await expect(courseRegion).toContainText('已体验 0 / 3');
  await expect(courseRegion).toContainText('测试作者');
  await settings.getByRole('button', { name: '完成', exact: true }).click();

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('示例单元A · 听词点图：mini');
  const pick = (name: string) => lesson.getByRole('button', { name, exact: true });
  await expect(pick('milk')).toBeEnabled();
  await pick('milk').click();
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(lesson).toContainText('All done!');
  await expect.poll(() => page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = store.progresses?.find((item: { packageId: string }) => item.packageId === 'mini-course');
    return progress?.activities?.['unit-mini::lesson-mini::words-mini']?.status;
  })).toBe('completed');

  await lesson.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByRole('dialog').getByRole('region', { name: '教材与课程包' })).toContainText('已体验 1 / 3');
  await page.getByRole('dialog').getByRole('button', { name: '完成', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByRole('dialog').getByLabel('当前教材')).toHaveValue('mini-course');
  await page.getByRole('dialog').getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toContainText('示例单元A · 听词点图：mini');
  await page.getByRole('region', { name: '导学小课堂' }).getByRole('button', { name: '退出导学小课堂' }).click();
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('dialog').getByLabel('当前教材').selectOption('yaya-starter-23-36');
  await expect(page.locator('.toast')).toContainText('已切换到《芽芽双语启蒙 · 内置课程》r1');
  await expect(page.getByRole('dialog').getByRole('region', { name: '教材与课程包' })).toContainText('已体验 0 / 20');
});
