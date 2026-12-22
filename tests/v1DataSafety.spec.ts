import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse';
import { emptyCourseLibrary, flattenCourseActivities } from '../src/lib/coursePackage';
import { CLASSROOM_STORAGE_KEY, applyEvidenceToProgress, createClassroomProgress, emptyClassroomStore, setClassroomProgress } from '../src/lib/classroom';
import { EVIDENCE_STORAGE_KEY, appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence';
import { DEFAULT_SETTINGS } from '../src/lib/data';
import { completeResponse, getPlanSentences, installRealtimeHarness, startRealtime, type PlanSentenceFixture } from './realtimeHarness';

function seededLearning() {
  const pkg = createBuiltinCoursePackage();
  const liveRef = flattenCourseActivities(pkg).find((ref) => ref.activity.type === 'live_dialogue')!;
  const at = new Date('2026-12-15T08:00:00.000Z');
  const appended = appendEvidence(emptyEvidenceLedger(), {
    kind: 'exposure', context: 'live', activityKey: liveRef.key, targetId: liveRef.activity.sentences[0].id,
  }, at)!;
  const progress = applyEvidenceToProgress(createClassroomProgress(pkg), pkg, appended.event);
  return { liveRef, ledger: appended.ledger, store: setClassroomProgress(emptyClassroomStore(), progress) };
}

test('V1.0 B1b 清空学习记忆：清掉证据/课堂进度/物品卡，保留设置、课程库与家长授权', async ({ page }) => {
  const seed = seededLearning();
  const settings = { ...structuredClone(DEFAULT_SETTINGS), birthDate: '2024-01-01' };
  const library = emptyCourseLibrary();
  await page.addInitScript((payload) => {
    localStorage.setItem('yaya-parent-consent-v1', JSON.stringify({ version: 1, acceptedAt: '2026-01-01T00:00:00.000Z' }));
    localStorage.setItem('yaya-settings-v1', JSON.stringify(payload.settings));
    localStorage.setItem('yaya-course-library-v1', JSON.stringify(payload.library));
    localStorage.setItem('yaya-learning-v1', JSON.stringify({
      version: 1,
      cards: [{
        id: 'apple', english: 'apple', chinese: '苹果', phonetic: '/ˈæp.əl/', example: 'I eat an apple.', exampleChinese: '我吃一个苹果。',
        aliases: ['苹果', 'apple'], category: '食物', facts: [], prompts: [], seenCount: 2, practiceCount: 1, successCount: 1,
        lastSeenAt: '2026-11-30T08:00:00.000Z', source: 'builtin',
      }],
      currentCardId: 'apple', recentCardIds: ['apple'], sessionCount: 2, lastLearningAt: '2026-11-30T08:00:00.000Z',
    }));
    localStorage.setItem('yaya-classroom-v1', JSON.stringify(payload.store));
    localStorage.setItem('yaya-evidence-v1', JSON.stringify(payload.ledger));
    localStorage.setItem('yaya-parent-goal-v1', JSON.stringify({ version: 1, goalId: 'goal:unit-23-play', selectedAt: '2026-12-15T08:00:00.000Z' }));
  }, { settings, library, store: seed.store, ledger: seed.ledger });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const clear = page.getByRole('button', { name: '清空学习记忆' });
  await expect(clear).toBeEnabled();
  page.once('dialog', (dialog) => dialog.accept());
  await clear.click();
  await expect(clear).toBeDisabled();
  const clearedNotice = page.getByRole('dialog').getByRole('status');
  await expect(clearedNotice).toContainText('这台设备上的学习记录已清空');
  await expect(clearedNotice).toBeInViewport();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-learning-v1') || '{}').cards?.length || 0)).toBe(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0)).toBe(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}').progresses?.length || 0)).toBe(0);
  const kept = await page.evaluate(() => ({
    settings: JSON.parse(localStorage.getItem('yaya-settings-v1') || 'null'),
    consent: localStorage.getItem('yaya-parent-consent-v1'),
    library: localStorage.getItem('yaya-course-library-v1'),
    parentGoal: localStorage.getItem('yaya-parent-goal-v1'),
  }));
  expect(kept.settings?.birthDate).toBe('2024-01-01');
  expect(kept.consent).toBeTruthy();
  expect(kept.library).toBeTruthy();
  expect(kept.parentGoal).toBeTruthy();
});

