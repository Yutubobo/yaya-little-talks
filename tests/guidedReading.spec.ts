import { expect, test } from '@playwright/test';

test('绘本可从自由翻读切到引导共读，完成朗读、提问、提示、再试和翻页，并记录到同一课堂进度', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      (window as unknown as { lastUtterance: string }).lastUtterance = utterance.text;
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
  });
  await page.goto('/');

  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  await expect(settings.getByRole('region', { name: '教材与课程包' })).toContainText('芽芽双语启蒙 · 内置课程');
  await settings.getByLabel('选一本书').selectOption('baby-babble');
  await settings.getByLabel('选一页').selectOption('0');
  await settings.getByRole('button', { name: '引导共读', exact: true }).click();

  const reader = page.getByRole('region', { name: '绘本引导共读' });
  await expect(reader).toContainText('引导共读：Baby Babble');
  await expect(reader).toContainText('More peas!');
  const choice = (name: string) => reader.getByRole('button', { name, exact: true });

  await expect(choice('peas')).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as { lastUtterance: string }).lastUtterance)).toBe('Find the peas!');
  await choice('milk').click();
  await expect(reader).toContainText('Look! Milk. Find the peas!');
  await expect(choice('peas')).toBeEnabled();
  await choice('peas').click();

  await expect(reader).toContainText('Teddy bear!');
  await expect(choice('teddy bear')).toBeEnabled();
  await choice('teddy bear').click();

  await expect(reader).toContainText('Time to wash.');
  await expect(choice('milk')).toBeEnabled();
  await choice('milk').click();
  await expect(choice('bath')).toBeEnabled();
  await choice('apple').click();

  await expect(reader).toContainText('All done!');
  await expect(reader).toContainText('自己找到 1 / 3 个任务');
  await expect(reader).toContainText('不代表已经掌握');
  await expect.poll(() => page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = store.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    return progress?.activities?.['book-baby-babble::read-baby-babble::read-baby-babble-pages']?.status;
  })).toBe('completed');
  expect(await page.evaluate(() => {
    const ledger = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    const events = ledger.events || [];
    return {
      exposures: events.filter((event: { kind: string; context: string }) => event.kind === 'exposure' && event.context === 'guided_reading').length,
      selections: events.filter((event: { kind: string; context: string }) => event.kind === 'selection' && event.context === 'guided_reading').length,
      independent: events.filter((event: { kind: string; independent?: boolean }) => event.kind === 'selection' && event.independent === true).length,
    };
  })).toEqual({ exposures: 5, selections: 5, independent: 1 });

  await reader.locator('.book-mode-switch').click();
  const free = page.getByRole('region', { name: '绘本模式' });
  await expect(free).toContainText('请家长陪同');
  await expect(free.getByRole('button', { name: '下一页' })).toBeDisabled();
  await expect(free.getByRole('button', { name: '引导共读', exact: true })).toBeVisible();
});

test('自由翻读也能单独记录听过证据，但不会替孩子完成引导共读活动', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '自由翻读', exact: true }).click();
  const free = page.getByRole('region', { name: '绘本模式' });
  await expect(free).toContainText('More peas!');
  await expect.poll(() => page.evaluate(() => {
    const ledger = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    return (ledger.events || []).filter((event: { kind: string; context: string }) => event.kind === 'exposure' && event.context === 'free_reading').length;
  })).toBe(1);
  expect(await page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = store.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    return progress?.activities?.['book-baby-babble::read-baby-babble::read-baby-babble-pages']?.status || 'not_started';
  })).toBe('not_started');
});
