import { expect, test } from './fixtures';
import { installRealtimeHarness, startRealtime } from './realtimeHarness';

// 这些用例要逐项断言原生确认框的取消/确认，因此关闭自动接受的测试夹具。
test.use({ exitConfirmMode: 'native' });

async function latestOutcome(page: import('@playwright/test').Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.outcome ?? null);
}

async function installSpeechSynth(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 15);
    };
  });
}

test('V1.0 B4 按钮级确认：实时“结束”取消不结束，确认后才写 interrupted', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前实时学习');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: '结束学习' }).click();
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前实时学习');
    await dialog.accept();
  });
  await page.getByRole('button', { name: '结束学习' }).click();
  await expect(page.getByRole('button', { name: '结束学习' })).toHaveCount(0);
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
});

test('V1.0 B4 按钮级确认：实时“跳过”取消不跳过，确认后才写家长跳过', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认跳过当前实时活动');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(page.getByRole('button', { name: '跳过当前活动' })).toBeVisible();
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认跳过当前实时活动');
    await dialog.accept();
  });
  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(page.getByRole('button', { name: '跳过当前活动' })).toHaveCount(0);
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('家长跳过当前活动');
});

test('V1.0 B4 按钮级确认：导学退出/跳过取消仍在上课，确认后分别写退出/家长跳过', async ({ page }) => {
  await installSpeechSynth(page);
  await page.goto('/');

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  let lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toBeVisible();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认退出导学小课堂');
    await dialog.dismiss();
  });
  await lesson.getByRole('button', { name: '退出导学小课堂' }).click();
  await expect(lesson).toBeVisible();
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认退出导学小课堂');
    await dialog.accept();
  });
  await lesson.getByRole('button', { name: '退出导学小课堂' }).click();
  await expect(lesson).toHaveCount(0);
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('退出导学小课堂');

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toBeVisible();
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认跳过当前导学活动');
    await dialog.dismiss();
  });
  await lesson.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(lesson).toBeVisible();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认跳过当前导学活动');
    await dialog.accept();
  });
  await lesson.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(lesson).toHaveCount(0);
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('家长跳过当前活动');
});

test('V1.0 B4 按钮级确认：自由翻读“退出绘本”取消保留、确认后关闭', async ({ page }) => {
  await installSpeechSynth(page);
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  await settings.getByLabel('选一本书').selectOption('baby-babble');
  await settings.getByLabel('选一页').selectOption('0');
  await settings.getByRole('button', { name: '自由翻读', exact: true }).click();
  const reader = page.getByRole('region', { name: '绘本模式' });
  await expect(reader).toBeVisible();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认退出绘本共读');
    await dialog.dismiss();
  });
  await reader.getByRole('button', { name: '退出绘本' }).click();
  await expect(reader).toBeVisible();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认退出绘本共读');
    await dialog.accept();
  });
  await reader.getByRole('button', { name: '退出绘本' }).click();
  await expect(reader).toHaveCount(0);
});

test('V1.0 B4 按钮级确认：听词点图“退出”取消保留、确认后关闭', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '听词点图' }).click();
  const game = page.getByRole('region', { name: '听词点图' });
  await expect(game).toBeVisible();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认退出听词点图');
    await dialog.dismiss();
  });
  await game.getByRole('button', { name: '退出听词点图' }).click();
  await expect(game).toBeVisible();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认退出听词点图');
    await dialog.accept();
  });
  await game.getByRole('button', { name: '退出听词点图' }).click();
  await expect(game).toHaveCount(0);
});

async function openGuidedBook(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  await settings.getByLabel('选一本书').selectOption('baby-babble');
  await settings.getByLabel('选一页').selectOption('0');
  await settings.getByRole('button', { name: '引导共读', exact: true }).click();
  const reader = page.getByRole('region', { name: '绘本引导共读' });
  await expect(reader).toContainText('引导共读：Baby Babble');
  return reader;
}

test('V1.0 B4 按钮级确认：绘本引导共读退出/跳过取消不写 outcome，确认后才写', async ({ page }) => {
  await installSpeechSynth(page);
  await page.goto('/');

  let reader = await openGuidedBook(page);
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认退出绘本共读');
    await dialog.dismiss();
  });
  await reader.getByRole('button', { name: '退出绘本' }).click();
  await expect(reader).toBeVisible();
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认退出绘本共读');
    await dialog.accept();
  });
  await reader.getByRole('button', { name: '退出绘本' }).click();
  await expect(reader).toHaveCount(0);
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('退出绘本共读');

  reader = await openGuidedBook(page);
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认跳过当前绘本共读');
    await dialog.dismiss();
  });
  await reader.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(reader).toBeVisible();
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认跳过当前绘本共读');
    await dialog.accept();
  });
  await reader.getByRole('button', { name: '跳过当前活动' }).click();
  await expect(reader).toHaveCount(0);
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('家长跳过当前活动');
});

