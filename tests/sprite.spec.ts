import { expect, test } from '@playwright/test';
import { installRealtimeHarness, realtimeDiagnostics, startRealtime } from './realtimeHarness';
import { installSpriteHarness, openSprite, queuedRecordingCount, spriteDiagnostics, spritePassphrase, startSprite } from './spriteHarness';

test('sprite is independently consented, defaults off and never requests media before informed adult consent', async ({ page }) => {
  const harness = await installSpriteHarness(page);
  await page.goto('/');
  await openSprite(page);
  expect((await spriteDiagnostics(page)).mediaRequests).toBe(0);
  await expect(page.getByText('本功能只在“应用在前台且屏幕常亮”时有效。')).toBeVisible();
  await expect(page.getByText('这不是安全保证，也不能替代看护。')).toBeVisible();
  await page.getByRole('button', { name: '萌宝精灵独立开关' }).click();
  const consent = page.getByRole('alertdialog', { name: '开启萌宝精灵前，请所有同住成人知情' });
  await expect(consent).toBeVisible();
  await expect(consent.getByText(/所有同住成人/)).toBeVisible();
  await expect(consent.getByRole('button', { name: '同意并开启' })).toBeDisabled();
  expect((await spriteDiagnostics(page)).mediaRequests).toBe(0);
  expect((await spriteDiagnostics(page)).recorders).toHaveLength(0);
  await consent.getByRole('button', { name: '取消' }).click();
  expect(await page.evaluate(() => localStorage.getItem('mengbao-sprite-consent-v1'))).toBeNull();
  expect(harness.requests.filter((request) => request.method === 'POST')).toHaveLength(0);
});

test('hidden page stops capture immediately, releases wake lock and records monitoring interruption', async ({ page }) => {
  await installSpriteHarness(page, { consent: true });
  await page.goto('/');
  await openSprite(page);
  await startSprite(page);
  await page.evaluate(() => (window as unknown as { setSpriteVisibility: (visible: boolean) => void }).setSpriteVisibility(false));
  await expect(page.getByText(/监控中断：页面已隐藏或锁屏/)).toBeVisible();
  await expect(page.getByRole('button', { name: '一键关闭' })).toHaveCount(0);
  const diagnostics = await spriteDiagnostics(page);
  expect(diagnostics.tracks.every((track) => track.readyState === 'ended')).toBe(true);
  expect(diagnostics.wakeLocks.every((lock) => lock.released)).toBe(true);
  expect(diagnostics.contexts.every((context) => context.state === 'closed')).toBe(true);
  const timeline = await page.evaluate(() => JSON.parse(localStorage.getItem('mengbao-sprite-timeline-v1') || '[]') as Array<{ type: string }>);
  expect(timeline.some((event) => event.type === 'interrupted')).toBe(true);
});

test('cry trigger uploads exactly ten seconds, appears on the timeline, plays back and deletes from disk and IndexedDB', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-19T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-19T08:00:00.001Z'));
  const harness = await installSpriteHarness(page, { consent: true });
  await page.goto('/');
  await openSprite(page);
  await startSprite(page);
  await page.clock.fastForward(400);
  await expect.poll(async () => (await spriteDiagnostics(page)).recorders[0]?.startedAt !== null).toBe(true);
  const started = (await spriteDiagnostics(page)).recorders[0];
  await page.clock.fastForward(9_999);
  expect((await spriteDiagnostics(page)).recorders[0].state).toBe('recording');
  await page.clock.fastForward(1);
  await expect.poll(() => harness.disk.size).toBe(1);
  await expect(page.getByText('疑似哭声 · 10 秒')).toBeVisible();
  const stopped = (await spriteDiagnostics(page)).recorders[0];
  expect(stopped.startedAt).toBe(started.startedAt);
  expect(stopped.stoppedAt! - stopped.startedAt!).toBe(10_000);
  expect((await spriteDiagnostics(page)).notifications).toHaveLength(1);
  expect(await queuedRecordingCount(page)).toBe(0);

  await page.getByRole('button', { name: /回放疑似哭声/ }).click();
  await expect(page.getByRole('audio', { name: '回放所选萌宝精灵片段' })).toBeVisible();
  expect((await spriteDiagnostics(page)).createdUrls).toBe(1);
  expect(harness.requests.filter((request) => request.passphrase !== spritePassphrase)).toHaveLength(0);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: '一键删除全部片段' }).click();
  await expect(page.getByText('疑似哭声 · 10 秒')).toHaveCount(0);
  expect(harness.disk.size).toBe(0);
  expect(await queuedRecordingCount(page)).toBe(0);
  expect(harness.requests.some((request) => request.method === 'DELETE' && request.path === '/api/recordings?scope=sprite')).toBe(true);
  expect((await spriteDiagnostics(page)).revokedUrls).toBe(1);
});

test('delete all also removes a sprite clip still waiting in IndexedDB after an upload failure', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-19T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-19T08:00:00.001Z'));
  const harness = await installSpriteHarness(page, { consent: true, failUpload: true });
  await page.goto('/');
  await openSprite(page);
  await startSprite(page);
  await page.clock.fastForward(400);
  await page.clock.fastForward(10_000);
  await expect.poll(() => queuedRecordingCount(page)).toBe(1);
  await expect(page.getByText('疑似哭声 · 10 秒')).toBeVisible();
  expect(harness.disk.size).toBe(0);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: '一键删除全部片段' }).click();
  await expect.poll(() => queuedRecordingCount(page)).toBe(0);
  await expect(page.getByText('疑似哭声 · 10 秒')).toHaveCount(0);
});

test('sprite and tutor modes are mutually exclusive in both directions', async ({ page }) => {
  await installRealtimeHarness(page);
  await installSpriteHarness(page, { consent: true });
  await startRealtime(page);
  expect((await realtimeDiagnostics(page)).peers.at(-1)?.connectionState).toBe('connected');
  await openSprite(page);
  const tutor = await realtimeDiagnostics(page);
  expect(tutor.peers.every((peer) => peer.connectionState === 'closed')).toBe(true);
  expect(tutor.mediaTracks.flat().every((track) => track.readyState === 'ended')).toBe(true);
  await startSprite(page);
  expect((await spriteDiagnostics(page)).mediaRequests).toBe(1);
  await page.getByRole('button', { name: '返回芽芽老师' }).click();
  await expect(page.getByRole('button', { name: '开始和芽芽对话' })).toBeVisible();
  const sprite = await spriteDiagnostics(page);
  expect(sprite.tracks.every((track) => track.readyState === 'ended')).toBe(true);
  expect(sprite.wakeLocks.every((lock) => lock.released)).toBe(true);
});
