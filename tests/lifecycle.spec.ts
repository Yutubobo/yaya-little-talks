import { expect, test, type Page } from '@playwright/test';
import { installRealtimeHarness, realtimeDiagnostics, startRealtime } from './realtimeHarness';

function setVisibility(page: Page, state: 'hidden' | 'visible') {
  return page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

async function startWithTalkSpy(page: Page) {
  const harness = await installRealtimeHarness(page);
  const talkRequests: Array<Record<string, unknown>> = [];
  await page.route('**/api/talk', async (route) => {
    talkRequests.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ en: 'Hello there.', zh: '你好。', state: 'model' }),
    });
  });
  await startRealtime(page);
  return { harness, talkRequests };
}

test('切后台后干净收尾，回到前台只提示家长，不自动重连', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  const { harness, talkRequests } = await startWithTalkSpy(page);
  const talkBefore = talkRequests.length;

  await setVisibility(page, 'hidden');
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks.flat().every((track) => track.readyState === 'ended')).toBe(true);

  await setVisibility(page, 'visible');
  await expect(page.getByRole('status')).toContainText('刚才屏幕关闭，会话已结束，点一下重新开始。');
  await page.clock.fastForward(20_000);
  expect(talkRequests).toHaveLength(talkBefore);
  expect(harness.getOfferCount()).toBe(1);
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
});

test('麦克风轨道被系统静音时结束会话，不再继续发 talk', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  const { talkRequests } = await startWithTalkSpy(page);
  const talkBefore = talkRequests.length;

  await page.evaluate(() => {
    const streams = (window as unknown as { mediaStreams: MediaStream[] }).mediaStreams;
    streams[0].getAudioTracks()[0].dispatchEvent(new Event('mute'));
  });

  await expect(page.getByRole('status')).toContainText('麦克风被系统静音，会话已结束，点一下重新开始。');
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  const diagnostics = await realtimeDiagnostics(page);
  expect(diagnostics.mediaTracks.flat().every((track) => track.readyState === 'ended')).toBe(true);
  await page.clock.fastForward(20_000);
  expect(talkRequests).toHaveLength(talkBefore);
});
