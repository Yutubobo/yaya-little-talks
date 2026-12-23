import { isSameOriginRequest as sameOrigin } from './security.mjs';
import { isPlaceholderSecret } from './access.mjs';

const COOKIE_NAME = 'yaya_admin_session';
const SESSION_SECONDS = 2 * 60 * 60;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_LOGIN_FAILURES = 10;
const loginFailures = new Map();

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    },
  });
}

function adminPassword(getEnv) {
  return getEnv('ADMIN_PASSWORD') || '';
}

/**
 * 管理员密码状态：unset / invalid-length / placeholder / ok。
 * 示例 .env 里的占位密码（replace-with-a-long-random-password 等）长度够也必须拒绝，
 * 否则把示例文件复制成 .env 就会得到一个公开可知的后台密码。
 */
export function adminPasswordStatus(password) {
  const value = typeof password === 'string' ? password : '';
  if (!value) return 'unset';
  if (value.length < 12 || value.length > 256) return 'invalid-length';
  if (isPlaceholderSecret(value)) return 'placeholder';
  return 'ok';
}

function passwordConfigured(password) {
  return adminPasswordStatus(password) === 'ok';
}

function clientKey(request) {
  return request.headers.get('x-nf-client-connection-ip')
    || request.headers.get('cf-connecting-ip')
    || 'local';
}

function loginLimited(key) {
  const now = Date.now();
  const attempts = (loginFailures.get(key) || []).filter((time) => now - time < LOGIN_WINDOW_MS);
  loginFailures.set(key, attempts);
  return attempts.length >= MAX_LOGIN_FAILURES;
}

function recordLoginFailure(key) {
  loginFailures.set(key, [...(loginFailures.get(key) || []), Date.now()]);
}

async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

async function passwordMatches(input, expected) {
  const [inputHash, expectedHash] = await Promise.all([sha256(input), sha256(expected)]);
  return constantTimeEqual(inputHash, expectedHash);
}

async function sign(value, password) {
  const keyMaterial = await sha256(`yaya-admin-session-v1:${password}`);
  const key = await crypto.subtle.importKey('raw', keyMaterial, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function secureCookie(request) {
  return new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https:'
    ? '; Secure'
    : '';
}

async function createSessionCookie(request, password) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const signature = await sign(String(expires), password);
  return `${COOKIE_NAME}=${expires}.${signature}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; SameSite=Strict${secureCookie(request)}`;
}

function clearSessionCookie(request) {
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secureCookie(request)}`;
}

async function hasValidSession(request, password) {
  if (!passwordConfigured(password)) return false;
  const cookies = request.headers.get('cookie') || '';
  const token = cookies.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
  if (!token) return false;
  const [expiresText, signature] = token.split('.');
  const expires = Number(expiresText);
  if (!Number.isInteger(expires) || expires <= Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/.test(signature || '')) return false;
  const expected = await sign(String(expires), password);
  return constantTimeEqual(new TextEncoder().encode(signature), new TextEncoder().encode(expected));
}

/** Express 在解析 /api/admin/voice 的大请求体前先做这个只读会话检查（不读取 body）。 */
export async function hasValidAdminSession(request, getEnv) {
  const password = adminPassword(getEnv);
  if (adminPasswordStatus(password) !== 'ok') return false;
  return hasValidSession(request, password);
}

async function readLoginPassword(request) {
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > 4096) return { error: json({ error: '登录请求太大。' }, 413) };
  const body = await request.text();
  if (body.length > 4096) return { error: json({ error: '登录请求太大。' }, 413) };
  try {
    const data = JSON.parse(body);
    if (typeof data.password !== 'string' || data.password.length > 256) throw new Error('invalid');
    return { password: data.password };
  } catch {
    return { error: json({ error: '请输入管理员密码。' }, 400) };
  }
}

export function adminOverview(config, models) {
  const hasApiKey = Boolean(config.apiKey);
  const hasWorkspaceId = Boolean(config.workspaceId);
  return {
    configured: config.configured,
    configurationIssue: config.configurationIssue,
    hasApiKey,
    apiKeyPrefixValid: !hasApiKey || (config.apiKey.startsWith('sk-') && config.apiKey.length >= 11),
    hasWorkspaceId,
    workspaceIdFormatValid: !hasWorkspaceId || /^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/.test(config.workspaceId),
    region: config.region,
    regionValid: models.regions.includes(config.region),
    realtimeModel: models.realtimeModel,
    visionModel: models.visionModel,
    ttsModel: models.ttsModel,
  };
}

export function createAdminHandler(getEnv, getOverview, protectedHandler) {
  return async function adminHandler(request) {
    const pathname = new URL(request.url).pathname;
    const route = pathname.slice(pathname.indexOf('/admin/') + 7).replace(/\/$/, '');
    const password = adminPassword(getEnv);
    const passwordStatus = adminPasswordStatus(password);
    const configured = passwordStatus === 'ok';

    if (route === 'session') {
      if (request.method !== 'GET') return json({ error: '请求方式不正确。' }, 405);
      return json({
        passwordConfigured: configured,
        passwordIssue: password && !configured ? passwordStatus : null,
        authenticated: await hasValidSession(request, password),
      });
    }

    if (route === 'login') {
      if (request.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      if (!sameOrigin(request)) return json({ error: '请求来源不正确。' }, 403);
      if (!configured) {
        return json({
          error: passwordStatus === 'placeholder'
            ? '请先把服务端 ADMIN_PASSWORD 的示例占位值改成只有你知道的长随机密码（至少 12 位）并重启。'
            : '请先在服务端设置至少 12 位的 ADMIN_PASSWORD。',
        }, 503);
      }
      const key = clientKey(request);
      if (loginLimited(key)) return json({ error: '登录尝试较多，请十分钟后再试。' }, 429);
      const { password: input, error } = await readLoginPassword(request);
      if (error) return error;
      if (!await passwordMatches(input, password)) {
        recordLoginFailure(key);
        return json({ error: '管理员密码不正确。' }, 401);
      }
      loginFailures.delete(key);
      return json({ authenticated: true }, 200, { 'Set-Cookie': await createSessionCookie(request, password) });
    }

    if (route === 'logout') {
      if (request.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
      if (!sameOrigin(request)) return json({ error: '请求来源不正确。' }, 403);
      return json({ authenticated: false }, 200, { 'Set-Cookie': clearSessionCookie(request) });
    }

    if (route.startsWith('voice/')) {
      if (!protectedHandler) return json({ error: '后台接口不存在。' }, 404);
      if (!configured) return json({ error: '调试后台尚未启用。' }, 503);
      if (!await hasValidSession(request, password)) return json({ error: '请先登录调试后台。' }, 401);
      if (!sameOrigin(request)) return json({ error: '请求来源不正确。' }, 403);
      return protectedHandler(request, route);
    }

    if (route !== 'overview') return json({ error: '后台接口不存在。' }, 404);
    if (request.method !== 'GET') return json({ error: '请求方式不正确。' }, 405);
    if (!configured) return json({ error: '调试后台尚未启用。' }, 503);
    if (!await hasValidSession(request, password)) return json({ error: '请先登录调试后台。' }, 401);
    return json({ ...getOverview(), serverTime: new Date().toISOString() });
  };
}
