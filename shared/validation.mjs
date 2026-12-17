import { VISION_MODEL } from './models.mjs';
import { AGE_MONTHS, VISION_EXAMPLE_RULE } from '../src/lib/ageProfile.ts';
import { normalizeAgeMonths, normalizeScaffoldInput, queryDialogueGuides, queryDialogueGuidesAsync } from './guides.mjs';

export const SUPPORTED_VOICES = ['Serena', 'Momo', 'Jennifer', 'Aiden'];

function validateTaskIdentity(body) {
  if (body.taskId === undefined && body.sessionId === undefined && body.captureSeq === undefined) return null;
  if (
    typeof body.taskId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.taskId)
    || typeof body.sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.sessionId)
    || !Number.isSafeInteger(body.captureSeq) || body.captureSeq < 1
  ) throw new Error('识物任务标识不正确。');
  return { taskId: body.taskId, sessionId: body.sessionId, captureSeq: body.captureSeq };
}

export function validateImageInput(body) {
  if (!body || typeof body.image !== 'string') throw new Error('请提供需要识别的画面。');
  if (!/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=\r\n]+$/.test(body.image)) {
    throw new Error('画面格式不正确，请重新拍摄。');
  }
  if (body.image.length > 2_800_000) throw new Error('画面文件太大，请重新拍摄。');
  if (body.point !== null && body.point !== undefined) {
    const { x, y } = body.point;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
      throw new Error('点选位置不正确，请重新点一下物品。');
    }
  }
  if (body.excludeEnglish !== undefined && !Array.isArray(body.excludeEnglish)) throw new Error('排除物品格式不正确。');
  const excludeInput = body.excludeEnglish || [];
  if (excludeInput.length > 12 || excludeInput.some((word) => typeof word !== 'string' || !/^[a-zA-Z][a-zA-Z -]{0,59}$/.test(word.trim()))) {
    throw new Error('排除物品格式不正确。');
  }
  const excludeEnglish = [...new Set(excludeInput.map((word) => word.trim().toLowerCase()))];
  const task = validateTaskIdentity(body);
  const ageMonths = normalizeAgeMonths(body.ageMonths);
  const scaffold = body.scaffold === undefined || body.scaffold === null ? null : normalizeScaffoldInput(body.scaffold);
  if (body.listenOnly !== undefined && body.listenOnly !== null && typeof body.listenOnly !== 'boolean') {
    throw new Error('只听模式设置不正确。');
  }
  return {
    image: body.image,
    point: body.point || null,
    excludeEnglish,
    ...(task ? { task } : {}),
    ...(ageMonths === null ? {} : { ageMonths }),
    ...(scaffold ? { scaffold } : {}),
    ...(body.listenOnly === true ? { listenOnly: true } : {}),
  };
}

