import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createHandler } from '../functions/handler.mjs';
import worker from '../functions/worker.mjs';
import { config as guidesFunctionConfig } from '../netlify/functions/guides.mjs';
import {
  COURSE_OBJECTS,
  GUIDE_LIBRARY,
  countEnglishWords,
  createGuideSearch,
  guideSearch,
  normalizeGuideLabel,
  requiresChildAnswer,
  validateGuideLibrary,
} from '../shared/guideLibrary.mjs';
import { emptyGuideResult, normalizeGuideResult, queryGuides, validateGuideQueryInput } from '../shared/guides.mjs';
import { applyGuideCandidate, extractObjectLabel, normalizeDialogueScaffold, normalizeGuideCandidates } from '../src/lib/rag.ts';

const ALL_QUESTION_TYPES = ['naming', 'comparing', 'action', 'imagination', 'feeling'];
const LEVEL_THREE_ONLY_TYPES = ['comparing', 'imagination', 'feeling'];

function cloneGuideLibrary() {
  return GUIDE_LIBRARY.map((item) => ({ ...item, tags: [...item.tags] }));
}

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

test('guide search scores alias hits, tags, and category fallback', () => {
  const aliasHits = guideSearch({ objectLabel: 'dog', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 });
  assert.ok(aliasHits.length > 0);
  assert.ok(aliasHits.every((candidate) => candidate.score === 1));
  assert.ok(aliasHits.every((candidate) => candidate.id.startsWith('dog-')));

  const tagHits = guideSearch({ objectLabel: 'pet', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 });
  assert.ok(tagHits.length > 0);
  assert.ok(tagHits.every((candidate) => candidate.score === 0.8));

  const categoryHits = guideSearch({ objectLabel: 'animal', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 });
  assert.ok(categoryHits.length > 0);
  assert.ok(categoryHits.every((candidate) => candidate.object_category === 'animal' && candidate.score >= 0.5));
  assert.ok(categoryHits.some((candidate) => candidate.score === 0.5));
  const scores = categoryHits.map((candidate) => candidate.score);
  assert.deepEqual([...scores].sort((left, right) => right - left), scores);
  assert.equal(guideSearch({ objectLabel: 'animal', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 2 }).length, 2);
});

test('guide search normalizes case, plurals, hyphens, and underscores', () => {
  assert.equal(normalizeGuideLabel('  Toy_Balls '), 'toy ball');
  assert.equal(normalizeGuideLabel('DOGS'), 'dog');
  assert.equal(normalizeGuideLabel('Puppies'), 'puppy');
  const expected = guideSearch({ objectLabel: 'dog', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 }).map((candidate) => candidate.id);
  for (const label of ['DOGS', '  Dogs  ', 'dog', 'Puppy']) {
    assert.deepEqual(
      guideSearch({ objectLabel: label, level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 }).map((candidate) => candidate.id),
      expected,
    );
  }
  const multiWord = guideSearch({ objectLabel: 'Toy-Ball', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 1 });
  assert.equal(multiWord.length, 1);
  assert.equal(multiWord[0].score, 1);
  assert.ok(multiWord[0].id.startsWith('ball-'));
});

test('guide search drops sub-threshold labels and returns nothing for an empty library', () => {
  assert.deepEqual(guideSearch({ objectLabel: 'spaceship', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 }), []);
  assert.deepEqual(guideSearch({ objectLabel: '   ', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 }), []);
  const empty = createGuideSearch([]);
  assert.deepEqual(empty({ objectLabel: 'dog', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 }), []);
  const unrelated = createGuideSearch([{ ...entry, object_category: 'object', tags: ['toy'], aliases: ['ball'] }]);
  assert.deepEqual(unrelated({ objectLabel: 'dog', level: 3, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 }), []);
});

