const runtimeEnv = typeof process === 'undefined' ? {} : process.env;

export const VISION_MODEL = 'qwen3.8-omni-flash';
export const REALTIME_MODEL = `${VISION_MODEL}-realtime`;
export const TTS_MODEL = 'qwen3-tts-flash';
// 上线前在百炼控制台确认实际模型 ID 与快照版本。
export const PLANNER_MODEL = runtimeEnv.PLANNER_MODEL?.trim() || 'qwen4-max';
export const TALKER_MODEL = runtimeEnv.TALKER_MODEL?.trim() || VISION_MODEL;

export const REGIONS = {
  'cn-beijing': {
    dashscope: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  },
  'ap-southeast-1': {
    dashscope: 'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  },
};
