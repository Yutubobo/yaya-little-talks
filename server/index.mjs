import 'dotenv/config';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync, existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import selfsigned from 'selfsigned';
import { adminOverview, createAdminHandler } from '../functions/admin.mjs';
import { appPassphraseMatches, readAppPassphrase, validAppPassphrase } from '../functions/access.mjs';
import { CONTENT_SECURITY_POLICY, isAllowedOrigin, normalizeAliyunAudioUrl, parseAllowedOrigins, redactSecrets } from '../functions/security.mjs';
import { createVoiceHandler } from '../functions/voice.mjs';
import { loadGuideVectors } from '../functions/guideVectors.mjs';
import { attachExpressPerformance, recordGuideFallback, recordTalkDecision } from '../functions/performance.mjs';
import { EMBEDDING_MODEL, PLANNER_MODEL, REALTIME_MODEL, REGIONS, TALKER_MODEL, TTS_MODEL, VISION_MODEL, resolveTalkerModel } from '../shared/models.mjs';
import { createBailianEmbedder, createVectorGuideSearch, normalizeVectorTable } from '../shared/guideSearch.mjs';
import { createGuideProvider } from '../shared/guideProvider.mjs';
import {
  buildPlanRequest,
  buildTalkGuideAsync,
  decideTalk,
  extractDialogueContent,
  fallbackTalk,
  normalizePlan,
  requestTalkUpstream,
  talkUpstreamFailure,
  validatePlanInput,
  validateTalkInput,
} from '../shared/dialogue.mjs';
import {
  buildVisionRequest,
  extractMessageContent,
  normalizeIdentification,
  selectIdentifyGuideAsync,
  SUPPORTED_VOICES,
  validateImageInput,
} from './validation.mjs';
import { emptyGuideResult, normalizeGuideResult, validateGuideQueryInput } from '../shared/guides.mjs';
import { LocalDisk } from '../functions/storage.mjs';
import { handleRecordingRequest, RECORDING_RATE_LIMIT } from '../functions/recordingRoutes.mjs';
import { RECORDING_CLIP_LIMIT_BYTES, scheduleRecordingCleanup } from '../functions/recordingMaintenance.mjs';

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
const appPassphrase = readAppPassphrase(process.env.APP_PASSPHRASE);
const recordingStorage = new LocalDisk(process.env.DATA_DIR || './data');
const deploymentMode = process.env.DEPLOYMENT_MODE?.trim() || 'local';
if (!['local', 'netlify'].includes(deploymentMode)) throw new Error('DEPLOYMENT_MODE 仅支持 local 或 netlify。');
const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
const production = process.argv.includes('--production') || process.env.NODE_ENV === 'production';
const useHttps = process.argv.includes('--https') || Boolean(process.env.HTTPS_KEY_FILE && process.env.HTTPS_CERT_FILE);
const port = Number(process.env.PORT || 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是有效端口号。');

const app = express();
const adminHandler = createAdminHandler((name) => process.env[name], () => adminOverview({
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
}), createVoiceHandler((name) => process.env[name]));
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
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
  const origin = req.get('origin');
  if (origin && isAllowedOrigin(origin, allowedOrigins)) return next();
  if (req.get('sec-fetch-site')?.toLowerCase() === 'cross-site') return res.status(403).json({ error: '请从芽芽应用页面发起请求。' });
  if (!origin) return next();
  try {
    if (new URL(origin).origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: '请从芽芽应用页面发起请求。' });
  } catch {
    return res.status(403).json({ error: '请求来源不正确。' });
  }
  next();
});
app.use('/api', async (req, res, next) => {
  if (!appPassphrase || req.path === '/config' || req.path === '/health' || req.path.startsWith('/admin')) return next();
  if (!validAppPassphrase(appPassphrase)) return res.status(503).json({ error: '访问口令的服务端配置不正确。' });
  try {
    if (await appPassphraseMatches(req.get('X-App-Passphrase') || '', appPassphrase)) return next();
    return res.status(401).json({ error: '访问口令不正确，请家长重新输入。' });
  } catch (error) {
    next(error);
  }
});
app.use('/api/recordings', (req, res, next) => {
  if (!appPassphrase) return res.status(503).json({ error: '录音功能需要先在服务端配置家庭访问口令。' });
  next();
});
app.use('/api/recordings', express.raw({ type: () => true, limit: RECORDING_CLIP_LIMIT_BYTES }));
app.use('/api/realtime/offer', express.text({ type: () => true, limit: '64kb' }));
app.use('/api/admin/voice', express.json({ limit: '15mb' }));
app.use('/api/admin/login', express.json({ limit: '4kb' }));
app.use('/api/admin/logout', express.json({ limit: '4kb' }));
app.use('/api/speak', express.json({ limit: '16kb' }));
app.use('/api/plan', express.json({ limit: '64kb' }));
app.use('/api/talk', express.json({ limit: '128kb' }));
app.use('/api/guides', express.json({ limit: '16kb' }));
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
const planLimiter = aiLimiter(6);
const talkLimiter = aiLimiter(60);
const speakLimiter = aiLimiter(30);
const recordingLimiter = aiLimiter(RECORDING_RATE_LIMIT);

