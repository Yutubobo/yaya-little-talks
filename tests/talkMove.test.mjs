import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TALK_MOVES,
  TALK_MOVE_RULES,
  buildTalkRequest,
  fallbackTalk,
  normalizeTalk,
  validateTalkInput,
  validateTalkSentence,
} from '../shared/dialogue.mjs';
import { isTalkResult, resolveTalkMove, talkOutcome } from '../src/lib/talkMove.ts';

const plan = {
  scenario: '早餐时间',
  sentences: [
    { en: 'More milk.', zh: '再喝点奶。', isNew: true },
    { en: 'Big ball.', zh: '大球。', isNew: false },
  ],
  coreWords: [{ en: 'milk', zh: '牛奶' }],
};

function prompt(extra = {}) {
  const input = validateTalkInput({ plan, history: [], childUtterance: '', state: 'model', ...extra });
  return buildTalkRequest(input).messages[0].content;
}

function talk(value) {
  return normalizeTalk(JSON.stringify(value));
}

test('the move enum is the eight teacher actions and normalizeTalk rejects anything else', () => {
  assert.deepEqual(TALK_MOVES, ['ack', 'model', 'recast', 'expand', 'action', 'next', 'wait', 'end']);
  assert.ok(TALK_MOVE_RULES.every((rule) => prompt().includes(rule)));

  for (const [move, state] of [['ack', 'model'], ['model', 'model'], ['recast', 'recast'], ['expand', 'model'], ['action', 'model'], ['next', 'next']]) {
    assert.deepEqual(
      talk({ move, en: 'More milk.', zh: '再喝点奶。' }),
      { move, en: 'More milk.', zh: '再喝点奶。', state },
      move,
    );
  }

  for (const value of [
    { en: 'More milk.', zh: '再喝点奶。', state: 'model' },
    { move: 'praise', en: 'More milk.', zh: '再喝点奶。' },
    { move: '', en: 'More milk.', zh: '再喝点奶。' },
    { move: 42, en: 'More milk.', zh: '再喝点奶。' },
  ]) {
    assert.throws(() => talk(value), /没有返回合规的动作/);
  }
});

test('two-part sentences and commas pass so the model can acknowledge before modelling', () => {
  for (const en of ['Yes! Ball.', 'Look, a ball.', 'Okay, more milk.', 'Mommy! Yes, mommy.', 'Ball. Big ball.']) {
    assert.equal(validateTalkSentence(en, 'ack'), true, en);
  }
  assert.deepEqual(
    talk({ move: 'ack', en: 'Mommy! Yes, mommy.', zh: '妈妈！对，是妈妈。' }),
    { move: 'ack', en: 'Mommy! Yes, mommy.', zh: '妈妈！对，是妈妈。', state: 'model' },
  );

  for (const en of ['Hello! More milk! More milk.', 'More 牛奶.', 'Two 2 balls.', 'More milk..', '- More milk.']) {
    assert.equal(validateTalkSentence(en, 'model'), false, en);
  }
});

test('every question is rejected in this phase', () => {
  assert.equal(validateTalkSentence('What is this?', 'model'), false);
  assert.equal(validateTalkSentence('More milk?', 'model'), false);
  assert.equal(validateTalkSentence('Ball? Yes!', 'ack'), false);
  assert.throws(() => talk({ move: 'model', en: 'What is this?', zh: '这是什么？' }), /没有返回合规的一句话/);
});

test('spoken moves stay within six english words while wait and end are exempt', () => {
  assert.equal(validateTalkSentence('One two three four five six.', 'model'), true);
  assert.equal(validateTalkSentence('One two three four five six seven.', 'model'), false);
  assert.equal(validateTalkSentence('Yes! One two three four five.', 'ack'), true, '两小段合计不超过 6 个词');
  assert.equal(validateTalkSentence('Yes! One two three four five six.', 'ack'), false);
  assert.equal(validateTalkSentence('One two three four five six seven.', 'wait'), true);
  assert.equal(validateTalkSentence('One two three four five six seven.', 'end'), true);
  assert.throws(() => talk({ move: 'model', en: 'One two three four five six seven.', zh: '太长了。' }), /没有返回合规的一句话/);
});

