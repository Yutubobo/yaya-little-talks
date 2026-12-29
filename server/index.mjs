import 'dotenv/config';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import selfsigned from 'selfsigned';
import { adminOverview, createAdminHandler, hasValidAdminSession } from '../functions/admin.mjs';
import { appPassphraseMatches, readAppPassphrase, validAppPassphrase } from '../functions/access.mjs';
import { evaluateBindSecurity } from '../functions/bindPolicy.mjs';
import { CONTENT_SECURITY_POLICY, normalizeAliyunAudioUrl, redactSecrets } from '../functions/security.mjs';
import { createVoiceHandler } from '../functions/voice.mjs';
import { loadGuideVectors } from '../functions/guideVectors.mjs';
import { attachExpressPerformance, recordGuideFallback } from '../functions/performance.mjs';
import { createProviderUsageLedger } from './providerUsageLedger.mjs';
import { createLatencyLedger } from './latencyLedger.mjs';
import { createRealtimeClientUsageLedger } from './realtimeClientUsageLedger.mjs';
import { createTutorGenerativeV2 } from './tutorGenerativeV2.mjs';
import { createTutorEvaluatorV2 } from './tutorEvaluatorV2.mjs';
import { extractProviderUsage } from '../shared/providerUsage.mjs';
import { EMBEDDING_MODEL, REALTIME_MODEL, REGIONS, TTS_MODEL, VISION_MODEL } from '../shared/models.mjs';
import { createBailianEmbedder, createVectorGuideSearch, normalizeVectorTable } from '../shared/guideSearch.mjs';
import { createGuideProvider } from '../shared/guideProvider.mjs';
import { V2_FEATURE_FLAGS, isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import {
  validatePlanInput,
  validateTalkInput,
} from '../shared/dialogue.mjs';
import { runChatTurn, runPlanTurn, runTalkTurn, runTeachingChoiceTurn } from '../shared/tutorService.mjs';
import { builtinCourseDescriptor } from '../shared/courseAuthority.mjs';
import {
  buildVisionRequest,
  extractMessageContent,
  normalizeIdentification,
  selectIdentifyGuideAsync,
  SUPPORTED_VOICES,
  validateImageInput,
} from './validation.mjs';
import { emptyGuideResult, normalizeGuideResult, validateGuideQueryInput } from '../shared/guides.mjs';

const observabilityStoreEnabled = isV2FeatureEnabled('observabilityStore', process.env);
let observabilityStore = null;
if (observabilityStoreEnabled) {
  const { createPersistentObservabilityLedgers, DEFAULT_OBSERVABILITY_DB_PATH } = await import('./observabilityStore.mjs');
  observabilityStore = createPersistentObservabilityLedgers({
    dbPath: process.env.YAYA_OBSERVABILITY_DB_PATH?.trim() || DEFAULT_OBSERVABILITY_DB_PATH,
  });
}

const region = process.env.DASHSCOPE_REGION || 'cn-beijing';
if (!Object.hasOwn(REGIONS, region)) throw new Error('DASHSCOPE_REGION 仅支持 cn-beijing 或 ap-southeast-1。');
const apiKey = process.env.DASHSCOPE_API_KEY?.trim() || '';
const workspaceId = process.env.DASHSCOPE_WORKSPACE_ID?.trim() || '';
if (workspaceId && !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/.test(workspaceId)) {
  throw new Error('DASHSCOPE_WORKSPACE_ID 格式不正确。');
}
const configured = Boolean(apiKey && workspaceId);
const guideProvider = createGuideProvider((name) => process.env[name], { onFallback: recordGuideFallback });
const guideVectorTable = normalizeVectorTable(loadGuideVectors());
const latencyLedger = observabilityStore?.latency ?? createLatencyLedger();
const providerUsageLedger = observabilityStore?.providerUsage ?? createProviderUsageLedger();
const realtimeUsageReportingEnabled = isV2FeatureEnabled('realtimeUsage', process.env)
  && isV2FeatureEnabled('realtimeUsageReporting', process.env);
const realtimeClientUsageLedger = realtimeUsageReportingEnabled ? createRealtimeClientUsageLedger() : null;
const tutorGenerativeAdapter = createTutorGenerativeV2({
  config: { apiKey, workspaceId, region },
  fetchImpl: fetch,
  onProviderUsage: (usage) => providerUsageLedger.record({ route: 'tutor_v2_generative', usage }),
});
const tutorEvaluatorAdapter = createTutorEvaluatorV2({
  config: { apiKey, workspaceId, region },
  fetchImpl: fetch,
  onProviderUsage: (usage) => providerUsageLedger.record({ route: 'tutor_v2_evaluator', usage }),
});
const knowledgeEnabled = isV2FeatureEnabled('knowledge', process.env);
const knowledgeService = knowledgeEnabled
  ? (await import('./knowledgeProxy.mjs')).createKnowledgeSearchService((name) => process.env[name])
  : null;
const knowledgeSearchHandler = knowledgeService
  ? (await import('./knowledgeProxy.mjs')).createKnowledgeSearchHandler(
    (name) => process.env[name],
    {
      service: knowledgeService,
      onResult: (sample) => latencyLedger.record({
        route: 'knowledge_search',
        status: sample.status,
        durationMs: sample.durationMs,
        ...(sample.stages ? { stages: sample.stages } : {}),
      }),
    },
  )
  : null;
const obsidianEnabled = isV2FeatureEnabled('obsidian', process.env);
const obsidianService = obsidianEnabled
  ? (await import('./obsidianProxy.mjs')).createObsidianService((name) => process.env[name])
  : null;
const memoryEnabled = isV2FeatureEnabled('memory', process.env);
const memorySemanticEnabled = memoryEnabled && isV2FeatureEnabled('memorySemantic', process.env);
const rawMemorySemanticDimension = Number(process.env.YAYA_MEMORY_SEMANTIC_DIMENSION || 1024);
const memorySemanticDimension = Number.isInteger(rawMemorySemanticDimension) && rawMemorySemanticDimension >= 64 && rawMemorySemanticDimension <= 2048
  ? rawMemorySemanticDimension
  : 1024;
const rawMemorySemanticMinSimilarity = Number(process.env.YAYA_MEMORY_SEMANTIC_MIN_SIMILARITY ?? 0.55);
const memorySemanticMinSimilarity = Number.isFinite(rawMemorySemanticMinSimilarity)
  ? Math.min(1, Math.max(-1, rawMemorySemanticMinSimilarity))
  : 0.55;
const memorySemanticEmbedder = memorySemanticEnabled && configured
  ? createBailianEmbedder({
    fetchImpl: fetch,
    apiKey,
    url: REGIONS[region].embeddings,
    model: EMBEDDING_MODEL,
    dimension: memorySemanticDimension,
    onUsage: (usage) => providerUsageLedger.record({ route: 'memory_semantic', usage }),
  })
  : null;
const memoryService = memoryEnabled
  ? (await import('./memoryService.mjs')).createMemoryService((name) => process.env[name], {
    embedText: memorySemanticEmbedder,
    semanticModel: EMBEDDING_MODEL,
    semanticMinSimilarity: memorySemanticMinSimilarity,
  })
  : null;
const songsEnabled = isV2FeatureEnabled('songs', process.env);
const songLibraryService = songsEnabled
  ? (await import('./songLibraryService.mjs')).createSongLibraryService((name) => process.env[name])
  : null;
const tutorEnabled = isV2FeatureEnabled('tutor', process.env);
let tutorSessionStore = null;
if (tutorEnabled && isV2FeatureEnabled('tutorSession', process.env)) {
  const { createTutorSessionStore, DEFAULT_TUTOR_SESSION_DB_PATH } = await import('./tutorSessionStore.mjs');
  tutorSessionStore = createTutorSessionStore({
    dbPath: process.env.YAYA_TUTOR_SESSION_DB_PATH?.trim() || DEFAULT_TUTOR_SESSION_DB_PATH,
  });
}
const tutorService = tutorEnabled
  ? (await import('./tutorV2Service.mjs')).createTutorV2Service(
    (name) => process.env[name],
    {
      knowledgeService,
      memoryService,
      songLibrary: songLibraryService,
      sessionStore: tutorSessionStore,
      generateTutorReply: (input) => tutorGenerativeAdapter.generate(input),
      evaluateOpenAnswer: (input) => tutorEvaluatorAdapter.evaluate(input),
    },
  )
  : null;
const appPassphrase = readAppPassphrase(process.env.APP_PASSPHRASE);
const production = process.argv.includes('--production') || process.env.NODE_ENV === 'production';
const useHttps = process.argv.includes('--https') || Boolean(process.env.HTTPS_KEY_FILE && process.env.HTTPS_CERT_FILE);
const port = Number(process.env.PORT || 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是有效端口号。');
const bind = evaluateBindSecurity(process.env.HOST, appPassphrase);
if (!bind.ok) {
  console.error(`启动失败：${bind.error}`);
  process.exit(1);
}

const app = express();
function recordProviderUsage(route, result) {
  if (result?.providerUsage) providerUsageLedger.record({ route, usage: result.providerUsage });
}
const adminHandler = createAdminHandler((name) => process.env[name], () => ({
  ...adminOverview({
  apiKey,
  workspaceId,
  region,
  configured,
  configurationIssue: !apiKey ? 'missing-api-key' : !workspaceId ? 'missing-workspace-id' : null,
  }, {
    regions: Object.keys(REGIONS),
    realtimeModel: REALTIME_MODEL,
    visionModel: VISION_MODEL,
    ttsModel: TTS_MODEL,
  }),
  providerUsage: providerUsageLedger.summary(),
  serverLatency: latencyLedger.summary(),
  ...(realtimeClientUsageLedger ? { realtimeClientUsage: realtimeClientUsageLedger.summary() } : {}),
  v2Features: Object.fromEntries(
    Object.keys(V2_FEATURE_FLAGS).map((feature) => [feature, isV2FeatureEnabled(feature, process.env)]),
  ),
}), createVoiceHandler((name) => process.env[name], fetch, {
  onProviderUsage: (route, usage) => providerUsageLedger.record({ route, usage }),
}));
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

function aiLimiter(limit) {
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: '操作有点频繁，请陪宝贝休息一分钟再试。', retryAfter: 60 },
  });
}

