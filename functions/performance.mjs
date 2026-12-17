function validRequestId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value);
}

let guideFallbacks = 0;

// 引导句检索从 python / remote 降级到纯 JS 的次数；只累加计数，不改变 Server-Timing 头格式。
export function recordGuideFallback() {
  guideFallbacks += 1;
  return guideFallbacks;
}

export function guideFallbackCount() {
  return guideFallbacks;
}

let talkDecisions = 0;
let talkFallbacks = 0;
let talkUpstreamFailures = 0;

// /api/talk 每轮记一次：model 是模型决定的，fallback 是句卡兜底，upstream 是模型没被成功调用（429 / 超时 / 其它上游错误）。
export function recordTalkDecision(kind) {
  talkDecisions += 1;
  if (kind !== 'model') talkFallbacks += 1;
  if (kind === 'upstream') talkUpstreamFailures += 1;
  return talkDecisions;
}

// 只统计当前进程实例，不跨实例汇总；后台据此显示"模型没被成功调用"的占比。
export function talkDecisionStats() {
  return {
    decisions: talkDecisions,
    fallbacks: talkFallbacks,
    upstreamFailures: talkUpstreamFailures,
    fallbackRate: talkDecisions ? talkFallbacks / talkDecisions : 0,
  };
}

export function performanceRequestId(request) {
  const supplied = request.headers.get('x-request-id');
  return validRequestId(supplied) ? supplied : `req_${crypto.randomUUID()}`;
}

export function withPerformanceHeaders(response, requestId, startedAt) {
  const headers = new Headers(response.headers);
  const duration = Math.max(0, performance.now() - startedAt);
  headers.set('X-Request-Id', requestId);
  headers.set('Server-Timing', `app;dur=${duration.toFixed(1)}`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function attachExpressPerformance(req, res) {
  const supplied = req.get('x-request-id');
  const requestId = validRequestId(supplied) ? supplied : `req_${crypto.randomUUID()}`;
  const startedAt = performance.now();
  res.setHeader('X-Request-Id', requestId);
  const end = res.end;
  res.end = function (...args) {
    if (!res.headersSent) res.setHeader('Server-Timing', `app;dur=${Math.max(0, performance.now() - startedAt).toFixed(1)}`);
    return end.apply(this, args);
  };
}
