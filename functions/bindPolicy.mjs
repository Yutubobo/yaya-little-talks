import { readAppPassphrase, validAppPassphrase } from './access.mjs';

export const DEFAULT_BIND_HOST = '127.0.0.1';

export function normalizeBindHost(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_BIND_HOST;
}

/** 只把明确的本机回环地址视为 loopback；0.0.0.0 / :: / 局域网 IP 均为对外监听。 */
export function isLoopbackBindHost(value) {
  const host = normalizeBindHost(value).toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * 默认只监听 127.0.0.1。若家长/部署者显式设 HOST 为非回环地址（包括 0.0.0.0），
 * 必须同时配置有效的 APP_PASSPHRASE；否则拒绝启动（fail-closed），而不是裸奔到局域网。
 */
export function evaluateBindSecurity(hostValue, appPassphrase) {
  const host = normalizeBindHost(hostValue);
  if (isLoopbackBindHost(host)) {
    return { ok: true, host, loopback: true, error: null };
  }
  const passphrase = readAppPassphrase(appPassphrase);
  if (!validAppPassphrase(passphrase)) {
    return {
      ok: false,
      host,
      loopback: false,
      error: 'HOST 为非回环地址时必须设置 APP_PASSPHRASE（12–256 位）；拒绝在没有访问口令时暴露服务。',
    };
  }
  return { ok: true, host, loopback: false, error: null };
}
