import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { TALK_CONTEXT_RULES, normalizeTalk } from '../shared/dialogue.mjs';
import { createSessionLoopState, SESSION_END_TEXT, SESSION_END_TRANSLATION, transitionSessionLoop } from '../src/lib/sessionLoop.ts';

const env = {
  DASHSCOPE_API_KEY: 'sk-talk-context-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-talk-context-test',
};
const getEnv = (name) => env[name];
const plan = {
  scenario: '早餐时间',
  sentences: [
    { en: 'Hello there.', zh: '你好。', isNew: true },
    { en: 'I like apples.', zh: '我喜欢苹果。', isNew: false },
  ],
  coreWords: [{ en: 'apple', zh: '苹果' }],
};

function post(body) {
  return new Request('https://example.com/functions/v1/app/talk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function talkHandler(calls) {
  return createHandler(getEnv, async (url, options) => {
    const payload = JSON.parse(options.body);
    calls.push({
      url: String(url),
      prompt: payload.messages[0].content,
      input: payload.messages[1].content,
    });
    return Response.json({ choices: [{ message: { content: JSON.stringify({ move: 'next', en: 'I like apples.', zh: '我喜欢苹果。' }) } }] });
  });
}

async function talk(body) {
  const calls = [];
  const response = await talkHandler(calls)(post({ plan, history: [], childUtterance: '', state: 'model', ...body }));
  return { response, call: calls[0] };
}

test('the talk request carries the previous sentence, recast count, child words and last ack word', async () => {
  const { response, call } = await talk({
    history: [{ role: 'assistant', text: 'Hello there.' }],
    childUtterance: 'ball',
    lastSentence: { en: 'Hello there.', zh: '你好。' },
    recastCount: 2,
    recentChildWords: ['ball', 'milk'],
    lastAckWord: 'yes',
  });
  assert.equal(response.status, 200);
  assert.match(call.input, /上一句：Hello there\.（你好。）/);
  assert.match(call.input, /这一句已经重述的次数：2/);
  assert.match(call.input, /孩子最近说的英文词：ball、milk/);
  assert.match(call.input, /上一轮用过的承接词：yes/);
  assert.ok(TALK_CONTEXT_RULES.every((rule) => call.prompt.includes(rule)));
});

test('the prompt forbids repeating the previous sentence and stops recasting the same one after two tries', async () => {
  const { call } = await talk({ recastCount: 2, lastSentence: { en: 'Hello there.', zh: '你好。' } });
  assert.match(call.prompt, /不要重复上一句，除非 move 是 recast/);
  assert.match(call.prompt, /recastCount ≥ 2 时必须换到今日句卡的下一句，move 用 next/);
  assert.match(call.prompt, /不得再重述同一句/);
  assert.match(call.input, /这一句已经重述的次数：2/);
});

test('a Chinese utterance asks for a Chinese acknowledgement instead of a full translation', async () => {
  const { call } = await talk({ childUtterance: '要水' });
  assert.match(call.input, /孩子刚刚说的话：要水/);
  assert.match(call.prompt, /孩子说中文时，zh 先写一句中文回应接住意思/);
  assert.match(call.prompt, /en 仍要从候选或今日句卡里选一句，不要把整句翻译成英文/);
});

test('the opening turn asks for a greeting plus an immediate model and accepts the two-part sentence', async () => {
  const { call } = await talk({ state: 'model' });
  assert.match(call.input, /上一句：（无）/);
  assert.match(call.prompt, /会话第一轮（history 为空且没有 lastSentence）必须先打招呼再立刻示范/);
  assert.match(call.prompt, /Hello! Hello there\./);
  assert.match(call.prompt, /不要只读句卡/);

  assert.deepEqual(
    normalizeTalk(JSON.stringify({ move: 'model', en: 'Hello! More milk.', zh: '你好！再来点牛奶。' })),
    { move: 'model', en: 'Hello! More milk.', zh: '你好！再来点牛奶。', state: 'model' },
  );
  assert.throws(
    () => normalizeTalk(JSON.stringify({ move: 'model', en: 'Hello! More milk! More milk.', zh: '太长了。' })),
    /合规/,
  );
});

test('following the child keeps the repeated word and rotates the ack word', async () => {
  const { call } = await talk({
    history: [{ role: 'child', text: 'dog' }, { role: 'assistant', text: 'Yes! Dog.' }],
    childUtterance: 'dog',
    recentChildWords: ['dog'],
    lastAckWord: 'yes',
  });
  assert.match(call.prompt, /孩子连续两次说同一个词时，顺着这个词回应/);
  assert.match(call.prompt, /不要换句卡/);
  assert.match(call.prompt, /不要连续两轮用同一个承接词/);
  assert.match(call.input, /上一轮用过的承接词：yes/);
});

test('the session end copy stays fixed in English and Chinese', () => {
  assert.equal(SESSION_END_TEXT, 'Bye-bye! See you tomorrow.');
  assert.equal(SESSION_END_TRANSLATION, '拜拜，明天见。');
  const started = transitionSessionLoop(createSessionLoopState(), { type: 'start', now: 0, maxMs: 1_000 }).state;
  assert.deepEqual(transitionSessionLoop(started, { type: 'sessionExpired', now: 1_000 }).action, { type: 'end', text: SESSION_END_TEXT });
});

test('missing context fields keep safe defaults and repeated child words are de-duplicated', async () => {
  const { call } = await talk({ recentChildWords: ['Ball', 'ball', 'milk'] });
  assert.match(call.input, /上一句：（无）/);
  assert.match(call.input, /这一句已经重述的次数：0/);
  assert.match(call.input, /孩子最近说的英文词：ball、milk/);
  assert.match(call.input, /上一轮用过的承接词：（无）/);
});

test('malformed context fields are rejected before any upstream call', async () => {
  const calls = [];
  const handler = talkHandler(calls);
  for (const [body, message] of [
    [{ lastSentence: { en: 'Hello there.' } }, /上一句格式不正确/],
    [{ recastCount: -1 }, /重述次数不正确/],
    [{ recastCount: 1.5 }, /重述次数不正确/],
    [{ recentChildWords: ['苹果'] }, /孩子最近说的词格式不正确/],
    [{ recentChildWords: ['ball', 'milk', 'dog', 'cat'] }, /孩子最近说的词格式不正确/],
    [{ lastAckWord: 'Yes!' }, /承接词格式不正确/],
  ]) {
    const response = await handler(post({ plan, history: [], childUtterance: '', state: 'model', ...body }));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, message);
  }
  assert.equal(calls.length, 0);
});
