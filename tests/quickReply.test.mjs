import test from 'node:test';
import assert from 'node:assert/strict';
import { QUICK_REPLY_TEMPLATES, buildQuickReply, extractChildEnglishWords } from '../src/lib/quickReply.ts';

function englishWordCount(text) {
  return (text.match(/[a-z]+/gi) || []).length;
}

test('child English words ignore case and punctuation and keep only the first three', () => {
  assert.deepEqual(extractChildEnglishWords('Apple!'), ['apple']);
  assert.deepEqual(extractChildEnglishWords('  MORE   milk, please. '), ['more', 'milk', 'please']);
  assert.deepEqual(extractChildEnglishWords('apple banana cherry date'), ['apple', 'banana', 'cherry']);
  assert.deepEqual(extractChildEnglishWords('Apple apple APPLE'), ['apple']);
  assert.deepEqual(extractChildEnglishWords("Daddy's car"), ["daddy's", 'car']);
  assert.deepEqual(extractChildEnglishWords('um, uh, apple'), ['apple']);
});

test('Chinese-only or unusable speech falls back to the plain template', () => {
  assert.deepEqual(extractChildEnglishWords('苹果'), []);
  assert.deepEqual(extractChildEnglishWords('嗯，啊'), []);
  assert.equal(buildQuickReply('苹果', 'natural'), QUICK_REPLY_TEMPLATES.withoutWord);
  assert.equal(buildQuickReply('嗯', 'slow'), QUICK_REPLY_TEMPLATES.withoutWord);
  assert.equal(buildQuickReply('', 'very-slow'), QUICK_REPLY_TEMPLATES.withoutWord);
});

test('the quick reply repeats the word only at slow speeds', () => {
  assert.equal(buildQuickReply('Apple!', 'natural'), 'Yes, apple!');
  assert.equal(buildQuickReply('Apple!', 'slow'), 'apple! apple.');
  assert.equal(buildQuickReply('Apple!', 'very-slow'), 'apple! apple.');
  assert.equal(buildQuickReply('apple banana', 'natural'), 'Yes, apple!');
});

test('quick reply templates ask nothing and judge nothing', () => {
  const banned = ['?', '？', 'good', 'great', 'nice', 'wow', 'correct', 'right', 'well', '棒', '对'];
  const replies = [
    ...Object.values(QUICK_REPLY_TEMPLATES),
    buildQuickReply('apple', 'natural'),
    buildQuickReply('apple', 'slow'),
    buildQuickReply('苹果', 'natural'),
  ];
  for (const reply of replies) {
    const lower = reply.toLowerCase();
    for (const word of banned) assert.equal(lower.includes(word), false, `${reply} 不应出现 ${word}`);
    assert.ok(englishWordCount(reply) <= 3, `${reply} 超过三个英文词`);
  }
});
