import {
  buildChatRequest,
  buildPlanRequest,
  buildTalkGuideAsync,
  buildTalkRequest,
  extractDialogueContent,
  fallbackChat,
  fallbackTalk,
  normalizeChatReply,
  normalizePlan,
  normalizeTalk,
} from './dialogue.mjs';
import {
  applyCourseAuthorityToPlanInput,
  applyCourseAuthorityToTalkInput,
} from './courseAuthority.mjs';
import { PLANNER_MODEL } from './models.mjs';
import {
  TEACHING_CHOICE_PROMPT_VERSION,
  TEACHING_CHOICE_VERSION,
  buildTeachingChoiceRequest,
  normalizeTeachingChoice,
  prepareTeachingChoiceInput,
} from './teachingChoice.mjs';
import { extractProviderUsage } from './providerUsage.mjs';

function chatUrl(config) {
  return `https://${config.workspaceId}.${config.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
}

function errorResult(status, error) {
  return { status, body: { error: error instanceof Error ? error.message : typeof error === 'string' ? error : '请求失败。' } };
}

// 两个部署入口共用的教学规划服务；课程上下文在这里做权威解析，HTTP 适配层只负责解析/发送 JSON。
export async function runPlanTurn(input, options) {
  const { config, fetchImpl, upstreamError } = options;
  let prepared;
  try {
    prepared = applyCourseAuthorityToPlanInput(input);
  } catch (error) {
    return errorResult(400, error);
  }
  let response;
  try {
    response = await fetchImpl(chatUrl(config), {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildPlanRequest(prepared)),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    return errorResult(502, error?.name === 'TimeoutError' ? '今日句卡生成超时，请再试一次。' : '今日句卡服务暂时不可用，请稍后重试。');
  }
  if (!response.ok) return errorResult(response.status, await upstreamError(response, '今日句卡生成失败', config));
  try {
    const data = await response.json();
    const providerUsage = extractProviderUsage(data);
    return {
      status: 200,
      body: normalizePlan(extractDialogueContent(data), prepared),
      ...(providerUsage ? { providerUsage } : {}),
    };
  } catch (error) {
    return errorResult(400, error instanceof Error ? error : '今日句卡返回格式异常，请重试。');
  }
}

export async function runTalkTurn(input, options) {
  const { config, fetchImpl, getGuideSearch } = options;
  let prepared;
  try {
    prepared = applyCourseAuthorityToTalkInput(input);
  } catch (error) {
    return errorResult(400, error);
  }
  try {
    const guideSearch = typeof getGuideSearch === 'function' ? getGuideSearch(config) : null;
    const response = await fetchImpl(chatUrl(config), {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildTalkRequest(prepared, await buildTalkGuideAsync(prepared, guideSearch))),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error('talk upstream failed');
    const data = await response.json();
    const providerUsage = extractProviderUsage(data);
    return {
      status: 200,
      body: normalizeTalk(extractDialogueContent(data), prepared),
      ...(providerUsage ? { providerUsage } : {}),
    };
  } catch {
    return { status: 200, body: fallbackTalk(prepared.plan, prepared.history) };
  }
}

// 对话模式（ADR 0043）：根据孩子原话自由生成简短回应，不再要求 en/zh 必须来自今日句卡。
// 实时模型仍只负责朗读；本函数只生成文本，超时/异常回退为不机械的通用邀请，不虚构孩子说过的话。
export async function runChatTurn(input, options) {
  const { config, fetchImpl } = options;
  try {
    const response = await fetchImpl(chatUrl(config), {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildChatRequest(input)),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error('chat upstream failed');
    const data = await response.json();
    const providerUsage = extractProviderUsage(data);
    return {
      status: 200,
      body: normalizeChatReply(extractDialogueContent(data)),
      ...(providerUsage ? { providerUsage } : {}),
    };
  } catch {
    return { status: 200, body: fallbackChat() };
  }
}

// Phase 2 受约束决策：规则先生成合法候选，模型只能在候选内选一个；超时/异常/非法输出统一回退到规则首选 c1。
export async function runTeachingChoiceTurn(input, options) {
  const { config, fetchImpl } = options;
  let prepared;
  try {
    prepared = prepareTeachingChoiceInput(input);
  } catch (error) {
    return errorResult(400, error);
  }
  const base = {
    choiceVersion: TEACHING_CHOICE_VERSION,
    promptVersion: TEACHING_CHOICE_PROMPT_VERSION,
    model: PLANNER_MODEL,
  };
  if (prepared.candidates.length === 1) {
    return { status: 200, body: { ...base, candidateId: 'c1', selectedBy: 'rule', reason: 'single_candidate' } };
  }
  try {
    const response = await fetchImpl(chatUrl(config), {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildTeachingChoiceRequest(prepared)),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      return { status: 200, body: { ...base, candidateId: 'c1', selectedBy: 'fallback', reason: 'upstream_error' } };
    }
    const data = await response.json();
    const providerUsage = extractProviderUsage(data);
    const choice = normalizeTeachingChoice(extractDialogueContent(data), prepared);
    return {
      status: 200,
      body: { ...base, candidateId: choice.candidateId, selectedBy: 'model' },
      ...(providerUsage ? { providerUsage } : {}),
    };
  } catch (error) {
    return {
      status: 200,
      body: {
        ...base,
        candidateId: 'c1',
        selectedBy: 'fallback',
        reason: error?.name === 'TimeoutError' ? 'timeout' : 'invalid_or_unavailable',
      },
    };
  }
}
