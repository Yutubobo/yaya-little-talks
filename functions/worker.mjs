import { createHandler } from './handler.mjs';
import { withSecurityHeaders } from './security.mjs';

const ROUTE_LIMITERS = {
  '/functions/v1/app/realtime/offer': 'YAYA_REALTIME_LIMITER',
  '/functions/v1/app/identify': 'YAYA_IDENTIFY_LIMITER',
  '/functions/v1/app/plan': 'YAYA_PLAN_LIMITER',
  '/functions/v1/app/talk': 'YAYA_TALK_LIMITER',
  '/functions/v1/app/speak': 'YAYA_SPEAK_LIMITER',
  '/functions/v1/app/guides': 'YAYA_GUIDES_LIMITER',
  '/functions/v1/app/admin/login': 'YAYA_ADMIN_LOGIN_LIMITER',
};

async function enforceRateLimit(request, env, pathname) {
  const recordingPath = pathname === '/functions/v1/app/recordings' || pathname.startsWith('/functions/v1/app/recordings/');
  const bindingName = ROUTE_LIMITERS[pathname] || (recordingPath ? 'YAYA_RECORDING_LIMITER' : null);
  if (!bindingName) return null;
  const limiter = env[bindingName];
  if (typeof limiter?.limit !== 'function') {
    return Response.json({ error: '请求限流尚未配置，请完成部署设置后重试。' }, { status: 503 });
  }
  try {
    const key = request.headers.get('cf-connecting-ip') || 'local';
    const { success } = await limiter.limit({ key });
    return success ? null : Response.json(
      { error: '操作有点频繁，请陪宝贝休息一分钟再试。', retryAfter: 60 },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  } catch {
    return Response.json({ error: '请求限流暂时不可用，请稍后重试。' }, { status: 503 });
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const limited = await enforceRateLimit(request, env, pathname);
    if (limited) return withSecurityHeaders(limited);
    if (pathname === '/functions/v1/app' || pathname.startsWith('/functions/v1/app/')) {
      return withSecurityHeaders(await createHandler((name) => env[name])(request));
    }
    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },
};
