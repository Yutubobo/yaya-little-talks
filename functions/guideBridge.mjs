import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyGuideResult, normalizeGuideResult } from '../shared/guides.mjs';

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

  function failPending() {
    for (const item of pending.values()) item.resolve(emptyGuideResult());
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
      const handleExit = () => {
        if (child !== spawned) return;
        child = null;
        ready = false;
        startPromise = null;
        finishStart(null);
        failPending();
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
        failPending();
      });
      spawned.on('close', handleExit);
    });
    return startPromise;
  }

  function query(input) {
    if (disposed || !input || typeof input !== 'object') return Promise.resolve(emptyGuideResult());
    return new Promise((resolveQuery) => {
      let done = false;
      let requestId = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolveQuery(value);
      };
      const timer = setTimeout(() => {
        if (requestId) pending.delete(requestId);
        finish(emptyGuideResult());
      }, timeoutMs);
      ensureWorker().then((worker) => {
        if (done) return;
        if (!worker || disposed) {
          finish(emptyGuideResult());
          return;
        }
        requestId = `rag_${++sequence}_${Date.now().toString(36)}`;
        pending.set(requestId, { resolve: finish });
        try {
          worker.stdin.write(`${JSON.stringify({ request_id: requestId, ...input })}\n`);
        } catch {
          pending.delete(requestId);
          finish(emptyGuideResult());
        }
      }).catch(() => finish(emptyGuideResult()));
    });
  }

  function dispose() {
    disposed = true;
    const active = child;
    child = null;
    ready = false;
    startPromise = null;
    failPending();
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
