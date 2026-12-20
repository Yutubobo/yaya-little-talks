import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { runPlanTurn, runTalkTurn } from '../shared/tutorService.mjs';

const builtin = createBuiltinCoursePackage();
const liveRef = flattenCourseActivities(builtin).find((ref) => ref.activity.type === 'live_dialogue');
const courseContext = { source: 'builtin', packageId: builtin.id, revision: builtin.revision, activityKey: liveRef.key };
const config = { apiKey: 'sk-service-test-only', workspaceId: 'llm-service-test', region: 'cn-beijing' };

function modelResponse(content) {
  return Response.json({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] });
}

function planInput(overrides = {}) {
  return {
    ageMonths: 23,
    date: '2026-12-20',
    recentSentences: [],
    themes: [],
    courseContext,
    sentenceCandidates: [{ id: 'evil', en: 'I like bananas.', zh: '我喜欢香蕉。', isNew: true }],
    ...overrides,
  };
}

test('runPlanTurn 只把服务端权威候选交给规划模型，并返回规范化句卡', async () => {
  let outbound;
  const result = await runPlanTurn(planInput(), {
    config,
    fetchImpl: async (_url, options) => {
      outbound = JSON.parse(options.body);
      return modelResponse({ scenario: '早餐', sentences: [{ en: 'More milk.', zh: '模型乱译', isNew: true }], coreWords: [] });
    },
    upstreamError: async () => 'unexpected',
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.sentences, [{ id: 'meal-more-milk', en: 'More milk.', zh: '再来点牛奶。', isNew: true }]);
  const sent = JSON.parse(outbound.messages[1].content);
  assert.equal(sent.sentenceCandidates.some((item) => item.id === 'evil'), false);
  assert.deepEqual(sent.sentenceCandidates.map((item) => item.en), ['More milk.', 'Sit down.', 'Time to eat.', 'Open wide.', 'All done.']);
  assert.equal(sent.courseContext.activityKey, liveRef.key);
  assert.equal('package' in sent.courseContext, false);
});

test('runPlanTurn 拒绝越权上下文和模型编造句卡，且不调用上游', async () => {
  let called = 0;
  const badContext = await runPlanTurn(planInput({ courseContext: { ...courseContext, revision: 99 } }), {
    config,
    fetchImpl: async () => { called += 1; return modelResponse({}); },
    upstreamError: async () => 'unexpected',
  });
  assert.equal(badContext.status, 400);
  assert.match(badContext.body.error, /内置课程版本不存在/);
  assert.equal(called, 0);

  const invented = await runPlanTurn(planInput(), {
    config,
    fetchImpl: async () => modelResponse({ scenario: '早餐', sentences: [{ en: 'I like bananas.', zh: '我喜欢香蕉。', isNew: true }], coreWords: [] }),
    upstreamError: async () => 'unexpected',
  });
  assert.equal(invented.status, 400);
  assert.match(invented.body.error, /没有合规的英文句子/);
});

test('runTalkTurn 使用相同权威上下文、保留控制器 state，并在上游异常时回退当前计划句', async () => {
  const base = {
    ageMonths: 23, state: 'model', childUtterance: '', history: [], objectLabel: '', scaffold: null, courseContext,
    plan: { scenario: '早餐', sentences: [{ id: 'meal-more-milk', en: 'More milk.', zh: '再来点牛奶。', isNew: true }], coreWords: [] },
  };
  let outbound;
  const ok = await runTalkTurn(base, {
    config,
    fetchImpl: async (_url, options) => {
      outbound = JSON.parse(options.body);
      return modelResponse({ en: 'More milk.', zh: '错误翻译', state: 'next' });
    },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { en: 'More milk.', zh: '再来点牛奶。', state: 'model' });
  assert.equal(JSON.parse(outbound.messages[1].content).courseContext.activityKey, liveRef.key);

  let called = 0;
  const forged = await runTalkTurn({ ...base, plan: { ...base.plan, sentences: [{ en: 'I like bananas.', zh: '我喜欢香蕉。', isNew: true }] } }, {
    config,
    fetchImpl: async () => { called += 1; return modelResponse({}); },
  });
  assert.equal(forged.status, 400);
  assert.match(forged.body.error, /课程包之外/);
  assert.equal(called, 0);

  const fallback = await runTalkTurn(base, {
    config,
    fetchImpl: async () => { throw new Error('network down'); },
  });
  assert.equal(fallback.status, 200);
  assert.deepEqual(fallback.body, { en: 'More milk.', zh: '再来点牛奶。', state: 'next' });
});
