import { expect, test, type Page } from '@playwright/test';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse';
import { flattenCourseActivities } from '../src/lib/coursePackage';
import { CURRICULUM_STORAGE_KEY, createCurriculumState, recordSentenceExposure } from '../src/lib/curriculum';
import { CLASSROOM_STORAGE_KEY, applyEvidenceToProgress, createClassroomProgress, emptyClassroomStore, setClassroomProgress } from '../src/lib/classroom';
import { EVIDENCE_STORAGE_KEY, appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence';
import { DEFAULT_SETTINGS } from '../src/lib/data';
import { completeResponse, getPlanSentences, installRealtimeHarness, startRealtime, type PlanSentenceFixture } from './realtimeHarness';

async function readClassroom(page: Page, key: string) {
  return page.evaluate((activityKey) => {
    const raw = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    const progress = raw.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36');
    return { activeKey: progress?.activeKey ?? null, activity: progress?.activities?.[activityKey] ?? null };
  }, key);
}

test('V1.0 B1b 最后一句刚播完即家长跳过：outcome 与 classroom 一致为未完成，不推进下一活动', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);

  const pkg = createBuiltinCoursePackage();
  const liveRef = flattenCourseActivities(pkg).find((ref) => ref.activity.type === 'live_dialogue')!;
  const sentences = liveRef.activity.sentences;
  let ledger = emptyEvidenceLedger();
  let progress = createClassroomProgress(pkg);
  for (const [index, sentence] of sentences.slice(0, sentences.length - 1).entries()) {
    const appended = appendEvidence(ledger, {
      kind: 'exposure', context: 'live', activityKey: liveRef.key, targetId: sentence.id,
    }, new Date(Date.UTC(2026, 11, 15, 8, 0, index)))!;
    ledger = appended.ledger;
    progress = applyEvidenceToProgress(progress, pkg, appended.event);
  }
  expect(progress.activities[liveRef.key].status).toBe('in_progress');
  const store = setClassroomProgress(emptyClassroomStore(), progress);
  let curriculum = createCurriculumState(null, new Date('2026-12-15T08:00:00.000Z'));
  for (const [index, sentence] of sentences.slice(0, sentences.length - 1).entries()) {
    curriculum = recordSentenceExposure(curriculum, sentence.id, new Date(Date.UTC(2026, 11, 15, 8, 0, index)));
  }
  await page.addInitScript((payload) => {
    localStorage.setItem('yaya-classroom-v1', JSON.stringify(payload.store));
    localStorage.setItem('yaya-evidence-v1', JSON.stringify(payload.ledger));
    localStorage.setItem('yaya-curriculum-v1', JSON.stringify(payload.curriculum));
  }, { store, ledger, curriculum });

  let planned: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    planned = getPlanSentences(route, 6);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '今日课程', sentences: planned, coreWords: [] }) });
  });
  const talkRequests: Array<{ state?: string }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { state?: string };
    talkRequests.push(request);
    const sentence = planned.find((item) => item.isNew) ?? planned[0];
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: sentence.en, zh: sentence.zh, state: request.state }) });
  });

  await startRealtime(page);
  await expect.poll(() => talkRequests.length).toBe(1);
  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(2);
  const unseen = planned.find((item) => item.isNew) ?? planned[0];
  await completeResponse(page, 'talk-final-sentence', [unseen.en]);
  await page.waitForTimeout(250);

  // 本次第 6 句曝光后 classroom 自动完成并推进；此时点“跳过当前活动”。
  await expect.poll(async () => (await readClassroom(page, liveRef.key)).activity?.status).toBe('completed');
  const completed = await readClassroom(page, liveRef.key);
  expect(completed.activeKey).not.toBe(liveRef.key);

  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect.poll(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.outcome?.status))).toBe('interrupted');
  const afterSkip = await readClassroom(page, liveRef.key);
  expect(afterSkip.activity.status, '跳过不得把本次自动 completed 留在课堂进度').toBe('in_progress');
  expect(afterSkip.activity.completedAt).toBeNull();
  expect(afterSkip.activeKey).toBe(liveRef.key);
  expect(afterSkip.activity.exposures).toBe(6, '已发生的 exposure 事实保留');
  expect(afterSkip.activity.liveSentenceIds.length).toBe(6);

  // 清空学习记录后旧“家长已跳过”内存信号不得继续驱动下一步建议。
  await page.getByRole('button', { name: '家长设置' }).click();
  const clear = page.getByRole('button', { name: '清空学习记忆' });
  page.once('dialog', (dialog) => dialog.accept());
  await clear.click();
  await expect(clear).toBeDisabled();
  await page.getByRole('button', { name: '完成' }).click();
  await expect(page.locator('body')).not.toContainText('家长已跳过当前活动');
});

