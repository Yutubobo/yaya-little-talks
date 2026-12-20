import {
  buildPlanRequest,
  buildTalkGuideAsync,
  buildTalkRequest,
  extractDialogueContent,
  fallbackTalk,
  normalizePlan,
  normalizeTalk,
} from './dialogue.mjs';
import {
  applyCourseAuthorityToPlanInput,
  applyCourseAuthorityToTalkInput,
} from './courseAuthority.mjs';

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
    return { status: 200, body: normalizePlan(extractDialogueContent(data), prepared) };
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
    return { status: 200, body: normalizeTalk(extractDialogueContent(data), prepared) };
  } catch {
    return { status: 200, body: fallbackTalk(prepared.plan, prepared.history) };
  }
}
