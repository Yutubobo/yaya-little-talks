import { test, expect, type Page } from './fixtures';

type MemoryType = 'profile' | 'episodic' | 'semantic' | 'procedural';
type MemoryStatus = 'candidate' | 'confirmed' | 'superseded';

interface MockMemory {
  id: string;
  learnerId: string;
  type: MemoryType;
  content: string;
  structuredData?: Record<string, unknown>;
  sourceSessionId?: string;
  sourceEvidenceIds?: string[];
  sourceKind: string;
  version: number;
  confidence: number;
  importance: number;
  createdAt: string;
  updatedAt: string;
  status: MemoryStatus;
}

interface MockState {
  items: MockMemory[];
  disabledTypes: MemoryType[];
  unresolvedConflictIds: string[];
  newerId?: string;
}

const TYPE_KEYS: MemoryType[] = ['profile', 'episodic', 'semantic', 'procedural'];
const BASE_TIME = '2026-12-25T04:00:00.000Z';
let nextItemNumber = 100;

function makeItem(overrides: Partial<MockMemory> = {}): MockMemory {
  nextItemNumber += 1;
  return {
    id: `mem_00000000-0000-4000-8000-${String(nextItemNumber).padStart(12, '0')}`,
    learnerId: 'local-learner',
    type: 'profile',
    content: '喜欢短时学习，每次约 10 分钟。',
    structuredData: { minutes: 10 },
    sourceSessionId: 'session-a',
    sourceEvidenceIds: ['evt-profile-1'],
    sourceKind: 'parent',
    version: 2,
    confidence: 0.8,
    importance: 0.8,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    status: 'confirmed',
    ...overrides,
  };
}

async function mockConfig(page: Page, memory: boolean) {
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.v2Features = { knowledge: false, tutor: false, memory, obsidian: false };
    await route.fulfill({ response, json: data });
  });
}

function summaryOf(state: MockState) {
  const byType = Object.fromEntries(TYPE_KEYS.map((type) => [type, 0]));
  const confirmedByType = Object.fromEntries(TYPE_KEYS.map((type) => [type, 0]));
  for (const item of state.items) {
    if (item.status === 'candidate' || item.status === 'confirmed') byType[item.type] += 1;
    if (item.status === 'confirmed') confirmedByType[item.type] += 1;
  }
  const candidates = state.items.filter((item) => item.status === 'candidate').length;
  const confirmed = state.items.filter((item) => item.status === 'confirmed').length;
  const superseded = state.items.filter((item) => item.status === 'superseded').length;
  return {
    enabled: true,
    schemaVersion: '1',
    policyVersion: 'yaya-memory-v2-rules-v1',
    learnerId: 'local-learner',
    disabledTypes: state.disabledTypes,
    total: state.items.length,
    active: candidates + confirmed,
    candidates,
    confirmed,
    superseded,
    byType,
    confirmedByType,
  };
}

