import { adminOverview, createAdminHandler } from './admin.mjs';
import { createVoiceHandler } from './voice.mjs';
import {
  buildVisionRequest,
  extractMessageContent,
  normalizeIdentification,
  SUPPORTED_VOICES,
  validateImageInput,
} from './validation.mjs';

const REALTIME_MODEL = 'qwen3.8-omni-flash-realtime';
const VISION_MODEL = 'qwen3.8-omni-flash';
const TTS_MODEL = 'qwen3-tts-flash';
const REGIONS = {
  'cn-beijing': {
    dashscope: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  },
  'ap-southeast-1': {
    dashscope: 'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  },
};

let aiRequestTimes = [];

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

async function readBody(request, limit) {
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > limit) return { error: json({ error: '上传的内容太大，请重新拍摄。' }, 413) };
  const body = await request.text();
  if (body.length > limit) return { error: json({ error: '上传的内容太大，请重新拍摄。' }, 413) };
  return { body };
}

async function upstreamError(response, fallback) {
  const data = await response.json().catch(() => null);
  const raw = data?.error?.message || data?.message || data?.error || `${fallback}（HTTP ${response.status}）`;
  return String(raw).replace(/sk-[a-zA-Z0-9_-]+/g, '[已隐藏密钥]').slice(0, 350);
}

function allowAiRequest() {
  const now = Date.now();
  aiRequestTimes = aiRequestTimes.filter((time) => now - time < 5 * 60 * 1000);
  if (aiRequestTimes.length >= 40) return false;
  aiRequestTimes.push(now);
  return true;
}

export function createHandler(getEnv, fetchImpl = fetch) {
  function configuration() {
    const apiKey = getEnv('DASHSCOPE_API_KEY')?.trim() || '';
    const workspaceId = getEnv('DASHSCOPE_WORKSPACE_ID')?.trim() || '';
    const region = getEnv('DASHSCOPE_REGION')?.trim() || 'cn-beijing';
    return {
      apiKey,
      workspaceId,
      region,
      configured: Boolean(apiKey && workspaceId),
      configurationIssue: !apiKey ? 'missing-api-key' : !workspaceId ? 'missing-workspace-id' : null,
    };
  }

  function requireConfiguration(config) {
    if (config.configured) return null;
    return json({ error: '还没有配置百炼 API Key 和业务空间 ID，现在可以先体验演示。' }, 503);
  }

  const adminHandler = createAdminHandler(getEnv, () => adminOverview(configuration(), {
    regions: Object.keys(REGIONS),
    realtimeModel: REALTIME_MODEL,
    visionModel: VISION_MODEL,
    ttsModel: TTS_MODEL,
  }), createVoiceHandler(getEnv, fetchImpl));

  return async function handler(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname.includes('/admin/')) return adminHandler(request);
    const route = pathname.split('/').filter(Boolean).at(-1) || '';
    const config = configuration();

    if (route === 'config') {
      if (request.method !== 'GET') return json({ error: '请求方式不正确。' }, 405);
      return json({
        configured: config.configured,
        region: config.region,
        realtimeModel: REALTIME_MODEL,
        visionModel: VISION_MODEL,
        ttsModel: TTS_MODEL,
        configurationIssue: config.configurationIssue,
      });
    }

    if (!['realtime', 'identify', 'speak'].includes(route)) {
      if (route === 'offer' && new URL(request.url).pathname.includes('/realtime/')) {
        return handleRealtime(request, config);
      }
      return json({ error: '接口不存在。' }, 404);
    }
    if (route === 'realtime') return json({ error: '接口不存在。' }, 404);
    if (!allowAiRequest()) return json({ error: '操作有点频繁，请陪宝贝休息一分钟再试。' }, 429);
    const missing = requireConfiguration(config);
    if (missing) return missing;
    if (!Object.hasOwn(REGIONS, config.region)) return json({ error: '百炼地域配置不正确。' }, 500);

    if (route === 'identify') return handleIdentify(request, config);
    if (route === 'speak') return handleSpeak(request, config);
    return json({ error: '接口不存在。' }, 404);

    async function handleRealtime(realtimeRequest, realtimeConfig) {
      if (realtimeRequest.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      if (!allowAiRequest()) return json({ error: '操作有点频繁，请陪宝贝休息一分钟再试。' }, 429);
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
        if (!response.ok) return json({ error: await upstreamError(response, '百炼实时连接失败') }, response.status);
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
        if (!response.ok) return json({ error: await upstreamError(response, '识物请求失败') }, response.status);
        const data = await response.json();
        return json(normalizeIdentification(extractMessageContent(data)));
      } catch (cause) {
        const message = cause?.name === 'TimeoutError'
          ? '芽芽看得有点久，这次超时了，请再试一次。'
          : cause instanceof Error && !['TypeError', 'SyntaxError'].includes(cause.name)
            ? cause.message
            : '识物服务暂时不可用，请检查网络后重试。';
        return json({ error: message }, 502);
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
        if (!response.ok) return json({ error: await upstreamError(response, '语音合成失败') }, response.status);
        const result = await response.json();
        const rawUrl = result?.output?.audio?.url;
        if (typeof rawUrl !== 'string') return json({ error: '语音服务没有返回音频，请再试一次。' }, 502);
        const audioUrl = new URL(rawUrl);
        if (!audioUrl.hostname.endsWith('.aliyuncs.com')) return json({ error: '语音服务暂时不可用，请稍后重试。' }, 502);
        audioUrl.protocol = 'https:';
        return json({ audioUrl: audioUrl.toString() });
      } catch (cause) {
        const message = cause?.name === 'TimeoutError' ? '语音合成超时，请再试一次。' : '语音服务暂时不可用，请稍后重试。';
        return json({ error: message }, 502);
      }
    }
  };
}