async function installAlmostCompleteLive(page: Page, participationSignal = false) {
  await installRealtimeHarness(page);
  const pkg = createBuiltinCoursePackage();
  const liveRef = flattenCourseActivities(pkg).find((ref) => ref.activity.type === 'live_dialogue')!;
  const sentences = liveRef.activity.sentences;
  let ledger = emptyEvidenceLedger();
  let progress = createClassroomProgress(pkg);
  for (const [index, sentence] of sentences.slice(0, sentences.length - 1).entries()) {
    const appended = appendEvidence(ledger, {
      kind: 'exposure', context: 'live', activityKey: liveRef.key, targetId: sentence.id,
    }, new Date(Date.UTC(2026, 11, 15, 8, 0, index)))!;
    ledger = appended.ledger;
    progress = applyEvidenceToProgress(progress, pkg, appended.event);
  }
  const store = setClassroomProgress(emptyClassroomStore(), progress);
  let curriculum = createCurriculumState(null, new Date('2026-12-15T08:00:00.000Z'));
  for (const [index, sentence] of sentences.slice(0, sentences.length - 1).entries()) {
    curriculum = recordSentenceExposure(curriculum, sentence.id, new Date(Date.UTC(2026, 11, 15, 8, 0, index)));
  }
  await page.addInitScript((payload) => {
    localStorage.setItem('yaya-classroom-v1', JSON.stringify(payload.store));
    localStorage.setItem('yaya-evidence-v1', JSON.stringify(payload.ledger));
    localStorage.setItem('yaya-curriculum-v1', JSON.stringify(payload.curriculum));
    if (payload.participationSignal) {
      const settings = { ...payload.defaultSettings, participationSignal: true };
      localStorage.setItem('yaya-settings-v1', JSON.stringify(settings));
    }
  }, { store, ledger, curriculum, participationSignal, defaultSettings: structuredClone(DEFAULT_SETTINGS) });
  return { liveRef, sentences };
}

async function driveToLastSentencePending(page: Page) {
  let planned: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    planned = getPlanSentences(route, 6);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '今日课程', sentences: planned, coreWords: [] }) });
  });
  const talkRequests: Array<{ state?: string }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { state?: string };
    talkRequests.push(request);
    const sentence = planned.find((item) => item.isNew) ?? planned[0];
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ en: sentence.en, zh: sentence.zh, state: request.state }) });
  });
  await startRealtime(page);
  await expect.poll(() => talkRequests.length).toBe(1);
  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(2);
  const unseen = planned.find((item) => item.isNew) ?? planned[0];
  await completeResponse(page, 'talk-last-pending', [unseen.en]);
  await page.waitForTimeout(250);
}

test('V1.0 B1b participationSignal=true：跳过时丢弃 4s 待结算曝光，4s 后不得回写完成/推进', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  const { liveRef } = await installAlmostCompleteLive(page, true);
  await page.goto('/');
  await driveToLastSentencePending(page);

  // 参与信号开启时，最后一句 exposure 在 4s 窗口内尚未落账。
  const baseline = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0);
  expect(baseline).toBeGreaterThanOrEqual(5);
  await page.getByRole('button', { name: '跳过当前活动' }).click();
  await expect.poll(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.outcome?.status))).toBe('interrupted');
  await page.clock.fastForward(4_600);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0)).toBe(baseline);
  const after = await readClassroom(page, liveRef.key);
  expect(after.activity.status).toBe('in_progress');
  expect(after.activity.exposures).toBe(5);
  expect(after.activeKey).toBe(liveRef.key);
  expect(after.activity.liveSentenceIds.length).toBe(5);
});

test('V1.0 B1b participationSignal=true：结束课堂先结算待定曝光，classroom 完成（本次 outcome 仍按新增句数 interrupted）', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  const { liveRef } = await installAlmostCompleteLive(page, true);
  await page.goto('/');
  await driveToLastSentencePending(page);
  const baseline = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0);

  await page.getByRole('button', { name: '结束学习' }).click();
  // 本次只新增最后一句（seed 的前 5 句是历史），所以 outcome 仍 interrupted；但结束课堂先 flush 待定曝光 → classroom 完成且不丢事实。
  await expect.poll(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.outcome?.status))).toBe('interrupted');
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.length || 0)).toBe(baseline + 1);
  const after = await readClassroom(page, liveRef.key);
  expect(after.activity.status).toBe('completed');
  expect(after.activity.exposures).toBe(6);
  expect(after.activity.liveSentenceIds.length).toBe(6);
});
