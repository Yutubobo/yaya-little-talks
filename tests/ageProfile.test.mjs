import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGE_CONTENT_RULES,
  AGE_LABEL,
  AGE_MONTHS,
  AGE_PROMPT_RULES,
  PLANNER_CONTENT_RULES,
  TALK_STATE_MACHINE_RULES,
  VISION_EXAMPLE_RULE,
  agePromptRulesForAge,
  sentenceAllowedForAge,
  teachingPolicyForAge,
} from '../src/lib/ageProfile.ts';
import { themeSentenceCandidates } from '../src/lib/bookPatterns.ts';
import { getOrCreatePlan } from '../src/lib/dailyPlan.ts';
import { DEFAULT_SETTINGS } from '../src/lib/data.ts';
import { buildTutorInstructions } from '../src/lib/tutor.ts';
import {
  buildPlanRequest,
  buildTalkRequest,
  TALK_STATES,
  normalizePlan,
  validatePlanInput,
  validateTalkInput,
} from '../shared/dialogue.mjs';
import { buildVisionRequest, validateImageInput } from '../shared/validation.mjs';

const plan = {
  scenario: '玩球',
  sentences: [{ en: 'Big ball.', zh: '大球。', isNew: true }],
  coreWords: [{ en: 'ball', zh: '球' }],
};

test('23-month content rules define one short present-tense prompt without required answers', () => {
  assert.equal(AGE_MONTHS, 23);
  assert.equal(AGE_LABEL, '1 岁 11 个月');
  assert.equal(AGE_CONTENT_RULES.length, 7);
  assert.match(AGE_PROMPT_RULES, /每轮只说一句英文/);
  assert.match(AGE_PROMPT_RULES, /1至3个英文词/);
  assert.match(AGE_PROMPT_RULES, /现在时/);
  assert.match(AGE_PROMPT_RULES, /祈使句或名词短语/);
  assert.match(AGE_PROMPT_RULES, /wh- 问句/);
  assert.match(AGE_PROMPT_RULES, /不解释语法/);
  assert.match(AGE_PROMPT_RULES, /不要求整句跟读/);
});

test('planner, talker, and vision prompts all consume the same age profile', () => {
  const input = validatePlanInput({ ageMonths: AGE_MONTHS, date: '2026-12-15', recentSentences: [] });
  const planner = buildPlanRequest(input).messages[0].content;
  assert.ok(planner.includes(AGE_PROMPT_RULES));
  assert.ok(planner.includes(PLANNER_CONTENT_RULES));
  assert.match(planner, /吃饭、洗澡、穿衣、玩、看书/);
  assert.match(planner, /More milk\./);
  assert.match(planner, /Time to eat\./);
  assert.match(planner, /Let's go\./);
  assert.throws(() => validatePlanInput({ ...input, ageMonths: 42 }), /孩子月龄不正确/);

  const talker = buildTalkRequest(validateTalkInput({ plan, history: [], childUtterance: 'ball', state: 'model' })).messages[0].content;
  assert.ok(talker.includes(AGE_PROMPT_RULES));
  assert.ok(TALK_STATE_MACHINE_RULES.every((rule) => talker.includes(rule)));
  assert.ok(TALK_STATES.every((state) => talker.includes(state)));
  assert.match(talker, /3至5秒/);
  assert.match(talker, /连续两次无回应/);
  assert.match(talker, /只从今日句卡/);
  assert.match(talker, /不编造/);

  const visionInput = validateImageInput({ image: 'data:image/jpeg;base64,/9j/2Q==', point: null });
  const vision = buildVisionRequest(visionInput).messages[0].content;
  assert.ok(vision.includes(VISION_EXAMPLE_RULE));
  assert.match(vision, /1至3个英文词/);
  assert.ok(vision.includes(AGE_LABEL));
});

test('tutor instructions stay fixed at 23 months for every legacy setting id', () => {
  const outputs = ['2-3', '3-4', '4-6'].map((ageBand) => buildTutorInstructions({ ...DEFAULT_SETTINGS, ageBand }));
  assert.equal(new Set(outputs).size, 1);
  assert.ok(outputs[0].includes(AGE_PROMPT_RULES));
  assert.match(outputs[0], /不提出需要孩子作答的问题/);
  assert.ok(outputs[0].includes(AGE_LABEL));
});

test('birth date advances realtime instructions while an empty date keeps the 23-month rules', () => {
  const now = new Date();
  const birthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 25, 1)).toISOString().slice(0, 10);
  const instructions = buildTutorInstructions({ ...DEFAULT_SETTINGS, birthDate });
  assert.match(instructions, /孩子当前为25个月（25–27个月阶段）/);
  assert.match(instructions, /两到三个词的生活短句/);
  assert.match(instructions, /当前课程句卡范围内降低或提高一步难度/);
  assert.ok(buildTutorInstructions(DEFAULT_SETTINGS).includes(AGE_PROMPT_RULES));
});

