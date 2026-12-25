import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviderUsageLedger } from '../server/providerUsageLedger.mjs';
import { extractProviderUsage, normalizeProviderUsage } from '../shared/providerUsage.mjs';
import { runChatTurn, runPlanTurn, runTalkTurn, runTeachingChoiceTurn } from '../shared/tutorService.mjs';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import { proposeTeachingCandidates } from '../src/lib/teachingOrchestrator.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';
import { PLANNER_MODEL } from '../shared/models.mjs';

test('provider usage normalization accepts real token accounting and rejects estimates or malformed values', () => {
  const raw = {
    prompt_tokens: 321,
    completion_tokens: 45,
    total_tokens: 366,
    prompt_tokens_details: { cached_tokens: 100 },
    completion_tokens_details: { reasoning_tokens: 8 },
  };
  const normalized = normalizeProviderUsage(raw);
  assert.deepEqual(normalized, {
    source: 'provider_usage',
    promptTokens: 321,
    completionTokens: 45,
    totalTokens: 366,
    cachedPromptTokens: 100,
    reasoningTokens: 8,
  });
  assert.equal(Object.isFrozen(normalized), true);
  assert.deepEqual(extractProviderUsage({ usage: raw, id: 'resp-1' }), normalized);
  assert.deepEqual(normalizeProviderUsage({ input_tokens: 12, output_tokens: 3, total_tokens: 15 }), {
    source: 'provider_usage', promptTokens: 12, completionTokens: 3, totalTokens: 15, cachedPromptTokens: 0, reasoningTokens: 0,
  });
  assert.equal(normalizeProviderUsage({ prompt_tokens: 100 }), null);
  assert.equal(normalizeProviderUsage({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 50 }), null);
  assert.equal(normalizeProviderUsage({ prompt_tokens: -1, completion_tokens: 5 }), null);
  assert.equal(normalizeProviderUsage({ prompt_tokens: '100', completion_tokens: 5 }), null);
  assert.equal(normalizeProviderUsage({ prompt_tokens: 1.5, completion_tokens: 5 }), null);
  assert.equal(normalizeProviderUsage({ estimatedPromptTokens: 100, providerCalls: 0 }), null);
  assert.equal(extractProviderUsage({ choices: [] }), null);
  assert.equal(extractProviderUsage(null), null);
  assert.equal(normalizeProviderUsage({ prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 999 } }).cachedPromptTokens, 10);
});

test('provider usage ledger is bounded, aggregate-only, content-free and ignores missing usage', () => {
  let tick = 0;
  const ledger = createProviderUsageLedger({
    maxSamples: 2,
    now: () => new Date(Date.parse('2026-12-25T07:00:00.000Z') + (tick++) * 1000),
  });
  assert.equal(ledger.record({ route: 'unknown', usage: { prompt_tokens: 100, completion_tokens: 20 } }), false);
  assert.equal(ledger.record({ route: 'talk', usage: { prompt_tokens: 100 } }), false);
  assert.equal(ledger.record({ route: 'plan', usage: { estimatedPromptTokens: 50, providerCalls: 0 } }), false);
  assert.equal(ledger.record({
    route: 'plan',
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 40 } },
  }), true);
  assert.equal(ledger.record({
    route: 'chat',
    usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 },
  }), true);
  assert.equal(ledger.record({
    route: 'chat',
    usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35, completion_tokens_details: { reasoning_tokens: 2 } },
  }), true);
  const summary = ledger.summary();
  assert.equal(summary.source, 'provider_usage');
  assert.equal(summary.estimated, false);
  assert.deepEqual(summary.total, {
    calls: 3, promptTokens: 180, completionTokens: 35, totalTokens: 215, cachedPromptTokens: 40, reasoningTokens: 2,
  });
  assert.deepEqual(summary.byRoute.plan, {
    calls: 1, promptTokens: 100, completionTokens: 20, totalTokens: 120, cachedPromptTokens: 40, reasoningTokens: 0,
  });
  assert.deepEqual(summary.byRoute.chat, {
    calls: 2, promptTokens: 80, completionTokens: 15, totalTokens: 95, cachedPromptTokens: 0, reasoningTokens: 2,
  });
  assert.deepEqual(summary.window, {
    maxSamples: 2, sampleCount: 2, droppedSamples: 1, lastAt: '2026-12-25T07:00:02.000Z',
  });
  assert.deepEqual(Object.keys(summary).sort(), ['byRoute', 'estimated', 'note', 'source', 'total', 'window']);
  assert.deepEqual(Object.keys(summary.total).sort(), [
    'cachedPromptTokens', 'calls', 'completionTokens', 'promptTokens', 'reasoningTokens', 'totalTokens',
  ]);
  ledger.clear();
  assert.deepEqual(ledger.summary().total, {
    calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedPromptTokens: 0, reasoningTokens: 0,
  });
  assert.equal(ledger.summary().window.sampleCount, 0);
});

