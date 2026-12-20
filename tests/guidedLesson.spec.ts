import { expect, test } from '@playwright/test';

test('导学小课堂会听音点图、提示重试、再次练习，并在全部自己点对后进入下一课', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      (window as unknown as { lastUtterance: string }).lastUtterance = utterance.text;
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
  });
  await page.goto('/');

  await expect(page.getByRole('region', { name: '教材进度' })).toContainText('用实时示范接触');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.decision)).toMatchObject({
    action: 'play',
    strategyId: 'guided-word-introduce',
    activityKey: 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words',
    decisionVersion: 'yaya-teaching-orchestrator-v1',
  });
  await expect(lesson).toContainText('再来点牛奶。');
  const pick = (name: string) => lesson.getByRole('button', { name, exact: true });
  await expect(pick('water')).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as { lastUtterance: string }).lastUtterance)).toBe('More milk. Find the milk!');

  // 第一次点错：只提示，不直接切到下一题；反馈后仍回到同一目标。
  await pick('water').click();
  await expect(lesson).toContainText('Look! Water. More milk. Find the milk!');
  await expect(pick('milk')).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as { lastUtterance: string }).lastUtterance)).toBe('More milk. Find the milk!');

  // 在提示下找到 milk 后，本轮不记为独立完成，随后会排到队尾再试。
  await pick('milk').click();
  await expect(lesson).toContainText('找到了，等会儿再自己试一次');
  await expect(pick('water')).toBeEnabled();
  await pick('water').click();
  await expect(pick('mouth')).toBeEnabled();
  await pick('mouth').click();
  await expect(pick('milk')).toBeEnabled();
  await pick('milk').click();

  await expect(lesson).toContainText('All done!');
  await expect(lesson).toContainText('独立找对 3 / 3 个目标词');
  await expect(lesson).toContainText('不代表已经掌握、会说或发音正确');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const knowledge = settings.locator('.knowledge-state-box');
  await expect(knowledge).toContainText('知识点证据状态');
  await expect(knowledge).toContainText('milk');
  await expect(knowledge).toContainText('正在积累证据');
  await expect(knowledge).toContainText('曝光不会提升为“证据较充分”');
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = store.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    return progress?.activities?.['unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words']?.status;
  })).toBe('completed');

  await lesson.getByRole('button', { name: '完成', exact: true }).click();
  await expect(lesson).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toContainText('轮流与收拾玩具 · 听词点图');
});
