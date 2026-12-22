import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeEvents, startRealtime } from './realtimeHarness';

interface Candidate {
  id: string;
  en: string;
  zh: string;
  isNew: boolean;
}

test('curriculum exposure, session summary, progress, export and validated import work together', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await installRealtimeHarness(page);
  await page.addInitScript(() => localStorage.setItem('yaya-app-passphrase-v1', 'not-part-of-learning-backup'));
  let planInput: { ageMonths?: number; themes?: string[]; sentenceCandidates?: Candidate[]; courseContext?: { source?: string; packageId?: string; revision?: number; activityKey?: string; package?: unknown } } | null = null;
  const talkBodies: string[] = [];
  await page.route('**/api/plan', async (route) => {
    planInput = route.request().postDataJSON();
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ scenario: '吃饭与喝水', sentences: planInput?.sentenceCandidates?.slice(0, 2) || [], coreWords: [], themes: planInput?.themes }),
    });
  });
  await page.route('**/api/talk', async (route) => {
    const body = route.request().postData() || '';
    talkBodies.push(body);
    const input = JSON.parse(body) as { childUtterance?: string };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(input.childUtterance
        ? { en: 'Sit down.', zh: '坐下来。', state: 'recast' }
        : { en: 'More milk.', zh: '再来点牛奶。', state: 'model' }),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await expect.poll(() => talkBodies.length).toBe(1);
  expect(planInput).toMatchObject({ ageMonths: 23, themes: ['吃饭与喝水'] });
  expect(planInput?.courseContext).toMatchObject({
    source: 'builtin',
    packageId: 'yaya-starter-23-36',
    revision: 1,
    activityKey: 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-live',
  });
  expect(planInput?.courseContext && 'package' in planInput.courseContext).toBe(false);
  expect(JSON.parse(talkBodies[0]).courseContext).toMatchObject({
    source: 'builtin',
    activityKey: 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-live',
  });
  expect(planInput?.sentenceCandidates?.length).toBeGreaterThan(0);
  expect(planInput?.sentenceCandidates?.length).toBeLessThanOrEqual(5);
  expect(planInput?.sentenceCandidates?.[0].id).toBe('meal-more-milk');
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'More milk.';
  })).toBe(true);
  await completeResponse(page, 'curriculum-opening', ['More milk.']);
  await expect(page.locator('.message-assistant').last()).toContainText('More milk.');
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('yaya-curriculum-v1') || '{}');
    return state.records?.find((record: { sentenceId: string }) => record.sentenceId === 'meal-more-milk')?.exposureCount;
  })).toBe(1);
  await expect.poll(() => page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = store.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    const live = progress?.activities?.['unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-live'];
    return { exposures: live?.exposures, heard: live?.liveSentenceIds };
  })).toEqual({ exposures: 1, heard: ['meal-more-milk'] });
  expect(await page.evaluate(() => {
    const ledger = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    return ledger.events?.some((event: { kind: string; context: string; targetId: string; activityKey: string }) =>
      event.kind === 'exposure' && event.context === 'live' && event.targetId === 'meal-more-milk'
      && event.activityKey === 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-live');
  })).toBe(true);

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: '苹果' });
  await expect.poll(() => talkBodies.length).toBe(2);
  await expect.poll(() => page.evaluate(() => {
    const ledger = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    return (ledger.events || []).filter((event: { kind: string }) => event.kind === 'speech_target').map((event: { targetId: string; match: string }) => [event.targetId, event.match]);
  })).toEqual([['meal-more-milk', 'other_speech']]);
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => {
    const item = event.item as { content?: Array<{ text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.text === 'Sit down.';
  })).toBe(true);
  await completeResponse(page, 'curriculum-child', ['Sit down.']);
  await page.getByRole('button', { name: '结束学习' }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-sessions-v1') || '{}').sessions?.length)).toBe(1);
  const session = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-sessions-v1') || '{}').sessions[0]);
  expect(session.childUtterances).toBe(1);
  expect(session.turns).toBe(2);
  expect(Object.keys(session).sort()).toEqual(['childUtterances', 'durationMs', 'startedAt', 'turns']);

  await page.getByRole('button', { name: '家长设置' }).click();
  const progress = page.getByRole('region', { name: '学习进度' });
  await expect(progress).toContainText('23 个月');
  await expect(progress).toContainText('吃饭与喝水');
  await expect(progress).toContainText('本周主动发声 1 次');
  await expect(progress).toContainText('只记录接触与参与事实，不代表说对或掌握');
  await expect(progress.locator('.progress-sentences li').first()).toContainText('曝光 1 次');

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出备份' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('yaya-backup-2026-12-15.json');
  const path = await download.path();
  expect(path).not.toBeNull();
  const exportedText = await readFile(path as string, 'utf8');
  const backup = JSON.parse(exportedText) as { version: number; settings: { voice: string }; sessions: unknown[] };
  expect(backup.version).toBe(1);
  expect(backup.sessions).toHaveLength(1);
  expect(exportedText.includes('not-part-of-learning-backup')).toBe(false);

  await page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}');
    localStorage.setItem('yaya-settings-v1', JSON.stringify({ ...settings, voice: 'Jennifer' }));
  });
  page.on('dialog', (dialog) => void dialog.accept());
  await page.locator('.backup-section input[type="file"]').setInputFiles({ name: 'valid.json', mimeType: 'application/json', buffer: Buffer.from(exportedText) });
  await expect(page.locator('.toast')).toContainText('备份已恢复：设置、课程与学习记录按备份替换');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').voice)).toBe(backup.settings.voice);

  // 媒体/TTS 性能遥测是异步落盘的，不属于备份写入；无效备份不得改动其余任何键（含设置/学习/证据/课程）。
  const storageSnapshot = () => page.evaluate(() => Object.keys(localStorage).sort()
    .filter((key) => key !== 'yaya-performance-v1')
    .map((key) => [key, localStorage.getItem(key)]));
  const beforeInvalid = await storageSnapshot();
  await page.locator('.backup-section input[type="file"]').setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{"version":1,"settings":') });
  await expect(page.locator('.toast')).toContainText('备份 JSON 损坏或格式不正确');
  const afterInvalid = await storageSnapshot();
  expect(afterInvalid).toEqual(beforeInvalid);
});

