import { createHandler } from './handler.mjs';
import { APP_FUNCTION_BASE_PATH, canonicalAppRoute, withSecurityHeaders } from './security.mjs';
import { createProviderUsageLedger } from '../server/providerUsageLedger.mjs';

// Workers may build a handler per request; keep the bounded usage ledger at
// isolate scope so admin/overview can read prior text-tutor usage in that isolate.
const providerUsageLedger = createProviderUsageLedger();

const ROUTE_LIMITERS = {
  'realtime/offer': 'YAYA_REALTIME_LIMITER',
  identify: 'YAYA_IDENTIFY_LIMITER',
  plan: 'YAYA_PLAN_LIMITER',
  talk: 'YAYA_TALK_LIMITER',
  'teaching/choose': 'YAYA_TEACHING_CHOICE_LIMITER',
  speak: 'YAYA_SPEAK_LIMITER',
  guides: 'YAYA_GUIDES_LIMITER',
  'admin/login': 'YAYA_ADMIN_LOGIN_LIMITER',
};

async function enforceRateLimit(request, env, route) {
  const bindingName = ROUTE_LIMITERS[route];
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
    const isAppPath = pathname === APP_FUNCTION_BASE_PATH || pathname.startsWith(`${APP_FUNCTION_BASE_PATH}/`);
    if (!isAppPath) return withSecurityHeaders(await env.ASSETS.fetch(request));
    const route = canonicalAppRoute(pathname);
    // 非规范路径（尾斜杠/额外段/点段等）不进入任何业务或限流绕过路径：统一 404。
    if (route === null) {
      return withSecurityHeaders(Response.json({ error: '接口不存在。' }, { status: 404 }));
    }
    const limited = await enforceRateLimit(request, env, route);
    if (limited) return withSecurityHeaders(limited);
    return withSecurityHeaders(await createHandler((name) => env[name], undefined, {
      requireAppPassphrase: true,
      providerUsageLedger,
    })(request));
  },
};
