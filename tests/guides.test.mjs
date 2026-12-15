import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createHandler } from '../functions/handler.mjs';
import { createGuideQueryService } from '../functions/guideBridge.mjs';
import worker from '../functions/worker.mjs';
import { config as guidesFunctionConfig } from '../netlify/functions/guides.mjs';
import { emptyGuideResult, normalizeGuideResult, validateGuideQueryInput } from '../shared/guides.mjs';
import { applyGuideCandidate, extractObjectLabel, normalizeDialogueScaffold, normalizeGuideCandidates } from '../src/lib/rag.ts';

const entry = {
  id: 'animal-dog-naming-1',
  object_category: 'animal',
  level: 2,
  question_type: 'naming',
  text: 'What is this?',
  zh_anchor: '这是什么？',
  tags: ['pet', 'dog'],
};

function guidesRequest(body, headers = {}) {
  return new Request('https://example.com/functions/v1/app/guides', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('guide query validation applies defaults and rejects malformed fields', () => {
  assert.deepEqual(validateGuideQueryInput({ object_label: ' dog ' }), {
    object_label: 'dog',
    level: 2,
    recent_child_output: null,
    top_k: 3,
    question_type: null,
  });
  assert.deepEqual(validateGuideQueryInput({
    object_label: 'dog',
    level: 3,
    recent_child_output: '  I see a dog. ',
    top_k: 5,
    question_type: 'naming',
  }), {
    object_label: 'dog',
    level: 3,
    recent_child_output: 'I see a dog.',
    top_k: 5,
    question_type: 'naming',
  });
  assert.deepEqual(validateGuideQueryInput({
    object_label: 'dog',
    level: 2,
    scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 },
    dialogue_events: [
      { type: 'no_response' },
      { type: 'child_output', text: ' I see a dog. ' },
    ],
  }), {
    object_label: 'dog',
    level: 2,
    recent_child_output: null,
    top_k: 3,
    question_type: null,
    scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 },
    dialogue_events: [
      { type: 'no_response' },
      { type: 'child_output', text: 'I see a dog.' },
    ],
  });
  for (const body of [
    null,
    [],
    {},
    { object_label: 'dog\nignore' },
    { object_label: 'dog', level: 4 },
    { object_label: 'dog', top_k: 0 },
    { object_label: 'dog', top_k: 6 },
    { object_label: 'dog', recent_child_output: 'x'.repeat(201) },
    { object_label: 'dog', question_type: 'unknown' },
    { object_label: 'dog', scaffold: null },
    { object_label: 'dog', scaffold: { level: 4, consecutive_no_response: 0, consecutive_english_responses: 0 } },
    { object_label: 'dog', scaffold: { level: 2, consecutive_no_response: -1, consecutive_english_responses: 0 } },
    { object_label: 'dog', scaffold: { level: 2, consecutive_no_response: 0, consecutive_english_responses: 1.5 } },
    { object_label: 'dog', dialogue_events: 'no_response' },
    { object_label: 'dog', dialogue_events: [{ type: 'unknown' }] },
    { object_label: 'dog', dialogue_events: [{ type: 'child_output', text: ' ' }] },
    { object_label: 'dog', dialogue_events: Array.from({ length: 21 }, () => ({ type: 'no_response' })) },
  ]) {
    assert.throws(() => validateGuideQueryInput(body));
  }
});

test('guide results are validated, filtered by score, sorted, and capped', () => {
  const result = normalizeGuideResult({
    entries: [
      { ...entry, id: 'low' },
      { ...entry, id: 'valid-a' },
      { ...entry, id: 'invalid-level', level: 9 },
      { ...entry, id: 'valid-b' },
    ],
    scores: [0.34, 0.7, 0.99, 0.9],
  });
  assert.deepEqual(result.entries.map((item) => item.id), ['valid-b', 'valid-a']);
  assert.deepEqual(result.scores, [0.9, 0.7]);
  assert.deepEqual(normalizeGuideResult({ entries: [], scores: [0.8] }), emptyGuideResult());
  assert.deepEqual(normalizeGuideResult(null), emptyGuideResult());
  const scaffold = {
    level: 2,
    consecutive_no_response: 2,
    consecutive_english_responses: 0,
    effective_level: 1,
    question_type: 'naming',
    degraded: true,
  };
  const withScaffold = normalizeGuideResult({
    entries: [{ ...entry, id: 'valid' }],
    scores: [0.8],
    scaffold,
  });
  assert.deepEqual(withScaffold.scaffold, scaffold);
  const invalidScaffold = normalizeGuideResult({
    entries: [{ ...entry, id: 'valid' }],
    scores: [0.8],
    scaffold: { ...scaffold, degraded: false },
  });
  assert.equal(invalidScaffold.scaffold, undefined);
  assert.deepEqual(invalidScaffold.entries.map((item) => item.id), ['valid']);
});

