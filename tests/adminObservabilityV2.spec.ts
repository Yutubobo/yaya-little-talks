import { test, expect, type Page } from './fixtures';

async function loginAdmin(page: Page) {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '芽芽调试台' })).toBeVisible();
  await page.getByLabel('管理员密码').fill('playwright-admin-password');
  await page.getByRole('button', { name: '登录调试台' }).click();
  await expect(page.getByRole('heading', { name: '百炼配置状态' })).toBeVisible();
}

test('admin observability panel is hidden by default when its flag is off', async ({ page }) => {
  await loginAdmin(page);
  await expect(page.getByTestId('admin-observability')).toHaveCount(0);
});

test('admin observability panel shows real usage routes and server latency from the protected overview', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('yaya-realtime-usage-v1', JSON.stringify([{
      source: 'realtime_response_usage',
      promptTokens: 100, completionTokens: 40, totalTokens: 140,
      cachedPromptTokens: 20, reasoningTokens: 0,
      textInputTokens: 25, audioInputTokens: 75, textOutputTokens: 15, audioOutputTokens: 25,
      at: '2026-12-26T11:00:00.000Z', responseId: 'local-realtime-1',
    }]));
  });
  const routeUsage = (calls: number, totalTokens: number) => ({
    calls, promptTokens: calls * 100, completionTokens: totalTokens - calls * 100, totalTokens,
    cachedPromptTokens: calls * 10, reasoningTokens: 0,
  });
  await page.route('**/api/admin/overview', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.v2Features = { ...(data.v2Features || {}), adminObservability: true, realtimeUsage: true };
    data.providerUsage = {
      source: 'provider_usage',
      estimated: false,
      total: routeUsage(4, 768),
      byRoute: {
        chat: routeUsage(1, 360),
        vision: routeUsage(1, 168),
        tts: routeUsage(1, 120),
        voice_preview: routeUsage(1, 120),
      },
      window: { maxSamples: 400, sampleCount: 3, droppedSamples: 0, lastAt: '2026-12-26T11:00:00.000Z' },
    };
    data.serverLatency = {
      source: 'server_latency',
      unit: 'ms',
      measured: true,
      totals: { samples: 2, droppedSamples: 0 },
      stages: {
        knowledge_search: {
          lexical: { samples: 1, p50Ms: 1.234, p95Ms: 1.234, maxMs: 1.234, meanMs: 1.234 },
          embedding: { samples: 1, p50Ms: 2.5, p95Ms: 2.5, maxMs: 2.5, meanMs: 2.5 },
          vectorSql: { samples: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null },
          rerank: { samples: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null },
          total: { samples: 1, p50Ms: 8.25, p95Ms: 8.25, maxMs: 8.25, meanMs: 8.25 },
        },
      },
      window: {
        maxSamples: 400,
        sampleCount: 2,
        droppedSamples: 0,
        lastAt: '2026-12-26T11:00:00.000Z',
        byRoute: {
          knowledge_search: { samples: 1, errorCount: 1, p50Ms: 0.05, p95Ms: 0.05, maxMs: 0.05, meanMs: 0.05 },
          tutor_v2_turn: { samples: 1, errorCount: 0, p50Ms: 2.449, p95Ms: 2.449, maxMs: 2.449, meanMs: 2.449 },
        },
      },
    };
    await route.fulfill({ response, json: data });
  });
  await loginAdmin(page);
  const panel = page.getByTestId('admin-observability');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Provider 真实用量与观测（V2 管理员）');
  await expect(panel).toContainText('缺失不估算');
  await expect(panel).toContainText('不是账单');
  await expect(panel).toContainText('不是客户端或语音首响应');
  const chatRow = panel.getByRole('row').filter({ hasText: 'chat' });
  await expect(chatRow).toContainText('360');
  await expect(panel.getByRole('row').filter({ hasText: 'vision' })).toContainText('168');
  await expect(panel.getByRole('row').filter({ hasText: 'tts' })).toContainText('120');
  await expect(panel.getByRole('row').filter({ hasText: 'voice_preview' })).toContainText('120');
  const tutorRow = panel.getByRole('row').filter({ hasText: 'tutor_v2_turn' });
  await expect(tutorRow).toContainText('2.4 ms');
  await expect(tutorRow).toContainText('0');
  const knowledgeRow = panel.getByRole('row').filter({ hasText: 'knowledge_search' });
  await expect(knowledgeRow).toContainText('0.1 ms');
  await expect(knowledgeRow).toContainText('1');
  const stageTable = panel.getByTestId('admin-rag-stages');
  await expect(stageTable).toContainText('查询 embedding');
  await expect(stageTable).toContainText('2.5 ms');
  await expect(stageTable).toContainText('8.3 ms');
  await expect(panel).toContainText('Realtime 本机捕获（浏览器本地）');
  await expect(panel).toContainText('不上传、不验证、不跨浏览器/设备、不是账单');
  const localUsage = panel.getByTestId('admin-realtime-usage');
  await expect(localUsage).toContainText('140');
  await expect(localUsage).toContainText('75');
  await expect(localUsage).toContainText('25');
});

