import { test, expect, type Page } from './fixtures';

const idleStatus = {
  enabled: true,
  configured: true,
  configIssue: null,
  vault: { vaultId: 'vault-demo', includeDirs: ['01-Curriculum', '02-Concepts'], excludeDirs: ['99-Archive'] },
  databaseReady: true,
  databaseIssue: null,
  schemaVersion: '3',
  activeGeneration: {
    generationId: 'gen-obsidian-demo', createdAt: '2026-12-24T01:02:03.000Z',
    sourceCount: 2, chunkCount: 7, obsidianSourceCount: 1, obsidianChunkCount: 3,
  },
  vaults: [{
    vaultId: 'vault-demo', includeDirs: ['01-Curriculum', '02-Concepts'], excludeDirs: ['99-Archive'],
    lastSyncAt: '2026-12-24T01:02:03.000Z', lastStatus: 'ready', lastError: null,
    noteCount: 2, noteStatusCounts: { active: 2 },
  }],
  job: { state: 'idle', startedAt: null, finishedAt: null, result: null, error: null },
};

async function mockConfig(page: Page, obsidian: boolean) {
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.v2Features = { knowledge: false, tutor: false, memory: false, obsidian };
    await route.fulfill({ response, json: data });
  });
}

test('Obsidian index panel is hidden when the V2 feature flag is off', async ({ page }) => {
  await mockConfig(page, false);
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByTestId('obsidian-vault-panel')).toHaveCount(0);
});

test('Obsidian index panel shows status and polls a manual re-index to completion', async ({ page }) => {
  await mockConfig(page, true);
  let jobState: 'idle' | 'running' | 'succeeded' = 'idle';
  let pollsAfterStart = 0;
  let indexPosts = 0;
  const successfulJob = {
    state: 'succeeded',
    startedAt: '2026-12-24T02:00:00.000Z',
    finishedAt: '2026-12-24T02:00:03.000Z',
    result: {
      vaultId: 'vault-demo', activeNotes: 3, added: 1, updated: 0, unchanged: 2, removed: 0,
      chunkCount: 4, embeddedChunkCount: 1, reusedVectorCount: 3, generationId: 'gen-obsidian-next',
      addedNotes: ['01-Curriculum/apple.md'], updatedNotes: [], removedNotes: [],
      skippedCount: 1, skippedNotes: [{ path: '01-Curriculum/draft.md', reason: 'not_approved' }],
      scanWarningCount: 0, scanWarnings: [],
    },
    error: null,
  };
  await page.route('**/api/knowledge/sources/obsidian/status', async (route) => {
    if (jobState === 'running') {
      pollsAfterStart += 1;
      if (pollsAfterStart >= 3) jobState = 'succeeded';
    }
    const status = {
      ...idleStatus,
      job: jobState === 'running'
        ? { state: 'running', startedAt: '2026-12-24T02:00:00.000Z', finishedAt: null, result: null, error: null }
        : jobState === 'succeeded' ? successfulJob : idleStatus.job,
      vaults: [{ ...idleStatus.vaults[0], noteCount: jobState === 'succeeded' ? 3 : 2 }],
    };
    await route.fulfill({ json: status });
  });
  await page.route('**/api/knowledge/sources/obsidian/index', async (route) => {
    indexPosts += 1;
    jobState = 'running';
    await route.fulfill({
      status: 202,
      json: { started: true, job: { state: 'running', startedAt: '2026-12-24T02:00:00.000Z', finishedAt: null, result: null, error: null } },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('obsidian-vault-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('01-Curriculum、02-Concepts');
  await expect(panel).toContainText('2 篇');
  await expect(panel).toContainText('3 个 Obsidian 片段');
  const indexButton = panel.getByRole('button', { name: '重新扫描并索引' });
  await indexButton.click();
  await expect(indexButton).toBeDisabled();
  await expect(panel).toContainText('正在扫描白名单并做增量索引');
  await expect(panel.getByTestId('obsidian-index-result')).toContainText('新增 1', { timeout: 6_000 });
  await expect(panel.getByTestId('obsidian-index-result')).toContainText('复用 3 个');
  await expect(indexButton).toBeEnabled();
  expect(indexPosts).toBe(1);
});

test('Obsidian panel explains missing server configuration without exposing a Vault path', async ({ page }) => {
  await mockConfig(page, true);
  await page.route('**/api/knowledge/sources/obsidian/status', async (route) => {
    await route.fulfill({
      json: {
        ...idleStatus,
        configured: false,
        configIssue: 'missing_vault',
        vault: { vaultId: null, includeDirs: [], excludeDirs: [] },
        activeGeneration: null,
        vaults: [],
        databaseReady: false,
        databaseIssue: 'missing',
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('obsidian-vault-panel');
  await expect(panel).toContainText('尚未完成 Vault 配置');
  await expect(panel).toContainText('YAYA_OBSIDIAN_VAULT_PATH');
  await expect(panel.getByRole('button', { name: '重新扫描并索引' })).toHaveCount(0);
});