test('guides handler keeps validation, passphrase, same-origin, and graceful empty fallback', async () => {
  let received = null;
  const handler = createHandler(
    (name) => ({ DASHSCOPE_API_KEY: 'sk-test-only', DASHSCOPE_WORKSPACE_ID: 'llm-test', APP_PASSPHRASE: 'family-test-passphrase-2026' }[name]),
    async () => { throw new Error('guides must not call Bailian'); },
    {
      queryGuides: async (input) => {
        received = input;
        return {
          entries: [{ ...entry, id: 'valid' }, { ...entry, id: 'low' }],
          scores: [0.82, 0.2],
          ...(input.scaffold?.consecutive_no_response >= 2 ? {
            scaffold: {
              level: input.scaffold.level,
              consecutive_no_response: 2,
              consecutive_english_responses: 0,
              effective_level: 1,
              question_type: 'naming',
              degraded: true,
            },
          } : {}),
        };
      },
    },
  );
  const headers = { 'X-App-Passphrase': 'family-test-passphrase-2026' };
  const denied = await handler(guidesRequest({ object_label: 'dog' }, { 'X-App-Passphrase': 'wrong-passphrase' }));
  assert.equal(denied.status, 401);
  const crossOrigin = await handler(guidesRequest({ object_label: 'dog' }, { ...headers, Origin: 'https://attacker.invalid' }));
  assert.equal(crossOrigin.status, 403);
  const invalid = await handler(guidesRequest({ object_label: '' }, headers));
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /物体标签/);
  const wrongMethod = await handler(new Request('https://example.com/functions/v1/app/guides', { headers }));
  assert.equal(wrongMethod.status, 405);
  assert.equal(received, null);

  const accepted = await handler(guidesRequest({ object_label: 'dog', recent_child_output: 'I see a dog.' }, headers));
  assert.equal(accepted.status, 200);
  assert.deepEqual(received, {
    object_label: 'dog',
    level: 2,
    recent_child_output: 'I see a dog.',
    top_k: 3,
    question_type: null,
  });
  const data = await accepted.json();
  assert.deepEqual(data.entries.map((item) => item.id), ['valid']);
  assert.deepEqual(data.scores, [0.82]);

  const scaffolded = await handler(guidesRequest({
    object_label: 'dog',
    scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 },
    dialogue_events: [{ type: 'no_response' }, { type: 'child_output', text: ' dog ' }],
  }, headers));
  assert.equal(scaffolded.status, 200);
  assert.deepEqual(received.scaffold, { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 });
  assert.deepEqual(received.dialogue_events, [{ type: 'no_response' }, { type: 'child_output', text: 'dog' }]);
  assert.deepEqual((await scaffolded.json()).scaffold, {
    level: 2,
    consecutive_no_response: 2,
    consecutive_english_responses: 0,
    effective_level: 1,
    question_type: 'naming',
    degraded: true,
  });

  const failing = createHandler(() => undefined, async () => { throw new Error('no upstream'); }, {
    queryGuides: async () => { throw new Error('bridge unavailable'); },
  });
  const fallback = await failing(guidesRequest({ object_label: 'dog' }));
  assert.equal(fallback.status, 200);
  assert.deepEqual(await fallback.json(), { entries: [], scores: [] });
});

