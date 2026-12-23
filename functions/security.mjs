export const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data: https:; connect-src 'self' https: wss:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

export const APP_FUNCTION_BASE_PATH = '/functions/v1/app';

/**
 * 只接受规范应用路径：/functions/v1/app/<route>，无尾斜杠、空段、点段或反斜杠。
 * 目的：Cloudflare/Netlify 路径路由与 Node 的最后一段路由不能各用一套口径，
 * 否则 `/plan/`、`/x/plan` 之类路径可绕过按精确 path 配置的限流器。
 * 非规范路径由 worker/handler 统一 404，不进入业务、鉴权或模型调用。
 */
export function canonicalAppRoute(pathname) {
  if (typeof pathname !== 'string') return null;
  if (pathname === APP_FUNCTION_BASE_PATH) return '';
  if (!pathname.startsWith(`${APP_FUNCTION_BASE_PATH}/`)) return null;
  const rest = pathname.slice(APP_FUNCTION_BASE_PATH.length + 1);
  if (!rest || rest.endsWith('/') || rest.includes('//') || rest.includes('\\')) return null;
  const segments = rest.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  return rest;
}

export function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function isSameOriginRequest(request) {
  if (request.headers.get('sec-fetch-site')?.toLowerCase() === 'cross-site') return false;
  const origin = request.headers.get('origin');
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
