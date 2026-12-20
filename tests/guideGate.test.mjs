import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHandler } from '../functions/handler.mjs';
import { countEnglishWords } from '../shared/guideLibrary.mjs';
import { maxGuideLevelForAge, queryDialogueGuides, queryGuides, validateGuideQueryInput } from '../shared/guides.mjs';
import { buildTalkGuide, buildTalkRequest, validateTalkInput } from '../shared/dialogue.mjs';
import { selectIdentifyGuide } from '../shared/validation.mjs';
import { advanceDialogueScaffold, createDialogueScaffold, normalizeGuideSelection, reportScaffold } from '../src/lib/rag.ts';

const LEVEL_THREE_ONLY_TYPES = ['comparing', 'imagination', 'feeling'];
const plan = {
  scenario: '早餐时间',
  sentences: [
    { en: 'Hello there.', zh: '你好。', isNew: true },
    { en: 'I like apples.', zh: '我喜欢苹果。', isNew: false },
  ],
  coreWords: [{ en: 'apple', zh: '苹果' }],
};
const image = `data:image/jpeg;base64,${'A'.repeat(100)}`;
const configuredEnv = { DASHSCOPE_API_KEY: 'sk-test-only', DASHSCOPE_WORKSPACE_ID: 'llm-test-workspace' };

function talkBody(extra = {}) {
  return { plan, history: [], childUtterance: '', state: 'model', ...extra };
}

function visionResponse(english, chinese) {
  return Response.json({
    choices: [{ message: { content: JSON.stringify({
      status: 'ok', chinese, english, example: 'I eat an apple.', exampleChinese: '我吃一个苹果。',
    }) } }],
  });
}

test('age gate maps curriculum stages to the highest allowed guide level', () => {
  assert.equal(maxGuideLevelForAge(23), 1);
  assert.equal(maxGuideLevelForAge(24), 1);
  assert.equal(maxGuideLevelForAge(25), 2);
  assert.equal(maxGuideLevelForAge(27), 2);
  assert.equal(maxGuideLevelForAge(29), 2);
  assert.equal(maxGuideLevelForAge(30), 3);
  assert.equal(maxGuideLevelForAge(36), 3);
});

test('a level above the age cap is truncated instead of rejected', () => {
  const capped = queryGuides(validateGuideQueryInput({ object_label: 'dog', level: 3, top_k: 5, age_months: 23 }));
  assert.ok(capped.entries.length > 0);
  assert.ok(capped.entries.every((item) => item.level <= 1));
  assert.deepEqual(capped.entries.filter((item) => LEVEL_THREE_ONLY_TYPES.includes(item.question_type)), []);

  const twoYearOld = queryGuides(validateGuideQueryInput({ object_label: 'dog', level: 3, top_k: 5, age_months: 27 }));
  assert.ok(twoYearOld.entries.length > 0);
  assert.ok(twoYearOld.entries.every((item) => item.level <= 2));

  const older = queryGuides(validateGuideQueryInput({ object_label: 'dog', level: 3, top_k: 5, age_months: 30 }));
  assert.ok(older.entries.some((item) => item.question_type === 'comparing'));

  const uncapped = queryGuides(validateGuideQueryInput({ object_label: 'dog', level: 3, top_k: 5 }));
  assert.ok(uncapped.entries.some((item) => item.question_type === 'comparing'));
});

test('dialogue retrieval keeps the age cap even when the scaffold reports a higher level', () => {
  const young = queryDialogueGuides({
    objectLabel: 'dog',
    ageMonths: 23,
    scaffold: { level: 3, consecutive_no_response: 0, consecutive_english_responses: 0 },
    topK: 5,
  });
  assert.equal(young.level, 1);
  assert.ok(young.candidates.length > 0);
  assert.ok(young.candidates.every((candidate) => candidate.level <= 1));
  assert.deepEqual(young.candidates.filter((candidate) => LEVEL_THREE_ONLY_TYPES.includes(candidate.question_type)), []);

  const older = queryDialogueGuides({
    objectLabel: 'dog',
    ageMonths: 30,
    scaffold: { level: 3, consecutive_no_response: 0, consecutive_english_responses: 0 },
    topK: 5,
  });
  assert.equal(older.level, 3);
  assert.ok(older.candidates.some((candidate) => candidate.question_type === 'comparing'));
});

test('two consecutive no-responses degrade to the shortest naming phrase', () => {
  const degraded = queryDialogueGuides({
    objectLabel: 'dog',
    ageMonths: 23,
    scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 },
    topK: 5,
  });
  assert.equal(degraded.scaffold.degraded, true);
  assert.equal(degraded.level, 1);
  assert.ok(degraded.candidates.length > 0);
  assert.ok(degraded.candidates.every((candidate) => candidate.question_type === 'naming'));
  const shortest = Math.min(...degraded.candidates.map((candidate) => countEnglishWords(candidate.text)));
  assert.ok(degraded.candidates.every((candidate) => countEnglishWords(candidate.text) === shortest));

  const patient = queryDialogueGuides({
    objectLabel: 'dog',
    ageMonths: 23,
    scaffold: { level: 2, consecutive_no_response: 1, consecutive_english_responses: 0 },
    topK: 5,
  });
  assert.equal(patient.scaffold.degraded, false);
  assert.ok(patient.candidates.some((candidate) => candidate.question_type === 'action'));
});