test('a turn where the child spoke asks the model to catch the child first and drops the card-only rules', () => {
  const spoken = prompt({ childUtterance: '妈妈' });
  assert.match(spoken, /先接住/);
  assert.match(spoken, /第一优先级是先接住/);
  assert.match(spoken, /不要无视孩子的话去读下一张句卡/);
  assert.match(spoken, /必须从引导句候选或今日句卡（plan.sentences）里选一句/);
  assert.match(spoken, /不要自己造新句子/);
  assert.match(spoken, /每轮英文不超过 6 个词/);
  assert.match(spoken, /"move":"ack","en":"Yes! More milk\."/);
  assert.match(spoken, /"move":"expand","en":"Milk\. More milk\."/);
  assert.match(spoken, /"move":"model","en":"More milk\."/);

  const silent = prompt();
  assert.doesNotMatch(silent, /这一轮孩子说了话/);

  for (const content of [spoken, silent]) {
    assert.doesNotMatch(content, /只从句卡选择/);
    assert.doesNotMatch(content, /不编造/);
    assert.doesNotMatch(content, /不追加第二个句子/);
    assert.match(content, /不要夸奖膨胀，不解释决策/);
  }
});

test('wait never produces spoken text and end carries no sentence either', () => {
  assert.deepEqual(
    talk({ move: 'wait', en: 'More milk.', zh: '再喝点奶。' }),
    { move: 'wait', en: '', zh: '', state: 'wait' },
  );
  assert.deepEqual(talk({ move: 'end', en: '', zh: '' }), { move: 'end', en: '', zh: '', state: 'next' });
  assert.deepEqual(talkOutcome({ move: 'wait', en: '', zh: '', state: 'wait' }), { kind: 'wait', move: 'wait' });
  assert.deepEqual(talkOutcome({ move: 'end', en: '', zh: '', state: 'next' }), { kind: 'end', move: 'end' });
  assert.deepEqual(
    talkOutcome({ move: 'ack', en: 'Mommy! Yes, mommy.', zh: '妈妈！对，是妈妈。', state: 'model' }),
    { kind: 'speak', move: 'ack', text: 'Mommy! Yes, mommy.' },
  );
});

test('the client trusts move first and still accepts responses that only carry state', () => {
  assert.equal(isTalkResult({ move: 'ack', en: 'Ball.', zh: '球。', state: 'model' }), true);
  assert.equal(isTalkResult({ move: 'wait', en: '', zh: '', state: 'wait' }), true);
  assert.equal(isTalkResult({ en: 'More milk.', zh: '再喝点奶。', state: 'next' }), true);
  assert.equal(isTalkResult({ move: 'praise', en: 'Ball.', zh: '球。', state: 'model' }), false);
  assert.equal(isTalkResult({ move: 'model', en: '   ', zh: '球。', state: 'model' }), false);
  assert.equal(isTalkResult(null), false);

  assert.equal(resolveTalkMove({ state: 'recast' }), 'recast');
  assert.equal(resolveTalkMove({ move: 'expand', state: 'model' }), 'expand');
  assert.equal(resolveTalkMove({ move: 'toString', state: 'model' }), null);
  assert.equal(resolveTalkMove({ state: 'toString' }), null);
  assert.deepEqual(
    talkOutcome({ en: 'More milk.', zh: '再喝点奶。', state: 'next' }),
    { kind: 'speak', move: 'next', text: 'More milk.' },
  );
});

test('the sentence-card fallback reports the next move and says it is not a model decision', () => {
  assert.deepEqual(fallbackTalk(plan, []), { move: 'next', en: 'More milk.', zh: '再喝点奶。', state: 'next', fallback: true });
});
