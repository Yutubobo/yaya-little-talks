import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { getOrCreatePlan } from '../src/lib/dailyPlan.ts';
import { DEFAULT_SETTINGS } from '../src/lib/data.ts';
import { loadTutorSettings, saveTutorSettings, SETTINGS_STORAGE_KEY } from '../src/lib/persona.ts';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  };
}

const candidates = [
  { id: 'unit-1-new', en: 'More milk.', zh: '再来点牛奶。', isNew: true },
  { id: 'unit-1-review', en: 'Time to eat.', zh: '吃饭时间到。', isNew: false },
];

test('birth date is optional, migrated with a 23-month default, and persisted', () => {
  const storage = memoryStorage();
  storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ voice: 'Momo', speed: 'slow', sessionMinutes: 8, ageBand: '3-4' }));
  assert.equal(loadTutorSettings(storage).birthDate, '');
  assert.equal(saveTutorSettings({ ...DEFAULT_SETTINGS, birthDate: '2025-01-10' }, storage), true);
  assert.equal(loadTutorSettings(storage).birthDate, '2025-01-10');
});

test('daily plans carry dynamic age and accept only current curriculum candidates', async () => {
  let requestBody;
  const plan = await getOrCreatePlan('2026-12-15', {
    storage: null,
    ageMonths: 30,
    sentenceCandidates: candidates,
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return Response.json({
        scenario: '吃饭',
        sentences: [
          { en: 'Invented sentence.', zh: '编造句。', isNew: true },
          { en: 'More milk.', zh: '错误中文。', isNew: false },
          { en: 'More milk.', zh: '重复句。', isNew: true },
          { en: 'Time to eat.', zh: '吃饭时间到。', isNew: true },
        ],
        coreWords: [],
      });
    },
  });
  assert.equal(requestBody.ageMonths, 30);
  assert.deepEqual(requestBody.sentenceCandidates, candidates);
  assert.deepEqual(plan.sentences.map((sentence) => ({ id: sentence.id, zh: sentence.zh, isNew: sentence.isNew })), [
    { id: 'unit-1-new', zh: '再来点牛奶。', isNew: true },
    { id: 'unit-1-review', zh: '吃饭时间到。', isNew: false },
  ]);
});

test('plan endpoint accepts 23–36 months and normalizes model output to the candidate pool', async () => {
  const env = { DASHSCOPE_API_KEY: 'sk-curriculum-test', DASHSCOPE_WORKSPACE_ID: 'llm-curriculum-test' };
  const handler = createHandler((name) => env[name], async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(JSON.parse(payload.messages[1].content).ageMonths, 30);
    assert.match(payload.messages[0].content, /只能逐字选用/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      scenario: '吃饭',
      sentences: [
        { en: 'Outside the pool.', zh: '池外句。', isNew: true },
        { en: 'More milk.', zh: '再来点牛奶。', isNew: false },
      ],
      coreWords: [],
    }) } }] });
  });
  const request = (body) => new Request('https://example.com/functions/v1/app/plan', { method: 'POST', body: JSON.stringify(body) });
  const accepted = await handler(request({ ageMonths: 30, date: '2026-12-15', recentSentences: [], sentenceCandidates: candidates }));
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), {
    scenario: '吃饭',
    sentences: [{ id: 'unit-1-new', en: 'More milk.', zh: '再来点牛奶。', isNew: true }],
    coreWords: [],
  });
  const rejected = await handler(request({ ageMonths: 42, date: '2026-12-15', recentSentences: [], sentenceCandidates: candidates }));
  assert.equal(rejected.status, 400);
});
