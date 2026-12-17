// 引导句检索能力接口：同一套 search 契约，三种实现，启动时按环境变量确定模式。
// 优先级：RAG_SERVICE_URL（remote）> RAG_PYTHON 或本地 .venv（python）> 纯 JS 关键词检索（js）。
// 没有配置 RAG_SERVICE_URL / RAG_PYTHON 且本地没有 .venv 时，不会加载任何 Python 相关模块，
// Netlify 与 Workers 的打包体积和行为与纯 JS 检索完全一致。
import { emptyGuideResult, filterScreenSafeResult, normalizeGuideResult, queryGuides } from './guides.mjs';
import { guideSearch } from './guideLibrary.mjs';

export const GUIDE_SEARCH_TIMEOUT_MS = 800;

const LOCAL_PYTHON_CANDIDATES = ['../.venv/Scripts/python.exe', '../.venv/bin/python'];
// 用变量拼出桥接模块地址，esbuild 不会把它打进函数包，只有 python 模式才会真正加载。
const BRIDGE_MODULE_URL = new URL('../functions/guideBridge.mjs', import.meta.url).href;

// 默认桥接在进程内只启动一个子进程：functions/worker.mjs 每请求都会新建 provider，不能每次都 spawn。
let sharedBridge = null;

function sharedBridgeService(getEnv) {
  sharedBridge ??= import(BRIDGE_MODULE_URL).then((module) => module.createGuideQueryService(getEnv));
  return sharedBridge;
}

// 不静态 import node:fs：Cloudflare Workers 与浏览器端没有这个模块，静态引用会让整个入口加载失败。
function nodeFileExists() {
  const fs = globalThis.process?.getBuiltinModule?.('node:fs');
  return typeof fs?.existsSync === 'function' ? (target) => fs.existsSync(target) : null;
}

function readEnv(getEnv, name) {
  const value = typeof getEnv === 'function' ? getEnv(name) : undefined;
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function resolveGuideMode(getEnv, fileExists) {
  if (readEnv(getEnv, 'RAG_SERVICE_URL')) return 'remote';
  if (readEnv(getEnv, 'RAG_PYTHON')) return 'python';
  if (!fileExists) return 'js';
  return LOCAL_PYTHON_CANDIDATES.some((candidate) => fileExists(new URL(candidate, import.meta.url))) ? 'python' : 'js';
}

function withTimeout(run, timeoutMs) {
  const controller = new AbortController();
  let timer = null;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('引导句检索超时。'));
    }, timeoutMs);
  });
  const task = Promise.resolve().then(() => run(controller.signal));
  // 超时后无人接手的拒绝不能变成未处理异常。
  task.catch(() => undefined);
  return Promise.race([task, expired]).finally(() => clearTimeout(timer));
}

// input 必须是 validateGuideQueryInput 的返回值；返回 { entries, scores, scaffold? }。
export function createGuideProvider(getEnv = () => process.env, options = {}) {
  const {
    fetchImpl = fetch,
    fileExists = nodeFileExists(),
    timeoutMs = GUIDE_SEARCH_TIMEOUT_MS,
    keywordSearch = guideSearch,
    onFallback = null,
    loadBridge = null,
  } = options;
  const mode = resolveGuideMode(getEnv, fileExists);
  const serviceUrl = readEnv(getEnv, 'RAG_SERVICE_URL').replace(/\/+$/, '');
  const serviceToken = readEnv(getEnv, 'RAG_SERVICE_TOKEN');
  let bridge = null;

  function jsSearch(input) {
    try {
      return queryGuides(input, keywordSearch);
    } catch {
      return emptyGuideResult();
    }
  }

  async function remoteSearch(input, signal) {
    const headers = { 'Content-Type': 'application/json' };
    if (serviceToken) headers['X-RAG-Token'] = serviceToken;
    const response = await fetchImpl(`${serviceUrl}/search`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok) throw new Error(`远程引导句检索失败（HTTP ${response.status}）。`);
    const payload = await response.json();
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.entries) || !Array.isArray(payload.scores)) {
      throw new Error('远程引导句检索返回格式不正确。');
    }
    return normalizeGuideResult(payload);
  }

  async function pythonSearch(input) {
    // 桥接服务只创建一次：加载失败会被记住，避免每次检索都重试子进程。
    bridge ??= loadBridge
      ? Promise.resolve().then(loadBridge).then((module) => module.createGuideQueryService(getEnv))
      : sharedBridgeService(getEnv);
    return normalizeGuideResult(await (await bridge).query(input));
  }

  async function search(input) {
    const listenOnly = input.listen_only === true;
    if (mode === 'js') return filterScreenSafeResult(jsSearch(input), listenOnly);
    try {
      const run = mode === 'remote' ? (signal) => remoteSearch(input, signal) : () => pythonSearch(input);
      return filterScreenSafeResult(await withTimeout(run, timeoutMs), listenOnly);
    } catch {
      try {
        onFallback?.(mode);
      } catch {
        // 计数失败不影响检索结果。
      }
      return filterScreenSafeResult(jsSearch(input), listenOnly);
    }
  }

  return { mode, search };
}
