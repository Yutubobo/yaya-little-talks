import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { createProviderUsageLedger } from '../server/providerUsageLedger.mjs';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import { proposeTeachingCandidates } from '../src/lib/teachingOrchestrator.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';

const adminPassword = 'test-only-serverless-admin-password';
const env = {
  DASHSCOPE_API_KEY: 'sk-serverless-usage-test',
  DASHSCOPE_WORKSPACE_ID: 'llm-serverless-usage-test',
  ADMIN_PASSWORD: adminPassword,
};
const getEnv = (name) => env[name];
const usage = { prompt_tokens: 321, completion_tokens: 45, total_tokens: 366, prompt_tokens_details: { cached_tokens: 100 } };
const testOrigin = 'https://example.com';

function post(route, body) {
  return new Request(`${testOrigin}/functions/v1/app/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: testOrigin },
    body: JSON.stringify(body),
  });
}

function modelResponse(content, responseUsage = usage) {
  return Response.json({
    choices: [{ message: { content: JSON.stringify(content) } }],
    ...(responseUsage ? { usage: responseUsage } : {}),
  });
}

const builtin = createBuiltinCoursePackage();
const refs = flattenCourseActivities(builtin);
const milkRef = refs.find((ref) => ref.activity.type === 'guided_words' && ref.activity.targets.some((target) => target.optionId === 'milk'));
const toyRef = refs.find((ref) => ref.activity.type === 'guided_words' && ref.activity.targets.some((target) => target.optionId === 'toy'));

function needsReviewStates() {
  let ledger = emptyEvidenceLedger();
  for (const [ref, targetId, time] of [[milkRef, 'milk', '08:00'], [toyRef, 'toy', '08:10']]) {
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: ref.key, targetId,
      outcome: 'hit', independent: true, supported: false, revealed: false,
    }, new Date(`2026-12-19T${time}:00.000Z`)).ledger;
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: ref.key, targetId,
      outcome: 'miss', independent: false, supported: false, revealed: false,
    }, new Date(`2026-12-19T${time}:05.000Z`)).ledger;
  }
  return deriveKnowledgeStates(ledger);
}

function choiceBody() {
  const candidates = proposeTeachingCandidates({
    course: builtin,
    progress: createClassroomProgress(builtin),
    knowledgeStates: needsReviewStates(),
    ageMonths: 23,
    requestedMode: 'guided_words',
  });
  return {
    ageMonths: 23,
    remainingMs: 8 * 60_000,
    courseContext: {
      source: 'builtin',
      packageId: builtin.id,
      revision: builtin.revision,
      activityKey: candidates[0].decision.activityKey,
    },
    candidates: candidates.map((candidate) => ({ ...candidate.decision, candidateId: candidate.candidateId })),
  };
}

async function adminCookie(handler) {
  const login = await handler(new Request(`${testOrigin}/functions/v1/app/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: testOrigin },
    body: JSON.stringify({ password: adminPassword }),
  }));
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie');
  assert.ok(setCookie);
  return setCookie.split(';')[0];
}