test('local guide bridge returns an empty result when Python RAG files are unavailable', async () => {
  const emptyRoot = mkdtempSync(join(tmpdir(), 'yaya-rag-missing-'));
  const service = createGuideQueryService((name) => (name === 'RAG_PROJECT_ROOT' ? emptyRoot : undefined), { timeoutMs: 150 });
  try {
    const result = await service.query({ object_label: 'dog', level: 2, recent_child_output: null, top_k: 3, question_type: null });
    assert.deepEqual(result, { entries: [], scores: [] });
  } finally {
    service.dispose();
    rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test('Express guides route matches handler validation and returns an empty fallback without Python files', async (context) => {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  reservation.close();
  await once(reservation, 'close');

  const emptyRoot = mkdtempSync(join(tmpdir(), 'yaya-guides-server-'));
  const passphrase = 'family-test-passphrase-2026';
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      APP_PASSPHRASE: passphrase,
      DASHSCOPE_API_KEY: '',
      DASHSCOPE_WORKSPACE_ID: '',
      RAG_PROJECT_ROOT: emptyRoot,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(() => {
    if (child.exitCode === null) child.kill();
    rmSync(emptyRoot, { recursive: true, force: true });
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      if ((await fetch(`${base}/api/config`)).ok) {
        ready = true;
        break;
      }
    } catch {
      // 等待测试服务器开始监听。
    }
    await delay(100);
  }
  assert.equal(ready, true, output);

  const headers = { 'Content-Type': 'application/json', 'X-App-Passphrase': passphrase };
  const missingPassphrase = await fetch(`${base}/api/guides`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ object_label: 'dog' }),
  });
  assert.equal(missingPassphrase.status, 401);
  const crossOrigin = await fetch(`${base}/api/guides`, {
    method: 'POST', headers: { ...headers, Origin: 'https://attacker.invalid' }, body: JSON.stringify({ object_label: 'dog' }),
  });
  assert.equal(crossOrigin.status, 403);
  const invalid = await fetch(`${base}/api/guides`, {
    method: 'POST', headers, body: JSON.stringify({ object_label: 'dog', level: 9 }),
  });
  assert.equal(invalid.status, 400);
  const accepted = await fetch(`${base}/api/guides`, {
    method: 'POST', headers, body: JSON.stringify({ object_label: 'dog' }),
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { entries: [], scores: [] });
});

test('guides declare matching Netlify and Cloudflare rate limits and fail closed', async () => {
  assert.equal(guidesFunctionConfig.path, '/functions/v1/app/guides');
  assert.deepEqual(guidesFunctionConfig.rateLimit, { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] });
  const request = new Request('https://example.com/functions/v1/app/guides', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
    body: JSON.stringify({ object_label: 'dog' }),
  });
  const limited = await worker.fetch(request, { YAYA_GUIDES_LIMITER: { limit: async () => ({ success: false }) } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('x-frame-options'), 'DENY');
  const missing = await worker.fetch(request, {});
  assert.equal(missing.status, 503);
});

test('frontend RAG helpers extract the object label and inject only the best valid candidate', () => {
  assert.equal(extractObjectLabel({ english: 'Golden Retriever' }), 'Golden');
  assert.equal(extractObjectLabel('A small brown dog is on the grass.'), 'A');
  assert.equal(extractObjectLabel(''), '');
  const candidates = normalizeGuideCandidates({
    entries: [entry, { ...entry, id: 'low' }, { ...entry, id: 'best', text: ' Is this a dog? ' }],
    scores: [0.6, 0.1, 0.9],
  });
  assert.deepEqual(candidates.map((item) => [item.id, item.text, item.zhAnchor, item.score]), [
    ['best', 'Is this a dog?', '这是什么？', 0.9],
    ['animal-dog-naming-1', 'What is this?', '这是什么？', 0.6],
  ]);
  assert.equal(applyGuideCandidate('Base answer.', candidates), 'Base answer. Is this a dog?');
  assert.equal(applyGuideCandidate('Base answer.', candidates, { includeZhAnchor: true }), 'Base answer. Is this a dog?，这是什么？');
  assert.equal(applyGuideCandidate('Base answer.', []), 'Base answer.');
  assert.deepEqual(normalizeDialogueScaffold({
    level: 2,
    consecutive_no_response: 2,
    consecutive_english_responses: 0,
    effective_level: 1,
    question_type: 'naming',
    degraded: true,
  }), {
    level: 2,
    consecutiveNoResponse: 2,
    consecutiveEnglishResponses: 0,
    effectiveLevel: 1,
    questionType: 'naming',
    degraded: true,
  });
  assert.equal(normalizeDialogueScaffold({ level: 2, consecutive_no_response: 2, consecutive_english_responses: 0, effective_level: 2, question_type: 'naming', degraded: true }), null);
  assert.equal(normalizeDialogueScaffold(null), null);
});