const realtimeLimiter = aiLimiter(6);
const identifyLimiter = aiLimiter(12);
const guideLimiter = aiLimiter(30);
const knowledgeLimiter = aiLimiter(30);
const obsidianStatusLimiter = aiLimiter(120);
const obsidianIndexLimiter = aiLimiter(6);
const teachingV2Limiter = aiLimiter(30);
const teachingBindingLimiter = aiLimiter(20);
const memoryLimiter = aiLimiter(60);
const songLimiter = aiLimiter(60);
const planLimiter = aiLimiter(6);
const talkLimiter = aiLimiter(60);
const teachingChoiceLimiter = aiLimiter(12);
const speakLimiter = aiLimiter(30);
const adminLoginLimiter = aiLimiter(30);
const adminVoiceLimiter = aiLimiter(30);
const realtimeUsageLimiter = aiLimiter(120);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  if (production) {
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  }
  next();
});
app.use('/api', (req, res, next) => {
  attachExpressPerformance(req, res);
  if (req.get('sec-fetch-site')?.toLowerCase() === 'cross-site') return res.status(403).json({ error: '请从芽芽应用页面发起请求。' });
  const origin = req.get('origin');
  if (!origin) return next();
  try {
    if (new URL(origin).origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: '请从芽芽应用页面发起请求。' });
  } catch {
    return res.status(403).json({ error: '请求来源不正确。' });
  }
  next();
});
// 限流必须在访问口令校验与 body 解析之前：错误口令也会消耗额度，避免无限试口令/大 body DoS。
// 按路径挂载与后续路由一一对应（不再在路由定义里重复挂 limiter，避免双计数）。
app.use('/api/realtime/offer', realtimeLimiter);
app.use('/api/identify', identifyLimiter);
app.use('/api/plan', planLimiter);
app.use('/api/talk', talkLimiter);
app.use('/api/teaching/choose', teachingChoiceLimiter);
app.use('/api/speak', speakLimiter);
app.use('/api/guides', guideLimiter);
if (knowledgeEnabled) app.use('/api/knowledge/search', knowledgeLimiter);
if (obsidianEnabled) {
  app.use('/api/knowledge/sources/obsidian/status', obsidianStatusLimiter);
  app.use('/api/knowledge/sources/obsidian/index', obsidianIndexLimiter);
}
if (tutorEnabled) app.use('/api/teaching/turn', teachingV2Limiter);
if (tutorEnabled && isV2FeatureEnabled('tutorSessionBinding', process.env)) {
  app.use('/api/teaching/session/bindings', teachingBindingLimiter);
}
if (memoryEnabled) app.use('/api/memory', memoryLimiter);
if (songsEnabled) app.use('/api/songs', songLimiter);
app.use('/api/course-catalog', guideLimiter);
app.use('/api/admin/login', adminLoginLimiter);
app.use('/api/admin/voice', adminVoiceLimiter);
if (realtimeClientUsageLedger) app.use('/api/realtime/usage', realtimeUsageLimiter);

