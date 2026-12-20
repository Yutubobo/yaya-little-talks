import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { createCoursePackageTemplate, flattenCourseActivities } from '../src/lib/coursePackage.ts';
import {
  applyCourseAuthorityToPlanInput,
  applyCourseAuthorityToTalkInput,
  builtinCourseDescriptor,
  resolveCourseContext,
  validateCourseContext,
} from '../shared/courseAuthority.mjs';

const builtin = createBuiltinCoursePackage();
const builtinLive = flattenCourseActivities(builtin).find((ref) => ref.activity.type === 'live_dialogue');
const builtinContext = {
  source: 'builtin',
  packageId: builtin.id,
  revision: builtin.revision,
  activityKey: builtinLive.key,
};

function planInput(overrides = {}) {
  return {
    ageMonths: 23,
    date: '2026-12-20',
    recentSentences: [],
    themes: [],
    courseContext: builtinContext,
    sentenceCandidates: [{ id: 'evil', en: 'I like bananas.', zh: '我喜欢香蕉。', isNew: true }],
    ...overrides,
  };
}

test('内置实时课程由服务端目录解析，忽略调用方候选句与伪造活动，并保留主题服务端候选', () => {
  const prepared = applyCourseAuthorityToPlanInput(planInput());
  assert.equal(prepared.sentenceCandidates.some((item) => item.id === 'evil' || item.en === 'I like bananas.'), false);
  assert.deepEqual(prepared.sentenceCandidates.map((item) => item.en), [
    'More milk.', 'Sit down.', 'Time to eat.', 'Open wide.', 'All done.',
  ]);
  assert.ok(prepared.sentenceCandidates.every((item) => item.isNew));
  assert.equal(prepared.courseContext.source, 'builtin');
  assert.equal(prepared.courseContext.activityKey, builtinLive.key);
  assert.equal('package' in prepared.courseContext, false);
  assert.equal(prepared.courseContext.packageTitle, builtin.title);

  const themed = applyCourseAuthorityToPlanInput(planInput({ themes: [{ kind: 'custom', theme: 'Brown Bear' }] }));
  assert.ok(themed.sentenceCandidates.some((item) => item.en === 'I see a dog.'));
  assert.ok(themed.sentenceCandidates.some((item) => item.en === 'More milk.'));
  assert.equal(themed.sentenceCandidates.some((item) => item.en === 'I like bananas.'), false);

  const heard = applyCourseAuthorityToPlanInput(planInput({ recentSentences: ['More milk.', 'Sit down.', 'Time to eat.', 'Open wide.', 'All done.'] }));
  assert.equal(heard.sentenceCandidates.length, 6);
  assert.equal(heard.sentenceCandidates.find((item) => item.en === 'More water.').isNew, true);
  assert.equal(heard.sentenceCandidates.find((item) => item.en === 'More milk.').isNew, false);
});

test('内置课程版本错误、活动类型错误或超出月龄范围时明确拒绝，不退回调用方候选', () => {
  assert.throws(() => applyCourseAuthorityToPlanInput(planInput({ ageMonths: 25 })), /不适用于孩子月龄/);
  assert.throws(() => applyCourseAuthorityToPlanInput(planInput({ courseContext: { ...builtinContext, revision: 99 } })), /内置课程版本不存在/);
  const wrongType = flattenCourseActivities(builtin).find((ref) => ref.activity.type === 'guided_words');
  assert.throws(() => resolveCourseContext({ ...builtinContext, activityKey: wrongType.key }, 23), /只支持实时对话活动/);
  assert.throws(() => validateCourseContext({ ...builtinContext, source: 'unknown' }), /来源不正确/);
  assert.throws(() => validateCourseContext({ source: 'local', packageId: 'x', revision: 1, activityKey: 'a' }), /格式不正确|缺少课程包/);
});

test('本机导入课程包每次都校验许可与版本，再只解析其 live_dialogue 句子', () => {
  const local = createCoursePackageTemplate();
  const context = { source: 'local', packageId: local.id, revision: local.revision, activityKey: 'unit-example::lesson-example::live-example', package: local };
  const prepared = applyCourseAuthorityToPlanInput(planInput({ courseContext: context }));
  assert.deepEqual(prepared.sentenceCandidates.map((item) => item.en), ['More milk.', 'More water.']);
  assert.equal('package' in prepared.courseContext, false);
  const tampered = structuredClone(local);
  tampered.license.kind = 'cc-by-4.0';
  tampered.license.url = 'https://example.com/license';
  assert.throws(() => applyCourseAuthorityToPlanInput(planInput({ courseContext: { ...context, package: tampered } })), /本机课程包校验失败/);
  assert.throws(() => applyCourseAuthorityToPlanInput(planInput({ courseContext: { ...context, revision: 2 } })), /版本不一致/);
});

test('对话计划必须属于服务端解析的实时活动或内置参考句型，不能自带句卡正文', () => {
  const valid = {
    ageMonths: 23, state: 'model', childUtterance: '', history: [], objectLabel: '', scaffold: null, courseContext: builtinContext,
    plan: { scenario: '吃饭', sentences: [{ en: 'More milk.', zh: '再来点牛奶。', isNew: true }], coreWords: [] },
  };
  const prepared = applyCourseAuthorityToTalkInput(valid);
  assert.equal(prepared.courseContext.activityKey, builtinLive.key);
  assert.equal('package' in prepared.courseContext, false);

  const curated = structuredClone(valid);
  curated.plan.sentences = [{ en: 'I see a dog.', zh: '我看见一只狗。', isNew: true }];
  assert.doesNotThrow(() => applyCourseAuthorityToTalkInput(curated));
  const invented = structuredClone(valid);
  invented.plan.sentences = [{ en: 'I like bananas.', zh: '我喜欢香蕉。', isNew: true }];
  assert.throws(() => applyCourseAuthorityToTalkInput(invented), /课程包之外/);
});

test('公开目录只返回内置课程描述元数据，不含完整教材正文或私有导入包', () => {
  const catalog = builtinCourseDescriptor();
  assert.equal(catalog.packageId, 'yaya-starter-23-36');
  assert.equal(catalog.revision, 1);
  assert.equal(catalog.units.length, 12);
  assert.ok(catalog.units[0].lessons[0].activities[0].sentenceIds.includes('meal-more-milk'));
  assert.equal(JSON.stringify(catalog).includes('More milk.'), false);
  assert.equal(JSON.stringify(catalog).includes('guided_words'), true);
});
