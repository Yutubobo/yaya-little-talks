import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { COURSE_OBJECTS, GUIDE_LIBRARY, GUIDE_SCENES, MIN_ENTRIES_PER_SCENE } from '../shared/guideLibrary.mjs';
import { maxGuideLevelForAge, queryDialogueGuides, validateGuideQueryInput } from '../shared/guides.mjs';
import { buildTalkGuide, buildTalkRequest, planGuideKeys, talkSourceSatisfied, validateTalkInput } from '../shared/dialogue.mjs';

const LEVEL_THREE_ONLY_TYPES = ['comparing', 'imagination', 'feeling'];
const env = {
  DASHSCOPE_API_KEY: 'sk-guide-scene-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-guide-scene-test',
};
const getEnv = (name) => env[name];
const plan = {
  scenario: '早餐时间',
  sentences: [
    { en: 'More milk.', zh: '再喝点奶。', isNew: true },
    { en: 'Big ball.', zh: '大球。', isNew: false },
  ],
  coreWords: [{ en: 'milk', zh: '牛奶' }],
};

function talkInput(extra = {}) {
  return validateTalkInput({ plan, history: [], childUtterance: '', state: 'model', ...extra });
}

function post(body) {
  return new Request('https://example.com/functions/v1/app/talk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function modelResponse(content) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
}

test('every course object and every daily scene carries scene-tagged guides', () => {
  assert.deepEqual(GUIDE_SCENES.map((scene) => scene.id), ['meal', 'bath', 'dressing', 'play', 'reading']);
  assert.ok(GUIDE_LIBRARY.every((item) => Array.isArray(item.scene) && item.scene.length > 0));

  for (const scene of GUIDE_SCENES) {
    const tagged = GUIDE_LIBRARY.filter((item) => item.scene.includes(scene.id));
    assert.ok(tagged.length >= MIN_ENTRIES_PER_SCENE, `${scene.id}: ${tagged.length}`);
  }
  for (const object of COURSE_OBJECTS) {
    assert.ok(GUIDE_LIBRARY.some((item) => item.object === object.key && item.scene.length > 0), object.key);
  }
});

test('a pure dialogue turn retrieves candidates from the scenario and the card keywords', () => {
  const input = talkInput();
  assert.equal(input.objectLabel, '');
  assert.deepEqual(planGuideKeys(plan), { scenes: ['meal'], keywords: ['milk', 'big', 'ball'] });

  const guide = buildTalkGuide(input);
  assert.ok(guide.candidates.length > 0);
  assert.deepEqual(guide.scenes, ['meal']);
  assert.equal(guide.level, 1);
  assert.ok(guide.candidates.every((candidate) => candidate.level <= 1));

  const prompt = buildTalkRequest(input, guide).messages[0].content;
  assert.doesNotMatch(prompt, /本轮没有可用候选/);
  for (const candidate of guide.candidates) {
    if (candidate.text.includes('?')) continue;
    assert.ok(prompt.includes(candidate.text), candidate.text);
  }
});

test('scene and keyword keys are validated before any retrieval', () => {
  assert.deepEqual(validateGuideQueryInput({ scene: ['meal'] }).scene, ['meal']);
  assert.deepEqual(validateGuideQueryInput({ keywords: ['milk'] }).keywords, ['milk']);
  const labelOnly = validateGuideQueryInput({ object_label: 'dog' });
  assert.equal('scene' in labelOnly, false);
  assert.equal('keywords' in labelOnly, false);

  assert.throws(() => validateGuideQueryInput({ scene: ['kitchen'] }), /场景不正确/);
  assert.throws(() => validateGuideQueryInput({ scene: 'meal' }), /场景不正确/);
  assert.throws(() => validateGuideQueryInput({ keywords: 'milk' }), /关键词不正确/);
  assert.throws(() => validateGuideQueryInput({ keywords: ['  '] }), /关键词不正确/);
  assert.throws(() => validateGuideQueryInput({}), /不能同时为空/);
});

test('the age gate still caps scene and keyword retrieval', () => {
  assert.equal(maxGuideLevelForAge(23), 1);
  assert.equal(maxGuideLevelForAge(25), 2);
  assert.equal(maxGuideLevelForAge(30), 3);

  const capped = (ageMonths) => queryDialogueGuides({
    objectLabel: '',
    ageMonths,
    scenes: ['meal'],
    keywords: ['milk'],
    topK: 5,
    scaffold: { level: 3, consecutive_no_response: 0, consecutive_english_responses: 0 },
  });

  const young = capped(23);
  assert.equal(young.level, 1);
  assert.ok(young.candidates.length > 0);
  assert.ok(young.candidates.every((candidate) => candidate.level <= 1));
  assert.deepEqual(young.candidates.filter((candidate) => LEVEL_THREE_ONLY_TYPES.includes(candidate.question_type)), []);

  const twoYearOld = capped(25);
  assert.equal(twoYearOld.level, 2);
  assert.ok(twoYearOld.candidates.every((candidate) => candidate.level <= 2));

  const older = capped(30);
  assert.equal(older.level, 3);
  assert.ok(older.candidates.some((candidate) => LEVEL_THREE_ONLY_TYPES.includes(candidate.question_type)));
});

test('the source check only accepts card and candidate sentences', () => {
  const guide = buildTalkGuide(talkInput());
  const candidate = guide.candidates.find((item) => !item.text.includes('?'));

  assert.equal(talkSourceSatisfied({ move: 'model', en: 'More milk.', zh: '再喝点奶。' }, guide, plan), true);
  assert.equal(talkSourceSatisfied({ move: 'ack', en: 'Yes! More milk.', zh: '对！再喝点奶。' }, guide, plan), true);
  assert.equal(talkSourceSatisfied({ move: 'model', en: '  more   MILK. ', zh: '再喝点奶。' }, guide, plan), true);
  assert.equal(talkSourceSatisfied({ move: 'action', en: candidate.text, zh: candidate.zh_anchor }, guide, plan), true);
  assert.equal(talkSourceSatisfied({ move: 'wait', en: '', zh: '' }, guide, plan), true);
  assert.equal(talkSourceSatisfied({ move: 'end', en: '', zh: '' }, guide, plan), true);

  assert.equal(talkSourceSatisfied({ move: 'model', en: 'I see a dog.', zh: '我看见一只小狗。' }, guide, plan), false);
  assert.equal(talkSourceSatisfied({ move: 'model', en: 'More milk?', zh: '再喝点奶？' }, guide, plan), false);
  assert.equal(talkSourceSatisfied({ move: 'ack', en: 'Yes yes yes yes! More milk.', zh: '对！再喝点奶。' }, guide, plan), false);
  assert.equal(talkSourceSatisfied({ move: 'model', en: '', zh: '再喝点奶。' }, guide, plan), false);
});

test('an answer outside the candidates is corrected once inside the same request', async () => {
  const prompts = [];
  const handler = createHandler(getEnv, async (_url, options) => {
    prompts.push(JSON.parse(options.body).messages[0].content);
    return modelResponse(prompts.length === 1
      ? { move: 'model', en: 'I see a dog.', zh: '我看见一只小狗。' }
      : { move: 'model', en: 'More milk.', zh: '再喝点奶。' });
  });

  const response = await handler(post({ plan, history: [], childUtterance: '', state: 'model' }));
  assert.equal(response.status, 200);
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0], /上一次回答不合规/);
  assert.match(prompts[1], /上一次回答不合规/);
  assert.match(prompts[1], /I see a dog\./);
  assert.equal(response.headers.get('X-Talk-Fallback'), null);
  assert.deepEqual(await response.json(), { move: 'model', en: 'More milk.', zh: '再喝点奶。', state: 'model' });
});

test('a second off-source answer falls back to the daily card and says so', async () => {
  let calls = 0;
  const handler = createHandler(getEnv, async () => {
    calls += 1;
    return modelResponse({ move: 'model', en: 'I see a dog.', zh: '我看见一只小狗。' });
  });

  const response = await handler(post({ plan, history: [], childUtterance: '', state: 'model' }));
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
  assert.equal(response.headers.get('X-Talk-Fallback'), '1');
  assert.deepEqual(await response.json(), { move: 'next', en: 'More milk.', zh: '再喝点奶。', state: 'next', fallback: true });
});

test('a malformed answer is never retried', async () => {
  let calls = 0;
  const handler = createHandler(getEnv, async () => {
    calls += 1;
    return Response.json({ choices: [{ message: { content: 'not json' } }] });
  });

  const response = await handler(post({ plan, history: [], childUtterance: '', state: 'model' }));
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
  assert.equal(response.headers.get('X-Talk-Fallback'), '1');
  assert.deepEqual(await response.json(), { move: 'next', en: 'More milk.', zh: '再喝点奶。', state: 'next', fallback: true });
});
