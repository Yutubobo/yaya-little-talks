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