function guideObjectLabel(english) {
  if (typeof english !== 'string') return '';
  return english.match(/[A-Za-z][A-Za-z'’-]*/)?.[0] || '';
}

function guideSelection(candidates) {
  const top = candidates[0];
  if (!top) return null;
  return {
    id: top.id,
    level: top.level,
    question_type: top.question_type,
    text: top.text,
    zh_anchor: top.zh_anchor,
    score: top.score,
  };
}

function identifyGuideOptions(input) {
  return {
    ageMonths: input?.ageMonths ?? AGE_MONTHS,
    scaffold: input?.scaffold ?? null,
    topK: 5,
    listenOnly: input?.listenOnly === true,
  };
}

// 识物成功后由服务端检索 top-1 引导短语，前端不再自己拼句子。
export function selectIdentifyGuide(result, input) {
  if (!result || result.status !== 'ok') return null;
  const objectLabel = guideObjectLabel(result.english);
  if (!objectLabel) return null;
  const { candidates } = queryDialogueGuides({ objectLabel, ...identifyGuideOptions(input) });
  return guideSelection(candidates);
}

// 关键词没命中时，用完整的英文标签走向量兜底；向量不可用、超时或报错都返回 null，不阻塞识物口播。
export async function selectIdentifyGuideAsync(result, input, search = null) {
  try {
    const keyword = selectIdentifyGuide(result, input);
    if (keyword || typeof search !== 'function') return keyword;
    const objectLabel = typeof result?.english === 'string' ? result.english.trim() : '';
    if (!objectLabel) return null;
    const { candidates } = await queryDialogueGuidesAsync({ objectLabel, ...identifyGuideOptions(input) }, search);
    return guideSelection(candidates);
  } catch {
    return null;
  }
}

export function extractMessageContent(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((part) => part?.type === 'text').map((part) => part.text).join('');
  }
  throw new Error('视觉模型没有返回可读取的内容。');
}

function shortText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function normalizeBbox(value) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) return undefined;
  const [x1, y1, x2, y2] = value.map((number) => Math.min(1, Math.max(0, number)));
  if (x2 <= x1 || y2 <= y1) return undefined;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export function normalizeIdentification(content) {
  let value;
  try {
    value = JSON.parse(content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    throw new Error('视觉模型返回格式异常，请再试一次。');
  }
  if (value?.status === 'unclear') {
    return {
      status: 'unclear',
      message: shortText(value.message, 120) || '我还看不清，请让小手稳一稳，再靠近一点。',
      english: '', chinese: '', example: '', exampleChinese: '',
    };
  }
  if (value?.status !== 'ok') throw new Error('视觉模型没有给出明确的识别结果。');
  const result = {
    status: 'ok',
    english: shortText(value.english, 60),
    chinese: shortText(value.chinese, 30),
    example: shortText(value.example, 140),
    exampleChinese: shortText(value.exampleChinese, 80),
  };
  if (Object.values(result).some((field) => !field)) throw new Error('识别结果不完整，请再试一次。');
  const bbox = normalizeBbox(value.bbox);
  if (bbox) result.bbox = bbox;
  return result;
}

export function buildVisionRequest({ image, point, excludeEnglish = [] }) {
  const pointInstruction = point
    ? `用户在画面中点选了归一化坐标 (${point.x.toFixed(3)}, ${point.y.toFixed(3)})，原点在左上角。优先识别该点处的物品；如果该点是手指，则识别指尖前方或指尖紧邻的物品。`
    : '优先寻找孩子食指指尖前方或紧邻指尖的物品。';
  const exclusionInstruction = excludeEnglish.length
    ? ` 这是自动换物任务。请寻找另一个清晰可见、适合幼儿学习的物品，不要返回这些已学习物品：${excludeEnglish.join(', ')}。如果画面里只有这些物品或没有另一个清晰物品，返回 unclear。`
    : '';
  return {
    model: VISION_MODEL,
    messages: [
      {
        role: 'system',
        content: `你是幼儿双语指物识别助手。只根据图片中实际可见的物品作答，绝不猜测。优先识别点选位置或孩子指尖目标的单个物品，不要把手指当物品，不要泛泛描述整张图片。看不清、遮挡严重或目标不明确时返回 unclear。${VISION_EXAMPLE_RULE}bbox 是该目标物品在整张输入图片中的归一化框 [x1,y1,x2,y2]，数值范围0到1，原点在左上角。只输出 JSON，不要 Markdown：{"status":"ok","chinese":"苹果","english":"apple","example":"Red apple.","exampleChinese":"红苹果。","bbox":[0.1,0.2,0.5,0.8]}；不确定时输出 {"status":"unclear","message":"我还看不清，请再指一指。"}。`,
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: `${pointInstruction}${exclusionInstruction} 请识别这个物品并按系统要求输出 JSON。` },
          { type: 'image_url', image_url: { url: image } },
        ],
      },
    ],
    modalities: ['text'],
    response_format: { type: 'json_object' },
    reasoning_effort: 'none',
    temperature: 0.1,
    max_tokens: 500,
  };
}