app.use('/api', async (req, res, next) => {
  if (!appPassphrase || req.path === '/config' || req.path.startsWith('/admin')) return next();
  if (!validAppPassphrase(appPassphrase)) return res.status(503).json({ error: '访问口令的服务端配置不正确。' });
  try {
    if (await appPassphraseMatches(req.get('X-App-Passphrase') || '', appPassphrase)) return next();
    return res.status(401).json({ error: '访问口令不正确，请家长重新输入。' });
  } catch (error) {
    next(error);
  }
});
app.use('/api/realtime/offer', express.text({ type: () => true, limit: '64kb' }));
app.use('/api/admin/login', express.json({ limit: '4kb' }));
app.use('/api/admin/logout', express.json({ limit: '4kb' }));
// /api/admin/voice 的 15MB 请求体：先用只读 Cookie 会话检查挡住匿名请求，再解析 body。
// 旧顺序会在 admin 鉴权前解析 15MB，构成未鉴权大 body DoS；匿名/未登录者现在直接 401 且不读 body。
app.use('/api/admin/voice', async (req, res, next) => {
  try {
    const probe = new Request(new URL(req.originalUrl, `${req.protocol}://${req.get('host')}`), {
      method: 'GET',
      headers: { cookie: req.get('cookie') || '' },
    });
    if (!(await hasValidAdminSession(probe, (name) => process.env[name]))) {
      return res.status(401).json({ error: '请先登录调试后台。' });
    }
    next();
  } catch (error) {
    next(error);
  }
}, express.json({ limit: '15mb' }));
app.use('/api/speak', express.json({ limit: '16kb' }));
app.use('/api/plan', express.json({ limit: '256kb' }));
app.use('/api/talk', express.json({ limit: '512kb' }));
app.use('/api/teaching/choose', express.json({ limit: '64kb' }));
app.use('/api/guides', express.json({ limit: '16kb' }));
if (realtimeClientUsageLedger) app.use('/api/realtime/usage', express.json({ limit: '4kb' }));
if (knowledgeEnabled) app.use('/api/knowledge/search', express.json({ limit: '32kb' }));
if (obsidianEnabled) app.use('/api/knowledge/sources/obsidian/index', express.json({ limit: '4kb' }));
if (tutorEnabled) app.use('/api/teaching/turn', express.json({ limit: '64kb' }));
if (tutorEnabled && isV2FeatureEnabled('tutorSessionBinding', process.env)) {
  app.use('/api/teaching/session/bindings', express.json({ limit: '4kb' }));
}
if (memoryEnabled) {
  app.use('/api/memory/candidates', express.json({ limit: '32kb' }));
  app.use('/api/memory/recall', express.json({ limit: '8kb' }));
  app.use('/api/memory/import', express.json({ limit: '2mb' }));
  app.use('/api/memory/items/:id', express.json({ limit: '8kb' }));
  app.use('/api/memory/learners/:learnerId/settings', express.json({ limit: '4kb' }));
}
app.use('/api/identify', express.json({ limit: '3mb' }));
app.use('/api', express.json({ limit: '3mb' }));
app.use('/api/admin', async (req, res, next) => {
  try {
    const headers = new Headers();
    for (const name of ['content-type', 'cookie', 'origin', 'x-forwarded-proto']) {
      const value = req.get(name);
      if (value) headers.set(name, value);
    }
    if (req.ip) headers.set('x-nf-client-connection-ip', req.ip);
    const method = req.method.toUpperCase();
    const request = new Request(new URL(req.originalUrl, `${req.protocol}://${req.get('host')}`), {
      method,
      headers,
      body: ['GET', 'HEAD'].includes(method) ? undefined : JSON.stringify(req.body ?? {}),
    });
    const response = await adminHandler(request);
    for (const [name, value] of response.headers) {
      if (name.toLowerCase() !== 'set-cookie') res.setHeader(name, value);
    }
    const cookie = response.headers.get('set-cookie');
    if (cookie) res.setHeader('Set-Cookie', cookie);
    res.status(response.status).send(await response.text());
  } catch (error) {
    next(error);
  }
});