test('V1.0 B4 按钮级确认：绘本引导共读正常完成点“完成”不弹退出确认', async ({ page }) => {
  await installSpeechSynth(page);
  await page.goto('/');
  const reader = await openGuidedBook(page);
  const choice = (name: string) => reader.getByRole('button', { name, exact: true });

  await expect(choice('peas')).toBeEnabled();
  await choice('milk').click();
  await choice('peas').click();
  await expect(choice('teddy bear')).toBeEnabled();
  await choice('teddy bear').click();
  await expect(choice('bath')).toBeEnabled();
  await choice('milk').click();
  await choice('apple').click();
  await expect(reader).toContainText('All done!');

  let dialogs = 0;
  page.on('dialog', (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  await reader.getByRole('button', { name: '完成', exact: true }).click();
  await expect(reader).toHaveCount(0);
  expect(dialogs).toBe(0);
});

test('V1.0 B4 直接切换确认：实时中开听词点图取消保持课堂，确认后切换并写 interrupted', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到听词点图');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: '听词点图' }).click();
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
  await expect(page.getByRole('region', { name: '听词点图' })).toHaveCount(0);
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到听词点图');
    await dialog.accept();
  });
  await page.getByRole('button', { name: '听词点图' }).click();
  await expect(page.getByRole('region', { name: '听词点图' })).toBeVisible();
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('切换到听词点图');
});

test('V1.0 B4 直接切换确认：实时中“跟芽芽上课”取消不打断，确认后才离开实时', async ({ page }) => {
  await installSpeechSynth(page);
  await installRealtimeHarness(page);
  await startRealtime(page);
  const liveDecisionId = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.id);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到导学小课堂');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toHaveCount(0);
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到导学小课堂');
    await dialog.accept();
  });
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toBeVisible();
  const liveOutcome = async () => page.evaluate((id: string) => {
    const log = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}');
    return log.entries?.find((entry: { id: string }) => entry.id === id)?.outcome ?? null;
  }, liveDecisionId);
  await expect.poll(async () => (await liveOutcome())?.status).toBe('interrupted');
  expect((await liveOutcome())?.resultSummary).toContain('被新的教学活动替代');
});

test('V1.0 B4 直接切换确认：实时中切“演示”模式取消不切换、确认后才结束实时', async ({ page }) => {
  await installRealtimeHarness(page);
  await startRealtime(page);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到演示模式');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: '演示', exact: true }).click();
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toHaveCount(0);
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到演示模式');
    await dialog.accept();
  });
  await page.getByRole('button', { name: '演示', exact: true }).click();
  await expect(page.getByText('体验演示', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '结束学习' })).toHaveCount(0);
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('切换学习模式');
});

test('V1.0 B4 直接切换确认：实时中从家长设置开绘本取消保持课堂，确认后才切换', async ({ page }) => {
  await installSpeechSynth(page);
  await installRealtimeHarness(page);
  await startRealtime(page);

  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  await settings.getByLabel('选一本书').selectOption('baby-babble');
  await settings.getByLabel('选一页').selectOption('0');
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到绘本自由翻读');
    await dialog.dismiss();
  });
  await settings.getByRole('button', { name: '自由翻读', exact: true }).click();
  await expect(settings).toBeVisible();
  await expect(page.getByRole('button', { name: '结束学习' })).toBeVisible();
  await expect(page.getByRole('region', { name: '绘本模式' })).toHaveCount(0);
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到绘本自由翻读');
    await dialog.accept();
  });
  await settings.getByRole('button', { name: '自由翻读', exact: true }).click();
  await expect(page.getByRole('region', { name: '绘本模式' })).toBeVisible();
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('切换到绘本共读');
});

test('V1.0 B4 直接切换确认：绘本引导共读中切“演示”取消保留阅读，确认后关闭绘本并切换', async ({ page }) => {
  await installSpeechSynth(page);
  await installRealtimeHarness(page);
  await page.goto('/');
  const reader = await openGuidedBook(page);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到演示模式');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: '演示', exact: true }).click();
  await expect(reader).toBeVisible();
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到演示模式');
    await dialog.accept();
  });
  await page.getByRole('button', { name: '演示', exact: true }).click();
  // accept 后不能只切 mode 留下油画式残留的绘本：必须关闭绘本并写 interrupted。
  await expect(reader).toHaveCount(0);
  await expect(page.getByText('体验演示', { exact: true })).toBeVisible();
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('切换学习模式');
});

test('V1.0 B4 直接切换确认：绘本引导共读内切“自由翻读”取消保持引导，确认后才切自由并写 interrupted', async ({ page }) => {
  await installSpeechSynth(page);
  await page.goto('/');
  const reader = await openGuidedBook(page);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到绘本自由翻读');
    await dialog.dismiss();
  });
  await reader.getByRole('button', { name: '自由翻读', exact: true }).click();
  await expect(reader).toBeVisible();
  expect(await latestOutcome(page)).toBeNull();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('确认结束当前活动并切换到绘本自由翻读');
    await dialog.accept();
  });
  await reader.getByRole('button', { name: '自由翻读', exact: true }).click();
  await expect(page.getByRole('region', { name: '绘本模式' })).toBeVisible();
  await expect(reader).toHaveCount(0);
  await expect.poll(async () => (await latestOutcome(page))?.status).toBe('interrupted');
  expect((await latestOutcome(page))?.resultSummary).toContain('切换到自由翻读');
});
