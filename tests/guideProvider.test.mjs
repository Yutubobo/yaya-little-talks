import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHandler } from '../functions/handler.mjs';
import { guideFallbackCount, recordGuideFallback } from '../functions/performance.mjs';
import { createGuideProvider, GUIDE_SEARCH_TIMEOUT_MS } from '../shared/guideProvider.mjs';
import { queryGuides, validateGuideQueryInput } from '../shared/guides.mjs';

const entry = {
  id: 'dog-2-naming-1',
  object_category: 'animal',
  level: 2,
  question_type: 'naming',
  text: 'What is this?',
  zh_anchor: '这是什么？',
  tags: ['pet', 'dog'],
};

const input = validateGuideQueryInput({ object_label: 'dog', level: 3, top_k: 5 });
const scaffoldedInput = validateGuideQueryInput({
  object_label: 'dog',
  level: 2,
  scaffold: { level: 2, consecutive_no_response: 1, consecutive_english_responses: 0 },
  dialogue_events: [{ type: 'no_response' }],
});

function env(values = {}) {
  return (name) => values[name];
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

function guidesRequest(body) {
  return new Request('https://example.com/functions/v1/app/guides', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function bridgeModule(query) {
  return { createGuideQueryService: () => ({ query }) };
}

test('guide provider resolves remote over python over js and freezes the mode at startup', () => {
  const venv = (target) => String(target).includes('.venv');
  assert.equal(createGuideProvider(env({ RAG_SERVICE_URL: 'https://rag.example.com', RAG_PYTHON: 'python' }), { fileExists: venv }).mode, 'remote');
  assert.equal(createGuideProvider(env({ RAG_PYTHON: 'python' }), { fileExists: venv }).mode, 'python');
  assert.equal(createGuideProvider(env({}), { fileExists: venv }).mode, 'python');
  assert.equal(createGuideProvider(env({}), { fileExists: () => false }).mode, 'js');
  assert.equal(createGuideProvider(env({}), { fileExists: null }).mode, 'js');
  assert.equal(createGuideProvider(env({ RAG_SERVICE_URL: '   ', RAG_PYTHON: '' }), { fileExists: () => false }).mode, 'js');

  const values = { RAG_SERVICE_URL: 'https://rag.example.com' };
  const provider = createGuideProvider((name) => values[name], {
    fileExists: () => false,
    fetchImpl: async () => jsonResponse({ entries: [], scores: [] }),
  });
  delete values.RAG_SERVICE_URL;
  assert.equal(provider.mode, 'remote');
});

test('js mode answers without loading any Python module or calling the remote service', async () => {
  let bridgeLoads = 0;
  const provider = createGuideProvider(env({}), {
    fileExists: () => false,
    loadBridge: () => {
      bridgeLoads += 1;
      throw new Error('must not load the bridge');
    },
    fetchImpl: async () => { throw new Error('must not call the remote service'); },
  });
  assert.equal(provider.mode, 'js');
  const result = await provider.search(input);
  assert.deepEqual(result, queryGuides(input));
  assert.deepEqual(Object.keys(result).sort(), ['entries', 'scores']);
  assert.ok(result.entries.length > 0);
  assert.equal(bridgeLoads, 0);
});

test('js mode returns an empty result instead of throwing when the keyword search fails', async () => {
  const provider = createGuideProvider(env({}), {
    fileExists: () => false,
    keywordSearch: () => { throw new Error('library broken'); },
  });
  assert.deepEqual(await provider.search(input), { entries: [], scores: [] });
});

test('remote mode posts the validated query to /search with the shared token header', async () => {
  const calls = [];
  const provider = createGuideProvider(env({ RAG_SERVICE_URL: 'https://rag.example.com///', RAG_SERVICE_TOKEN: 'shared-secret' }), {
    fileExists: () => false,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({
        entries: [{ ...entry, id: ' remote-1 ', text: ' What is this? ' }, { ...entry, id: 'low' }],
        scores: [0.82, 0.2],
      });
    },
  });
  assert.equal(provider.mode, 'remote');
  const result = await provider.search(input);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://rag.example.com/search');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].options.headers['X-RAG-Token'], 'shared-secret');
  assert.deepEqual(JSON.parse(calls[0].options.body), input);
  assert.deepEqual(result.entries.map((item) => item.id), ['remote-1']);
  assert.deepEqual(result.scores, [0.82]);

  let anonymousHeaders = null;
  const anonymous = createGuideProvider(env({ RAG_SERVICE_URL: 'https://rag.example.com' }), {
    fileExists: () => false,
    fetchImpl: async (_url, options) => {
      anonymousHeaders = options.headers;
      return jsonResponse({ entries: [], scores: [] });
    },
  });
  await anonymous.search(input);
  assert.equal(Object.hasOwn(anonymousHeaders, 'X-RAG-Token'), false);
});

test('python mode creates the bridge service once and normalizes its payload', async () => {
  let created = 0;
  let received = null;
  const provider = createGuideProvider(env({ RAG_PYTHON: '/usr/bin/python' }), {
    fileExists: () => false,
    loadBridge: async () => ({
      createGuideQueryService: (getEnv) => {
        created += 1;
        assert.equal(getEnv('RAG_PYTHON'), '/usr/bin/python');
        return {
          query: async (payload) => {
            received = payload;
            return { entries: [{ ...entry, id: 'python-1' }], scores: [0.77] };
          },
        };
      },
    }),
  });
  assert.equal(provider.mode, 'python');
  const first = await provider.search(input);
  const second = await provider.search(input);
  assert.equal(created, 1);
  assert.deepEqual(received, input);
  assert.deepEqual(first, { entries: [{ ...entry, id: 'python-1' }], scores: [0.77] });
  assert.deepEqual(second, first);
});

test('all three modes return the same { entries, scores, scaffold? } contract', async () => {
  const payload = queryGuides(scaffoldedInput);
  const js = createGuideProvider(env({}), { fileExists: () => false });
  const remote = createGuideProvider(env({ RAG_SERVICE_URL: 'https://rag.example.com' }), {
    fileExists: () => false,
    fetchImpl: async () => jsonResponse(payload),
  });
  const python = createGuideProvider(env({ RAG_PYTHON: 'python' }), {
    fileExists: () => false,
    loadBridge: async () => bridgeModule(async () => payload),
  });
  const results = await Promise.all([js.search(scaffoldedInput), remote.search(scaffoldedInput), python.search(scaffoldedInput)]);
  for (const result of results) {
    assert.deepEqual(Object.keys(result).sort(), ['entries', 'scaffold', 'scores']);
    assert.equal(result.scores.length, result.entries.length);
    assert.deepEqual(result, results[0]);
  }
  assert.equal(results[0].scaffold.degraded, true);
  assert.ok(results[0].entries.length > 0);
});

test('a search slower than the timeout falls back to js and never fails the request', async () => {
  assert.equal(GUIDE_SEARCH_TIMEOUT_MS, 800);
  const fallbacks = [];
  let signal = null;
  const remote = createGuideProvider(env({ RAG_SERVICE_URL: 'https://rag.example.com' }), {
    fileExists: () => false,
    timeoutMs: 20,
    onFallback: (mode) => fallbacks.push(mode),
    fetchImpl: async (_url, options) => {
      signal = options.signal;
      return new Promise(() => {});
    },
  });
  const startedAt = Date.now();
  const remoteResult = await remote.search(input);
  assert.ok(Date.now() - startedAt < GUIDE_SEARCH_TIMEOUT_MS);
  assert.deepEqual(remoteResult, queryGuides(input));
  assert.equal(signal.aborted, true);

  const python = createGuideProvider(env({ RAG_PYTHON: 'python' }), {
    fileExists: () => false,
    timeoutMs: 20,
    onFallback: (mode) => fallbacks.push(mode),
    loadBridge: async () => bridgeModule(() => new Promise(() => {})),
  });
  assert.deepEqual(await python.search(input), queryGuides(input));
  assert.deepEqual(fallbacks, ['remote', 'python']);
});

test('remote and python failures fall back to js without failing the request', async () => {
  const fallbacks = [];
  const failing = [
    createGuideProvider(env({ RAG_SERVICE_URL: 'https://rag.example.com' }), {
      fileExists: () => false,
      fetchImpl: async () => jsonResponse({ error: 'boom' }, 500),
      onFallback: (mode) => fallbacks.push(mode),
    }),
    createGuideProvider(env({ RAG_SERVICE_URL: 'https://rag.example.com' }), {
      fileExists: () => false,
      fetchImpl: async () => jsonResponse({ entries: 'nope' }),
      onFallback: (mode) => fallbacks.push(mode),
    }),
    createGuideProvider(env({ RAG_SERVICE_URL: 'https://rag.example.com' }), {
      fileExists: () => false,
      fetchImpl: async () => { throw new Error('network down'); },
      onFallback: (mode) => fallbacks.push(mode),
    }),
    createGuideProvider(env({ RAG_PYTHON: 'python' }), {
      fileExists: () => false,
      loadBridge: async () => bridgeModule(async () => { throw new Error('bridge exited'); }),
      onFallback: (mode) => fallbacks.push(mode),
    }),
    createGuideProvider(env({ RAG_PYTHON: 'python' }), {
      fileExists: () => false,
      loadBridge: async () => { throw new Error('module missing'); },
      onFallback: (mode) => fallbacks.push(mode),
    }),
  ];
  for (const provider of failing) {
    assert.deepEqual(await provider.search(input), queryGuides(input));
  }
  assert.deepEqual(fallbacks, ['remote', 'remote', 'remote', 'python', 'python']);
});

test('the handler reports guideMode and routes guides through the remote service', async () => {
  const calls = [];
  const handler = createHandler(
    (name) => ({ RAG_SERVICE_URL: 'https://rag.example.com', RAG_SERVICE_TOKEN: 'shared-secret' }[name]),
    async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({ entries: [{ ...entry, id: 'remote-1' }], scores: [0.9] });
    },
  );
  const config = await handler(new Request('https://example.com/functions/v1/app/config'));
  assert.equal((await config.json()).guideMode, 'remote');

  const response = await handler(guidesRequest({ object_label: 'dog' }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(Object.keys(data).sort(), ['entries', 'scores']);
  assert.deepEqual(data.entries.map((item) => item.id), ['remote-1']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://rag.example.com/search');
  assert.equal(calls[0].options.headers['X-RAG-Token'], 'shared-secret');
});

test('an unavailable remote service falls back to js, stays 200, and counts the fallback', async () => {
  const before = guideFallbackCount();
  const handler = createHandler(
    (name) => (name === 'RAG_SERVICE_URL' ? 'https://rag.example.com' : undefined),
    async () => { throw new Error('service down'); },
  );
  const response = await handler(guidesRequest({ object_label: 'dog' }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.entries.length > 0);
  assert.deepEqual(data, queryGuides(validateGuideQueryInput({ object_label: 'dog' })));
  assert.equal(guideFallbackCount(), before + 1);
  assert.equal(recordGuideFallback(), guideFallbackCount());
});

test('no entry statically imports the Python bridge module', () => {
  for (const file of ['../shared/guideProvider.mjs', '../functions/handler.mjs', '../server/index.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^\s*import\s[^\n]*guideBridge/m, file);
  }
  const provider = readFileSync(new URL('../shared/guideProvider.mjs', import.meta.url), 'utf8');
  assert.match(provider, /import\(BRIDGE_MODULE_URL\)/);
});