app.get('/api/config', (req, res) => {
  res.json({
    configured,
    passphraseRequired: Boolean(appPassphrase),
    region,
    realtimeModel: REALTIME_MODEL,
    visionModel: VISION_MODEL,
    ttsModel: TTS_MODEL,
    guideMode: guideProvider.mode,
    liveMode: process.env.LIVE_MODE === 'cards' ? 'cards' : 'chat',
    configurationIssue: !apiKey ? 'missing-api-key' : !workspaceId ? 'missing-workspace-id' : null,
    v2Features: Object.fromEntries(
      Object.keys(V2_FEATURE_FLAGS).map((feature) => [feature, isV2FeatureEnabled(feature, process.env)]),
    ),
  });
});

app.get('/api/course-catalog', (req, res) => {
  res.json(builtinCourseDescriptor());
});

if (knowledgeEnabled) app.post('/api/knowledge/search', knowledgeSearchHandler);
if (obsidianEnabled) {
  const { createObsidianIndexHandler, createObsidianStatusHandler } = await import('./obsidianProxy.mjs');
  app.get('/api/knowledge/sources/obsidian/status', createObsidianStatusHandler(obsidianService));
  app.post('/api/knowledge/sources/obsidian/index', createObsidianIndexHandler(obsidianService));
}
if (tutorEnabled) {
  const { createTutorV2Handler, createTutorBindingLifecycleHandler } = await import('./tutorV2Service.mjs');
  app.post('/api/teaching/turn', createTutorV2Handler(tutorService, {
    onResult: (sample) => latencyLedger.record({
      route: 'tutor_v2_turn',
      status: sample.status,
      durationMs: sample.durationMs,
    }),
  }));
  if (isV2FeatureEnabled('tutorSessionBinding', process.env)) {
    app.post('/api/teaching/session/bindings/rotate', createTutorBindingLifecycleHandler(tutorService, 'rotate'));
    app.post('/api/teaching/session/bindings/revoke', createTutorBindingLifecycleHandler(tutorService, 'revoke'));
  }
}
if (memoryEnabled) {
  const { createMemoryHandlers } = await import('./memoryService.mjs');
  const handlers = createMemoryHandlers(memoryService);
  app.get('/api/memory/summary', handlers.summary);
  app.get('/api/memory/items', handlers.list);
  app.get('/api/memory/items/:id', handlers.get);
  app.post('/api/memory/candidates', handlers.submitCandidates);
  app.post('/api/memory/recall', handlers.recall);
  app.patch('/api/memory/items/:id', handlers.update);
  app.delete('/api/memory/items/:id', handlers.remove);
  app.delete('/api/memory/learners/:learnerId', handlers.clearLearner);
  app.put('/api/memory/learners/:learnerId/settings', handlers.setSettings);
  app.get('/api/memory/export', handlers.exportBackup);
  app.post('/api/memory/import', handlers.importBackup);
}
if (songsEnabled && songLibraryService) {
  const { createSongLibraryHandler } = await import('./songLibraryService.mjs');
  app.get('/api/songs', createSongLibraryHandler(songLibraryService));
}
if (realtimeClientUsageLedger) {
  app.post('/api/realtime/usage', (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some((key) => key !== 'usage')) {
      return res.status(400).json({ error: '上报格式不正确。' });
    }
    if (!realtimeClientUsageLedger.record(body.usage)) {
      return res.status(400).json({ error: '上报格式不正确。' });
    }
    return res.status(202).json({ accepted: true });
  });
}