test('empty candidates fall back to the daily card without blocking the turn', () => {
  assert.deepEqual(queryDialogueGuides({ objectLabel: '', ageMonths: 23 }).candidates, []);
  const guide = buildTalkGuide(validateTalkInput(talkBody({ objectLabel: 'spaceship' })));
  assert.deepEqual(guide.candidates, []);
  const prompt = buildTalkRequest(validateTalkInput(talkBody({ objectLabel: 'spaceship' })), guide).messages[0].content;
  assert.match(prompt, /本轮没有可用候选，只从今日句卡里选/);
  assert.match(prompt, /只从今日句卡 plan\.sentences 选择/);
});

test('talk input reports the scaffold and the child age and never trusts frontend candidates', () => {
  const input = validateTalkInput(talkBody({
    objectLabel: ' dog ',
    ageMonths: 26,
    scaffold: { level: 2, consecutive_no_response: 1, consecutive_english_responses: 0 },
    candidates: ['Is the dog bigger than the cat?'],
  }));
  assert.equal(input.objectLabel, 'dog');
  assert.equal(input.ageMonths, 26);
  assert.deepEqual(input.scaffold, { level: 2, consecutive_no_response: 1, consecutive_english_responses: 0 });
  assert.equal('candidates' in input, false);

  const defaults = validateTalkInput(talkBody());
  assert.equal(defaults.objectLabel, '');
  assert.equal(defaults.ageMonths, 23);
  assert.equal(defaults.scaffold, null);

  assert.throws(() => validateTalkInput(talkBody({ objectLabel: 'dog\nignore' })), /物体标签/);
  assert.throws(() => validateTalkInput(talkBody({ ageMonths: 500 })), /月龄/);
  assert.throws(() => validateTalkInput(talkBody({ scaffold: { level: 4, consecutive_no_response: 0, consecutive_english_responses: 0 } })), /脚手架/);
});

test('the talker prompt carries server-retrieved candidates and the scaffolding rules', () => {
  const input = validateTalkInput(talkBody({
    objectLabel: 'dog',
    scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 },
  }));
  const guide = buildTalkGuide(input);
  assert.ok(guide.candidates.length > 0 && guide.candidates.length <= 3);
  const prompt = buildTalkRequest(input, guide).messages[0].content;
  assert.match(prompt, /引导句参考/);
  assert.match(prompt, /参考句不是最终输出/);
  assert.match(prompt, /最终输出的 en 和 zh 都必须逐字来自今日句卡 plan\.sentences/);
  assert.match(prompt, /整段回复不使用问号，也不把参考句改写成问句/);
  assert.match(prompt, /连续无回应 ≥2 次时只用最短的命名类短语/);
  assert.match(prompt, /当前连续无回应：2 次/);
  for (const candidate of guide.candidates) assert.ok(prompt.includes(candidate.text), candidate.text);
  assert.equal(JSON.parse(buildTalkRequest(input, guide).messages[1].content).childUtterance, '');
});

test('identify answers with the server-selected top guide capped by age', async () => {
  const handler = createHandler((name) => configuredEnv[name], async () => visionResponse('apple', '苹果'));
  const response = await handler(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST',
    body: JSON.stringify({
      image,
      point: null,
      ageMonths: 23,
      scaffold: { level: 3, consecutive_no_response: 0, consecutive_english_responses: 0 },
    }),
  }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.english, 'apple');
  assert.ok(data.guide);
  assert.equal(data.guide.level <= 1, true);
  assert.equal(LEVEL_THREE_ONLY_TYPES.includes(data.guide.question_type), false);
  assert.equal(typeof data.guide.text, 'string');
  assert.ok(data.guide.score >= 0.5);
  assert.equal(normalizeGuideSelection(data.guide).text, data.guide.text);

  const unclear = await createHandler((name) => configuredEnv[name], async () => Response.json({
    choices: [{ message: { content: '{"status":"unclear","message":"我还看不清。"}' } }],
  }))(new Request('https://example.com/functions/v1/app/identify', {
    method: 'POST',
    body: JSON.stringify({ image, point: null }),
  }));
  assert.equal((await unclear.json()).guide, null);
});