test('daily plan requests use the fixed age without caller-supplied months', async () => {
  let body;
  await getOrCreatePlan('2026-12-15', {
    storage: null,
    fetchImpl: async (_url, init) => {
      body = JSON.parse(init.body);
      return Response.json(plan);
    },
  });
  assert.equal(body.ageMonths, AGE_MONTHS);
  assert.deepEqual(Object.keys(body).sort(), ['ageMonths', 'date', 'recentSentences']);
});

test('27 个月起才允许问句，服务端在输入和输出两端都执行同一月龄规则', () => {
  assert.deepEqual(teachingPolicyForAge(23), { maxWords: 5, allowWh: false, maxQuestions: 0 });
  assert.deepEqual(teachingPolicyForAge(25), { maxWords: 5, allowWh: false, maxQuestions: 0 });
  assert.deepEqual(teachingPolicyForAge(27), { maxWords: 5, allowWh: true, maxQuestions: 1 });
  assert.deepEqual(teachingPolicyForAge(36), { maxWords: 5, allowWh: true, maxQuestions: 1 });
  assert.equal(sentenceAllowedForAge('What do you see?', 23), false);
  assert.equal(sentenceAllowedForAge('What do you see?', 25), false);
  assert.equal(sentenceAllowedForAge('What do you see?', 27), true);
  assert.equal(sentenceAllowedForAge('This has six words right here.', 30), false);
  assert.equal(sentenceAllowedForAge('More milk.', 23), true);

  assert.deepEqual(themeSentenceCandidates(['Brown Bear'], [], 23).map((item) => item.en), ['I see a dog.', 'Look at the cat.']);
  assert.ok(themeSentenceCandidates(['Brown Bear'], [], 27).some((item) => item.en === 'What do you see?'));
  assert.match(agePromptRulesForAge(30), /孩子当前为30个月（30–36个月阶段）/);
  assert.match(agePromptRulesForAge(30), /允许一个简单的 wh 问句/);
  assert.match(agePromptRulesForAge(25), /不问需要回答的 wh 问句/);

  const olderPlan = {
    scenario: '看书',
    sentences: [{ en: 'What do you see?', zh: '你看见了什么？', isNew: true }],
    coreWords: [],
  };
  const olderTalk = validateTalkInput({ plan: olderPlan, history: [], childUtterance: '', state: 'model', ageMonths: 30 });
  assert.equal(olderTalk.plan.sentences[0].en, 'What do you see?');
  const olderPrompt = buildTalkRequest(olderTalk).messages[0].content;
  assert.match(olderPrompt, /孩子当前为30个月（30–36个月阶段）/);
  assert.match(olderPrompt, /整段回复最多一个问号/);
  assert.throws(() => validateTalkInput({ plan: olderPlan, history: [], state: 'model', ageMonths: 23 }), /没有合规的英文句子/);
  const tooYoung = validatePlanInput({
    ageMonths: 23,
    date: '2026-12-20',
    recentSentences: [],
    sentenceCandidates: [{ id: 'q', en: 'What do you see?', zh: '你看见了什么？', isNew: true }],
  });
  assert.equal(tooYoung.sentenceCandidates, undefined);
  assert.throws(() => normalizePlan(JSON.stringify({ scenario: '看书', sentences: [{ en: 'What do you see?', zh: '你看见了什么？' }], coreWords: [] }), tooYoung), /没有合规/);
});