const builtin = createBuiltinCoursePackage();
const refs = flattenCourseActivities(builtin);
const liveRef = refs.find((ref) => ref.activity.type === 'live_dialogue');
const milkRef = refs.find((ref) => ref.activity.type === 'guided_words' && ref.activity.targets.some((target) => target.optionId === 'milk'));
const toyRef = refs.find((ref) => ref.activity.type === 'guided_words' && ref.activity.targets.some((target) => target.optionId === 'toy'));
const courseContext = { source: 'builtin', packageId: builtin.id, revision: builtin.revision, activityKey: liveRef.key };
const config = { apiKey: 'sk-provider-usage-test', workspaceId: 'llm-usage-test', region: 'cn-beijing' };
const usage = { prompt_tokens: 321, completion_tokens: 45, total_tokens: 366, prompt_tokens_details: { cached_tokens: 100 } };

function modelResponse(content, responseUsage = usage) {
  return Response.json({
    choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
    usage: responseUsage,
  });
}

function planInput() {
  return {
    ageMonths: 23,
    date: '2026-12-20',
    recentSentences: [],
    themes: [],
    courseContext,
    sentenceCandidates: [{ id: 'evil', en: 'I like bananas.', zh: '我喜欢香蕉。', isNew: true }],
  };
}

function talkInput() {
  return {
    ageMonths: 23,
    state: 'model',
    childUtterance: '',
    history: [],
    objectLabel: '',
    scaffold: null,
    courseContext,
    plan: { scenario: '早餐', sentences: [{ id: 'meal-more-milk', en: 'More milk.', zh: '再来点牛奶。', isNew: true }], coreWords: [] },
  };
}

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

test('tutor service surfaces actual provider usage without changing response bodies or inventing missing usage', async () => {
  const planned = await runPlanTurn(planInput(), {
    config,
    fetchImpl: async () => modelResponse({ scenario: '早餐', sentences: [{ en: 'More milk.', zh: '模型乱译', isNew: true }], coreWords: [] }),
    upstreamError: async () => 'unexpected',
  });
  assert.equal(planned.status, 200);
  assert.deepEqual(planned.providerUsage, {
    source: 'provider_usage', promptTokens: 321, completionTokens: 45, totalTokens: 366, cachedPromptTokens: 100, reasoningTokens: 0,
  });
  assert.equal(JSON.stringify(planned.body).includes('provider_usage'), false);

  const talked = await runTalkTurn(talkInput(), {
    config,
    fetchImpl: async () => modelResponse({ en: 'More milk.', zh: '错误翻译', state: 'next' }),
  });
  assert.deepEqual(talked.body, { en: 'More milk.', zh: '再来点牛奶。', state: 'model' });
  assert.equal(talked.providerUsage.totalTokens, 366);

  const chatted = await runChatTurn({
    ageMonths: 23, childUtterance: 'apple', plan: { sentences: [] }, history: [],
  }, {
    config,
    fetchImpl: async () => modelResponse({ en: 'That is an apple!', zh: '那是苹果！' }),
  });
  assert.deepEqual(chatted.body, { en: 'That is an apple!', zh: '那是苹果！', state: 'model' });
  assert.equal(chatted.providerUsage.promptTokens, 321);

  const chosen = await runTeachingChoiceTurn(choiceBody(), {
    config,
    fetchImpl: async () => modelResponse({ candidateId: 'c2' }),
  });
  assert.equal(chosen.body.selectedBy, 'model');
  assert.equal(chosen.body.model, PLANNER_MODEL);
  assert.equal(chosen.providerUsage.completionTokens, 45);

  const fallback = await runTalkTurn(talkInput(), {
    config,
    fetchImpl: async () => { throw new Error('network down'); },
  });
  assert.equal(fallback.status, 200);
  assert.equal('providerUsage' in fallback, false, 'fallback uses plan text and has no provider usage to report');

  const noUsage = await runChatTurn({
    ageMonths: 23, childUtterance: 'apple', plan: { sentences: [] }, history: [],
  }, {
    config,
    fetchImpl: async () => Response.json({ choices: [{ message: { content: '{"en":"Hi!","zh":"你好！"}' } }] }),
  });
  assert.equal(noUsage.status, 200);
  assert.equal('providerUsage' in noUsage, false, 'missing upstream usage is not guessed');
});
