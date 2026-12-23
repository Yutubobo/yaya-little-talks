const runtimeEnv = typeof process === 'undefined' ? {} : process.env;

export const VISION_MODEL = 'qwen3.8-omni-flash';
export const REALTIME_MODEL = `${VISION_MODEL}-realtime`;
export const TTS_MODEL = 'qwen3-tts-flash';
// 上线前在百炼控制台确认实际模型 ID 与快照版本。
export const PLANNER_MODEL = runtimeEnv.PLANNER_MODEL?.trim() || 'qwen4-max';
// 对话文本（非视觉）用与规划同级的文本模型；qwen3.8-omni-flash 在 2026-12-23 真实探针中 /api/talk 达 15–20s，导致孩子说完后长时间“让我想一想…”/超时。
export const TALKER_MODEL = runtimeEnv.TALKER_MODEL?.trim() || PLANNER_MODEL;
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