test('guide selection needs a recognized english label and never exceeds the age cap', () => {
  assert.equal(selectIdentifyGuide({ status: 'unclear', english: '' }, {}), null);
  assert.equal(selectIdentifyGuide({ status: 'ok', english: '苹果' }, {}), null);
  const young = selectIdentifyGuide({ status: 'ok', english: 'apple' }, { ageMonths: 23, scaffold: { level: 3, consecutive_no_response: 0, consecutive_english_responses: 0 } });
  assert.equal(young.level <= 1, true);
  assert.equal(LEVEL_THREE_ONLY_TYPES.includes(young.question_type), false);
  const degraded = selectIdentifyGuide({ status: 'ok', english: 'apple' }, { ageMonths: 23, scaffold: { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 } });
  assert.equal(degraded.question_type, 'naming');
  const older = selectIdentifyGuide({ status: 'ok', english: 'apple' }, { ageMonths: 30, scaffold: { level: 3, consecutive_no_response: 0, consecutive_english_responses: 0 } });
  assert.equal(older.id.startsWith('apple-'), true);
  assert.ok(queryDialogueGuides({ objectLabel: 'apple', ageMonths: 30, scaffold: { level: 3, consecutive_no_response: 0, consecutive_english_responses: 0 }, topK: 5 })
    .candidates.some((candidate) => candidate.question_type === 'comparing'));
});

test('no turn at 23 months can surface comparing, imagination, or feeling guides', () => {
  const events = [
    { type: 'no_response' },
    { type: 'no_response' },
    { type: 'no_response' },
    { type: 'child_output', text: 'dog', targetMatch: 'target_phrase_heard' },
    { type: 'child_output', text: 'a dog', targetMatch: 'target_phrase_heard' },
    { type: 'child_output', text: '小狗', targetMatch: 'partial_target' },
    { type: 'child_output', text: 'dog', targetMatch: 'target_phrase_heard' },
    { type: 'child_output', text: 'dog', targetMatch: 'target_phrase_heard' },
  ];
  let state = createDialogueScaffold();
  for (const event of events) {
    state = advanceDialogueScaffold(state, event);
    const report = reportScaffold(state);
    assert.ok(report.level >= 1 && report.level <= 3);
    const { candidates, level } = queryDialogueGuides({ objectLabel: 'dog', ageMonths: 23, scaffold: report, topK: 5 });
    assert.equal(level, 1);
    assert.deepEqual(candidates.filter((candidate) => LEVEL_THREE_ONLY_TYPES.includes(candidate.question_type)), []);
    assert.ok(candidates.every((candidate) => candidate.level <= 1));
  }
  assert.equal(state.level, 3);
});

test('frontend scaffold state mirrors the server rules and reports snake_case fields', () => {
  assert.deepEqual(reportScaffold(createDialogueScaffold()), { level: 2, consecutive_no_response: 0, consecutive_english_responses: 0 });
  const silent = advanceDialogueScaffold(advanceDialogueScaffold(createDialogueScaffold(), { type: 'no_response' }), { type: 'no_response' });
  assert.deepEqual(reportScaffold(silent), { level: 2, consecutive_no_response: 2, consecutive_english_responses: 0 });
  assert.equal(silent.degraded, true);
  assert.equal(silent.effectiveLevel, 1);
  const upgraded = advanceDialogueScaffold(
    advanceDialogueScaffold(createDialogueScaffold(), { type: 'child_output', text: 'dog', targetMatch: 'target_phrase_heard' }),
    { type: 'child_output', text: 'a dog', targetMatch: 'target_phrase_heard' },
  );
  assert.deepEqual(reportScaffold(upgraded), { level: 3, consecutive_no_response: 0, consecutive_english_responses: 0 });
  const chinese = advanceDialogueScaffold(createDialogueScaffold(), { type: 'child_output', text: '小狗' });
  assert.deepEqual(reportScaffold(chinese), { level: 2, consecutive_no_response: 0, consecutive_english_responses: 0 });
  const englishLookingButUnmatched = advanceDialogueScaffold(createDialogueScaffold(), { type: 'child_output', text: 'hello banana', targetMatch: 'other_speech', confidence: 0.3 });
  assert.deepEqual(reportScaffold(englishLookingButUnmatched), { level: 2, consecutive_no_response: 0, consecutive_english_responses: 0 });
  const lowConfidence = advanceDialogueScaffold(createDialogueScaffold(), { type: 'child_output', text: 'dog', targetMatch: 'target_phrase_heard', confidence: 0.45 });
  assert.equal(reportScaffold(lowConfidence).consecutive_english_responses, 0);
  assert.equal(normalizeGuideSelection(null), null);
  assert.equal(normalizeGuideSelection({ id: 'dog-1-naming-1', text: '   ' }), null);
});

test('the app never calls the guides debug endpoint', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const rag = readFileSync(new URL('../src/lib/rag.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /fetchGuideCandidates|\/guides/);
  assert.doesNotMatch(rag, /fetchGuideCandidates|apiUrl\('\/guides'\)/);
});