async function installMemoryMock(page: Page, state: MockState) {
  const calls: Array<{ method: string; path: string; body: Record<string, any> | null }> = [];
  await page.route('**/api/memory/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    let body: Record<string, any> | null = null;
    try {
      body = request.postDataJSON() as Record<string, any> | null;
    } catch {
      body = null;
    }
    calls.push({ method, path, body });

    if (path === '/api/memory/summary' && method === 'GET') {
      await route.fulfill({ json: summaryOf(state) });
      return;
    }
    if (path === '/api/memory/items' && method === 'GET') {
      const type = url.searchParams.get('type') || '';
      const status = url.searchParams.get('status') || 'active';
      const items = state.items.filter((item) => {
        if (type && item.type !== type) return false;
        if (status === 'active') return item.status === 'candidate' || item.status === 'confirmed';
        if (status !== 'all') return item.status === status;
        return true;
      });
      await route.fulfill({
        json: {
          learnerId: 'local-learner', items, count: items.length,
          limit: Number(url.searchParams.get('limit') || 50), status,
          ...(type ? { type } : {}),
        },
      });
      return;
    }
    if (path === '/api/memory/candidates' && method === 'POST') {
      const submitted = body?.candidates?.[0];
      if (!submitted) {
        await route.fulfill({ status: 400, json: { error: { code: 'invalid_request', message: '无效候选' } } });
        return;
      }
      const item = makeItem({
        type: submitted.type,
        content: String(submitted.content).replace(/\s+/g, ' ').trim(),
        confidence: submitted.confidence,
        importance: submitted.importance,
        sourceSessionId: undefined,
        sourceEvidenceIds: undefined,
        sourceKind: 'parent',
        version: 1,
        status: 'candidate',
      });
      state.items.unshift(item);
      await route.fulfill({
        json: {
          learnerId: 'local-learner',
          outcomes: [{
            index: 0, type: item.type, outcome: 'created', memoryId: item.id,
            status: 'candidate', confidence: item.confidence,
          }],
          counts: { created: 1, merged: 0, duplicate: 0, conflict: 0, type_disabled: 0, skipped_expired: 0 },
        },
      });
      return;
    }
    const itemMatch = path.match(/^\/api\/memory\/items\/([^/]+)$/);
    if (itemMatch) {
      const id = decodeURIComponent(itemMatch[1]);
      const item = state.items.find((entry) => entry.id === id);
      if (!item) {
        await route.fulfill({ status: 404, json: { error: { code: 'memory_not_found', message: '没有找到这条记忆。' } } });
        return;
      }
      if (method === 'PATCH') {
        if (body?.status === 'confirmed' && state.unresolvedConflictIds.includes(id) && body.resolveConflict !== true) {
          await route.fulfill({
            status: 409,
            json: { error: { code: 'memory_conflict', message: '这条记忆与已有记忆冲突；请先确认采用哪一条，再解决冲突。', details: ['mem_old'] } },
          });
          return;
        }
        if (body?.resolveConflict === true && body?.status === 'confirmed') {
          for (const other of state.items) {
            if (other.id !== id && other.status !== 'superseded' && other.type === item.type && other.content !== item.content) {
              other.status = 'superseded';
              other.version += 1;
              other.updatedAt = '2026-12-25T04:10:00.000Z';
            }
          }
          state.unresolvedConflictIds = state.unresolvedConflictIds.filter((value) => value !== id);
        }
        if (body?.status) item.status = body.status;
        if (body?.type) item.type = body.type;
        if (body?.content) item.content = body.content;
        if (body?.confidence !== undefined) item.confidence = body.confidence;
        if (body?.importance !== undefined) item.importance = body.importance;
        item.version += 1;
        item.updatedAt = '2026-12-25T04:00:00.000Z';
        await route.fulfill({ json: { item, versions: [], links: [], disabledTypes: state.disabledTypes } });
        return;
      }
      if (method === 'DELETE') {
        state.items = state.items.filter((entry) => entry.id !== id);
        state.unresolvedConflictIds = state.unresolvedConflictIds.filter((value) => value !== id);
        await route.fulfill({ json: { learnerId: 'local-learner', id, deleted: true } });
        return;
      }
    }
    if (path === '/api/memory/recall' && method === 'POST') {
      const tokens = String(body?.query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const types = new Set<MemoryType>(
        Array.isArray(body?.types) && body.types.length ? body.types as MemoryType[] : TYPE_KEYS,
      );
      const allowed = TYPE_KEYS.filter((type) => !state.disabledTypes.includes(type) && types.has(type));
      const limit = Number(body?.limit || 3);
      const matched = state.items.filter((item) => (
        item.status === 'confirmed'
        && allowed.includes(item.type)
        && tokens.some((token) => `${item.content} ${JSON.stringify(item.structuredData || {})}`.toLowerCase().includes(token))
      )).slice(0, limit);
      const items = matched.map((item) => ({ ...item, score: 0.91, matchedBy: ['lexical'] }));
      const usedChars = items.reduce((sum, item) => sum + item.content.length, 0);
      await route.fulfill({
        json: {
          learnerId: 'local-learner', items, count: items.length,
          reason: items.length ? 'ok' : allowed.length ? 'no_match' : 'all_types_disabled',
          limit, maxChars: 600, usedChars, estimatedPromptTokens: Math.ceil(usedChars / 4),
          providerCalls: 0, disabledTypes: state.disabledTypes, truncatedByBudget: false,
        },
      });
      return;
    }
    if (path === '/api/memory/export' && method === 'GET') {
      const backup = {
        format: 'yaya-memory-export',
        formatVersion: 1,
        exportedAt: '2026-12-25T05:00:00.000Z',
        schemaVersion: '1',
        policyVersion: 'yaya-memory-v2-rules-v1',
        data: {
          learnerId: 'local-learner',
          settings: { disabledTypes: state.disabledTypes, updatedAt: BASE_TIME },
          memories: state.items.map((item) => ({
            id: item.id,
            type: item.type,
            content: item.content,
            normalizedContent: item.content,
            structuredData: item.structuredData || {},
            sourceSessionId: item.sourceSessionId ?? null,
            sourceEvidenceIds: item.sourceEvidenceIds ?? [],
            sourceKind: item.sourceKind,
            topicKey: null,
            dedupeKey: `mock:${item.id}`,
            confidence: item.confidence,
            importance: item.importance,
            status: item.status,
            version: item.version,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
            lastAccessedAt: null,
            expiresAt: null,
          })),
          versions: state.items.map((item) => ({
            memoryId: item.id,
            version: item.version,
            snapshot: {
              version: item.version,
              content: item.content,
              type: item.type,
              status: item.status,
              confidence: item.confidence,
              importance: item.importance,
              changeReason: 'mock_export',
              createdAt: item.updatedAt,
            },
            changeReason: 'mock_export',
            createdAt: item.updatedAt,
          })),
          links: [],
          accessEvents: [],
        },
        integrity: { algorithm: 'sha256', digest: '0'.repeat(64) },
        counts: {
          memories: state.items.length,
          versions: state.items.length,
          links: 0,
          accessEvents: 0,
        },
      };
      await route.fulfill({ json: backup });
      return;
    }
    if (path === '/api/memory/import' && method === 'POST') {
      const backup = body?.backup;
      if (body?.mode !== 'replace' || backup?.format !== 'yaya-memory-export'
        || backup?.data?.learnerId !== 'local-learner' || !Array.isArray(backup?.data?.memories)) {
        await route.fulfill({ status: 400, json: { error: { code: 'backup_invalid', message: '备份内容不正确，未导入。' } } });
        return;
      }
      state.items = backup.data.memories.map((memory: Record<string, any>) => makeItem({
        id: memory.id,
        learnerId: 'local-learner',
        type: memory.type,
        content: memory.content,
        structuredData: memory.structuredData || {},
        sourceSessionId: memory.sourceSessionId ?? undefined,
        sourceEvidenceIds: memory.sourceEvidenceIds ?? undefined,
        sourceKind: memory.sourceKind || 'parent',
        version: memory.version,
        confidence: memory.confidence,
        importance: memory.importance,
        createdAt: memory.createdAt,
        updatedAt: memory.updatedAt,
        status: memory.status,
      }));
      state.disabledTypes = backup.data.settings?.disabledTypes || [];
      state.unresolvedConflictIds = [];
      await route.fulfill({
        json: {
          learnerId: 'local-learner',
          imported: true,
          mode: 'replace',
          importedAt: '2026-12-25T05:01:00.000Z',
          counts: {
            memories: state.items.length,
            versions: backup.data.versions?.length || 0,
            links: backup.data.links?.length || 0,
            accessEvents: backup.data.accessEvents?.length || 0,
            settingsRestored: true,
          },
        },
      });
      return;
    }
    const settingsMatch = path.match(/^\/api\/memory\/learners\/([^/]+)\/settings$/);
    if (settingsMatch && method === 'PUT') {
      state.disabledTypes = Array.isArray(body?.disabledTypes) ? body.disabledTypes : [];
      await route.fulfill({
        json: { learnerId: 'local-learner', disabledTypes: state.disabledTypes, updatedAt: '2026-12-25T04:00:00.000Z' },
      });
      return;
    }
    const learnerMatch = path.match(/^\/api\/memory\/learners\/([^/]+)$/);
    if (learnerMatch && method === 'DELETE') {
      const deletedMemories = state.items.length;
      state.items = [];
      state.disabledTypes = [];
      state.unresolvedConflictIds = [];
      await route.fulfill({
        json: {
          learnerId: 'local-learner', cleared: true, deletedMemories,
          deletedVersions: deletedMemories, deletedLinks: deletedMemories,
          deletedAccessEvents: 0, resetSettings: true,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, json: { error: { code: 'not_found', message: '未模拟的接口' } } });
  });
  return calls;
}

test('Memory V2 panel is hidden and makes no memory requests when its flag is off', async ({ page }) => {
  await mockConfig(page, false);
  let memoryRequests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/memory/')) memoryRequests += 1;
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByTestId('memory-v2-panel')).toHaveCount(0);
  expect(memoryRequests).toBe(0);
});

test('Memory V2 panel lets a parent add and confirm, edit, test bounded recall, disable a type, delete, and clear', async ({ page }) => {
  test.setTimeout(60_000);
  await mockConfig(page, true);
  const state: MockState = {
    items: [
      makeItem({
        id: 'mem_00000000-0000-4000-8000-000000000001',
        content: '喜欢短时学习，每次约 10 分钟。',
        structuredData: { minutes: 10 },
        status: 'confirmed',
      }),
      makeItem({
        id: 'mem_00000000-0000-4000-8000-000000000002',
        type: 'episodic',
        content: '上次练习 apple 时需要提示。',
        structuredData: { conceptId: 'word:apple', notMastery: true },
        sourceKind: 'tutor_v2_rule',
        version: 1,
        confidence: 0.82,
        importance: 0.45,
        status: 'candidate',
      }),
    ],
    disabledTypes: [],
    unresolvedConflictIds: [],
  };
  const calls = await installMemoryMock(page, state);
  page.on('dialog', (dialog) => { void dialog.accept(); });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('memory-v2-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('不保存儿童原话、转写、音频或视频');
  await expect(panel).toContainText('Mastery 仍只由既有 LearningEvidence/ConceptGraph/FSRS 管理');
  await expect(panel.getByTestId('memory-v2-item')).toHaveCount(2);
  const initialProfile = panel.getByTestId('memory-v2-item').filter({ hasText: '喜欢短时学习' });
  await expect(initialProfile).toContainText('已确认，可被召回');
  await expect(initialProfile).toContainText('session-a');
  await expect(initialProfile).toContainText('evt-profile-1');
  const initialEpisode = panel.getByTestId('memory-v2-item').filter({ hasText: '上次练习 apple 时需要提示' });
  await expect(initialEpisode).toContainText('待家长确认');
  await expect(initialEpisode).toContainText('Tutor V2 规则候选');

  await panel.getByTestId('memory-v2-add-type').selectOption('profile');
  await panel.getByTestId('memory-v2-add-content').fill('喜欢短时儿歌。');
  await panel.getByTestId('memory-v2-add-submit').click();
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已保存为待确认记忆');
  const added = panel.getByTestId('memory-v2-item').filter({ hasText: '喜欢短时儿歌。' });
  await expect(added).toHaveCount(1);
  await expect(added).toContainText('待家长确认');

  await added.getByRole('button', { name: '确认', exact: true }).click();
  await expect(added).toContainText('已确认，可被召回');
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已由家长确认');
  const confirmCall = calls.find((call) => call.method === 'PATCH' && call.body?.status === 'confirmed');
  expect(confirmCall?.body?.learnerId).toBe('local-learner');

  const addedId = await added.getAttribute('data-memory-id');
  expect(addedId).toBeTruthy();
  await added.getByRole('button', { name: '编辑', exact: true }).click();
  const editing = panel.locator(`[data-testid="memory-v2-item"][data-memory-id="${addedId}"]`);
  await editing.getByLabel('编辑记忆内容').fill('家长修改：喜欢短时儿歌与图片卡片。');
  await editing.getByLabel('编辑记忆重要性').fill('0.9');
  await editing.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(panel.getByTestId('memory-v2-item').filter({ hasText: '家长修改：喜欢短时儿歌与图片卡片。' })).toHaveCount(1);
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已保存记忆修改');
  const editCall = calls.find((call) => call.method === 'PATCH' && call.body?.importance === 0.9);
  expect(editCall?.body?.content).toBe('家长修改：喜欢短时儿歌与图片卡片。');

  await panel.getByTestId('memory-v2-recall-query').fill('短时');
  await panel.getByTestId('memory-v2-recall-submit').click();
  await expect(panel.getByTestId('memory-v2-recall-result')).toContainText('命中 2 条');
  await expect(panel.getByTestId('memory-v2-recall-result')).toContainText('喜欢短时学习');
  await expect(panel.getByTestId('memory-v2-recall-result')).toContainText('家长修改：喜欢短时儿歌与图片卡片');
  await expect(panel.getByTestId('memory-v2-recall-result')).toContainText('不使用额外模型');

  await panel.getByTestId('memory-v2-disable-profile').check();
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已关闭画像偏好');
  await expect(panel.getByTestId('memory-v2-disable-profile')).toBeChecked();
  expect(calls.some((call) => call.method === 'PUT' && call.body?.disabledTypes?.includes('profile'))).toBe(true);
  await panel.getByTestId('memory-v2-recall-query').fill('短时');
  await panel.getByTestId('memory-v2-recall-submit').click();
  await expect(panel.getByTestId('memory-v2-recall-result')).toContainText('没有匹配的已确认记忆');
  await panel.getByTestId('memory-v2-disable-profile').uncheck();
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已重新开启画像偏好');

  const episode = panel.getByTestId('memory-v2-item').filter({ hasText: '上次练习 apple 时需要提示' });
  await episode.getByRole('button', { name: '删除', exact: true }).click();
  await expect(panel.getByTestId('memory-v2-item').filter({ hasText: '上次练习 apple 时需要提示' })).toHaveCount(0);
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已永久删除');
  expect(calls.some((call) => call.method === 'DELETE' && call.path.endsWith('/api/memory/items/mem_00000000-0000-4000-8000-000000000002'))).toBe(true);

  await panel.getByTestId('memory-v2-clear').click();
  await expect(panel.getByTestId('memory-v2-item')).toHaveCount(0);
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已清空长期记忆');
  await expect(panel.getByTestId('memory-v2-clear')).toBeDisabled();
  expect(calls.some((call) => call.method === 'DELETE' && call.path.endsWith('/api/memory/learners/local-learner'))).toBe(true);
});

test('Memory V2 conflict confirmation requires an explicit replace action and old versions remain viewable', async ({ page }) => {
  await mockConfig(page, true);
  const oldItem = makeItem({
    id: 'mem_00000000-0000-4000-8000-000000000011',
    content: '喜欢短时学习，每次约 10 分钟。',
    structuredData: { minutes: 10 },
    status: 'confirmed',
  });
  const newItem = makeItem({
    id: 'mem_00000000-0000-4000-8000-000000000012',
    content: '喜欢长时间学习，每次约 25 分钟。',
    structuredData: { minutes: 25 },
    sourceKind: 'tutor_v2_rule',
    version: 1,
    confidence: 0.86,
    importance: 0.6,
    status: 'candidate',
  });
  const state: MockState = {
    items: [oldItem, newItem],
    disabledTypes: [],
    unresolvedConflictIds: [newItem.id],
  };
  const calls = await installMemoryMock(page, state);

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('memory-v2-panel');
  const candidate = panel.getByTestId('memory-v2-item').filter({ hasText: '喜欢长时间学习' });
  await candidate.getByRole('button', { name: '确认', exact: true }).click();
  await expect(panel.getByTestId('memory-v2-error')).toContainText('与已有记忆冲突');
  await expect(candidate.getByRole('button', { name: '确认并替代冲突项', exact: true })).toBeVisible();
  await candidate.getByRole('button', { name: '确认并替代冲突项', exact: true }).click();
  await expect(candidate).toContainText('已确认，可被召回');
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('旧版本保留');
  const patches = calls.filter((call) => call.method === 'PATCH' && call.path.endsWith(newItem.id));
  expect(patches.length).toBe(2);
  expect(patches[0].body?.resolveConflict).toBeUndefined();
  expect(patches[1].body?.resolveConflict).toBe(true);

  await panel.getByTestId('memory-v2-filter-status').selectOption('all');
  const oldCard = panel.getByTestId('memory-v2-item').filter({ hasText: '喜欢短时学习' });
  await expect(oldCard).toHaveAttribute('data-status', 'superseded');
  await expect(oldCard).toContainText('已被新版本取代，不参与召回');
  await expect(oldCard.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0);
});

test('Memory V2 panel exports a portable backup and restores it only after explicit confirmation', async ({ page }) => {
  test.setTimeout(60_000);
  await mockConfig(page, true);
  const state: MockState = {
    items: [
      makeItem({
        id: 'mem_00000000-0000-4000-8000-000000000021',
        content: '导出恢复测试：喜欢短时学习。',
        status: 'confirmed',
      }),
      makeItem({
        id: 'mem_00000000-0000-4000-8000-000000000022',
        type: 'episodic',
        content: '导出恢复测试：待确认的学习事件。',
        status: 'candidate',
      }),
    ],
    disabledTypes: ['procedural'],
    unresolvedConflictIds: [],
  };
  const calls = await installMemoryMock(page, state);
  page.on('dialog', (dialog) => { void dialog.accept(); });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('memory-v2-panel');
  await expect(panel.getByTestId('memory-v2-item')).toHaveCount(2);

  const downloadPromise = page.waitForEvent('download');
  await panel.getByTestId('memory-v2-export').click();
  const download = await downloadPromise;
  const backupPath = await download.path();
  expect(download.suggestedFilename()).toContain('yaya-memory-local-learner-2026-12-25.json');
  expect(backupPath).toBeTruthy();
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已导出 2 条记忆');
  expect(calls.some((call) => call.method === 'GET' && call.path === '/api/memory/export')).toBe(true);

  await panel.getByTestId('memory-v2-clear').click();
  await expect(panel.getByTestId('memory-v2-item')).toHaveCount(0);
  await panel.getByTestId('memory-v2-import-file').setInputFiles(backupPath!);
  await expect(panel.getByTestId('memory-v2-notice')).toContainText('已从长期记忆备份恢复');
  await expect(panel.getByTestId('memory-v2-item')).toHaveCount(2);
  await expect(panel.getByTestId('memory-v2-item').filter({ hasText: '导出恢复测试：喜欢短时学习。' })).toHaveCount(1);
  await expect(panel.getByTestId('memory-v2-disable-procedural')).toBeChecked();
  const importCall = calls.find((call) => call.method === 'POST' && call.path === '/api/memory/import');
  expect(importCall?.body?.mode).toBe('replace');
  expect(importCall?.body?.learnerId).toBe('local-learner');
  expect(importCall?.body?.backup?.format).toBe('yaya-memory-export');
  expect(importCall?.body?.backup?.data?.memories).toHaveLength(2);
});
