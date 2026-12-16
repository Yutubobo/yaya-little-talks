// Python 子进程桥接：shared/guideProvider.mjs 在 python 模式下通过动态 import 加载本文件。
// query() 失败时一律 reject，由 provider 决定是否降级到纯 JS 检索。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeGuideResult } from '../shared/guides.mjs';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RAG_ENV_KEYS = [
  'RAG_CONFIG_PATH',
  'RAG_CHROMA_PATH',
  'RAG_COLLECTION_NAME',
  'RAG_SEED_PATH',
  'RAG_EMBEDDING_MODEL',
  'RAG_SCORE_THRESHOLD',
  'RAG_SLOW_QUERY_MS',
  'RAG_QUERY_TIMEOUT_MS',
  'RAG_PROJECT_ROOT',
];

function readEnvironment(getEnv) {
  const values = {};
  for (const key of RAG_ENV_KEYS) {
    const value = getEnv(key);
    if (typeof value === 'string' && value.trim()) values[key] = value.trim();
  }
  return values;
}

function resolveBridge(environment, getEnv) {
  const root = resolve(environment.RAG_PROJECT_ROOT || PROJECT_ROOT);
  const configuredPython = getEnv('RAG_PYTHON')?.trim();
  const localPython = [
    resolve(root, '.venv', 'Scripts', 'python.exe'),
    resolve(root, '.venv', 'bin', 'python'),
  ].find((candidate) => existsSync(candidate));
  return {
    root,
    bridge: resolve(root, 'rag', 'query_bridge.py'),
    python: configuredPython || localPython || 'python',
  };
}

export function createGuideQueryService(getEnv = () => process.env, options = {}) {
  const timeoutMs = Math.max(100, Number(options.timeoutMs ?? getEnv('RAG_BRIDGE_TIMEOUT_MS') ?? 3500) || 3500);
  let child = null;
  let ready = false;
  let startPromise = null;
  let disposed = false;
  let buffer = '';
  let sequence = 0;
  const pending = new Map();

  function failPending(message) {
    for (const item of pending.values()) item.reject(new Error(message));
    pending.clear();
  }

  function ensureWorker() {
    if (disposed) return Promise.resolve(null);
    if (child && ready) return Promise.resolve(child);
    if (startPromise) return startPromise;
    const environment = readEnvironment(getEnv);
    const { root, bridge, python } = resolveBridge(environment, getEnv);
    if (!existsSync(bridge)) return Promise.resolve(null);
    startPromise = new Promise((resolveStart) => {
      let startSettled = false;
      const finishStart = (value) => {
        if (startSettled) return;
        startSettled = true;
        resolveStart(value);
      };
      let spawned;
      try {
        spawned = spawn(python, ['-u', bridge, '--serve'], {
          cwd: root,
          env: { ...process.env, ...environment, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch {
        startPromise = null;
        finishStart(null);
        return;
      }
      child = spawned;
      ready = false;
      buffer = '';
      // 子进程与管道都不阻止父进程退出：检索超时降级后，Node 进程仍能正常结束。
      spawned.unref();
      spawned.stdin.unref?.();
      spawned.stdout.unref?.();
      spawned.stderr.unref?.();
      const handleExit = () => {
        if (child !== spawned) return;
        child = null;
        ready = false;
        startPromise = null;
        finishStart(null);
        failPending('引导句桥接进程已退出。');
      };
      spawned.stdout.setEncoding('utf8');
      spawned.stdout.on('data', (chunk) => {
        if (child !== spawned) return;
        buffer += chunk;
        let newlineIndex = buffer.indexOf('\n');
        while (newlineIndex >= 0) {
          const line = buffer.slice(0, newlineIndex).trim();
          buffer = buffer.slice(newlineIndex + 1);
          newlineIndex = buffer.indexOf('\n');
          if (!line) continue;
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (message?.type === 'ready') {
            ready = true;
            finishStart(spawned);
          } else if (typeof message?.request_id === 'string') {
            const item = pending.get(message.request_id);
            if (item) {
              pending.delete(message.request_id);
              item.resolve(normalizeGuideResult(message));
            }
          }
        }
      });
      spawned.stderr.resume();
      spawned.stdin.on('error', () => undefined);
      spawned.on('error', () => {
        if (child === spawned) {
          child = null;
          ready = false;
          startPromise = null;
        }
        finishStart(null);
        failPending('引导句桥接进程启动失败。');
      });
      spawned.on('close', handleExit);
    });
    return startPromise;
  }

  function query(input) {
    if (disposed) return Promise.reject(new Error('引导句桥接已关闭。'));
    if (!input || typeof input !== 'object') return Promise.reject(new Error('引导句检索请求格式不正确。'));
    return new Promise((resolveQuery, rejectQuery) => {
      let done = false;
      let requestId = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolveQuery(value);
      };
      const fail = (cause) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        rejectQuery(cause instanceof Error ? cause : new Error('引导句桥接不可用。'));
      };
      const timer = setTimeout(() => {
        if (requestId) pending.delete(requestId);
        fail(new Error('引导句桥接超时。'));
      }, timeoutMs);
      ensureWorker().then((worker) => {
        if (done) return;
        if (!worker || disposed) {
          fail(new Error('引导句桥接不可用。'));
          return;
        }
        requestId = `rag_${++sequence}_${Date.now().toString(36)}`;
        pending.set(requestId, { resolve: finish, reject: fail });
        try {
          worker.stdin.write(`${JSON.stringify({ request_id: requestId, ...input })}\n`);
        } catch {
          pending.delete(requestId);
          fail(new Error('引导句桥接写入失败。'));
        }
      }).catch((cause) => fail(cause));
    });
  }

  function dispose() {
    disposed = true;
    const active = child;
    child = null;
    ready = false;
    startPromise = null;
    failPending('引导句桥接已关闭。');
    if (active && active.exitCode === null) {
      try {
        active.stdin.end();
        active.kill();
      } catch {
        // 子进程可能已经退出。
      }
    }
  }

  return { query, dispose };
}