test('guide search filters by level and allowed question types', () => {
  const levelOne = guideSearch({ objectLabel: 'dog', level: 1, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 });
  assert.ok(levelOne.length > 0);
  assert.ok(levelOne.every((candidate) => candidate.level <= 1));
  assert.equal(levelOne.some((candidate) => candidate.id === 'dog-3-comparing-1'), false);

  const namingOnly = guideSearch({ objectLabel: 'dog', level: 3, allowedQuestionTypes: ['naming'], topK: 5 });
  assert.ok(namingOnly.length > 0);
  assert.ok(namingOnly.every((candidate) => candidate.question_type === 'naming'));
  assert.ok(namingOnly.every((candidate) => (
    typeof candidate.id === 'string'
    && typeof candidate.text === 'string'
    && typeof candidate.score === 'number'
    && Number.isInteger(candidate.level)
    && 'zh_anchor' in candidate
  )));
  assert.deepEqual(guideSearch({ objectLabel: 'dog', level: 3, allowedQuestionTypes: [], topK: 5 }), []);
});

test('guide library passes validation and covers the course objects', () => {
  assert.deepEqual(validateGuideLibrary(), []);
  assert.ok(COURSE_OBJECTS.length >= 30 && COURSE_OBJECTS.length <= 40);
  assert.ok(GUIDE_LIBRARY.length >= 150 && GUIDE_LIBRARY.length <= 300);
  const perObject = new Map();
  for (const item of GUIDE_LIBRARY) perObject.set(item.object, (perObject.get(item.object) ?? 0) + 1);
  assert.equal(perObject.size, COURSE_OBJECTS.length);
  for (const [key, count] of perObject) assert.ok(count >= 3 && count <= 6, `${key}: ${count}`);
});

test('guide library validation blocks malformed entries', () => {
  const expectError = (mutate, pattern) => {
    const library = cloneGuideLibrary();
    mutate(library);
    const errors = validateGuideLibrary(library);
    assert.ok(errors.some((message) => pattern.test(message)), errors.join('\n'));
  };
  expectError((library) => { library[1].id = library[0].id; }, /id 重复/);
  expectError((library) => { library[0].text = 'Look at the big dog.'; }, /句长/);
  expectError((library) => { library[2].text = 'What is this?'; }, /需要孩子作答/);
  expectError((library) => { library[2].text = 'Why is the dog here?'; }, /需要孩子作答/);
  expectError((library) => { library[2].text = 'How is the dog?'; }, /需要孩子作答/);
  expectError((library) => { library[2].text = 'Which dog is big?'; }, /需要孩子作答/);
  expectError((library) => { library[0].object = 'dragon'; }, /不在课程词表内/);
  expectError((library) => { library[0].zh_anchor = '  '; }, /zh_anchor/);
  expectError((library) => { library[2].question_type = 'comparing'; }, /只能出现在 level 3/);
  expectError((library) => { library[0].tags = 'dog'; }, /tags/);
  expectError((library) => {
    for (let removed = 0; removed < 3; removed += 1) {
      library.splice(library.findIndex((item) => item.object === 'dog'), 1);
    }
  }, /物品 dog 只有 2 条/);
  assert.ok(validateGuideLibrary(GUIDE_LIBRARY.slice(0, 5)).some((message) => /词表共 5 条/.test(message)));

  const pointing = cloneGuideLibrary();
  pointing[2].text = 'Which one is big?';
  assert.deepEqual(validateGuideLibrary(pointing), []);
});

test('level 1 and 2 guide sentences never ask the child to answer', () => {
  const early = GUIDE_LIBRARY.filter((item) => item.level <= 2);
  assert.ok(early.length > 0);
  assert.deepEqual(early.filter((item) => requiresChildAnswer(item.text)), []);
  assert.ok(early.every((item) => !LEVEL_THREE_ONLY_TYPES.includes(item.question_type)));
  for (const item of early) {
    const words = countEnglishWords(item.text);
    assert.ok(words >= 1 && words <= (item.level === 1 ? 3 : 5), `${item.id}: ${item.text}`);
  }
});

