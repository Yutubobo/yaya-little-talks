import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHandler } from '../functions/handler.mjs';
import { talkDecisionStats } from '../functions/performance.mjs';

const env = {
  DASHSCOPE_API_KEY: 'sk-talk-fallback-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-talk-fallback-test',
};
const getEnv = (name) => env[name];
const plan = {
  scenario: '早餐时间',
  sentences: [
    { en: 'Hello there.', zh: '你好。', isNew: true },
    { en: 'More milk.', zh: '再来点牛奶。', isNew: false },
  ],
  coreWords: [{ en: 'milk', zh: '牛奶' }],
};

function post(body) {
  return new Request('https://example.com/functions/v1/app/talk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const talkBody = { plan, history: [], childUtterance: '', state: 'model' };

function upstream(content) {
  return async () => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
}

test('a model decision never claims a fallback', async () => {
  const handler = createHandler(getEnv, upstream({ move: 'model', en: 'More milk.', zh: '再来点牛奶。' }));
  const response = await handler(post(talkBody));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Talk-Fallback'), null);
  assert.deepEqual(await response.json(), { move: 'model', en: 'More milk.', zh: '再来点牛奶。', state: 'model' });
});

test('an upstream 429 answers 503 with retryAfter instead of a silent sentence card', async () => {
  const handler = createHandler(getEnv, async () => new Response('{"error":"slow down"}', { status: 429, headers: { 'Retry-After': '30' } }));
  const response = await handler(post(talkBody));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('X-Talk-Fallback'), null);
  assert.equal(response.headers.get('Retry-After'), '30');
  const data = await response.json();
  assert.equal(data.retryAfter, 30);
  assert.match(data.error, /对话模型暂时不可用/);
});

test('an upstream 429 without a retry header still answers a retryable 503', async () => {
  const handler = createHandler(getEnv, async () => Response.json({ message: 'rate limited' }, { status: 429 }));
  const response = await handler(post(talkBody));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: '对话模型暂时不可用（HTTP 429）。', retryAfter: 60 });
});

test('an upstream timeout answers 503 with retryAfter', async () => {
  const handler = createHandler(getEnv, async () => { throw new DOMException('timeout', 'TimeoutError'); });
  const response = await handler(post(talkBody));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('X-Talk-Fallback'), null);
  const data = await response.json();
  assert.equal(data.retryAfter, 5);
  assert.match(data.error, /超时/);
});

test('any other upstream failure answers 502 without a sentence card', async () => {
  const cases = [
    async () => new Response('{"error":"bad gateway"}', { status: 502 }),
    async () => Response.json({ message: 'upstream failed' }, { status: 500 }),
    async () => { throw new Error('upstream down'); },
    async () => new Response('not json at all', { status: 200 }),
  ];
  for (const fetchImpl of cases) {
    const response = await createHandler(getEnv, fetchImpl)(post(talkBody));
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('X-Talk-Fallback'), null);
    const data = await response.json();
    assert.equal(typeof data.error, 'string');
    assert.equal('en' in data, false);
  }
});

test('an unusable model answer is still a marked 200 fallback', async () => {
  const cases = [
    upstream({ move: 'next', en: '', zh: '' }),
    upstream({ en: 'More milk.', zh: '再来点牛奶。', state: 'next' }),
    upstream('not json at all'),
  ];
  for (const fetchImpl of cases) {
    const response = await createHandler(getEnv, fetchImpl)(post(talkBody));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Talk-Fallback'), '1');
    const data = await response.json();
    assert.equal(data.fallback, true);
    assert.equal(data.state, 'next');
  }
});

test('a fallback in listen-only mode stays screen-free and still reports itself', async () => {
  const handler = createHandler(getEnv, upstream({ move: 'next', en: 'Look at the milk.', zh: '看看牛奶。' }));
  const response = await handler(post({
    plan: {
      scenario: '早餐时间',
      sentences: [
        { en: 'Look at the milk.', zh: '看看牛奶。', isNew: true },
        { en: 'More milk.', zh: '再来点牛奶。', isNew: false },
      ],
      coreWords: [],
    },
    history: [],
    childUtterance: '',
    state: 'model',
    listenOnly: true,
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Talk-Fallback'), '1');
  assert.deepEqual(await response.json(), { move: 'next', en: 'More milk.', zh: '再来点牛奶。', state: 'next', fallback: true });
});

test('every talk turn is counted for the admin degradation rate', async () => {
  const before = talkDecisionStats();
  await createHandler(getEnv, upstream({ move: 'model', en: 'More milk.', zh: '再来点牛奶。' }))(post(talkBody));
  await createHandler(getEnv, upstream({ move: 'nope', en: 'More milk.', zh: '再来点牛奶。' }))(post(talkBody));
  await createHandler(getEnv, async () => Response.json({ message: 'boom' }, { status: 500 }))(post(talkBody));
  const after = talkDecisionStats();
  assert.equal(after.decisions, before.decisions + 3);
  assert.equal(after.fallbacks, before.fallbacks + 2);
  assert.equal(after.upstreamFailures, before.upstreamFailures + 1);
  assert.equal(after.fallbackRate, after.fallbacks / after.decisions);
});

test('both backend entries route talk upstream failures through the shared classifier', () => {
  for (const file of ['../functions/handler.mjs', '../server/index.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(source, /requestTalkUpstream/, file);
    assert.match(source, /talkUpstreamFailure/, file);
    assert.match(source, /recordTalkDecision\('upstream'\)/, file);
    assert.doesNotMatch(source, /talk upstream failed/, file);
  }
});