test('serverless handler records real usage from all four text routes and exposes only a content-free admin summary', async () => {
  const responses = [
    modelResponse({ scenario: '早餐时间', sentences: [{ en: 'More milk.', zh: '再来点牛奶。', isNew: true }], coreWords: [] }),
    modelResponse({ en: 'More milk.', zh: '错误翻译', state: 'next' }),
    modelResponse({ en: 'That is an apple!', zh: '那是苹果！' }),
    modelResponse({ candidateId: 'c2' }),
    modelResponse({ en: 'That is an apple!', zh: '那是苹果！' }, null),
  ];
  let upstreamCalls = 0;
  const handler = createHandler(getEnv, async () => {
    upstreamCalls += 1;
    const next = responses.shift();
    assert.ok(next, 'unexpected upstream call');
    return next;
  });

  const plan = await handler(post('plan', {
    ageMonths: 23,
    date: '2026-12-26',
    recentSentences: ['I like milk.'],
  }));
  assert.equal(plan.status, 200);
  const planBody = await plan.json();
  assert.equal(JSON.stringify(planBody).includes('providerUsage'), false);
  assert.equal(JSON.stringify(planBody).includes('provider_usage'), false);

  const talkBody = {
    plan: { scenario: '早餐时间', sentences: [{ en: 'More milk.', zh: '再来点牛奶。', isNew: true }], coreWords: [] },
    history: [],
    childUtterance: '苹果',
    state: 'model',
  };
  const talk = await handler(post('talk', talkBody));
  assert.equal(talk.status, 200);
  const talkResponse = await talk.json();
  assert.equal(JSON.stringify(talkResponse).includes('providerUsage'), false);

  const privatePhrase = 'raw-secret-child-utterance-must-not-enter-ledger';
  const chat = await handler(post('talk', { ...talkBody, conversation: true, childUtterance: privatePhrase }));
  assert.equal(chat.status, 200);
  const chatResponse = await chat.json();
  assert.equal(JSON.stringify(chatResponse).includes('providerUsage'), false);

  const chosen = await handler(post('teaching/choose', choiceBody()));
  assert.equal(chosen.status, 200);
  const chosenBody = await chosen.json();
  assert.equal(chosenBody.selectedBy, 'model');
  assert.equal(JSON.stringify(chosenBody).includes('providerUsage'), false);

  const noUsage = await handler(post('talk', { ...talkBody, conversation: true, childUtterance: 'another private phrase' }));
  assert.equal(noUsage.status, 200);
  assert.equal(upstreamCalls, 5);

  const anonymous = await handler(new Request(`${testOrigin}/functions/v1/app/admin/overview`));
  assert.equal(anonymous.status, 401);
  const cookie = await adminCookie(handler);
  const overview = await handler(new Request(`${testOrigin}/functions/v1/app/admin/overview`, {
    headers: { Cookie: cookie },
  }));
  assert.equal(overview.status, 200);
  const data = await overview.json();
  const summary = data.providerUsage;
  assert.equal(summary.source, 'provider_usage');
  assert.equal(summary.estimated, false);
  assert.deepEqual(summary.total, {
    calls: 4, promptTokens: 1284, completionTokens: 180, totalTokens: 1464, cachedPromptTokens: 400, reasoningTokens: 0,
  });
  assert.deepEqual(Object.keys(summary.byRoute).sort(), ['chat', 'plan', 'talk', 'teaching_choice']);
  for (const route of ['chat', 'plan', 'talk', 'teaching_choice']) {
    assert.equal(summary.byRoute[route].calls, 1);
    assert.equal(summary.byRoute[route].totalTokens, 366);
  }
  assert.equal(summary.window.sampleCount, 4);
  assert.equal(summary.window.droppedSamples, 0);
  const raw = JSON.stringify(data);
  assert.equal(raw.includes(privatePhrase), false);
  assert.equal(raw.includes('another private phrase'), false);
  assert.equal(raw.includes('More milk.'), false);
  assert.equal(raw.includes('sk-serverless-usage-test'), false);
  assert.equal(raw.includes(adminPassword), false);
});

test('a fresh serverless handler starts with a zeroed ledger and no providerUsage body field', async () => {
  const fresh = createHandler(getEnv, async () => modelResponse({
    scenario: '早餐时间',
    sentences: [{ en: 'More milk.', zh: '再来点牛奶。', isNew: true }],
    coreWords: [],
  }));
  const cookie = await adminCookie(fresh);
  const overview = await fresh(new Request(`${testOrigin}/functions/v1/app/admin/overview`, {
    headers: { Cookie: cookie },
  }));
  const data = await overview.json();
  assert.equal(data.providerUsage.total.calls, 0);
  assert.equal(data.providerUsage.estimated, false);
  assert.deepEqual(data.providerUsage.byRoute, {});
});

test('an injected isolate ledger is shared across per-request handlers (Cloudflare worker pattern)', async () => {
  const ledger = createProviderUsageLedger();
  const planResponse = () => modelResponse({
    scenario: '早餐时间',
    sentences: [{ en: 'More milk.', zh: '再来点牛奶。', isNew: true }],
    coreWords: [],
  });
  const first = createHandler(getEnv, async () => planResponse(), { providerUsageLedger: ledger });
  const planned = await first(post('plan', { ageMonths: 23, date: '2026-12-26', recentSentences: ['I like milk.'] }));
  assert.equal(planned.status, 200);

  const second = createHandler(getEnv, async () => { throw new Error('overview must not call upstream'); }, { providerUsageLedger: ledger });
  const cookie = await adminCookie(second);
  const overview = await second(new Request(`${testOrigin}/functions/v1/app/admin/overview`, {
    headers: { Cookie: cookie },
  }));
  assert.equal(overview.status, 200);
  const data = await overview.json();
  assert.equal(data.providerUsage.total.calls, 1);
  assert.equal(data.providerUsage.byRoute.plan.calls, 1);
  assert.equal(data.providerUsage.total.totalTokens, 366);
});