test('admin observability panel shows server-aggregated Realtime reports as unverified client data', async ({ page }) => {
  await page.route('**/api/admin/overview', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.v2Features = {
      ...(data.v2Features || {}),
      adminObservability: true,
      realtimeUsage: true,
      realtimeUsageReporting: true,
    };
    data.realtimeClientUsage = {
      source: 'realtime_client_reported_usage',
      reportedBy: 'browser_client',
      verified: false,
      serverVerified: false,
      estimated: false,
      billable: false,
      note: 'unverified client reports',
      total: {
        calls: 2, promptTokens: 130, completionTokens: 60, totalTokens: 190,
        cachedPromptTokens: 20, reasoningTokens: 0,
        textInputTokens: 35, audioInputTokens: 95, textOutputTokens: 20, audioOutputTokens: 40,
      },
      window: {
        maxSamples: 400, sampleCount: 2, droppedSamples: 0,
        lastAt: '2026-12-26T13:00:00.000Z',
      },
    };
    await route.fulfill({ response, json: data });
  });
  await loginAdmin(page);
  const panel = page.getByTestId('admin-observability');
  const clientReported = panel.getByTestId('admin-realtime-client-usage');
  await expect(clientReported).toBeVisible();
  await expect(clientReported).toContainText('190');
  await expect(clientReported).toContainText('95');
  await expect(clientReported).toContainText('40');
  await expect(panel).toContainText('Realtime 客户端上报汇聚（未核验）');
  await expect(panel).toContainText('客户端自报、未向供应商核验');
  await expect(panel).toContainText('可能重复、遗漏或伪造');
  await expect(panel).toContainText('不并入 Provider Usage');
  await expect(panel).toContainText('不是账单或完整会话用量');
  await expect(panel).toContainText('不随本机可观测 SQLite 持久化');
  await expect(panel).toContainText('本地记录成功后');
});

test('admin observability panel labels explicit local SQLite persistence without claiming distributed or billing scope', async ({ page }) => {
  await page.route('**/api/admin/overview', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.v2Features = { ...(data.v2Features || {}), adminObservability: true };
    data.providerUsage = {
      source: 'provider_usage',
      estimated: false,
      total: {
        calls: 1, promptTokens: 10, completionTokens: 5, totalTokens: 15,
        cachedPromptTokens: 0, reasoningTokens: 0,
      },
      byRoute: {
        chat: {
          calls: 1, promptTokens: 10, completionTokens: 5, totalTokens: 15,
          cachedPromptTokens: 0, reasoningTokens: 0,
        },
      },
      window: { maxSamples: 400, sampleCount: 1, droppedSamples: 0, lastAt: '2026-12-26T12:00:00.000Z' },
      persistence: { mode: 'sqlite_local', durable: true, sharedAcrossLocalProcesses: true, scope: 'local_node_only', writeErrors: 0 },
    };
    data.serverLatency = {
      source: 'server_latency',
      unit: 'ms',
      measured: true,
      totals: { samples: 1, droppedSamples: 0, byRoute: { tutor_v2_turn: { samples: 1, errorCount: 0 } } },
      stages: { knowledge_search: {} },
      window: {
        maxSamples: 400, sampleCount: 1, droppedSamples: 0, lastAt: '2026-12-26T12:00:00.000Z',
        byRoute: {
          knowledge_search: { samples: 0, errorCount: 0, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null },
          tutor_v2_turn: { samples: 1, errorCount: 0, p50Ms: 3.2, p95Ms: 3.2, maxMs: 3.2, meanMs: 3.2 },
        },
      },
      persistence: { mode: 'sqlite_local', durable: true, sharedAcrossLocalProcesses: true, scope: 'local_node_only', writeErrors: 0 },
    };
    await route.fulfill({ response, json: data });
  });
  await loginAdmin(page);
  const panel = page.getByTestId('admin-observability');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('本地 SQLite 持久化已启用');
  await expect(panel).toContainText('同机共享同一数据库的 Node 进程聚合、重启不清零');
  await expect(panel).toContainText('仍非跨主机/云端聚合，不是账单');
  await expect(panel).toContainText('本地 SQLite 持久化账本累计的真实 token 计数');
  await expect(panel).toContainText('本地 SQLite 持久化窗口的 handler wall-clock nearest-rank P50/P95');
  await expect(panel).not.toContainText('每进程或 isolate 内存、冷启动清零、不跨实例、不是账单');
});
