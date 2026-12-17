// 家长设置页用到的模型名说明；服务端白名单在 shared/models.mjs，两边候选保持一致。
export const TALKER_MODEL_OPTIONS = ['qwen3.8-omni-flash', 'qwen3.8-flash', 'qwen3.7-plus'] as const;

export type TalkerModel = (typeof TALKER_MODEL_OPTIONS)[number];

export const DEFAULT_TALKER_MODEL: TalkerModel = 'qwen3.8-omni-flash';

export type ModelRole = 'planner' | 'talker' | 'realtime' | 'vision' | 'tts';

const ROLE_LABEL: Record<ModelRole, string> = {
  planner: '每日规划模型',
  talker: '每轮决策模型',
  realtime: '实时语音模型',
  vision: '识物模型',
  tts: '点读语音模型',
};

// 只写家长能看懂、又不夸大的差异；没有记录的模型名原样显示。
const MODEL_NOTES: Record<string, string> = {
  'qwen4-max': '每天一次，复杂规划',
  'qwen3.8-omni-flash': '支持音频输入',
  'qwen3.8-flash': '仅文本输入',
  'qwen3.7-plus': '仅文本输入',
  'qwen3.8-omni-flash-realtime': '实时语音通道',
  'qwen3-tts-flash': '点读语音合成',
};

export function isTalkerModel(value: unknown): value is TalkerModel {
  return typeof value === 'string' && (TALKER_MODEL_OPTIONS as readonly string[]).includes(value);
}

export function describeModel(role: ModelRole, model: string | null | undefined): string {
  const name = typeof model === 'string' ? model.trim() : '';
  if (!name) return `${ROLE_LABEL[role]}：未配置`;
  const note = MODEL_NOTES[name];
  return note ? `${ROLE_LABEL[role]}：${name}（${note}）` : `${ROLE_LABEL[role]}：${name}`;
}
