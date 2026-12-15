export function retryAfterSeconds(response: Response, value?: unknown): number {
  const body = value && typeof value === 'object' ? value as { retryAfter?: unknown } : {};
  const bodyValue = typeof body.retryAfter === 'number' || typeof body.retryAfter === 'string' ? Number(body.retryAfter) : NaN;
  const header = response.headers.get('Retry-After');
  const headerValue = header && header.trim() ? Number(header) : NaN;
  const seconds = Number.isFinite(bodyValue) && bodyValue > 0
    ? bodyValue
    : Number.isFinite(headerValue) && headerValue > 0 ? headerValue : 60;
  return Math.min(300, Math.max(1, Math.ceil(seconds)));
}

export function waitForRetry(seconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException('请求已结束。', 'AbortError'));
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, seconds * 1000);
    const abort = () => {
      globalThis.clearTimeout(timer);
      reject(new DOMException('请求已结束。', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
