export const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data: https:; connect-src 'self' https: wss:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

export function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function parseAllowedOrigins(value) {
  const origins = new Set();
  for (const entry of String(value || '').split(',').map((item) => item.trim()).filter(Boolean)) {
    try {
      const url = new URL(entry);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) origins.add(url.origin);
    } catch {
      // 无法解析的条目不进入白名单，配置错误不会放大访问范围。
    }
  }
  return origins;
}

export function isAllowedOrigin(origin, allowedOrigins) {
  try {
    return allowedOrigins.has(new URL(origin).origin);
  } catch {
    return false;
  }
}

export function isSameOriginRequest(request, allowedOrigins = new Set()) {
  const origin = request.headers.get('origin');
  if (origin && isAllowedOrigin(origin, allowedOrigins)) return true;
  if (request.headers.get('sec-fetch-site')?.toLowerCase() === 'cross-site') return false;
  if (!origin) return true;
  try {
    const requestUrl = new URL(request.url);
    const forwardedProtocol = request.headers.get('x-forwarded-proto')?.split(',')[0].trim();
    if (forwardedProtocol === 'http' || forwardedProtocol === 'https') requestUrl.protocol = `${forwardedProtocol}:`;
    return new URL(origin).origin === requestUrl.origin;
  } catch {
    return false;
  }
}

export function redactSecrets(value, config) {
  let text = String(value);
  for (const secret of [config.apiKey, config.workspaceId]) {
    if (!secret) continue;
    text = text.split(secret).join('[已隐藏配置]').split(encodeURIComponent(secret)).join('[已隐藏配置]');
  }
  return text.replace(/sk-[a-zA-Z0-9_-]+/g, '[已隐藏密钥]').slice(0, 350);
}

export function normalizeAliyunAudioUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 4096) return null;
  try {
    const audioUrl = new URL(rawUrl);
    if (!['http:', 'https:'].includes(audioUrl.protocol)) return null;
    if (audioUrl.username || audioUrl.password || !audioUrl.hostname.endsWith('.aliyuncs.com')) return null;
    audioUrl.protocol = 'https:';
    if (audioUrl.port && audioUrl.port !== '443') return null;
    return audioUrl.toString();
  } catch {
    return null;
  }
}

function payloadTooLarge() {
  return new Response(JSON.stringify({ error: '上传的内容太大，请减少内容后重试。' }), {
    status: 413,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

export async function readBody(request, limit) {
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > limit) return { error: payloadTooLarge() };
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > limit) return { error: payloadTooLarge() };
  return { body: new TextDecoder().decode(buffer) };
}
