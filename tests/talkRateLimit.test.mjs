import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../functions/worker.mjs';
import { config as talkFunctionConfig } from '../netlify/functions/talk.mjs';

const talkInput = {
  plan: {
    scenario: '早餐时间',
    sentences: [{ en: 'Hello there.', zh: '你好。', isNew: true }],
    coreWords: [],
  },
  history: [],
  childUtterance: '',
  state: 'model',
};

function request() {
  return new Request('https://example.com/functions/v1/app/talk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.8' },
    body: JSON.stringify(talkInput),
  });
}

test('talk permits sixty requests in one window and returns a retryable 429 afterwards', async () => {
  assert.deepEqual(talkFunctionConfig.rateLimit, { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] });
  let calls = 0;
  const env = {
    YAYA_TALK_LIMITER: { limit: async () => ({ success: ++calls <= 60 }) },
  };
  for (let index = 0; index < 60; index += 1) {
    const response = await worker.fetch(request(), env);
    assert.notEqual(response.status, 429, `request ${index + 1} was throttled`);
  }
  const limited = await worker.fetch(request(), env);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  assert.deepEqual(await limited.json(), {
    error: '操作有点频繁，请陪宝贝休息一分钟再试。',
    retryAfter: 60,
  });
});
