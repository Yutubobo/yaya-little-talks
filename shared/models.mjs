const runtimeEnv = typeof process === 'undefined' ? {} : process.env;

export const VISION_MODEL = 'qwen3.8-omni-flash';
export const TTS_MODEL = 'qwen3-tts-flash';
// 上线前在百炼控制台确认实际模型 ID 与快照版本。
// 规划层：每天生成一次今日句卡，任务复杂、调用很少，固定用最强的一档，不接受请求头覆盖。
export const PLANNER_MODEL = runtimeEnv.PLANNER_MODEL?.trim() || 'qwen4-max';
// 决策层：每一轮对话都要调用一次决定下一句，要求快；家长可在白名单内用 X-Talker-Model 切换。
// 默认保持 qwen3.8-omni-flash：它支持音频输入，是后续“让模型直接听孩子说话”的唯一候选。
// 没有 scripts/talk-eval.mjs 的实测报告（合规率、状态分布、违规率达标且 p95 至少低 20%）不得改这个默认值；
// 临时切换用 TALKER_MODEL 环境变量或家长设置页下拉框，两者都能随时切回。
export const TALKER_MODEL = runtimeEnv.TALKER_MODEL?.trim() || VISION_MODEL;
// 语音通道：WebRTC 实时握手时使用的模型，负责识别与朗读，不参与决策。
export const REALTIME_MODEL = runtimeEnv.REALTIME_MODEL?.trim() || `${VISION_MODEL}-realtime`;
// 家长设置页可以切换的每轮决策模型；白名单之外的模型名一律忽略并回退默认。
export const TALKER_MODEL_OPTIONS = ['qwen3.8-omni-flash', 'qwen3.8-flash', 'qwen3.7-plus'];

// 只放行白名单里的模型名，其它值回退到默认，避免任意字符串进入上游请求体。
export function resolveTalkerModel(value) {
  const model = typeof value === 'string' ? value.trim() : '';
  return TALKER_MODEL_OPTIONS.includes(model) ? model : TALKER_MODEL;
}

// 引导句向量兜底用的文本向量模型；维度由 shared/guideVectors.json 决定。
export const EMBEDDING_MODEL = runtimeEnv.EMBEDDING_MODEL?.trim() || 'text-embedding-v4';

export const REGIONS = {
  'cn-beijing': {
    dashscope: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    embeddings: 'https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding',
  },
  'ap-southeast-1': {
    dashscope: 'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    embeddings: 'https://dashscope-intl.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding',
  },
};
