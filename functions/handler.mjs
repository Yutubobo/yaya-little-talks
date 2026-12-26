import { adminOverview, createAdminHandler } from './admin.mjs';
import { appPassphraseMatches, isPlaceholderSecret, readAppPassphrase, validAppPassphrase } from './access.mjs';
import { canonicalAppRoute, isSameOriginRequest, normalizeAliyunAudioUrl, readBody, redactSecrets, withSecurityHeaders } from './security.mjs';
import { createVoiceHandler } from './voice.mjs';
import { performanceRequestId, recordGuideFallback, withPerformanceHeaders } from './performance.mjs';
import { createProviderUsageLedger } from '../server/providerUsageLedger.mjs';
import { extractProviderUsage } from '../shared/providerUsage.mjs';
import { V2_FEATURE_FLAGS, isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { EMBEDDING_MODEL, REALTIME_MODEL, REGIONS, TTS_MODEL, VISION_MODEL } from '../shared/models.mjs';
import { createBailianEmbedder, createVectorGuideSearch, normalizeVectorTable } from '../shared/guideSearch.mjs';
import { createGuideProvider } from '../shared/guideProvider.mjs';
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

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

async function upstreamError(response, fallback, config) {
  const data = await response.json().catch(() => null);
  const raw = data?.error?.message || data?.message || data?.error || `${fallback}（HTTP ${response.status}）`;
  return redactSecrets(raw, config);
}

export function createHandler(getEnv, fetchImpl = fetch, options = {}) {
  const requirePassphraseOnHost = options.requireAppPassphrase === true;
  const guideProvider = createGuideProvider(getEnv, { fetchImpl, onFallback: recordGuideFallback });
  const queryGuidesImpl = typeof options.queryGuides === 'function'
    ? options.queryGuides
    : guideProvider.search;
  const vectorTable = normalizeVectorTable(options.guideVectors);
  const providerUsageLedger = options.providerUsageLedger ?? createProviderUsageLedger();

  function recordProviderUsage(route, result) {
    if (result?.providerUsage) providerUsageLedger.record({ route, usage: result.providerUsage });
  }

  function configuration() {
    const apiKey = getEnv('DASHSCOPE_API_KEY')?.trim() || '';
    const workspaceId = getEnv('DASHSCOPE_WORKSPACE_ID')?.trim() || '';
    const region = getEnv('DASHSCOPE_REGION')?.trim() || 'cn-beijing';
    const appPassphrase = readAppPassphrase(getEnv('APP_PASSPHRASE'));
    return {
      apiKey,
      workspaceId,
      region,
      appPassphrase,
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
    if (!validAppPassphrase(config.appPassphrase)) {
      return json({
        error: isPlaceholderSecret(config.appPassphrase)
          ? 'APP_PASSPHRASE 仍是示例占位值，请改成只有家庭知道的长口令后重试。'
          : '访问口令的服务端配置不正确。',
      }, 503);
    }
    if (await appPassphraseMatches(request.headers.get('X-App-Passphrase') || '', config.appPassphrase)) return null;
    return json({ error: '访问口令不正确，请家长重新输入。' }, 401);
  }

  const adminHandler = createAdminHandler(getEnv, () => ({
    ...adminOverview(configuration(), {
      regions: Object.keys(REGIONS),
      realtimeModel: REALTIME_MODEL,
      visionModel: VISION_MODEL,
      ttsModel: TTS_MODEL,
    }),
    providerUsage: providerUsageLedger.summary(),
    v2Features: Object.fromEntries(Object.entries(V2_FEATURE_FLAGS).map(([feature, key]) => [
      feature,
      isV2FeatureEnabled(feature, { [key]: getEnv(key) }),
    ])),
  }), createVoiceHandler(getEnv, fetchImpl, {
    onProviderUsage: (route, usage) => providerUsageLedger.record({ route, usage }),
  }));

  async function handleRequest(request) {
    const pathname = new URL(request.url).pathname;
    // 只接受规范 /functions/v1/app/<route>：拒绝尾斜杠、重复斜杠、点段、额外前缀等；
    // 与 worker 的限流路径使用同一个 canonicalAppRoute，避免“限流一套、路由一套”的绕过。
    const route = canonicalAppRoute(pathname);
    if (route === null) return json({ error: '接口不存在。' }, 404);
    if (route.startsWith('admin/')) return adminHandler(request);
    const config = configuration();

    if (route === 'config') {
      if (request.method !== 'GET') return json({ error: '请求方式不正确。' }, 405);
      return json({
        configured: config.configured,
        passphraseRequired: Boolean(config.appPassphrase),
        region: config.region,
        realtimeModel: REALTIME_MODEL,
        visionModel: VISION_MODEL,
        ttsModel: TTS_MODEL,
        guideMode: guideProvider.mode,
        liveMode: getEnv('LIVE_MODE') === 'cards' ? 'cards' : 'chat',
        configurationIssue: config.configurationIssue,
      });
    }

    if (!isSameOriginRequest(request)) return json({ error: '请从芽芽应用页面发起请求。' }, 403);
    // 托管入口（Cloudflare/Netlify）必须显式配置访问口令，不能靠“本机回环”这个前提。
    // 本机 Express 仍允许无口令（默认只监听 127.0.0.1）；直接单测/createHandler 默认不强制，便于本地嵌入。
    if (requirePassphraseOnHost && !config.appPassphrase) {
      return json({ error: '托管部署必须设置 APP_PASSPHRASE（12–256 位）；请完成环境变量配置后重试。' }, 503);
    }
    const accessDenied = await requireAppPassphrase(request, config);
    if (accessDenied) return accessDenied;

    if (route === 'course-catalog') {
      if (request.method !== 'GET') return json({ error: '请求方式不正确。' }, 405);
      return json(builtinCourseDescriptor());
    }
    if (route === 'realtime/offer') return handleRealtime(request, config);
    if (route === 'guides') return handleGuides(request);
    if (!['identify', 'speak', 'plan', 'talk', 'teaching/choose'].includes(route)) {
      return json({ error: '接口不存在。' }, 404);
    }
    const missing = requireConfiguration(config);
    if (missing) return missing;
    if (!Object.hasOwn(REGIONS, config.region)) return json({ error: '百炼地域配置不正确。' }, 500);

    if (route === 'identify') return handleIdentify(request, config);
    if (route === 'plan') return handlePlan(request, config);
    if (route === 'talk') return handleTalk(request, config);
    if (route === 'teaching/choose') return handleChoose(request, config);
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
        const visionUsage = extractProviderUsage(data);
        if (visionUsage) recordProviderUsage('vision', { providerUsage: visionUsage });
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
      const { body, error } = await readBody(planRequest, 262_144);
      if (error) return error;
      let input;
      try {
        input = validatePlanInput(JSON.parse(body));
      } catch (cause) {
        return json({ error: cause instanceof SyntaxError ? '请求格式不正确。' : cause.message }, 400);
      }
      const result = await runPlanTurn(input, { config: planConfig, fetchImpl, upstreamError });
      recordProviderUsage('plan', result);
      return json(result.body, result.status);
    }

    async function handleTalk(talkRequest, talkConfig) {
      if (talkRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      const { body, error } = await readBody(talkRequest, 524_288);
      if (error) return error;
      let input;
      try {
        input = validateTalkInput(JSON.parse(body));
      } catch (cause) {
        return json({ error: cause instanceof SyntaxError ? '请求格式不正确。' : cause.message }, 400);
      }
      const result = input.conversation ? await runChatTurn(input, {
        config: talkConfig,
        fetchImpl,
      }) : await runTalkTurn(input, {
        config: talkConfig,
        fetchImpl,
        getGuideSearch: vectorGuideSearch,
      });
      recordProviderUsage(input.conversation ? 'chat' : 'talk', result);
      return json(result.body, result.status);
    }

    async function handleChoose(chooseRequest, chooseConfig) {
      if (chooseRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      const { body, error } = await readBody(chooseRequest, 65_536);
      if (error) return error;
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        return json({ error: '请求格式不正确。' }, 400);
      }
      const result = await runTeachingChoiceTurn(input, { config: chooseConfig, fetchImpl });
      recordProviderUsage('teaching_choice', result);
      return json(result.body, result.status);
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
        const ttsUsage = extractProviderUsage(result);
        if (ttsUsage) recordProviderUsage('tts', { providerUsage: ttsUsage });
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