test('V1.0 B1b 清除全部本机数据：个人设置/授权/口令/学习记录清空并回默认，无关键保留，取消不删除', async ({ page }) => {
  const settings = { ...structuredClone(DEFAULT_SETTINGS), birthDate: '2024-01-01' };
  await page.addInitScript((value) => {
    // addInitScript 会在 reload 后再次执行；只种一次，否则会把被清除的旧数据重新写回。
    if (sessionStorage.getItem('v1-clear-all-seeded')) return;
    sessionStorage.setItem('v1-clear-all-seeded', '1');
    localStorage.setItem('yaya-settings-v1', JSON.stringify(value));
    localStorage.setItem('yaya-parent-consent-v1', JSON.stringify({ version: 1, acceptedAt: '2026-01-01T00:00:00.000Z' }));
    localStorage.setItem('yaya-app-passphrase-v1', 'local-test-passphrase');
    localStorage.setItem('yaya-archive-sync-enabled-v1', 'true');
    localStorage.setItem('yaya-archive-sync-cursor-v1', '{"cursor":"old"}');
    localStorage.setItem('yaya-learning-v1', JSON.stringify({ version: 1, cards: [{ id: 'apple' }], currentCardId: 'apple', recentCardIds: [], sessionCount: 1, lastLearningAt: '2026-11-30T08:00:00.000Z' }));
    localStorage.setItem('yaya-evidence-v1', JSON.stringify({ version: 1, nextSeq: 2, events: [{ id: 'evt-old' }] }));
    localStorage.setItem('unrelated-key', 'keep me');
  }, settings);
  await page.goto('/');
  // 预置“已缓存”的性能遥测（pagehide 会 flush 缓存）；全清后不得被 pagehide 写回。
  await page.evaluate(async () => {
    const performanceModule = await import('/src/lib/performance.ts');
    performanceModule.recordPerformance({ metric: 'media.permission', durationMs: 1, status: 'ok', requestId: 'old-request', sessionId: 'old-session' });
    performanceModule.flushPerformanceRecords();
  });
  expect(await page.evaluate(() => localStorage.getItem('yaya-performance-v1'))).toContain('old-request');
  await page.getByRole('button', { name: '家长设置' }).click();
  const clearAll = page.getByRole('button', { name: '清除全部本机数据' });
  page.once('dialog', (dialog) => dialog.dismiss());
  await clearAll.click();
  expect(await page.evaluate(() => localStorage.getItem('yaya-settings-v1') !== null)).toBe(true);

  page.once('dialog', (dialog) => dialog.accept());
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    clearAll.click(),
  ]);
  // 清除后应用会立即写入“默认空数据”（设置/默认课程/空进度），但旧个人数据与授权/口令/同步状态必须消失。
  await expect.poll(() => page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}');
    const learning = JSON.parse(localStorage.getItem('yaya-learning-v1') || '{}');
    const evidence = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    return {
      birthDate: settings.birthDate ?? '',
      cards: learning.cards?.length ?? -1,
      events: evidence.events?.length ?? -1,
      consent: localStorage.getItem('yaya-parent-consent-v1'),
      passphrase: localStorage.getItem('yaya-app-passphrase-v1'),
      archiveFlag: localStorage.getItem('yaya-archive-sync-enabled-v1'),
      archiveCursor: localStorage.getItem('yaya-archive-sync-cursor-v1'),
      performance: localStorage.getItem('yaya-performance-v1'),
    };
  })).toEqual({ birthDate: '', cards: 0, events: 0, consent: null, passphrase: null, archiveFlag: null, archiveCursor: null, performance: null });
  expect(await page.evaluate(() => localStorage.getItem('unrelated-key'))).toBe('keep me');
  await expect(page.getByRole('button', { name: '家长设置' })).toBeVisible();
});

test('V1.0 B1b 保存失败不再静默：localStorage 配额错误会显示可见警告', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === 'yaya-evidence-v1') throw new DOMException('quota exceeded', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  let planned: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    planned = getPlanSentences(route);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '今日课程', sentences: planned, coreWords: [] }) });
  });
  const talkRequests: Array<{ state?: string }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { state?: string };
    talkRequests.push(request);
    const sentence = planned[0];
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: sentence.en, zh: sentence.zh, state: request.state }) });
  });

  await startRealtime(page);
  await expect.poll(() => talkRequests.length).toBe(1);
  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(2);
  await completeResponse(page, 'talk-save-fail', [planned[0].en]);
  const warning = page.getByRole('alert', { name: '本机存储提醒' });
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('本机存储写入失败');
  await expect(warning).toContainText('学习证据');
  await expect(warning).toContainText('浏览器存储可能已满或被禁用');
});

