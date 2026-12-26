import { normalizeAliyunAudioUrl, readBody, redactSecrets } from './security.mjs';
import { VISION_MODEL } from '../shared/models.mjs';
import { extractProviderUsage } from '../shared/providerUsage.mjs';

const CUSTOMIZATION_PATH = '/api/v1/services/audio/tts/customization';
const SYNTHESIS_PATH = '/api/v1/services/audio/tts/SpeechSynthesizer';
const ANALYSIS_MODEL = VISION_MODEL;
const DEFAULT_PREVIEW_TEXT = '你好呀，我是芽芽。这是苹果，apple。I eat an apple. 我吃一个苹果。再听一遍，apple。';

export const VOICE_MODELS = [
  {
    id: 'qwen-audio-3.1-tts-plus',
    label: 'Qwen-Audio 3.1 TTS Plus',
    quality: '当前高音质优先',
    supportsDesign: true,
    supportsClone: true,
    voices: ['longanlingxin_v3.1', 'longanhuan_v3.1', 'longanfengyue_v3.1', 'xunanchuan_v3.1'],
  },
  {
    id: 'qwen-audio-3.1-tts-flash',
    label: 'Qwen-Audio 3.1 TTS Flash',
    quality: '当前低延迟优先',
    supportsDesign: true,
    supportsClone: true,
    voices: ['longanlingxin_v3.1', 'longanhuan_v3.1', 'longanfengyue_v3.1', 'xunanchuan_v3.1'],
  },
  {
    id: 'qwen3-tts-flash',
    label: 'Qwen3 TTS Flash',
    quality: '保留现有已验证点读链路',
    supportsDesign: false,
    supportsClone: false,
    voices: ['Momo', 'Serena', 'Jennifer', 'Aiden'],
  },
];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function readJsonBody(request) {
  const { body, error } = await readBody(request, 15 * 1024 * 1024);
  if (error) return { error };
  try {
    return { data: JSON.parse(body) };
  } catch {
    return { error: json({ error: '请求格式不正确。' }, 400) };
  }
}

function configuration(getEnv) {
  const apiKey = getEnv('DASHSCOPE_API_KEY')?.trim() || '';
  const workspaceId = getEnv('DASHSCOPE_WORKSPACE_ID')?.trim() || '';
  const region = getEnv('DASHSCOPE_REGION')?.trim() || 'cn-beijing';
  return { apiKey, workspaceId, region, configured: Boolean(apiKey && workspaceId) };
}

function modelById(id) {
  return VOICE_MODELS.find((model) => model.id === id);
}

function upstreamUrl(config, path) {
  return `https://${config.workspaceId}.${config.region}.maas.aliyuncs.com${path}`;
}

