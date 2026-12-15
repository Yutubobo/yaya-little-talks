import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_OBJECTS, findObjectKnowledge } from '../src/lib/objectLibrary.ts';

const REQUIRED_CHINESE = [
  '水', '牛奶', '勺子', '碗', '鞋子', '帽子', '球', '书', '门', '床',
  '灯', '狗', '猫', '汽车', '苹果', '香蕉', '面包', '鸡蛋', '杯子', '毛巾',
  '牙刷', '玩具', '妈妈', '爸爸', '抱抱', '睡觉', '洗澡', '开心', '再见', '谢谢',
];

function normalize(value) {
  return value.trim().toLowerCase().replace(/[。！？!?.,，]/g, '');
}

test('object library covers all 30 high-frequency concepts with complete teaching fields', () => {
  assert.equal(BUILTIN_OBJECTS.length, 30);
  assert.deepEqual(new Set(BUILTIN_OBJECTS.map((item) => item.chinese)), new Set(REQUIRED_CHINESE));
  assert.equal(new Set(BUILTIN_OBJECTS.map((item) => item.id)).size, 30);
  for (const item of BUILTIN_OBJECTS) {
    for (const field of ['id', 'english', 'chinese', 'phonetic', 'category', 'example', 'exampleChinese']) {
      assert.equal(typeof item[field], 'string', `${item.id} ${field}`);
      assert.ok(item[field].trim(), `${item.id} ${field}`);
    }
    assert.ok(Array.isArray(item.aliases) && item.aliases.length > 0, item.id);
    assert.ok(Array.isArray(item.facts) && item.facts.length > 0, item.id);
    assert.ok(Array.isArray(item.prompts) && item.prompts.length > 0, item.id);
    assert.ok(item.facts.every((fact) => /[\u4e00-\u9fff]/.test(fact)), item.id);
  }
});

test('aliases are unique within each entry and cannot resolve to two different entries', () => {
  const owners = new Map();
  for (const item of BUILTIN_OBJECTS) {
    const aliases = item.aliases.map(normalize);
    assert.equal(new Set(aliases).size, aliases.length, `${item.id} has duplicate aliases`);
    for (const value of [item.id, item.english, item.chinese, ...item.aliases]) {
      const alias = normalize(value);
      assert.ok(alias, `${item.id} has an empty alias`);
      const owner = owners.get(alias);
      assert.ok(!owner || owner === item.id, `${alias} belongs to both ${owner} and ${item.id}`);
      owners.set(alias, item.id);
    }
  }
});

test('object prompts are short direct phrases rather than questions requiring an answer', () => {
  for (const item of BUILTIN_OBJECTS) {
    for (const prompt of item.prompts) {
      assert.doesNotMatch(prompt, /[?？]/, `${item.id}: ${prompt}`);
      assert.doesNotMatch(prompt, /^\s*(?:what|where|when|why|who|how|can you|could you|do you|are you|is it)\b/i, `${item.id}: ${prompt}`);
      const words = prompt.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) || [];
      assert.ok(words.length > 0 && words.length <= 3, `${item.id}: ${prompt}`);
      assert.match(prompt, /[\u4e00-\u9fff]/);
    }
  }
});

test('new aliases use the existing exact and longest-match lookup behavior', () => {
  assert.equal(findObjectKnowledge('小勺')?.id, 'spoon');
  assert.equal(findObjectKnowledge('请拿小牙刷。')?.id, 'toothbrush');
  assert.equal(findObjectKnowledge('妈咪')?.id, 'mommy');
  assert.equal(findObjectKnowledge('拜拜')?.id, 'bye');
  assert.equal(findObjectKnowledge('thanks')?.id, 'thank-you');
});
