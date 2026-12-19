import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAILY_PLAN_STORAGE_KEY,
  getOrCreatePlan,
  loadDailyPlan,
  markSentenceUsed,
  recentDailyPlanSentences,
  saveDailyPlan,
  selectNextSentence,
} from '../src/lib/dailyPlan.ts';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

function dailyPlan(date, english = 'I like milk.', usedCount = 0) {
  return {
    date,
    scenario: '早餐时间',
    sentences: [{ id: 'sentence-1', en: english, zh: '我喜欢牛奶。', isNew: false, usedCount }],
    coreWords: [{ en: 'milk', zh: '牛奶' }],
  };
}

function planResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

test('sentence selection prefers least used review sentences and never repeats when alternatives exist', () => {
  const plan = {
    date: '2026-12-14',
    scenario: '公园',
    sentences: [
      { id: 'new', en: 'I see a bird.', zh: '我看见一只鸟。', isNew: true, usedCount: 0 },
      { id: 'review', en: 'I see a tree.', zh: '我看见一棵树。', isNew: false, usedCount: 0 },
      { id: 'later', en: 'The tree is tall.', zh: '树很高。', isNew: false, usedCount: 2 },
    ],
    coreWords: [],
  };
  const snapshot = structuredClone(plan);
  assert.equal(selectNextSentence(plan)?.id, 'review');
  assert.equal(selectNextSentence(plan, 'review')?.id, 'new');
  assert.equal(selectNextSentence({ ...plan, sentences: plan.sentences.filter((sentence) => sentence.id !== 'new') }, 'review')?.id, 'later');
  assert.deepEqual(plan, snapshot);

  const rotated = {
    ...plan,
    sentences: [
      { id: 'a', en: 'I see a tree.', zh: '我看见一棵树。', isNew: false, usedCount: 0 },
      { id: 'b', en: 'I see a bird.', zh: '我看见一只鸟。', isNew: true, usedCount: 0 },
      { id: 'c', en: 'I see flowers.', zh: '我看见花。', isNew: false, usedCount: 0 },
    ],
  };
  let current = rotated;
  let previousId = null;
  const sequence = [];
  for (let index = 0; index < 6; index += 1) {
    const sentence = selectNextSentence(current, previousId);
    assert.ok(sentence);
    assert.notEqual(sentence.id, previousId);
    sequence.push(sentence.id);
    current = markSentenceUsed(current, sentence.id, null);
    previousId = sentence.id;
  }
  assert.deepEqual(sequence, ['a', 'c', 'b', 'a', 'c', 'b']);
  assert.deepEqual(current.sentences.map((sentence) => sentence.usedCount), [2, 2, 2]);
});

test('getOrCreatePlan reuses the current day and persists actual sentence use', async () => {
  const storage = memoryStorage();
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return planResponse({
      scenario: '早餐时间',
      sentences: [
        { en: 'I like milk.', zh: '我喜欢牛奶。', isNew: false },
        { en: 'This is my cup.', zh: '这是我的杯子。', isNew: true },
      ],
      coreWords: [{ en: 'milk', zh: '牛奶' }],
    });
  };
  const options = { storage, fetchImpl, ageMonths: 42, endpoint: '/api/plan' };
  const created = await getOrCreatePlan('2026-12-14', options);
  assert.equal(created.date, '2026-12-14');
  assert.deepEqual(created.sentences.map((sentence) => sentence.id), ['sentence-1', 'sentence-2']);
  assert.deepEqual(created.sentences.map((sentence) => sentence.usedCount), [0, 0]);
  assert.deepEqual(loadDailyPlan('2026-12-14', storage), created);

  const reused = await getOrCreatePlan('2026-12-14', options);
  assert.deepEqual(reused, created);
  assert.equal(requests.length, 1);
  const used = markSentenceUsed(created, 'sentence-1', storage);
  assert.equal(used.sentences[0].usedCount, 1);
  assert.equal(created.sentences[0].usedCount, 0);
  assert.equal(loadDailyPlan('2026-12-14', storage).sentences[0].usedCount, 1);
  assert.equal((await getOrCreatePlan('2026-12-14', options)).sentences[0].usedCount, 1);
  assert.equal(requests.length, 1);
});

