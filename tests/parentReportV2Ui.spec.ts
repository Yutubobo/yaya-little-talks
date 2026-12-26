import { test, expect, type Page } from './fixtures';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence';

function append(ledger: ReturnType<typeof emptyEvidenceLedger>, draft: Parameters<typeof appendEvidence>[1], at: string) {
  return appendEvidence(ledger, draft, new Date(at))!.ledger;
}

async function mockParentReport(page: Page, enabled: boolean) {
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.v2Features = { ...(data.v2Features || {}), parentReport: enabled };
    await route.fulfill({ response, json: data });
  });
}

async function openSettings(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '家长小设置' })).toBeVisible();
  return dialog;
}

test('Parent report V2 panel is hidden by default without making extra requests', async ({ page }) => {
  let parentRequests = 0;
  await page.route('**/api/**', (route) => {
    if (route.request().url().includes('parent-report')) parentRequests += 1;
    return route.continue();
  });
  const dialog = await openSettings(page);
  await expect(dialog.getByTestId('parent-report-v2')).toHaveCount(0);
  expect(parentRequests).toBe(0);
});

test('Parent report V2 shows honest read-aloud text clues from existing evidence without pronunciation claims', async ({ page }) => {
  let ledger = emptyEvidenceLedger();
  ledger = append(ledger, {
    kind: 'speech_target', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk', match: 'target_phrase_heard',
  }, '2026-12-25T01:00:00.000Z');
  ledger = append(ledger, {
    kind: 'speech_target', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk', match: 'partial_target',
  }, '2026-12-25T01:01:00.000Z');
  ledger = append(ledger, {
    kind: 'speech_target', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk', match: 'other_speech',
  }, '2026-12-25T01:02:00.000Z');
  await page.clock.install({ time: new Date('2026-12-26T12:00:00.000Z') });
  await page.addInitScript((payload) => {
    localStorage.setItem('yaya-evidence-v1', JSON.stringify(payload));
  }, ledger);
  await mockParentReport(page, true);

  const dialog = await openSettings(page);
  const panel = dialog.getByTestId('parent-report-v2');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('家长报告 2.0 · 跟读文字线索（只读）');
  await expect(panel).toContainText('跟读文字线索（不是发音评分）');
  await expect(panel).toContainText('共 3 次目标句转写线索：1 次包含目标文字、1 次部分匹配、1 次其他语音');
  await expect(panel).toContainText('不等于发音标准或已经掌握');
  await expect(panel).toContainText('不是发音/音素/声调评估');
  await expect(panel).toContainText('表达线索（来自既有学习证据）');
  await expect(panel).toContainText('表达证据 1 条');
  await expect(panel).toContainText('只读 readOnly');
  await expect(panel).toContainText('writesMastery:false');
  await expect(panel).toContainText('providerCalls:0');
  await expect(panel).toContainText('不贴“会说/不会说”标签');
  await expect(panel).toContainText('不调用模型');
});

test('Parent report V2 leaves speech feedback empty and non-judgmental when no clue exists', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-26T12:00:00.000Z') });
  await mockParentReport(page, true);
  const dialog = await openSettings(page);
  const panel = dialog.getByTestId('parent-report-v2');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('还没有可核对的目标句转写线索');
  await expect(panel).toContainText('没有记录不等于不会说');
  await expect(panel).toContainText('不要求重复或跟读');
  await expect(panel).toContainText('报告依据（0 条原始证据 ID）');
});
