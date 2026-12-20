import { expect, test } from '@playwright/test';
import { emitRealtime, installRealtimeHarness, realtimeEvents, startRealtime } from './realtimeHarness';

test('声音守护开启时，成人不当转写不会进入聊天或模型，课堂暂停并把不含原文的提醒交给家长确认', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.addInitScript(() => {
    localStorage.setItem('yaya-settings-v1', JSON.stringify({ soundSafetyEnabled: true }));
  });
  await startRealtime(page);
  const before = await realtimeEvents(page);
  const createsBefore = before.filter((event) => event.type === 'response.create').length;

  await emitRealtime(page, {
    type: 'conversation.item.input_audio_transcription.completed',
    transcript: 'What the fuck are you doing',
  });

  const alert = page.getByRole('alert', { name: '家长安全提醒' });
  await expect(alert).toContainText('实时转写里出现了成人不当用语');
  await expect(alert).toContainText('原始转写不会保存');
  await expect(page.getByRole('button', { name: '点一下继续说话' })).toBeVisible();
  await expect(page.locator('.message-child')).toHaveCount(0);

  const events = await page.evaluate(() => {
    const safety = JSON.parse(localStorage.getItem('yaya-safety-v1') || '{}');
    const ledger = JSON.parse(localStorage.getItem('yaya-evidence-v1') || '{}');
    return {
      safety,
      evidenceEvents: ledger.events || [],
    };
  });
  expect(events.safety.events).toHaveLength(1);
  expect(events.safety.events[0]).toMatchObject({
    kind: 'profanity_text',
    severity: 'pause',
    source: 'transcript',
    categories: ['sexual'],
    acknowledged: false,
  });
  expect(JSON.stringify(events.safety)).not.toContain('fuck');
  expect(JSON.stringify(events.safety)).not.toContain('What the');
  expect(events.evidenceEvents.some((event: { kind: string }) => event.kind === 'speech_target')).toBe(false);
  expect(events.evidenceEvents.some((event: { kind: string }) => event.kind === 'vocalization')).toBe(false);

  await page.waitForTimeout(350);
  const createsAfter = (await realtimeEvents(page)).filter((event) => event.type === 'response.create').length;
  expect(createsAfter).toBe(createsBefore);

  await alert.getByRole('button', { name: '家长确认，继续课堂' }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  expect(await page.evaluate(() => {
    const safety = JSON.parse(localStorage.getItem('yaya-safety-v1') || '{}');
    return safety.events?.[0]?.acknowledged;
  })).toBe(true);
});

test('声音守护默认关闭；家长设置可开启并保留不含原始音频的有限提醒历史', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const region = settings.getByRole('region', { name: '声音守护' });
  const toggle = region.getByRole('checkbox');
  await expect(toggle).not.toBeChecked();
  await expect(region).toContainText('不录音、不上传音频');
  await toggle.check();
  await expect(toggle).toBeChecked();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').soundSafetyEnabled)).toBe(true);
  await expect(region).toContainText('当前未在分析麦克风');
  await toggle.uncheck();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-settings-v1') || '{}').soundSafetyEnabled)).toBe(false);
});

test('实时课堂的本机声音代理持续收到疑似哭闹样频谱时，会暂停课堂并生成不含音频的家长提醒', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.addInitScript(() => {
    localStorage.setItem('yaya-settings-v1', JSON.stringify({ soundSafetyEnabled: true }));
    // 只伪造本机 Analyser 的采样数值，验证纯本机代理到家长提醒的整条链路；不产生或上传任何真实儿童音频。
    AnalyserNode.prototype.getFloatTimeDomainData = function getFloatTimeDomainData(array) {
      array.fill(0.1778);
    };
    AnalyserNode.prototype.getFloatFrequencyData = function getFloatFrequencyData(array) {
      array.fill(-200);
      for (let index = 6; index <= 25; index += 1) array[index] = -20;
    };
  });
  await startRealtime(page);
  const alert = page.getByRole('alert', { name: '家长安全提醒' });
  await expect(alert).toContainText('可能是哭闹，也可能是笑声、玩具或电视声', { timeout: 8_000 });
  await expect(alert).toContainText('课堂已暂停');
  await expect(page.getByRole('button', { name: '点一下继续说话' })).toBeVisible();
  const event = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-safety-v1') || '{}').events?.[0]);
  expect(event).toMatchObject({ kind: 'possible_cry_like', severity: 'pause', source: 'local_audio', acknowledged: false });
  expect(event.durationMs).toBeGreaterThanOrEqual(2400);
  expect(event.peakDbfs).toBeLessThan(-10);
  expect(JSON.stringify(event)).not.toContain('data:audio');
  expect(Object.keys(event).sort()).toEqual(['acknowledged', 'at', 'durationMs', 'id', 'kind', 'peakDbfs', 'policyVersion', 'severity', 'source']);
  await alert.getByRole('button', { name: '家长确认，继续课堂' }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
});
