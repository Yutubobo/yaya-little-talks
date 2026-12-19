import { adminOverview, createAdminHandler } from './admin.mjs';
import { appPassphraseMatches, readAppPassphrase, validAppPassphrase } from './access.mjs';
import { isSameOriginRequest, normalizeAliyunAudioUrl, parseAllowedOrigins, readBody, redactSecrets, withSecurityHeaders } from './security.mjs';
import { createVoiceHandler } from './voice.mjs';
import { performanceRequestId, recordGuideFallback, recordTalkDecision, withPerformanceHeaders } from './performance.mjs';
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
import { handleRecordingRequest, isRecordingPath } from './recordingRoutes.mjs';

const STORAGE_MODULE_URL = new URL('./storage.mjs', import.meta.url).href;
let sharedRecordingStorage = null;

function nodeRecordingStorage() {
  sharedRecordingStorage ??= import(STORAGE_MODULE_URL).then(({ LocalDisk }) => new LocalDisk());
  return sharedRecordingStorage;
}

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    },
  });
}

async function upstreamError(response, fallback, config) {
  const data = await response.json().catch(() => null);
  const raw = data?.error?.message || data?.message || data?.error || `${fallback}（HTTP ${response.status}）`;
  return redactSecrets(raw, config);
}

export function createHandler(getEnv, fetchImpl = fetch, options = {}) {
  const guideProvider = createGuideProvider(getEnv, { fetchImpl, onFallback: recordGuideFallback });
  const queryGuidesImpl = typeof options.queryGuides === 'function'
    ? options.queryGuides
    : guideProvider.search;
  const vectorTable = normalizeVectorTable(options.guideVectors);

  function configuration() {
    const apiKey = getEnv('DASHSCOPE_API_KEY')?.trim() || '';
    const workspaceId = getEnv('DASHSCOPE_WORKSPACE_ID')?.trim() || '';
    const region = getEnv('DASHSCOPE_REGION')?.trim() || 'cn-beijing';
    const appPassphrase = readAppPassphrase(getEnv('APP_PASSPHRASE'));
    const deploymentMode = getEnv('DEPLOYMENT_MODE')?.trim() || 'netlify';
    if (!['local', 'netlify'].includes(deploymentMode)) throw new Error('DEPLOYMENT_MODE 仅支持 local 或 netlify。');
    return {
      apiKey,
      workspaceId,
      region,
      appPassphrase,
      deploymentMode,
      allowedOrigins: parseAllowedOrigins(getEnv('ALLOWED_ORIGINS')),
      configured: Boolean(apiKey && workspaceId),
      configurationIssue: !apiKey ? 'missing-api-key' : !workspaceId ? 'missing-workspace-id' : null,
    };
  }

  function requireConfiguration(config) {
    if (config.configured) return null;
    return json({ error: '还没有配置百炼 API Key 和业务空间 ID，现在可以先体验演示。' }, 503);
  }

  // 没有向量文件时返回 null，identify 和 talk 都只用关键词匹配。
  function vectorGuideSearch(config) {
    if (!vectorTable || !config.configured || !Object.hasOwn(REGIONS, config.region)) return null;
    return createVectorGuideSearch({
      table: vectorTable,
      embed: createBailianEmbedder({
        fetchImpl,
        apiKey: config.apiKey,
        url: REGIONS[config.region].embeddings,
        model: EMBEDDING_MODEL,
        dimension: vectorTable.dimension,
      }),
    });
  }

  async function requireAppPassphrase(request, config) {
    if (!config.appPassphrase) return null;
    if (!validAppPassphrase(config.appPassphrase)) return json({ error: '访问口令的服务端配置不正确。' }, 503);
    if (await appPassphraseMatches(request.headers.get('X-App-Passphrase') || '', config.appPassphrase)) return null;
    return json({ error: '访问口令不正确，请家长重新输入。' }, 401);
  }

  const adminHandler = createAdminHandler(getEnv, () => adminOverview(configuration(), {
    regions: Object.keys(REGIONS),
    realtimeModel: REALTIME_MODEL,
    visionModel: VISION_MODEL,
    ttsModel: TTS_MODEL,
  }), createVoiceHandler(getEnv, fetchImpl));

  async function handleRequest(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname.includes('/admin/')) return adminHandler(request);
    const route = pathname.split('/').filter(Boolean).at(-1) || '';
    const config = configuration();

    if (!isSameOriginRequest(request, config.allowedOrigins)) return json({ error: '请从芽芽应用页面发起请求。' }, 403);

    if (route === 'health') {
      if (request.method !== 'GET') return json({ error: '请求方式不正确。' }, 405);
      try {
        // 不静态导入 node:fs，避免不支持 Node 内置模块的 Workers 入口整体加载失败。
        const fs = globalThis.process?.getBuiltinModule?.('node:fs/promises');
        if (!fs?.statfs) throw new Error('disk stats unavailable');
        const stats = await fs.statfs(process.cwd());
        return json({
          status: 'ok',
          uptimeSeconds: Math.floor(process.uptime()),
          diskFreeBytes: Number(stats.bavail) * Number(stats.bsize),
          deploymentMode: config.deploymentMode,
          realtimeModel: REALTIME_MODEL,
          visionModel: VISION_MODEL,
          ttsModel: TTS_MODEL,
          plannerModel: PLANNER_MODEL,
          talkerModel: TALKER_MODEL,
        });
      } catch {
        return json({ error: '健康检查暂时不可用。' }, 503);
      }
    }

    if (route === 'config') {
      if (request.method !== 'GET') return json({ error: '请求方式不正确。' }, 405);
      return json({
        configured: config.configured,
        passphraseRequired: Boolean(config.appPassphrase),
        deploymentMode: config.deploymentMode,
        region: config.region,
        realtimeModel: REALTIME_MODEL,
        visionModel: VISION_MODEL,
        ttsModel: TTS_MODEL,
        // 只回模型名，方便家长在设置页看到当前用的是哪个模型；密钥永远不回传。
        plannerModel: PLANNER_MODEL,
        talkerModel: TALKER_MODEL,
        guideMode: guideProvider.mode,
        configurationIssue: config.configurationIssue,
      });
    }

    const recordingRequest = isRecordingPath(pathname);
    if (recordingRequest && !config.appPassphrase) {
      return json({ error: '录音功能需要先在服务端配置家庭访问口令。' }, 503);
    }
    const accessDenied = await requireAppPassphrase(request, config);
    if (accessDenied) return accessDenied;

    if (recordingRequest) {
      let storage = options.recordingStorage || null;
      if (!storage && config.deploymentMode === 'local') {
        try {
          storage = await nodeRecordingStorage();
        } catch {
          storage = null;
        }
      }
      if (!storage) return json({ error: '当前部署没有本机录音存储，请使用笔记本 Node 服务。' }, 503);
      return handleRecordingRequest(request, storage);
    }

    if (!['realtime', 'identify', 'speak', 'plan', 'talk', 'guides'].includes(route)) {
      if (route === 'offer' && new URL(request.url).pathname.includes('/realtime/')) {
        return handleRealtime(request, config);
      }
      return json({ error: '接口不存在。' }, 404);
    }
    if (route === 'realtime') return json({ error: '接口不存在。' }, 404);
    if (route === 'guides') return handleGuides(request);
    const missing = requireConfiguration(config);
    if (missing) return missing;
    if (!Object.hasOwn(REGIONS, config.region)) return json({ error: '百炼地域配置不正确。' }, 500);

    if (route === 'identify') return handleIdentify(request, config);
    if (route === 'plan') return handlePlan(request, config);
    if (route === 'talk') return handleTalk(request, config);
    if (route === 'speak') return handleSpeak(request, config);
    return json({ error: '接口不存在。' }, 404);

    async function handleGuides(guideRequest) {
      if (guideRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      const { body, error } = await readBody(guideRequest, 16_384);
      if (error) return error;
      let input;
      try {
        input = validateGuideQueryInput(JSON.parse(body));
      } catch (cause) {
        return json({ error: cause instanceof SyntaxError ? '请求格式不正确。' : cause.message }, 400);
      }
      try {
        return json(normalizeGuideResult(await queryGuidesImpl(input)));
      } catch {
        return json(emptyGuideResult());
      }
    }

    async function handleRealtime(realtimeRequest, realtimeConfig) {
      if (realtimeRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      const missingConfiguration = requireConfiguration(realtimeConfig);
      if (missingConfiguration) return missingConfiguration;
      if (!Object.hasOwn(REGIONS, realtimeConfig.region)) return json({ error: '百炼地域配置不正确。' }, 500);
      const { body, error } = await readBody(realtimeRequest, 65_536);
      if (error) return error;
      if (!body.trimStart().startsWith('v=0')) return json({ error: '实时连接描述不正确，请刷新后重试。' }, 400);
      try {
        const response = await fetchImpl(`https://${realtimeConfig.workspaceId}.${realtimeConfig.region}.maas.aliyuncs.com/api/v1/webrtc/realtime?model=${REALTIME_MODEL}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${realtimeConfig.apiKey}`,
            'Content-Type': 'application/sdp',
          },
          body,
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) return json({ error: await upstreamError(response, '百炼实时连接失败', realtimeConfig) }, response.status);
        return new Response(await response.text(), {
          status: 200,
          headers: { 'Content-Type': 'application/sdp', 'Cache-Control': 'no-store' },
        });
      } catch (cause) {
        const message = cause?.name === 'TimeoutError' ? '百炼实时连接超时，请检查网络。' : '无法连接百炼实时服务，请检查网络与地域配置。';
        return json({ error: message }, 502);
      }
    }

    async function handleIdentify(identifyRequest, identifyConfig) {
      if (identifyRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      const { body, error } = await readBody(identifyRequest, 3_145_728);
      if (error) return error;
      let input;
      try {
        input = validateImageInput(JSON.parse(body));
      } catch (cause) {
        return json({ error: cause instanceof SyntaxError ? '请求格式不正确。' : cause.message }, 400);
      }
      try {
        const response = await fetchImpl(`https://${identifyConfig.workspaceId}.${identifyConfig.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${identifyConfig.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(buildVisionRequest(input)),
          signal: AbortSignal.timeout(45_000),
        });
        if (!response.ok) return json({ error: await upstreamError(response, '识物请求失败', identifyConfig) }, response.status);
        const data = await response.json();
        const result = normalizeIdentification(extractMessageContent(data));
        return json({ ...result, ...(input.task || {}), guide: await selectIdentifyGuideAsync(result, input, vectorGuideSearch(identifyConfig)) });
      } catch (cause) {
        const message = cause?.name === 'TimeoutError'
          ? '芽芽看得有点久，这次超时了，请再试一次。'
          : '识物服务暂时不可用，请检查网络后重试。';
        return json({ error: message }, 502);
      }
    }

    async function handlePlan(planRequest, planConfig) {
      if (planRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      // 规划层固定用 PLANNER_MODEL，这里不读取任何模型覆盖请求头。
      const { body, error } = await readBody(planRequest, 65_536);
      if (error) return error;
      let input;
      try {
        input = validatePlanInput(JSON.parse(body));
      } catch (cause) {
        return json({ error: cause instanceof SyntaxError ? '请求格式不正确。' : cause.message }, 400);
      }
      let response;
      try {
        response = await fetchImpl(`https://${planConfig.workspaceId}.${planConfig.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${planConfig.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPlanRequest(input)),
          signal: AbortSignal.timeout(45_000),
        });
      } catch (cause) {
        const message = cause?.name === 'TimeoutError' ? '今日句卡生成超时，请再试一次。' : '今日句卡服务暂时不可用，请稍后重试。';
        return json({ error: message }, 502);
      }
      if (!response.ok) return json({ error: await upstreamError(response, '今日句卡生成失败', planConfig) }, response.status);
      try {
        const data = await response.json();
        return json(normalizePlan(extractDialogueContent(data), input));
      } catch (cause) {
        return json({ error: cause instanceof Error ? cause.message : '今日句卡返回格式异常，请重试。' }, 400);
      }
    }

    async function handleTalk(talkRequest, talkConfig) {
      if (talkRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      const { body, error } = await readBody(talkRequest, 131_072);
      if (error) return error;
      let input;
      try {
        input = validateTalkInput(JSON.parse(body));
      } catch (cause) {
        return json({ error: cause instanceof SyntaxError ? '请求格式不正确。' : cause.message }, 400);
      }
      try {
        // 模型名只放在请求体里，上游地址始终是百炼兼容模式接口。
        const model = resolveTalkerModel(talkRequest.headers.get('X-Talker-Model'));
        const guide = await buildTalkGuideAsync(input, vectorGuideSearch(talkConfig));
        const result = await decideTalk(input, guide, model, (payload) => requestTalkUpstream(fetchImpl, talkConfig, payload));
        recordTalkDecision(result.fallback === true ? 'fallback' : 'model');
        return json(result, 200, result.fallback === true ? { 'X-Talk-Fallback': '1' } : {});
      } catch (cause) {
        const upstream = talkUpstreamFailure(cause);
        if (upstream) {
          // 模型没被成功调用：不再吞成 200，让前端和后台都能看见这一轮失败。
          recordTalkDecision('upstream');
          return json(
            { error: upstream.message, ...(upstream.retryAfter ? { retryAfter: upstream.retryAfter } : {}) },
            upstream.status,
            upstream.retryAfter ? { 'Retry-After': String(upstream.retryAfter) } : {},
          );
        }
        // 模型被调用了但这一句不能用：走句卡兜底，并明确告诉客户端这一句不是模型决定的。
        recordTalkDecision('fallback');
        return json(fallbackTalk(input.plan, input.history, { listenOnly: input.listenOnly === true }), 200, { 'X-Talk-Fallback': '1' });
      }
    }

    async function handleSpeak(speakRequest, speakConfig) {
      if (speakRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      const { body, error } = await readBody(speakRequest, 16_384);
      if (error) return error;
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        return json({ error: '请求格式不正确。' }, 400);
      }
      const text = typeof data?.text === 'string' ? data.text.trim() : '';
      if (!text || text.length > 500) return json({ error: '点读内容为空或太长。' }, 400);
      if (!SUPPORTED_VOICES.includes(data?.voice)) return json({ error: '这个音色暂不支持，请重新选择。' }, 400);
      try {
        const response = await fetchImpl(REGIONS[speakConfig.region].dashscope, {
          method: 'POST',
          headers: { Authorization: `Bearer ${speakConfig.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: TTS_MODEL, input: { text, voice: data.voice, language_type: 'Auto' } }),
          signal: AbortSignal.timeout(45_000),
        });
        if (!response.ok) return json({ error: await upstreamError(response, '语音合成失败', speakConfig) }, response.status);
        const result = await response.json();
        const rawUrl = result?.output?.audio?.url;
        if (typeof rawUrl !== 'string') return json({ error: '语音服务没有返回音频，请再试一次。' }, 502);
        const audioUrl = normalizeAliyunAudioUrl(rawUrl);
        if (!audioUrl) return json({ error: '语音服务暂时不可用，请稍后重试。' }, 502);
        return json({ audioUrl });
      } catch (cause) {
        const message = cause?.name === 'TimeoutError' ? '语音合成超时，请再试一次。' : '语音服务暂时不可用，请稍后重试。';
        return json({ error: message }, 502);
      }
    }
  }

  return async function handler(request) {
    const startedAt = performance.now();
    const requestId = performanceRequestId(request);
    const response = await handleRequest(request);
    return withSecurityHeaders(withPerformanceHeaders(response, requestId, startedAt));
  };
}
