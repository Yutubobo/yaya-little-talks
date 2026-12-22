import { expect, test, type Page } from '@playwright/test';
import {
  completeResponse,
  emitRealtime,
  getPlanSentences,
  installRealtimeHarness,
  realtimeEvents,
  startRealtime,
  type PlanSentenceFixture,
} from './realtimeHarness';

async function readLatestDecision(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1) || null);
}

async function spokenCount(page: Page, text: string) {
  return (await realtimeEvents(page)).filter((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create' && item?.content?.[0]?.type === 'input_text' && item.content[0].text === text;
  }).length;
}

async function responseCreateCount(page: Page) {
  return (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
}

test('实时课连续沉默的 repeat_same_prompt 建议可真实重说上一句：记 usage/exposure、不宣布掌握、每活动仅一次', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-15T08:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-12-15T08:00:00.000Z'));
  await installRealtimeHarness(page);

  let planned: PlanSentenceFixture[] = [];
  await page.route('**/api/plan', (route) => {
    planned = getPlanSentences(route);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ scenario: '今日课程', sentences: planned, coreWords: [] }) });
  });
  const talkRequests: Array<{ state?: string; childUtterance?: string }> = [];
  await page.route('**/api/talk', async (route) => {
    const request = route.request().postDataJSON() as { state?: string; childUtterance?: string };
    talkRequests.push(request);
    // 第 3 个 talk（silences=2 的那次）换下一句，验证按钮重说的是“最后一句”而不是最早一句。
    const sentence = talkRequests.length >= 3 ? (planned[1] ?? planned[0]) : planned[0];
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ en: sentence.en, zh: sentence.zh, state: request.state }),
    });
  });

  await startRealtime(page);
  await expect.poll(() => talkRequests.length).toBe(1); // 开场 model 请求（由 startRealtime 的 opening 响应消费）
  const sentence = planned[0];
  expect(sentence?.id).toBeTruthy();
  expect(sentence.en).toBeTruthy();
  expect(planned[1]?.id).toBeTruthy();
  const secondSentence = planned[1] ?? planned[0];

  // 等待 1：AI 主动 recast（无孩子回应，silences=1）→ 对话响应结束。
  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(2);
  await expect.poll(async () => responseCreateCount(page)).toBeGreaterThanOrEqual(2);
  await completeResponse(page, 'talk-recast', [sentence.en]);
  // 等待 2：AI 再尝试（silences=2）→ 应给出 repeat_same_prompt 建议。
  await page.clock.fastForward(4_000);
  await expect.poll(() => talkRequests.length).toBe(3);
  await expect.poll(async () => responseCreateCount(page)).toBeGreaterThanOrEqual(3);
  await completeResponse(page, 'talk-next', [secondSentence.en]);

  const advice = page.getByRole('region', { name: '下一步策略建议' });
  await expect(advice).toHaveAttribute('data-strategy', 'repeat_same_prompt');
  const repeat = page.getByRole('button', { name: '按建议重说上一次句卡' });
  await expect(repeat).toBeVisible();
  await expect(advice).toContainText('只重听');
  await expect(advice).toContainText(secondSentence.en);
  const decision = await readLatestDecision(page);
  expect(decision.outcome).toBeUndefined();
  const lastSpoken = (await realtimeEvents(page))
    .filter((event) => event.type === 'conversation.item.create')
    .map((event) => (event.item as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text || '')
    .filter(Boolean)
    .at(-1) as string;
  expect(lastSpoken).toBeTruthy();
  expect(lastSpoken).toBe(secondSentence.en);
  const before = await spokenCount(page, lastSpoken);
  const exposureBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.filter((event: { kind?: string; context?: string }) => event.kind === 'exposure' && event.context === 'live').length || 0);
  const targetExposureBefore = await page.evaluate((id) => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.filter((event: { kind?: string; context?: string; targetId?: string }) => event.kind === 'exposure' && event.context === 'live' && event.targetId === id).length || 0, secondSentence.id);

  await repeat.click();
  await expect.poll(async () => spokenCount(page, lastSpoken)).toBe(before + 1);
  await expect(repeat).toHaveCount(0, { timeout: 5_000 });
  const usage = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-replan-usage-v1') || '{}').entries || []);
  expect(usage.some((entry: { strategyId?: string; decisionId?: string; activityKey?: string }) => (
    entry.strategyId === 'repeat_same_prompt' && entry.decisionId === decision.id && entry.activityKey === decision.decision.activityKey
  ))).toBe(true);

  // 重说响应完成：record 听取 exposure（句子 ID），但 outcome 仍未完成，不宣布掌握。
  await completeResponse(page, 'repeat-speech', [lastSpoken]);
  await expect.poll(async () => page.evaluate((id) => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.filter((event: { kind?: string; context?: string; targetId?: string }) => event.kind === 'exposure' && event.context === 'live' && event.targetId === id).length || 0, secondSentence.id)).toBeGreaterThan(targetExposureBefore);
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}').events?.filter((event: { kind?: string; context?: string }) => event.kind === 'exposure' && event.context === 'live').length || 0)).toBeGreaterThan(exposureBefore);
  const after = await readLatestDecision(page);
  expect(after.outcome).toBeUndefined();
  expect(after.id).toBe(decision.id);

  // 同一活动不再显示/执行第二次按建议重说（每活动一次，避免绕过重说预算）。
  await emitRealtime(page, { type: 'response.done', response: { id: 'repeat-speech-extra' } });
  await expect(page.getByRole('button', { name: '按建议重说上一次句卡' })).toHaveCount(0);
});
