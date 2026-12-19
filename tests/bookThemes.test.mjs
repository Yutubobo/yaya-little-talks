import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlanRequest, normalizePlan, validatePlanInput } from '../shared/dialogue.mjs';
import { getOrCreatePlan } from '../src/lib/dailyPlan.ts';
import { DEFAULT_SETTINGS } from '../src/lib/data.ts';
import { loadTutorSettings, saveTutorSettings } from '../src/lib/persona.ts';

function memoryStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
}

function input(themes) {
  return { ageMonths: 23, date: '2026-12-15', recentSentences: [], ...(themes === undefined ? {} : { themes }) };
}

test('Brown Bear planning accepts only curated book phrases and keeps the weekly theme on the card', async () => {
  let requestBody;
  const plan = await getOrCreatePlan('2026-12-15', {
    storage: null,
    themes: ['Brown Bear'],
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return Response.json({
        scenario: 'Brown Bear',
        sentences: [
          { en: 'I see a dog.', zh: '我看见一只狗。', isNew: true },
          { en: 'I see a dragon.', zh: '我看见一条龙。', isNew: true },
        ],
        coreWords: [{ en: 'dog', zh: '狗' }],
      });
    },
  });
  assert.deepEqual(requestBody.themes, ['Brown Bear']);
  assert.equal('sentenceCandidates' in requestBody, false);
  assert.deepEqual(plan.themes, ['Brown Bear']);
  assert.deepEqual(plan.sentences, [{ id: 'book-brown-bear-1', en: 'I see a dog.', zh: '我看见一只狗。', isNew: true, usedCount: 0 }]);
});

test('empty themes preserve the legacy request while custom and unknown themes stay explicit topics', async () => {
  let emptyBody;
  await getOrCreatePlan('2026-12-15', {
    storage: null,
    themes: [],
    fetchImpl: async (_url, init) => {
      emptyBody = JSON.parse(init.body);
      return Response.json({ scenario: '吃饭', sentences: [{ en: 'Time to eat.', zh: '吃饭时间到。', isNew: true }], coreWords: [] });
    },
  });
  assert.equal('themes' in emptyBody, false);

  for (const theme of ['洗澡', 'An Unlisted Book']) {
    const validated = validatePlanInput(input([theme]));
    assert.equal(validated.themes[0].kind, 'custom');
    assert.equal(validated.themes[0].theme, theme);
    assert.deepEqual(validated.themes[0].patterns, []);
    const request = buildPlanRequest(validated);
    assert.match(request.messages[0].content, /不得把它称为书名/);
    assert.match(request.messages[0].content, /不得编造或引用未提供的书/);
    assert.equal(JSON.parse(request.messages[1].content).themes[0].theme, theme);
  }
  assert.equal(validatePlanInput(input([])).themes, undefined);
  assert.throws(() => validatePlanInput(input(['a', 'b', 'c', 'd'])), /本周主题格式不正确/);
});

test('Brown Bear endpoint normalization drops invented book sentences', () => {
  const validated = validatePlanInput(input(['brown-bear']));
  const request = buildPlanRequest(validated);
  assert.match(request.messages[0].content, /内置绘本只使用 themes 中提供的 patterns/);
  assert.ok(validated.sentenceCandidates.some((item) => item.en === 'I see a dog.'));
  assert.equal(validated.sentenceCandidates.some((item) => item.en === 'What do you see?'), false, '23 个月不使用 wh 问句');
  const normalized = normalizePlan(JSON.stringify({
    scenario: '动物',
    sentences: [
      { en: 'I see a dog.', zh: '我看见一只狗。', isNew: false },
      { en: 'I see a wizard.', zh: '我看见巫师。', isNew: true },
    ],
    coreWords: [],
  }), validated);
  assert.deepEqual(normalized.sentences, [{ id: 'book-brown-bear-1', en: 'I see a dog.', zh: '我看见一只狗。', isNew: true }]);
});

test('weekly themes migrate from old settings and persist at most three entries', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadTutorSettings(storage).weeklyThemes, []);
  assert.equal(saveTutorSettings({ ...DEFAULT_SETTINGS, weeklyThemes: [' Brown Bear ', '洗澡', '', 'Dear Zoo', 'Goodnight Gorilla'] }, storage), true);
  assert.deepEqual(loadTutorSettings(storage).weeklyThemes, ['Brown Bear', '洗澡', 'Dear Zoo']);
});