test('Brown Bear uses curated phrases and a handwritten theme remains an explicit topic', async ({ page }) => {
  await installRealtimeHarness(page);
  const requests: Array<{ themes?: string[]; sentenceCandidates?: Candidate[] }> = [];
  await page.route('**/api/plan', async (route) => {
    const input = route.request().postDataJSON() as { themes?: string[]; sentenceCandidates?: Candidate[] };
    requests.push(input);
    const brownBear = input.themes?.some((theme) => theme.includes('Brown Bear'));
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        scenario: brownBear ? 'Brown Bear' : input.themes?.[0] || '吃饭与喝水',
        sentences: brownBear
          ? [{ id: 'book-server-id', en: 'I see a dog.', zh: '我看见一只狗。', isNew: true }]
          : input.sentenceCandidates?.slice(0, 1) || [],
        coreWords: [],
        themes: input.themes,
      }),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('combobox', { name: '本周主题 1' }).fill('Brown Bear');
  await page.getByRole('button', { name: '完成' }).click();
  await startRealtime(page);
  await expect(page.getByRole('region', { name: '今日句卡' })).toContainText('I see a dog.');
  await expect(page.getByRole('region', { name: '今日句卡' })).toContainText('本周主题：Brown Bear');
  expect(requests.at(-1)?.themes).toEqual(['Brown Bear']);

  await page.getByRole('button', { name: '家长设置' }).click();
  await page.getByRole('combobox', { name: '本周主题 1' }).fill('动物');
  await page.getByRole('button', { name: '完成' }).click();
  await page.evaluate(() => localStorage.removeItem('yaya-daily-plan-v1'));
  await page.reload();
  await startRealtime(page);
  await expect(page.getByRole('region', { name: '今日句卡' })).toContainText('本周主题：动物');
  await expect(page.getByRole('region', { name: '今日句卡' })).toContainText('More milk.');
  expect(requests.at(-1)?.themes).toEqual(['动物']);
});