test('a new day summarizes only the previous three daily plans', async () => {
  const storage = memoryStorage();
  saveDailyPlan(dailyPlan('2026-12-10', 'Day ten.'), storage);
  saveDailyPlan(dailyPlan('2026-12-11', 'Day eleven.'), storage);
  saveDailyPlan(dailyPlan('2026-12-12', 'Day twelve.'), storage);
  saveDailyPlan(dailyPlan('2026-12-13', 'Day thirteen.'), storage);
  assert.deepEqual(recentDailyPlanSentences('2026-12-14', storage), ['Day thirteen.', 'Day twelve.', 'Day eleven.']);

  let requestBody;
  const created = await getOrCreatePlan('2026-12-14', {
    storage,
    ageMonths: 23,
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return planResponse({
        scenario: '收拾玩具',
        sentences: [{ en: 'Put it away.', zh: '把它收好。', isNew: true }],
        coreWords: [{ en: 'toy', zh: '玩具' }],
      });
    },
  });
  assert.deepEqual(requestBody, {
    ageMonths: 23,
    date: '2026-12-14',
    recentSentences: ['Day thirteen.', 'Day twelve.', 'Day eleven.'],
  });
  assert.equal(created.date, '2026-12-14');
  const stored = JSON.parse(storage.getItem(DAILY_PLAN_STORAGE_KEY));
  assert.deepEqual(stored.plans.map((plan) => plan.date), ['2026-12-14', '2026-12-13', '2026-12-12', '2026-12-11']);
});

test('plan creation limits new sentences to five and rejects incomplete responses', async () => {
  const storage = memoryStorage();
  storage.setItem(DAILY_PLAN_STORAGE_KEY, '{broken');
  assert.equal(loadDailyPlan('2026-12-14', storage), null);
  const plan = await getOrCreatePlan('2026-12-14', {
    storage,
    fetchImpl: async () => planResponse({
      scenario: '新的一天',
      sentences: Array.from({ length: 6 }, (_, index) => ({ en: `Sentence number ${index + 1}.`, zh: `第${index + 1}句。`, isNew: true })),
      coreWords: [],
    }),
  });
  assert.equal(plan.sentences.filter((sentence) => sentence.isNew).length, 5);
  assert.equal(plan.sentences[5].isNew, false);

  await assert.rejects(() => getOrCreatePlan('2026-12-15', {
    storage,
    fetchImpl: async () => planResponse({ scenario: '空计划', sentences: [], coreWords: [] }),
  }), /今日句卡格式不完整/);
  assert.equal(loadDailyPlan('2026-12-15', storage), null);
});

test('getOrCreatePlan changes cards when age, unit, themes, or candidates change and still reuses the exact scope', async () => {
  const storage = memoryStorage();
  let requests = 0;
  const candidates = [{ id: 'meal-more-milk', en: 'More milk.', zh: '再来点牛奶。', isNew: true }];
  const fetchImpl = async (_url, init) => {
    requests += 1;
    const body = JSON.parse(init.body);
    const candidate = body.sentenceCandidates[0];
    return planResponse({
      scenario: `第 ${requests} 张句卡`,
      sentences: [{ en: candidate.en, zh: candidate.zh, isNew: candidate.isNew }],
      coreWords: [],
    });
  };
  const base = { storage, fetchImpl, ageMonths: 23, unitId: 'unit-23-meals', themes: ['吃饭'], sentenceCandidates: candidates };
  const first = await getOrCreatePlan('2026-12-15', base);
  assert.ok(first.scopeKey);
  assert.equal((await getOrCreatePlan('2026-12-15', { ...base, sentenceCandidates: [...candidates] })).scenario, first.scenario);
  assert.equal(requests, 1);

  const nextAge = await getOrCreatePlan('2026-12-15', { ...base, ageMonths: 25 });
  assert.notEqual(nextAge.scopeKey, first.scopeKey);
  assert.equal(requests, 2);
  const nextUnit = await getOrCreatePlan('2026-12-15', { ...base, unitId: 'unit-23-play' });
  assert.notEqual(nextUnit.scopeKey, nextAge.scopeKey);
  assert.equal(requests, 3);
  const nextTheme = await getOrCreatePlan('2026-12-15', { ...base, themes: ['洗澡'] });
  assert.notEqual(nextTheme.scopeKey, nextUnit.scopeKey);
  assert.equal(requests, 4);
  const nextCandidates = [{ id: 'meal-more-water', en: 'More water.', zh: '再来点水。', isNew: false }];
  const nextWords = await getOrCreatePlan('2026-12-15', { ...base, sentenceCandidates: nextCandidates });
  assert.notEqual(nextWords.scopeKey, nextTheme.scopeKey);
  assert.equal(requests, 5);
  assert.equal((await getOrCreatePlan('2026-12-15', { ...base, sentenceCandidates: nextCandidates })).scopeKey, nextWords.scopeKey);
  assert.equal(requests, 5);
  assert.equal(loadDailyPlan('2026-12-15', storage).scopeKey, nextWords.scopeKey);
});