async function upstream(config, path, body, fetchImpl, timeout = 60_000) {
  const response = await fetchImpl(upstreamUrl(config, path), {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data?.message || data?.error?.message || data?.error || `百炼请求失败（HTTP ${response.status}）`;
    const error = new Error(redactSecrets(message, config));
    error.status = response.status >= 400 && response.status < 500 ? response.status : 502;
    throw error;
  }
  if (!data) throw new Error('百炼没有返回可读取的结果，请稍后重试。');
  return data;
}

function reportUsage(onProviderUsage, route, data) {
  if (typeof onProviderUsage !== 'function') return;
  let usage;
  try {
    usage = extractProviderUsage(data);
  } catch {
    return;
  }
  if (!usage) return;
  try {
    onProviderUsage(route, usage);
  } catch {
    // Observability is passive and must never break voice responses.
  }
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeAnalysis(data, config) {
  const content = data?.output?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.message?.content;
  const text = Array.isArray(content)
    ? content.map((part) => typeof part === 'string' ? part : part?.text || '').join('')
    : content;
  if (typeof text !== 'string') throw new Error('音色要求分析没有返回文本，请重试。');
  const normalized = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    throw new Error('音色要求分析格式不完整，请重试。');
  }
  const voicePrompt = cleanText(parsed.voicePrompt || parsed.voice_prompt, 500);
  const instruction = cleanText(parsed.instruction, 400);
  if (!voicePrompt || !instruction) throw new Error('音色要求分析缺少音色描述或教学语气，请补充后重试。');
  return { voicePrompt: redactSecrets(voicePrompt, config), instruction: redactSecrets(instruction, config) };
}

async function analyzePrompt(prompt, config, fetchImpl, onProviderUsage) {
  const data = await upstream(config, '/compatible-mode/v1/chat/completions', {
    model: ANALYSIS_MODEL,
    messages: [
      {
        role: 'system',
        content: '你是幼儿双语启蒙产品的音色设计助手。把用户要求整理成可提交的声学特征和教学朗读指令。只描述音高、音色、节奏、情绪、亲和力和清晰度，不模仿或冒充具体真人，不承诺与名人相同。voicePrompt 用中文，不超过 450 字；instruction 用中文，要求中文亲切、英文放慢、句子短、停顿清楚，允许孩子安静聆听或自愿跟读，不要求每次回应。只输出 JSON：{"voicePrompt":"...","instruction":"..."}。',
      },
      { role: 'user', content: prompt },
    ],
    modalities: ['text'],
    response_format: { type: 'json_object' },
    reasoning_effort: 'none',
    temperature: 0.2,
    max_tokens: 800,
  }, fetchImpl, 45_000);
  const analysis = normalizeAnalysis(data, config);
  reportUsage(onProviderUsage, 'voice_analysis', data);
  return analysis;
}

function validateAudio(audio) {
  if (typeof audio !== 'string' || !audio.startsWith('data:')) return null;
  const match = /^data:audio\/(wav|x-wav|mpeg|mp3|mp4|m4a|x-m4a);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(audio);
  if (!match || audio.length > 14_000_000) return null;
  return audio;
}

function voicePrefix() {
  return `yaya${Date.now().toString(36).slice(-6)}`;
}

async function queryVoice(voiceId, config, fetchImpl, onProviderUsage) {
  const data = await upstream(config, CUSTOMIZATION_PATH, {
    model: 'voice-enrollment',
    input: { action: 'query_voice', voice_id: voiceId },
  }, fetchImpl);
  const state = {
    voiceId,
    targetModel: modelById(data?.output?.target_model)?.id || '',
    status: ['DEPLOYING', 'OK', 'UNDEPLOYED'].includes(data?.output?.status) ? data.output.status : 'UNKNOWN',
    voicePrompt: redactSecrets(cleanText(data?.output?.voice_prompt, 500), config),
    previewText: redactSecrets(cleanText(data?.output?.preview_text, 200), config),
  };
  reportUsage(onProviderUsage, 'voice_status', data);
  return state;
}

function previewAudio(output) {
  const audio = output?.preview_audio;
  if (!audio || typeof audio.data !== 'string') return null;
  const format = ['wav', 'mp3', 'pcm'].includes(audio.response_format) ? audio.response_format : 'wav';
  const mime = format === 'mp3' ? 'audio/mpeg' : format === 'wav' ? 'audio/wav' : 'application/octet-stream';
  return `data:${mime};base64,${audio.data}`;
}

async function createVoice(request, config, fetchImpl, onProviderUsage) {
  const { data: body, error } = await readJsonBody(request);
  if (error) return error;
  const mode = body?.mode === 'clone' ? 'clone' : body?.mode === 'design' ? 'design' : '';
  const model = modelById(body?.model);
  if (!model) return json({ error: '请选择后台支持的语音模型。' }, 400);
  if (!mode) return json({ error: '请选择文字音色设计或授权音频复刻。' }, 400);
  if (mode === 'design' && !model.supportsDesign) return json({ error: '这个模型不支持音色设计，请选择 Qwen-Audio 3.1。' }, 400);
  if (mode === 'clone' && !model.supportsClone) return json({ error: '这个模型不支持音色复刻，请选择 Qwen-Audio 3.1。' }, 400);
  const prompt = cleanText(body?.prompt, 1000);
  if (prompt.length < 4) return json({ error: '请至少用一句话描述希望的声音和教学语气。' }, 400);
  const requestedPreviewText = typeof body?.previewText === 'string' ? body.previewText.trim() : '';
  if (requestedPreviewText.length > 200) return json({ error: '生成音色时的教学试听内容不能超过 200 个字符。' }, 400);
  const previewText = requestedPreviewText || DEFAULT_PREVIEW_TEXT;
  if (previewText.length < 15) return json({ error: '教学试听内容需要 15–200 个字符。' }, 400);
  let audio = null;
  if (mode === 'clone') {
    audio = validateAudio(body?.audio);
    if (!audio) return json({ error: '请提供不超过 10 MB 的 WAV、MP3 或 M4A 授权音频样本。' }, 400);
    if (body?.rightsConfirmed !== true) return json({ error: '请确认你有权使用这段录音进行音色复刻。' }, 400);
  }
  const analysis = await analyzePrompt(prompt, config, fetchImpl, onProviderUsage);
  const input = {
    action: 'create_voice',
    target_model: model.id,
    prefix: voicePrefix(),
  };
  if (mode === 'design') {
    input.voice_prompt = analysis.voicePrompt;
    input.preview_text = previewText;
    input.language_hints = [/[㐀-鿿]/.test(previewText) ? 'zh' : 'en'];
  } else {
    input.audio = audio;
  }
  const data = await upstream(config, CUSTOMIZATION_PATH, {
    model: 'voice-enrollment',
    input,
    parameters: { sample_rate: 24000, response_format: 'wav' },
  }, fetchImpl, 90_000);
  const voiceId = data?.output?.voice_id;
  if (typeof voiceId !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(voiceId)) throw new Error('百炼没有返回有效的音色 ID，请查看上方错误后重试。');
  reportUsage(onProviderUsage, 'voice_create', data);
  let state = {
    voiceId,
    targetModel: modelById(data?.output?.target_model)?.id || model.id,
    status: ['DEPLOYING', 'OK', 'UNDEPLOYED'].includes(data?.output?.status) ? data.output.status : 'DEPLOYING',
  };
  try {
    state = await queryVoice(voiceId, config, fetchImpl, onProviderUsage);
  } catch {
    // Creation succeeded; the administrator can query the saved ID again.
  }
  return json({
    ...state,
    mode,
    analysis,
    previewAudioUrl: previewAudio(data.output),
    message: mode === 'design' ? '文字音色设计已提交。设计音色不是对任何真人的复刻。' : '授权音频复刻已提交，请等待状态变为 OK 后试听。',
  }, 201);
}

async function previewVoice(request, config, fetchImpl, onProviderUsage) {
  const { data: body, error } = await readJsonBody(request);
  if (error) return error;
  const model = modelById(body?.model);
  const text = cleanText(body?.text, 500);
  const voice = cleanText(body?.voice, 200);
  const instruction = cleanText(body?.instruction, 400);
  if (!model) return json({ error: '请选择后台支持的语音模型。' }, 400);
  if (!text || text.length < 2) return json({ error: '请输入用于试听的幼儿教学对话。' }, 400);
  const supportsNativeRate = model.id.startsWith('qwen-audio-');
  if (body?.rate !== undefined) {
    if (!supportsNativeRate) return json({ error: 'Qwen3-TTS 当前接口不支持数值语速，请勿传入 rate。' }, 400);
    if (typeof body.rate !== 'number' || !Number.isFinite(body.rate) || body.rate < 0.5 || body.rate > 2) {
      return json({ error: 'Qwen-Audio 原生语速必须是 0.5–2.0 之间的有限数值。' }, 400);
    }
  }
  if (!/^[A-Za-z0-9_.:-]+$/.test(voice)) return json({ error: '音色 ID 格式不正确。' }, 400);
  const custom = body?.custom === true;
  if (!custom && !model.voices.includes(voice)) return json({ error: '这个系统音色不属于当前模型，请重新选择。' }, 400);
  if (custom) {
    const state = await queryVoice(voice, config, fetchImpl, onProviderUsage);
    if (state.targetModel !== model.id) return json({ error: '自定义音色与当前模型不匹配，请选择创建时绑定的模型。' }, 400);
    if (state.status !== 'OK') return json({ error: `音色当前状态为 ${state.status}，状态为 OK 后才能试听。` }, 409);
  }
  const input = { text, voice, format: 'wav', sample_rate: 24000 };
  if (supportsNativeRate && body?.rate !== undefined) input.rate = body.rate;
  if (supportsNativeRate && instruction) input.instruction = instruction;
  const data = await upstream(config, SYNTHESIS_PATH, { model: model.id, input }, fetchImpl, 60_000);
  const rawUrl = data?.output?.audio?.url;
  if (typeof rawUrl !== 'string') throw new Error('语音服务没有返回音频，请再试一次。');
  let audioUrl;
  try {
    audioUrl = normalizeAliyunAudioUrl(rawUrl);
  } catch {
    throw new Error('语音服务返回的音频地址不正确。');
  }
  if (!audioUrl) throw new Error('语音服务返回了不可信的音频地址。');
  reportUsage(onProviderUsage, 'voice_preview', data);
  return json({ audioUrl, model: model.id, voice });
}

export function createVoiceHandler(getEnv, fetchImpl = fetch, options = {}) {
  const onProviderUsage = typeof options?.onProviderUsage === 'function' ? options.onProviderUsage : null;
  return async (request, route) => {
    const config = configuration(getEnv);
    if (!config.configured) return json({ error: '还没有配置百炼 API Key 和业务空间 ID。' }, 503);
    if (!['cn-beijing', 'ap-southeast-1'].includes(config.region)) return json({ error: '当前地域不支持音色调试。' }, 503);
    if (request.method !== 'POST') return json({ error: '请求方法不正确。' }, 405);
    try {
      if (route === 'voice/create') return await createVoice(request, config, fetchImpl, onProviderUsage);
      if (route === 'voice/status') {
        const { data: body, error } = await readJsonBody(request);
        if (error) return error;
        const voiceId = cleanText(body?.voiceId, 200);
        if (!/^[A-Za-z0-9_.:-]+$/.test(voiceId)) return json({ error: '音色 ID 格式不正确。' }, 400);
        return json(await queryVoice(voiceId, config, fetchImpl, onProviderUsage));
      }
      if (route === 'voice/preview') return await previewVoice(request, config, fetchImpl, onProviderUsage);
      return json({ error: '音色接口不存在。' }, 404);
    } catch (error) {
      if (error instanceof SyntaxError) return json({ error: '请求格式不正确。' }, 400);
      const message = error?.name === 'TimeoutError'
        ? '百炼音色服务响应超时，请稍后查询状态或重试。'
        : error instanceof Error ? error.message : '音色服务暂时不可用，请稍后重试。';
      return json({ error: redactSecrets(message, config) }, error?.status || 502);
    }
  };
}