test('V1.0 B1b 导入备份时结束并关闭当前导学/绘本/点图 UI，不残留旧活动', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toBeVisible();

  await page.getByRole('button', { name: '家长设置' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出备份' }).click();
  const download = await downloadPromise;
  const path = await download.path();
  const exported = await readFile(path as string, 'utf8');

  page.on('dialog', (dialog) => void dialog.accept());
  await page.locator('.backup-section input[type="file"]').setInputFiles({
    name: 'guided-backup.json', mimeType: 'application/json', buffer: Buffer.from(exported),
  });
  await expect(page.locator('.toast')).toContainText('备份已恢复：设置、课程与学习记录按备份替换');
  await expect(page.getByRole('dialog').getByRole('status')).toContainText('备份已恢复');
  await expect(page.getByRole('dialog').getByRole('status')).toBeInViewport();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
});

test('V1.0 B1b 实时进行中清空学习记录：stop 后的 session 回写不得复活记录，按钮保持禁用', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  let planned: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    planned = getPlanSentences(route);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '今日课程', sentences: planned, coreWords: [] }) });
  });
  const talkRequests: Array<{ state?: string }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { state?: string };
    talkRequests.push(request);
    const sentence = planned[0];
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: sentence.en, zh: sentence.zh, state: request.state }) });
  });

  await startRealtime(page);
  await expect.poll(() => talkRequests.length).toBe(1);
  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(2);
  await completeResponse(page, 'talk-before-clear', [planned[0].en]);
  await page.waitForTimeout(250);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0)).toBe(1);

  await page.getByRole('button', { name: '家长设置' }).click();
  const clear = page.getByRole('button', { name: '清空学习记忆' });
  page.once('dialog', (dialog) => dialog.accept());
  await clear.click();
  await expect(clear).toBeDisabled();
  // 等 stop→active=false effect/finishSessionRecord 跑完，确认没有把刚结束的会话写回。
  await page.waitForTimeout(350);
  const remaining = await page.evaluate(() => ({
    sessions: JSON.parse(localStorage.getItem('yaya-sessions-v1') || '{}').sessions?.length || 0,
    evidence: JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0,
    classroom: JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}').progresses?.length || 0,
  }));
  expect(remaining).toEqual({ sessions: 0, evidence: 0, classroom: 0 });
  await expect(clear).toBeDisabled();
});

test('V1.0 B1b 导入干净备份后不残留旧“家长已跳过”建议（sessionSignals 清空）', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  let planned: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    planned = getPlanSentences(route);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '今日课程', sentences: planned, coreWords: [] }) });
  });
  const talkRequests: Array<{ state?: string }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { state?: string };
    talkRequests.push(request);
    const sentence = planned[0];
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: sentence.en, zh: sentence.zh, state: request.state }) });
  });

  await startRealtime(page);
  await page.getByRole('button', { name: '家长设置' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出备份' }).click();
  const download = await downloadPromise;
  const path = await download.path();
  const cleanBackup = await readFile(path as string, 'utf8');
  await page.getByRole('button', { name: '完成' }).click();

  // 先产生旧“家长已跳过”建议（无需等 talk 响应，只有父信号也会触发暂停建议）。
  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect.poll(async () => await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.outcome?.status)).toBe('interrupted');
  await expect(page.getByRole('region', { name: '下一步策略建议' })).toContainText('家长已跳过当前活动');

  await page.getByRole('button', { name: '家长设置' }).click();
  page.on('dialog', (dialog) => void dialog.accept());
  await page.locator('.backup-section input[type="file"]').setInputFiles({
    name: 'clean-before-skip.json', mimeType: 'application/json', buffer: Buffer.from(cleanBackup),
  });
  await expect(page.locator('.toast')).toContainText('备份已恢复');
  await page.getByRole('button', { name: '完成' }).click();
  await expect(page.locator('body')).not.toContainText('家长已跳过当前活动');
});