app.get('/api/health', async (req, res) => {
  try {
    const stats = await statfs(process.cwd());
    res.json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      diskFreeBytes: Number(stats.bavail) * Number(stats.bsize),
      deploymentMode,
      realtimeModel: REALTIME_MODEL,
      visionModel: VISION_MODEL,
      ttsModel: TTS_MODEL,
      plannerModel: PLANNER_MODEL,
      talkerModel: TALKER_MODEL,
    });
  } catch {
    res.status(503).json({ error: '健康检查暂时不可用。' });
  }
});

app.get('/api/config', (req, res) => {
  res.json({
    configured,
    passphraseRequired: Boolean(appPassphrase),
    deploymentMode,
    region,
    realtimeModel: REALTIME_MODEL,
    visionModel: VISION_MODEL,
    ttsModel: TTS_MODEL,
    // 只回模型名，方便家长在设置页看到当前用的是哪个模型；密钥永远不回传。
    plannerModel: PLANNER_MODEL,
    talkerModel: TALKER_MODEL,
    guideMode: guideProvider.mode,
    configurationIssue: !apiKey ? 'missing-api-key' : !workspaceId ? 'missing-workspace-id' : null,
  });
});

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

app.post('/api/realtime/offer', realtimeLimiter, async (req, res) => {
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

app.post('/api/identify', identifyLimiter, async (req, res) => {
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
    res.json({ ...result, ...(input.task || {}), guide: await selectIdentifyGuideAsync(result, input, vectorGuideSearch()) });
  } catch (error) {
    const message = error?.name === 'TimeoutError'
      ? '芽芽看得有点久，这次超时了，请再试一次。'
      : '识物服务暂时不可用，请检查网络后重试。';
    res.status(502).json({ error: message });
  }
});

app.post('/api/guides', guideLimiter, async (req, res) => {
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

app.post('/api/plan', planLimiter, async (req, res) => {
  if (!requireConfiguration(res)) return;
  // 规划层固定用 PLANNER_MODEL，这里不读取任何模型覆盖请求头。
  let input;
  try {
    input = validatePlanInput(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  let response;
  try {
    response = await fetch(`https://${workspaceId}.${region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildPlanRequest(input)),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    const message = error?.name === 'TimeoutError' ? '今日句卡生成超时，请再试一次。' : '今日句卡服务暂时不可用，请稍后重试。';
    return res.status(502).json({ error: message });
  }
  if (!response.ok) return res.status(response.status).json({ error: await upstreamError(response, '今日句卡生成失败') });
  try {
    const data = await response.json();
    res.json(normalizePlan(extractDialogueContent(data), input));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : '今日句卡返回格式异常，请重试。' });
  }
});

app.post('/api/talk', talkLimiter, async (req, res) => {
  if (!requireConfiguration(res)) return;
  let input;
  try {
    input = validateTalkInput(req.body);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  try {
    // 模型名只放在请求体里，上游地址始终是百炼兼容模式接口。
    const model = resolveTalkerModel(req.get('X-Talker-Model'));
    const guide = await buildTalkGuideAsync(input, vectorGuideSearch());
    const result = await decideTalk(input, guide, model, (payload) => requestTalkUpstream(fetch, { apiKey, workspaceId, region }, payload));
    recordTalkDecision(result.fallback === true ? 'fallback' : 'model');
    if (result.fallback === true) res.setHeader('X-Talk-Fallback', '1');
    res.json(result);
  } catch (error) {
    const upstream = talkUpstreamFailure(error);
    if (upstream) {
      // 模型没被成功调用：不再吞成 200，让前端和后台都能看见这一轮失败。
      recordTalkDecision('upstream');
      if (upstream.retryAfter) res.setHeader('Retry-After', String(upstream.retryAfter));
      return res.status(upstream.status).json({ error: upstream.message, ...(upstream.retryAfter ? { retryAfter: upstream.retryAfter } : {}) });
    }
    // 模型被调用了但这一句不能用：走句卡兜底，并明确告诉客户端这一句不是模型决定的。
    recordTalkDecision('fallback');
    res.setHeader('X-Talk-Fallback', '1');
    res.json(fallbackTalk(input.plan, input.history, { listenOnly: input.listenOnly === true }));
  }
});

app.post('/api/speak', speakLimiter, async (req, res) => {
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
    res.json({ audioUrl });
  } catch (error) {
    const message = error?.name === 'TimeoutError' ? '语音合成超时，请再试一次。' : '语音服务暂时不可用，请稍后重试。';
    res.status(502).json({ error: message });
  }
});

app.use('/api/recordings', recordingLimiter, async (req, res, next) => {
  try {
    const headers = new Headers();
    for (const name of ['content-type', 'content-length']) {
      const value = req.get(name);
      if (value) headers.set(name, value);
    }
    const method = req.method.toUpperCase();
    const request = new Request(new URL(req.originalUrl, `${req.protocol}://${req.get('host')}`), {
      method,
      headers,
      body: ['GET', 'HEAD'].includes(method) ? undefined : req.body || new Uint8Array(),
    });
    const response = await handleRecordingRequest(request, recordingStorage);
    for (const [name, value] of response.headers) res.setHeader(name, value);
    res.status(response.status).send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    next(error);
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在。' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error?.type === 'entity.too.large') return res.status(413).json({ error: req.path.startsWith('/api/recordings') ? '录音片段不能超过 8 MiB。' : '上传的画面太大，请重新拍摄。' });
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
  const dist = resolve(process.env.DIST_DIR || 'dist');
  if (!existsSync(dist)) throw new Error('没有找到 dist，请先运行 npm run build。');
  app.use(express.static(dist, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      else if (filePath.includes(resolve(dist, 'assets'))) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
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
    const pems = selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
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

const recordingCleanup = production ? scheduleRecordingCleanup(recordingStorage, {
  onError: () => console.error('录音自动清理失败，请检查 DATA_DIR 权限。'),
}) : null;
void recordingCleanup;

server.listen(port, '0.0.0.0', () => {
  const protocol = useHttps ? 'https' : 'http';
  console.log(`\n芽芽已启动：${protocol}://localhost:${port}`);
  console.log(configured ? `百炼 ${region}：已配置，可开始实时学习。` : '百炼：未配置密钥，当前开放明确标注的体验演示。');
  console.log(`引导句检索模式：${guideProvider.mode}`);
  if (!useHttps) console.log('iPhone / iPad 真机使用摄像头前，请部署受信任的 HTTPS 证书。\n');
});
