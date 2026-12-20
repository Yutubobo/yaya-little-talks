import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';

const env = { DASHSCOPE_API_KEY: 'sk-authority-test-only', DASHSCOPE_WORKSPACE_ID: 'llm-authority-test' };
const builtin = createBuiltinCoursePackage();
const liveRef = flattenCourseActivities(builtin).find((ref) => ref.activity.type === 'live_dialogue');
const courseContext = { source: 'builtin', packageId: builtin.id, revision: builtin.revision, activityKey: liveRef.key };

function post(route, body) {
  return new Request(`https://example.com/functions/v1/app/${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

function modelResponse(content) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
}

test('托管入口的 plan/talk 共用权威服务和课程目录，越权候选/伪造句卡在模型调用前被拒绝', async () => {
  const calls = [];
  const handler = createHandler((name) => env[name], async (_url, options) => {
    const payload = JSON.parse(options.body);
    calls.push(JSON.parse(payload.messages[1].content));
    if (calls.length === 1) return modelResponse({ scenario: '早餐', sentences: [{ en: 'More milk.', zh: '乱译', isNew: true }], coreWords: [] });
    return modelResponse({ en: 'More milk.', zh: '乱译', state: 'next' });
  });
  const plan = await handler(post('plan', {
    ageMonths: 23, date: '2026-12-20', recentSentences: [], courseContext,
    sentenceCandidates: [{ id: 'evil', en: 'I like bananas.', zh: '我喜欢香蕉。', isNew: true }],
  }));
  assert.equal(plan.status, 200);
  const planBody = await plan.json();
  assert.deepEqual(planBody.sentences, [{ id: 'meal-more-milk', en: 'More milk.', zh: '再来点牛奶。', isNew: true }]);
  assert.equal(calls[0].sentenceCandidates.some((item) => item.id === 'evil'), false);

  const talk = await handler(post('talk', {
    ageMonths: 23, state: 'recast', childUtterance: '', history: [], objectLabel: '', scaffold: null, courseContext,
    plan: planBody,
  }));
  assert.equal(talk.status, 200);
  assert.deepEqual(await talk.json(), { en: 'More milk.', zh: '再来点牛奶。', state: 'recast' });

  const forged = await handler(post('talk', {
    ageMonths: 23, state: 'model', childUtterance: '', history: [], objectLabel: '', scaffold: null, courseContext,
    plan: { scenario: '伪造', sentences: [{ en: 'I like bananas.', zh: '我喜欢香蕉。', isNew: true }], coreWords: [] },
  }));
  assert.equal(forged.status, 400);
  assert.match((await forged.json()).error, /课程包之外/);
  assert.equal(calls.length, 2, '伪造计划未触发 TALKER 上游调用');

  const catalog = await handler(new Request('https://example.com/functions/v1/app/course-catalog'));
  assert.equal(catalog.status, 200);
  const descriptor = await catalog.json();
  assert.equal(descriptor.packageId, builtin.id);
  assert.equal(descriptor.units.length, 12);
  assert.equal(JSON.stringify(descriptor).includes('More milk.'), false);
});
