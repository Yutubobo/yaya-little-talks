import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { normalizePlan, validatePlanInput } from '../shared/dialogue.mjs';
import { ACK_ACTION_PHRASES, BOOK_PATTERNS } from '../src/lib/bookPatterns.ts';
import { UNITS } from '../src/lib/curriculum.ts';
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
    assert.match(payload.messages[1].content, /孩子月龄：30/);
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

const planInput = { ageMonths: 30, date: '2026-12-15', recentSentences: [] };

function acceptCandidate(candidate) {
  return validatePlanInput({ ...planInput, sentenceCandidates: [candidate] });
}

test('every built-in curriculum, book and shared phrase is an accepted plan candidate', () => {
  const builtIn = [
    ...UNITS.flatMap((unit) => unit.targetSentences.map((sentence) => ({ ...sentence, source: unit.id }))),
    ...BOOK_PATTERNS.flatMap((book) => book.patterns.map((pattern, index) => ({ id: `${book.id}-${index}`, ...pattern, source: book.id }))),
    ...ACK_ACTION_PHRASES.map((phrase, index) => ({ id: `shared-${index}`, ...phrase, source: 'shared' })),
  ];

  assert.ok(builtIn.length > 0);
  for (const sentence of builtIn) {
    const validated = acceptCandidate({ id: sentence.id, en: sentence.en, zh: sentence.zh, isNew: true });
    assert.equal(validated.sentenceCandidates[0].en, sentence.en, `${sentence.source}：${sentence.en}`);
  }
});

test('a comma sentence survives the whole plan pipeline instead of being dropped', async () => {
  const commaCandidates = [
    { id: 'help-open-door', en: 'Open the door, please.', zh: '请把门打开。', isNew: true },
    { id: 'unit-1-review', en: 'Time to eat.', zh: '吃饭时间到。', isNew: false },
  ];
  const env = { DASHSCOPE_API_KEY: 'sk-curriculum-test', DASHSCOPE_WORKSPACE_ID: 'llm-curriculum-test' };
  const handler = createHandler((name) => env[name], async () => Response.json({ choices: [{ message: { content: JSON.stringify({
    scenario: '帮忙',
    sentences: [
      { en: 'Open the door, please.', zh: '请把门打开。', isNew: true },
      { en: 'Time to eat.', zh: '吃饭时间到。', isNew: false },
    ],
    coreWords: [],
  }) } }] }));
  const response = await handler(new Request('https://example.com/functions/v1/app/plan', {
    method: 'POST',
    body: JSON.stringify({ ...planInput, sentenceCandidates: commaCandidates }),
  }));

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    scenario: '帮忙',
    sentences: [
      { id: 'help-open-door', en: 'Open the door, please.', zh: '请把门打开。', isNew: true },
      { id: 'unit-1-review', en: 'Time to eat.', zh: '吃饭时间到。', isNew: false },
    ],
    coreWords: [],
  });

  const normalized = normalizePlan(JSON.stringify({
    scenario: '晚安',
    sentences: [{ en: 'Good night, bear.', zh: '晚安，小熊。', isNew: true }],
    coreWords: [],
  }), { sentenceCandidates: [{ id: 'book-goodnight-1', en: 'Good night, bear.', zh: '晚安，小熊。', isNew: true }] });
  assert.deepEqual(normalized.sentences, [{ id: 'book-goodnight-1', en: 'Good night, bear.', zh: '晚安，小熊。', isNew: true }]);
});

test('plan candidates still reject digits, semicolons, over-long sentences and duplicates', () => {
  const rejected = [
    { id: 'digits', en: 'Open 2 doors.', zh: '开两扇门。', isNew: true },
    { id: 'semicolon', en: 'Open the door; please.', zh: '请把门打开。', isNew: true },
    { id: 'too-long', en: 'One two three four five six.', zh: '六个词。', isNew: true },
    { id: 'no-zh', en: 'More milk.', zh: '', isNew: true },
  ];
  for (const candidate of rejected) {
    assert.throws(() => acceptCandidate(candidate), /课程候选句格式不正确/, candidate.en);
  }

  assert.throws(() => validatePlanInput({
    ...planInput,
    sentenceCandidates: [
      { id: 'same', en: 'More milk.', zh: '再来点牛奶。', isNew: true },
      { id: 'same', en: 'Time to eat.', zh: '吃饭时间到。', isNew: false },
    ],
  }), /课程候选句格式不正确/, '重复 id');
  assert.throws(() => validatePlanInput({
    ...planInput,
    sentenceCandidates: [
      { id: 'first', en: 'More milk.', zh: '再来点牛奶。', isNew: true },
      { id: 'second', en: 'more milk.', zh: '再来点牛奶。', isNew: false },
    ],
  }), /课程候选句格式不正确/, '重复英文');
});