test('offline seed file stays in sync with the runtime guide library', () => {
  const seed = readFileSync(new URL('../rag/data/seed.jsonl', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  const categories = new Map(COURSE_OBJECTS.map((object) => [object.key, object.category]));
  assert.deepEqual(seed, GUIDE_LIBRARY.map((item) => ({ ...item, object_category: categories.get(item.object) })));
});

test('shared guide query keeps scaffold degradation and question type rules', () => {
  const plain = queryGuides(validateGuideQueryInput({ object_label: 'dog' }));
  assert.equal(plain.scaffold, undefined);
  assert.ok(plain.entries.length > 0);
  assert.ok(plain.entries.every((item) => item.level <= 2));
  assert.ok(plain.entries.every((item) => !LEVEL_THREE_ONLY_TYPES.includes(item.question_type)));

  const advanced = queryGuides(validateGuideQueryInput({ object_label: 'dog', level: 3, top_k: 5 }));
  assert.ok(advanced.entries.some((item) => item.question_type === 'comparing'));

  const degraded = queryGuides(validateGuideQueryInput({
    object_label: 'dog',
    level: 2,
    scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 },
    dialogue_events: [{ type: 'no_response' }],
  }));
  assert.deepEqual(degraded.scaffold, {
    level: 2,
    consecutive_no_response: 3,
    consecutive_english_responses: 0,
    effective_level: 1,
    question_type: 'naming',
    degraded: true,
  });
  assert.ok(degraded.entries.length > 0);
  assert.ok(degraded.entries.every((item) => item.question_type === 'naming' && item.level <= 1));

  const chineseOutput = queryGuides(validateGuideQueryInput({
    object_label: 'dog',
    level: 2,
    scaffold: { level: 2, consecutive_no_response: 1, consecutive_english_responses: 0 },
    dialogue_events: [{ type: 'child_output', text: '小狗' }],
  }));
  assert.equal(chineseOutput.scaffold.degraded, true);
  assert.equal(chineseOutput.scaffold.effective_level, 1);

  const upgraded = queryGuides(validateGuideQueryInput({
    object_label: 'dog',
    level: 2,
    scaffold: { level: 2, consecutive_no_response: 0, consecutive_english_responses: 0 },
    dialogue_events: [{ type: 'child_output', text: 'dog' }, { type: 'child_output', text: 'a dog' }],
  }));
  assert.deepEqual(upgraded.scaffold, {
    level: 3,
    consecutive_no_response: 0,
    consecutive_english_responses: 0,
    effective_level: 3,
    question_type: null,
    degraded: false,
  });
});

test('guides handler returns JS library candidates without Python or Bailian configuration', async () => {
  const handler = createHandler(() => undefined, async () => { throw new Error('guides must not call Bailian'); });
  const response = await handler(guidesRequest({ object_label: 'dog' }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.entries.length > 0);
  assert.equal(data.scores.length, data.entries.length);
  assert.equal(data.scaffold, undefined);
  assert.ok(data.entries.every((item) => typeof item.id === 'string' && typeof item.text === 'string'));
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

test('Express guides route matches handler validation and returns the same JS candidates', async (context) => {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  reservation.close();
  await once(reservation, 'close');

  const passphrase = 'family-test-passphrase-2026';
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      APP_PASSPHRASE: passphrase,
      DASHSCOPE_API_KEY: '',
      DASHSCOPE_WORKSPACE_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(() => {
    if (child.exitCode === null) child.kill();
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

  const handler = createHandler(
    (name) => (name === 'APP_PASSPHRASE' ? passphrase : undefined),
    async () => { throw new Error('guides must not call Bailian'); },
  );
  const bodies = [
    { object_label: 'dog' },
    { object_label: 'Dogs', level: 3, top_k: 5, question_type: 'naming' },
    {
      object_label: 'dog',
      scaffold: { level: 2, consecutive_no_response: 1, consecutive_english_responses: 0 },
      dialogue_events: [{ type: 'no_response' }],
    },
    { object_label: 'spaceship' },
  ];
  for (const body of bodies) {
    const expressResponse = await fetch(`${base}/api/guides`, { method: 'POST', headers, body: JSON.stringify(body) });
    const handlerResponse = await handler(guidesRequest(body, { 'X-App-Passphrase': passphrase }));
    assert.equal(expressResponse.status, 200);
    assert.equal(handlerResponse.status, 200);
    assert.deepEqual(await expressResponse.json(), await handlerResponse.json());
  }

  const accepted = await fetch(`${base}/api/guides`, {
    method: 'POST', headers, body: JSON.stringify({ object_label: 'dog' }),
  });
  const data = await accepted.json();
  assert.ok(data.entries.length > 0);
  assert.equal(data.scores.length, data.entries.length);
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
