import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlanRequest, buildTalkRequest, validatePlanInput, validateTalkInput } from '../shared/dialogue.mjs';

const plan = {
  scenario: '早餐时间',
  sentences: [
    { en: 'More milk.', zh: '再喝点奶。', isNew: true },
    { en: 'Big ball.', zh: '大球。', isNew: false },
  ],
  coreWords: [{ en: 'milk', zh: '牛奶' }],
};

const PLAN_FIELDS = [
  '今日日期（date）',
  '孩子月龄（ageMonths）',
  '最近学过的句子（recentSentences）',
  '本周主题（themes）',
  '可选句子（sentenceCandidates）',
];

const TALK_FIELDS = [
  '今日句卡 scenario',
  '可选句子（plan.sentences）',
  '今日句卡核心词（plan.coreWords）',
  '对话历史（history，最近 10 条，孩子在前）',
  '孩子刚刚说的话（childUtterance）',
  '当前需要做的动作（state）',
  '当前看到的物体（objectLabel）',
  '孩子月龄（ageMonths）',
  '连续无回应次数（scaffold.consecutive_no_response）',
  '上一句（lastSentence）',
  '这一句已经重述的次数（recastCount）',
  '孩子最近说的英文词（recentChildWords）',
  '上一轮用过的承接词（lastAckWord）',
  '只听模式（listenOnly）',
];

test('the planner prompt explains every input field and sends labelled text instead of raw JSON', () => {
  const input = validatePlanInput({
    ageMonths: 23,
    date: '2026-12-18',
    recentSentences: ['I like milk.'],
    themes: ['洗澡'],
    sentenceCandidates: [
      { id: 'unit-1', en: 'More milk.', zh: '再喝点奶。', isNew: true },
      { id: 'unit-2', en: 'Time to eat.', zh: '吃饭时间到。', isNew: false },
    ],
  });
  const [system, user] = buildPlanRequest(input).messages;

  assert.match(system.content, /输入字段说明（用户消息按“字段名：内容”逐行给出，不是 JSON）/);
  for (const field of PLAN_FIELDS) assert.ok(system.content.includes(field), field);

  assert.match(user.content, /^今日日期：2026-12-18/);
  assert.match(user.content, /孩子月龄：23/);
  assert.match(user.content, /最近学过的句子：1\. I like milk\./);
  assert.match(user.content, /本周主题：1\. 洗澡（家长手写主题）/);
  assert.match(user.content, /可选句子：1\. More milk\.（再喝点奶。）\[新句\] 2\. Time to eat\.（吃饭时间到。）\[复习\]/);
  assert.throws(() => JSON.parse(user.content));
});

test('the talker prompt explains every input field and sends labelled text instead of raw JSON', () => {
  const input = validateTalkInput({
    plan,
    history: [{ role: 'child', text: '球' }, { role: 'assistant', text: 'Big ball.', zh: '大球。' }],
    childUtterance: '妈妈',
    state: 'model',
    objectLabel: 'dog',
    ageMonths: 23,
    scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 },
    lastSentence: { en: 'Big ball.', zh: '大球。' },
    recastCount: 1,
    recentChildWords: ['ball'],
    lastAckWord: 'yes',
    listenOnly: true,
  });
  const [system, user] = buildTalkRequest(input).messages;

  assert.match(system.content, /输入字段说明（用户消息按“字段名：内容”逐行给出，不是 JSON）/);
  for (const field of TALK_FIELDS) assert.ok(system.content.includes(field), field);

  assert.match(user.content, /^今日句卡 scenario：早餐时间/);
  assert.match(user.content, /可选句子：1\. More milk\.（再喝点奶。）\[新句\] 2\. Big ball\.（大球。）\[复习\]/);
  assert.match(user.content, /今日句卡核心词：1\. milk（牛奶）/);
  assert.match(user.content, /对话历史（最近 10 条，孩子在前）：1\. 孩子：球 2\. 芽芽：Big ball\.（大球。）/);
  assert.match(user.content, /孩子刚刚说的话：妈妈/);
  assert.match(user.content, /当前需要做的动作：model/);
  assert.match(user.content, /当前看到的物体：dog/);
  assert.match(user.content, /孩子月龄：23/);
  assert.match(user.content, /连续无回应次数：2/);
  assert.match(user.content, /上一句：Big ball\.（大球。）/);
  assert.match(user.content, /这一句已经重述的次数：1/);
  assert.match(user.content, /孩子最近说的英文词：ball/);
  assert.match(user.content, /上一轮用过的承接词：yes/);
  assert.match(user.content, /只听模式：是/);
  assert.throws(() => JSON.parse(user.content));
});

test('a silent turn says the child did not speak and empty context keeps its placeholders', () => {
  const input = validateTalkInput({ plan, history: [], childUtterance: '', state: 'model' });
  const user = buildTalkRequest(input).messages[1].content;

  assert.match(user, /对话历史（最近 10 条，孩子在前）：（无）/);
  assert.match(user, /孩子刚刚说的话：（空表示孩子没有说话）/);
  assert.match(user, /当前看到的物体：（空表示没有）/);
  assert.match(user, /连续无回应次数：0/);
  assert.match(user, /上一句：（无）/);
  assert.match(user, /这一句已经重述的次数：0/);
  assert.match(user, /孩子最近说的英文词：（无）/);
  assert.match(user, /上一轮用过的承接词：（无）/);
  assert.match(user, /只听模式：否/);
});

test('the talk history keeps the Chinese of what was said so English and Chinese stay aligned', () => {
  const input = validateTalkInput({
    plan,
    history: [
      { role: 'child', text: '球' },
      { role: 'assistant', text: 'Big ball.', zh: '大球。' },
      { role: 'assistant', text: 'More milk.' },
    ],
    childUtterance: '',
    state: 'model',
  });

  assert.deepEqual(input.history, [
    { role: 'child', text: '球' },
    { role: 'assistant', text: 'Big ball.', zh: '大球。' },
    { role: 'assistant', text: 'More milk.' },
  ]);
  assert.match(
    buildTalkRequest(input).messages[1].content,
    /对话历史（最近 10 条，孩子在前）：1\. 孩子：球 2\. 芽芽：Big ball\.（大球。） 3\. 芽芽：More milk\./,
  );
});

test('only the ten most recent history turns reach the prompt', () => {
  const history = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 === 0 ? 'child' : 'assistant',
    text: `Turn ${index}.`,
    ...(index % 2 === 0 ? {} : { zh: `第 ${index} 句。` }),
  }));
  const input = validateTalkInput({ plan, history, childUtterance: '', state: 'model' });
  const rendered = buildTalkRequest(input).messages[1].content;

  assert.equal(rendered.includes('Turn 9.'), false);
  assert.match(rendered, /对话历史（最近 10 条，孩子在前）：1\. 孩子：Turn 10\./);
  assert.match(rendered, /10\. 芽芽：Turn 19\.（第 19 句。）/);
});
