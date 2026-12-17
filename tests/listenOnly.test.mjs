import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { GUIDE_LIBRARY, createGuideSearch, guideSearch, requiresVision, screenDependent } from '../shared/guideLibrary.mjs';
import { queryGuides, validateGuideQueryInput } from '../shared/guides.mjs';
import { LISTEN_ONLY_RULE, fallbackTalk, normalizeTalk } from '../shared/dialogue.mjs';
import { LISTEN_ONLY_PAUSE_BONUS_MS, requiresVision as frontendRequiresVision } from '../src/lib/listenOnly.ts';
import { WAIT_MS, createSessionLoopState, transitionSessionLoop } from '../src/lib/sessionLoop.ts';

const ALL_QUESTION_TYPES = ['naming', 'comparing', 'action', 'imagination', 'feeling'];
const env = {
  DASHSCOPE_API_KEY: 'sk-listen-only-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-listen-only-test',
};
const getEnv = (name) => env[name];
const plan = {
  scenario: '早餐时间',
  sentences: [
    { en: 'Look at the milk.', zh: '看看牛奶。', isNew: true },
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

function talkHandler(calls, content) {
  return createHandler(getEnv, async (url, options) => {
    const payload = JSON.parse(options.body);
    calls.push({ prompt: payload.messages[0].content, input: payload.messages[1].content });
    return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
  });
}

test('listen-only mode puts the screen-free rule in the prompt and rejects a malformed flag before any upstream call', async () => {
  const calls = [];
  const handler = talkHandler(calls, { move: 'next', en: 'More milk.', zh: '再来点牛奶。' });

  const response = await handler(post({ plan, history: [], childUtterance: '', state: 'model', listenOnly: true }));
  assert.equal(response.status, 200);
  assert.match(calls[0].input, /只听模式：是/);
  assert.ok(calls[0].prompt.includes(LISTEN_ONLY_RULE));
  assert.match(calls[0].prompt, /不看屏幕/);
  assert.match(calls[0].prompt, /当前模式：不看屏幕（只听模式）/);
  assert.match(calls[0].prompt, /动作回合只能用声音可感知的动作/);

  const normal = [];
  await talkHandler(normal, { move: 'next', en: 'More milk.', zh: '再来点牛奶。' })(post({ plan, history: [], childUtterance: '', state: 'model' }));
  assert.match(normal[0].input, /只听模式：否/);
  assert.ok(normal[0].prompt.includes(LISTEN_ONLY_RULE));
  assert.doesNotMatch(normal[0].prompt, /当前模式：不看屏幕/);

  const rejected = [];
  const rejectedResponse = await talkHandler(rejected, { move: 'next', en: 'More milk.', zh: '再来点牛奶。' })(post({ plan, history: [], childUtterance: '', state: 'model', listenOnly: 'yes' }));
  assert.equal(rejectedResponse.status, 400);
  assert.match((await rejectedResponse.json()).error, /只听模式设置不正确/);
  assert.equal(rejected.length, 0);
});

test('listen-only mode never speaks a sentence that needs the screen, even when the model returns one', async () => {
  const calls = [];
  const response = await talkHandler(calls, { move: 'next', en: 'Look at the milk.', zh: '看看牛奶。' })(
    post({ plan, history: [], childUtterance: '', state: 'model', listenOnly: true }),
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(requiresVision(result.en), false);
  assert.equal(response.headers.get('X-Talk-Fallback'), '1');
  assert.deepEqual(result, { move: 'next', en: 'More milk.', zh: '再来点牛奶。', state: 'next', fallback: true });

  assert.throws(
    () => normalizeTalk(JSON.stringify({ move: 'next', en: 'Look at the milk.', zh: '看看牛奶。' }), { listenOnly: true }),
    /只听模式下不能使用需要孩子看屏幕的句子/,
  );
  assert.deepEqual(
    normalizeTalk(JSON.stringify({ move: 'next', en: 'Look at the milk.', zh: '看看牛奶。' })),
    { move: 'next', en: 'Look at the milk.', zh: '看看牛奶。', state: 'next' },
  );
});

test('the local fallback keeps vision sentences out of listen-only turns only', () => {
  assert.deepEqual(fallbackTalk(plan, [], { listenOnly: true }), { move: 'next', en: 'More milk.', zh: '再来点牛奶。', state: 'next', fallback: true });
  assert.deepEqual(fallbackTalk(plan, []), { move: 'next', en: 'Look at the milk.', zh: '看看牛奶。', state: 'next', fallback: true });
});

test('action turns never return Look!/Here! and the library keeps no vision-dependent action', () => {
  assert.ok(GUIDE_LIBRARY.filter((entry) => entry.question_type === 'action').every((entry) => !requiresVision(entry.text)));
  const actions = guideSearch({ objectLabel: 'animal', level: 3, allowedQuestionTypes: ['action'], topK: 5 });
  assert.ok(actions.length > 0);
  assert.ok(actions.every((candidate) => !requiresVision(candidate.text)));
  assert.ok(actions.every((candidate) => candidate.question_type === 'action'));

  const entries = [
    { id: 'pet-action-quiet', object: 'cat', object_category: 'animal', level: 2, question_type: 'action', text: 'Pet the cat.', zh_anchor: '摸摸猫。', tags: ['pet'] },
    { id: 'pet-action-sound', object: 'cat', object_category: 'animal', level: 2, question_type: 'action', text: 'Meow like a cat.', zh_anchor: '像小猫一样喵喵叫。', tags: ['pet'], sound: true },
    { id: 'pet-action-vision', object: 'cat', object_category: 'animal', level: 2, question_type: 'action', text: 'Look at the cat.', zh_anchor: '看看这只猫。', tags: ['pet'] },
    { id: 'pet-naming-vision', object: 'cat', object_category: 'animal', level: 2, question_type: 'naming', text: 'Here! A cat.', zh_anchor: '看，一只猫。', tags: ['pet'] },
  ];
  const search = createGuideSearch(entries);
  assert.deepEqual(
    search({ objectLabel: 'pet', level: 2, allowedQuestionTypes: ['action'], topK: 5 }).map((candidate) => candidate.id),
    ['pet-action-sound', 'pet-action-quiet'],
  );
  assert.deepEqual(
    search({ objectLabel: 'pet', level: 2, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5 }).map((candidate) => candidate.id),
    ['pet-action-sound', 'pet-action-quiet', 'pet-naming-vision'],
  );
  assert.deepEqual(
    search({ objectLabel: 'pet', level: 2, allowedQuestionTypes: ALL_QUESTION_TYPES, topK: 5, listenOnly: true }).map((candidate) => candidate.id),
    ['pet-action-sound', 'pet-action-quiet'],
  );
  assert.equal(screenDependent(entries[2]), true);
  assert.equal(screenDependent(entries[3]), false);
  assert.equal(screenDependent(entries[3], true), true);
});

test('the sound flag decides the order between scene hits of the same score', () => {
  const entries = [
    { id: 'pet-action-quiet', object: 'cat', object_category: 'animal', level: 2, question_type: 'action', text: 'Pet the cat.', zh_anchor: '摸摸猫。', tags: ['pet'] },
    { id: 'pet-action-sound', object: 'cat', object_category: 'animal', level: 2, question_type: 'action', text: 'Meow like a cat.', zh_anchor: '像小猫一样喵喵叫。', tags: ['pet'], sound: true },
  ];
  const withSound = createGuideSearch(entries)({ objectLabel: 'pet', level: 2, allowedQuestionTypes: ['action'], topK: 2 });
  const withoutSound = createGuideSearch(entries.map(({ sound, ...entry }) => entry))({ objectLabel: 'pet', level: 2, allowedQuestionTypes: ['action'], topK: 2 });
  assert.deepEqual(withSound.map((candidate) => candidate.id), ['pet-action-sound', 'pet-action-quiet']);
  assert.deepEqual(withoutSound.map((candidate) => candidate.id), ['pet-action-quiet', 'pet-action-sound']);
  assert.ok(!('sound' in withSound[0]));
});

test('listen-only retrieval drops every screen-dependent candidate', () => {
  const input = validateGuideQueryInput({ object_label: 'pet', level: 3, top_k: 5 });
  assert.equal('listen_only' in input, false);
  const normal = queryGuides(input);
  const listenOnly = queryGuides(validateGuideQueryInput({ object_label: 'pet', level: 3, top_k: 5, listen_only: true }));
  assert.ok(normal.entries.some((entry) => requiresVision(entry.text)));
  assert.ok(listenOnly.entries.length > 0);
  assert.ok(listenOnly.entries.every((entry) => !requiresVision(entry.text)));
  assert.equal(normal.scores.length, normal.entries.length);
  assert.equal(listenOnly.scores.length, listenOnly.entries.length);
  assert.throws(() => validateGuideQueryInput({ object_label: 'dog', listen_only: 'yes' }), /只听模式设置不正确/);
});

test('listen-only mode adds one second to every pause without changing the default rhythm', () => {
  assert.equal(LISTEN_ONLY_PAUSE_BONUS_MS, 1_000);
  const started = transitionSessionLoop(createSessionLoopState({ pauseBonusMs: LISTEN_ONLY_PAUSE_BONUS_MS }), { type: 'start', now: 0 }).state;
  const waiting = transitionSessionLoop(started, { type: 'speechFinished', now: 1_000 });
  assert.deepEqual(waiting.action, { type: 'wait', delayMs: WAIT_MS + LISTEN_ONLY_PAUSE_BONUS_MS });
  const interrupted = transitionSessionLoop(waiting.state, { type: 'childSpeechStarted', now: 2_000 });
  assert.equal(interrupted.state.waitRemainingMs, WAIT_MS + LISTEN_ONLY_PAUSE_BONUS_MS);

  const plain = transitionSessionLoop(createSessionLoopState(), { type: 'start', now: 0 }).state;
  assert.deepEqual(transitionSessionLoop(plain, { type: 'speechFinished', now: 1_000 }).action, { type: 'wait', delayMs: WAIT_MS });
});

test('the browser copy of the vision check matches the shared one', () => {
  const samples = [
    ...GUIDE_LIBRARY.map((entry) => entry.text),
    'Look! A dog.',
    'Here! Apple.',
    'This one.',
    'Clap!',
    'Knock, knock.',
    'Shake it.',
    'Ring, ring.',
    'Open it.',
    'More milk.',
  ];
  for (const sample of samples) {
    assert.equal(frontendRequiresVision(sample), requiresVision(sample), sample);
  }
  assert.equal(frontendRequiresVision(null), false);
  assert.equal(frontendRequiresVision(42), false);
});
