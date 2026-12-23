import { expect, test, type Page } from './fixtures';
import {
  completeResponse,
  getPlanSentences,
  installRealtimeHarness,
  realtimeEvents,
  startRealtime,
  type PlanSentenceFixture,
} from './realtimeHarness';

async function readLatestDecision(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1) || null);
}

async function liveExposureCount(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events
    ?.filter((event: { kind?: string; context?: string }) => event.kind === 'exposure' && event.context === 'live').length || 0);
}

test('V1.0 播放门控：自动播放被浏览器拦截时，response.done 不记 live exposure、不完成活动，并明确提示', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);
  // 在 harness 之后注册：仅拦截音频，视频/其他媒体保持可用；模拟浏览器自动播放拒绝。
  await page.addInitScript(() => {
    HTMLAudioElement.prototype.play = () => Promise.reject(new DOMException('autoplay blocked', 'NotAllowedError'));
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
  const sentence = planned[0];
  expect(sentence?.id).toBeTruthy();
  expect(await liveExposureCount(page)).toBe(0);

  // 模拟远端音频轨到达：harness 不会自动触发 ontrack，这里用真实音频轨触发。
  await page.evaluate(async () => {
    // 去掉 autoPlay 属性：用显式 play()（被拒）来模拟真实浏览器自动播放拦截。
    document.querySelectorAll('audio[autoplay]').forEach((element) => element.removeAttribute('autoplay'));
    const peers = (window as unknown as { realtimePeers: Array<{ ontrack?: (event: unknown) => void }> }).realtimePeers;
    const context = new AudioContext();
    const track = context.createMediaStreamDestination().stream.getAudioTracks()[0];
    peers.at(-1)?.ontrack?.({ track });
  });
  await expect(page.locator('body')).toContainText('本次不会记为已听');
  await expect(page.getByRole('button', { name: '重播声音' })).toBeVisible();
  const createsBeforeReplay = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
  await page.getByRole('button', { name: '重播声音' }).click();
  await page.waitForTimeout(150);
  // 重播仍被拒：保持 blocked，不额外 talk/response.create，不记 exposure。
  expect(talkRequests).toHaveLength(1);
  expect((await realtimeEvents(page)).filter((event) => event.type === 'response.create')).toHaveLength(createsBeforeReplay);
  expect(await liveExposureCount(page)).toBe(0);
  await expect(page.locator('body')).toContainText('本次不会记为已听');

  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(2);
  await completeResponse(page, 'talk-blocked', [sentence.en]);

  // 已收到 response.done + 文本，但音频 play 被拒：必须提示，不得记 exposure/推课堂。
  // 等 effect/state 落盘（旧实现约 +2ms 写入），避免首轮 poll 在写入前就通过而漏报。
  await page.waitForTimeout(250);
  await expect.poll(() => liveExposureCount(page)).toBe(0);
  const decision = await readLatestDecision(page);
  expect(decision?.outcome).toBeUndefined();
  const classroomStatus = await page.evaluate((key) => {
    const raw = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    return raw.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36')?.activities?.[key]?.status ?? 'missing';
  }, decision.decision.activityKey as string);
  expect(classroomStatus).not.toBe('completed');
  // 重说按钮也不应基于“未播放的句卡”出现（lastPlayedSentence 未设置）。
  await expect(page.getByRole('button', { name: '按建议重说上一次句卡' })).toHaveCount(0);

  // 第二次沉默：策略建议确实是 repeat_same_prompt，但没有可重说的已播放句卡 → 按钮仍不得出现。
  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(3);
  await completeResponse(page, 'talk-blocked-2', [sentence.en]);
  await page.waitForTimeout(250);
  await expect(page.getByRole('region', { name: '下一步策略建议' })).toHaveAttribute('data-strategy', 'repeat_same_prompt');
  await expect(page.getByRole('button', { name: '按建议重说上一次句卡' })).toHaveCount(0);
  expect(await liveExposureCount(page)).toBe(0);

  // 重播成功（onplaying）发生在 response.done 之后：只解除后续门控，不回溯记本次 exposure。
  const createsBeforeSuccess = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
  await page.evaluate(() => {
    HTMLAudioElement.prototype.play = function patchedPlay() {
      Promise.resolve().then(() => this.dispatchEvent(new Event('playing')));
      return Promise.resolve();
    };
  });
  await page.getByRole('button', { name: '重播声音' }).click();
  await page.waitForTimeout(150);
  expect(talkRequests).toHaveLength(3);
  expect((await realtimeEvents(page)).filter((event) => event.type === 'response.create')).toHaveLength(createsBeforeSuccess);
  expect(await liveExposureCount(page)).toBe(0);
  // 下一次 response.done 正常记 1 条 exposure（不重复记）。
  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(4);
  await completeResponse(page, 'talk-after-playing', [sentence.en]);
  await page.waitForTimeout(250);
  await expect.poll(() => liveExposureCount(page)).toBe(1);

  // 结束本次 live：outcome 必须如实 interrupted，classroom 仍未完成。
  await page.getByRole('button', { name: '结束学习' }).click();
  await expect.poll(async () => (await readLatestDecision(page))?.outcome?.status).toBe('interrupted');
  const statusAfterEnd = await page.evaluate((key) => {
    const raw = JSON.parse(localStorage.getItem('yaya-classroom-v1') || '{}');
    return raw.progresses?.find((item: { packageId: string }) => item.packageId === 'yaya-starter-23-36')?.activities?.[key]?.status ?? 'missing';
  }, decision.decision.activityKey as string);
  expect(statusAfterEnd).not.toBe('completed');
});