function requireConfiguration(res) {
  if (configured) return true;
  res.status(503).json({ error: '还没有配置百炼 API Key 和业务空间 ID，现在可以先体验演示。' });
  return false;
}

// 没有向量文件时返回 null，identify 和 talk 都只用关键词匹配。
function vectorGuideSearch() {
  if (!guideVectorTable || !configured) return null;
  return createVectorGuideSearch({
    table: guideVectorTable,
    embed: createBailianEmbedder({
      apiKey,
      url: REGIONS[region].embeddings,
      model: EMBEDDING_MODEL,
      dimension: guideVectorTable.dimension,
    }),
  });
}

async function upstreamError(response, fallback) {
  const data = await response.json().catch(() => null);
  const raw = data?.error?.message || data?.message || data?.error || `${fallback}（HTTP ${response.status}）`;
  return redactSecrets(raw, { apiKey, workspaceId });
}

app.post('/api/realtime/offer', async (req, res) => {
  if (!requireConfiguration(res)) return;
  if (typeof req.body !== 'string' || !req.body.trimStart().startsWith('v=0')) {
    return res.status(400).json({ error: '实时连接描述不正确，请刷新后重试。' });
  }
  try {
    const response = await fetch(`https://${workspaceId}.${region}.maas.aliyuncs.com/api/v1/webrtc/realtime?model=${REALTIME_MODEL}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/sdp',
      },
      body: req.body,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return res.status(response.status).json({ error: await upstreamError(response, '百炼实时连接失败') });
    res.type('application/sdp').send(await response.text());
  } catch (error) {
    const message = error?.name === 'TimeoutError' ? '百炼实时连接超时，请检查网络。' : '无法连接百炼实时服务，请检查网络与地域配置。';
    res.status(502).json({ error: message });
  }
});

app.post('/api/identify', async (req, res) => {
  if (!requireConfiguration(res)) return;
  let input;
  try {
    input = validateImageInput(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  try {
    const response = await fetch(`https://${workspaceId}.${region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildVisionRequest(input)),
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) return res.status(response.status).json({ error: await upstreamError(response, '识物请求失败') });
    const data = await response.json();
    const result = normalizeIdentification(extractMessageContent(data));
    const visionUsage = extractProviderUsage(data);
    if (visionUsage) providerUsageLedger.record({ route: 'vision', usage: visionUsage });
    res.json({ ...result, ...(input.task || {}), guide: await selectIdentifyGuideAsync(result, input, vectorGuideSearch()) });
  } catch (error) {
    const message = error?.name === 'TimeoutError'
      ? '芽芽看得有点久，这次超时了，请再试一次。'
      : '识物服务暂时不可用，请检查网络后重试。';
    res.status(502).json({ error: message });
  }
});

app.post('/api/guides', async (req, res) => {
  let input;
  try {
    input = validateGuideQueryInput(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  try {
    res.json(normalizeGuideResult(await guideProvider.search(input)));
  } catch {
    res.json(emptyGuideResult());
  }
});

app.post('/api/plan', async (req, res) => {
  if (!requireConfiguration(res)) return;
  let input;
  try {
    input = validatePlanInput(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  const result = await runPlanTurn(input, {
    config: { apiKey, workspaceId, region },
    fetchImpl: fetch,
    upstreamError: (response, fallback) => upstreamError(response, fallback),
  });
  recordProviderUsage('plan', result);
  res.status(result.status).json(result.body);
});

app.post('/api/talk', async (req, res) => {
  if (!requireConfiguration(res)) return;
  let input;
  try {
    input = validateTalkInput(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  const result = input.conversation ? await runChatTurn(input, {
    config: { apiKey, workspaceId, region },
    fetchImpl: fetch,
  }) : await runTalkTurn(input, {
    config: { apiKey, workspaceId, region },
    fetchImpl: fetch,
    getGuideSearch: () => vectorGuideSearch(),
  });
  recordProviderUsage(input.conversation ? 'chat' : 'talk', result);
  res.status(result.status).json(result.body);
});

app.post('/api/teaching/choose', async (req, res) => {
  if (!requireConfiguration(res)) return;
  const result = await runTeachingChoiceTurn(req.body, {
    config: { apiKey, workspaceId, region },
    fetchImpl: fetch,
  });
  recordProviderUsage('teaching_choice', result);
  res.status(result.status).json(result.body);
});

app.post('/api/speak', async (req, res) => {
  if (!requireConfiguration(res)) return;
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const voice = req.body?.voice;
  if (!text || text.length > 500) return res.status(400).json({ error: '点读内容为空或太长。' });
  if (!SUPPORTED_VOICES.includes(voice)) return res.status(400).json({ error: '这个音色暂不支持，请重新选择。' });
  try {
    const response = await fetch(REGIONS[region].dashscope, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: TTS_MODEL, input: { text, voice, language_type: 'Auto' } }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) return res.status(response.status).json({ error: await upstreamError(response, '语音合成失败') });
    const data = await response.json();
    const rawUrl = data?.output?.audio?.url;
    if (typeof rawUrl !== 'string') return res.status(502).json({ error: '语音服务没有返回音频，请再试一次。' });
    const audioUrl = normalizeAliyunAudioUrl(rawUrl);
    if (!audioUrl) throw new Error('unexpected audio host');
    const ttsUsage = extractProviderUsage(data);
    if (ttsUsage) providerUsageLedger.record({ route: 'tts', usage: ttsUsage });
    res.json({ audioUrl });
  } catch (error) {
    const message = error?.name === 'TimeoutError' ? '语音合成超时，请再试一次。' : '语音服务暂时不可用，请稍后重试。';
    res.status(502).json({ error: message });
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在。' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error?.type === 'entity.too.large') return res.status(413).json({ error: '上传的画面太大，请重新拍摄。' });
  if (error instanceof SyntaxError) return res.status(400).json({ error: '请求格式不正确。' });
  console.error('Request failed:', redactSecrets(error?.message || 'unknown error', { apiKey, workspaceId }));
  res.status(500).json({ error: '服务暂时开小差了，请再试一次。' });
});

let vite;
if (!production) {
  app.use((req, res, next) => {
    if (vite) return vite.middlewares(req, res, next);
    next();
  });
} else {
  const dist = resolve('dist');
  if (!existsSync(dist)) throw new Error('没有找到 dist，请先运行 npm run build。');
  app.use(express.static(dist, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      else if (filePath.includes(`${resolve('dist', 'assets')}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(resolve(dist, 'index.html'));
  });
}

let server;
if (useHttps) {
  let key;
  let cert;
  if (process.env.HTTPS_KEY_FILE && process.env.HTTPS_CERT_FILE) {
    key = readFileSync(resolve(process.env.HTTPS_KEY_FILE));
    cert = readFileSync(resolve(process.env.HTTPS_CERT_FILE));
  } else {
    const pems = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
      days: 30,
      keySize: 2048,
      extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] }],
    });
    key = pems.private;
    cert = pems.cert;
  }
  server = createHttpsServer({ key, cert }, app);
} else {
  server = createHttpServer(app);
}

if (!production) {
  const { createServer: createViteServer } = await import('vite');
  vite = await createViteServer({
    server: { middlewareMode: true, hmr: { server } },
    appType: 'spa',
  });
}

server.listen(port, bind.host, () => {
  const protocol = useHttps ? 'https' : 'http';
  const displayHost = bind.loopback ? 'localhost' : bind.host;
  console.log(`\n芽芽已启动：${protocol}://${displayHost}:${port}`);
  if (bind.loopback) {
    console.log(`监听 ${bind.host}（仅本机回环访问）。`);
  } else {
    console.log(`监听 ${bind.host}（非回环，APP_PASSPHRASE 已启用）。仅应在可信网络/HTTPS 下使用；局域网访问仍受平台/证书与口令保护限制。`);
  }
  console.log(configured ? `百炼 ${region}：已配置，可开始实时学习。` : '百炼：未配置密钥，当前开放明确标注的体验演示。');
  console.log(`引导句检索模式：${guideProvider.mode}`);
  if (!useHttps) console.log('iPhone / iPad 真机使用摄像头前，请部署受信任的 HTTPS 证书。\n');
});
