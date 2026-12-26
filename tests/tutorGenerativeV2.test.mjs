import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { V2_FEATURE_FLAGS } from '../shared/featureFlags.mjs';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';
import {
  TUTOR_GENERATIVE_V2_MAX_TEXT,
  TUTOR_GENERATIVE_V2_POLICY_VERSION,
  TUTOR_GENERATIVE_V2_PROMPT_VERSION,
  buildTutorGenerativeRequest,
  isTutorGenerativeEligible,
  parseTutorGenerativeReply,
} from '../shared/tutorGenerativeV2.ts';
import { createTutorGenerativeV2 } from '../server/tutorGenerativeV2.mjs';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import { createProviderUsageLedger } from '../server/providerUsageLedger.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const now = new Date('2026-12-26T12:00:00.000Z');
const concepts = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
  { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
];

function makeRequest(text, overrides = {}) {
  return {
    learnerId: 'local-learner',
    sessionId: 'session-a',
    input: { type: 'text', text },
    mode: 'interactive',
    context: { courseId: 'demo-course', concepts, ageMonths: 23, ...overrides },
  };
}

async function eligibleTurn() {
  const checked = validateTutorV2Request(makeRequest('教我 apple'));
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  const result = await runTutorV2Turn({
    request: checked.value,
    retrieve: async () => ({ status: 503, body: { error: { code: 'knowledge_disabled' } } }),
    knowledgeEnabled: false,
    now,
    turnId: 'test-turn-1',
  });
  assert.equal(result.response.intent, 'teach');
  assert.equal(result.response.action, 'demonstrate');
  assert.equal(isTutorGenerativeEligible(result.response), true);
  return { request: checked.value, result };
}

function generatedContent(responseText = 'Look! This is an apple. Say apple!', translation = '看！这是苹果。说 apple！') {
  return JSON.stringify({ responseText, translation });
}

function chatResponse(content, usage = undefined) {
  return Response.json({
    choices: [{ message: { content } }],
    ...(usage ? { usage } : {}),
  });
}

function envFor(overrides = {}) {
  const values = {
    YAYA_TUTOR_V2_ENABLED: overrides.tutor === false ? '0' : '1',
    YAYA_TUTOR_GENERATIVE_V2_ENABLED: overrides.generative === false ? '0' : '1',
  };
  return (name) => values[name];
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('Tutor generative builder is limited to teach demonstration/explanation and validates strict bilingual output', async () => {
  const { request, result } = await eligibleTurn();
  assert.equal(isTutorGenerativeEligible({ ...result.response, action: 'hint' }), false);
  assert.equal(isTutorGenerativeEligible({ ...result.response, action: 'explain' }), true);
  assert.equal(isTutorGenerativeEligible({ ...result.response, intent: 'answer' }), false);
  assert.equal(isTutorGenerativeEligible({ ...result.response, narrativeV2: { narrativeId: 'story:little-seed' } }), false);
  assert.equal(isTutorGenerativeEligible({ ...result.response, activityV2: { kind: 'visual_choice' } }), false);

  const built = buildTutorGenerativeRequest({
    request,
    response: result.response,
    model: 'test-tutor-model',
  });
  assert.equal(built.model, 'test-tutor-model');
  assert.equal(built.response_format.type, 'json_object');
  assert.equal(built.messages.length, 2);
  assert.equal(built.messages[0].role, 'system');
  assert.equal(built.messages[1].role, 'user');
  const payload = JSON.parse(built.messages[1].content);
  assert.equal(payload.learnerMessage, '教我 apple');
  assert.equal(payload.action, 'demonstrate');
  assert.equal(payload.intent, 'teach');
  assert.equal(payload.target.conceptId, 'word:apple');
  assert.equal(payload.rule.responseText, result.response.responseText);
  assert.deepEqual(payload.sourceExcerpts, []);
  assert.equal('history' in payload, false);
  assert.equal('concepts' in payload, false);
  assert.equal(Object.keys(payload).sort().includes('knowledgeState'), true);

  const longExcerpt = 'A'.repeat(500);
  const refs = Array.from({ length: 5 }, (_, index) => ({
    sourceId: `source-${index}`,
    sourceTitle: `Note ${index}`,
    sourceType: 'obsidian',
    headingPath: ['Heading'],
    chunkId: `chunk-${index}`,
    excerpt: longExcerpt,
  }));
  const explain = buildTutorGenerativeRequest({
    request,
    response: { ...result.response, action: 'explain', sourceRefs: refs },
    model: 'test-tutor-model',
  });
  const explainPayload = JSON.parse(explain.messages[1].content);
  assert.equal(explainPayload.sourceExcerpts.length, 3);
  assert.equal(explainPayload.sourceExcerpts.every((item) => item.excerpt.length <= 260), true);

  assert.deepEqual(parseTutorGenerativeReply(generatedContent()), {
    responseText: 'Look! This is an apple. Say apple!',
    translation: '看！这是苹果。说 apple！',
  });
  assert.deepEqual(parseTutorGenerativeReply('```json\n' + generatedContent() + '\n```'), {
    responseText: 'Look! This is an apple. Say apple!',
    translation: '看！这是苹果。说 apple！',
  });
  for (const invalid of [
    '',
    '{broken',
    JSON.stringify({ responseText: 'This is apple.', translation: '这是苹果。', action: 'chat' }),
    JSON.stringify({ responseText: 'This is apple.' }),
    JSON.stringify({ responseText: 7, translation: '这是苹果。' }),
    JSON.stringify({ responseText: 'A'.repeat(TUTOR_GENERATIVE_V2_MAX_TEXT + 1), translation: '这是苹果。' }),
    JSON.stringify({ responseText: 'Line one\nLine two', translation: '这是苹果。' }),
    JSON.stringify({ responseText: 'See https://example.com now', translation: '这是苹果。' }),
    JSON.stringify({ responseText: 'This is the system prompt.', translation: '这是苹果。' }),
    JSON.stringify({ responseText: 'You have mastered apple.', translation: '这是苹果。' }),
    JSON.stringify({ responseText: 'This is apple.', translation: 'apple' }),
  ]) {
    assert.equal(parseTutorGenerativeReply(invalid), null, invalid);
  }
});

test('Tutor generative provider adapter makes one bounded call and records only real provider usage', async () => {
  const { request, result } = await eligibleTurn();
  const calls = [];
  const usages = [];
  const usage = {
    prompt_tokens: 120,
    completion_tokens: 20,
    total_tokens: 140,
    prompt_tokens_details: { cached_tokens: 10 },
  };
  const adapter = createTutorGenerativeV2({
    config: { apiKey: 'sk-test-tutor-generative', workspaceId: 'llm-test-workspace', region: 'cn-beijing' },
    model: 'test-tutor-model',
    timeoutMs: 500,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return chatResponse(generatedContent(), usage);
    },
    onProviderUsage: (value) => usages.push(value),
  });
  const generated = await adapter.generate({ request, response: result.response });
  assert.equal(generated.attempted, true);
  assert.equal(generated.providerCalls, 1);
  assert.equal(generated.generated, true);
  assert.equal(generated.fallbackUsed, false);
  assert.equal(generated.model, 'test-tutor-model');
  assert.equal(generated.responseText, 'Look! This is an apple. Say apple!');
  assert.equal(generated.translation, '看！这是苹果。说 apple！');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://llm-test-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-tutor-generative');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, 'test-tutor-model');
  assert.equal(body.response_format.type, 'json_object');
  assert.equal(body.messages[1].role, 'user');
  assert.equal(JSON.stringify(body).includes('transcript'), false);
  assert.deepEqual(usages, [{
    source: 'provider_usage',
    promptTokens: 120,
    completionTokens: 20,
    totalTokens: 140,
    cachedPromptTokens: 10,
    reasoningTokens: 0,
  }]);
  const ledger = createProviderUsageLedger({ now: () => now });
  assert.equal(ledger.record({ route: 'tutor_v2_generative', usage: usages[0] }), true);
  assert.equal(ledger.summary().byRoute.tutor_v2_generative.totalTokens, 140);

  let skippedCalls = 0;
  const skipped = createTutorGenerativeV2({
    config: { apiKey: 'sk-test', workspaceId: 'llm-test', region: 'cn-beijing' },
    fetchImpl: async () => { skippedCalls += 1; return chatResponse(generatedContent()); },
  });
  const notEligible = await skipped.generate({
    request,
    response: { ...result.response, intent: 'chat', action: 'encourage' },
  });
  assert.equal(notEligible.attempted, false);
  assert.equal(notEligible.providerCalls, 0);
  assert.equal(notEligible.fallbackReason, 'not_applicable');
  assert.equal(skippedCalls, 0);

  const unconfigured = createTutorGenerativeV2({
    config: { apiKey: '', workspaceId: '', region: 'cn-beijing' },
    fetchImpl: async () => { skippedCalls += 1; return chatResponse(generatedContent()); },
  });
  const notConfigured = await unconfigured.generate({ request, response: result.response });
  assert.equal(notConfigured.attempted, false);
  assert.equal(notConfigured.providerCalls, 0);
  assert.equal(notConfigured.fallbackReason, 'not_configured');
  assert.equal(skippedCalls, 0);

  const noUsageUsages = [];
  const noUsage = createTutorGenerativeV2({
    config: { apiKey: 'sk-test', workspaceId: 'llm-test', region: 'cn-beijing' },
    fetchImpl: async () => chatResponse(generatedContent()),
    onProviderUsage: (value) => noUsageUsages.push(value),
  });
  const noUsageResult = await noUsage.generate({ request, response: result.response });
  assert.equal(noUsageResult.generated, true);
  assert.equal(noUsageResult.providerCalls, 1);
  assert.deepEqual(noUsageUsages, []);
});

test('Tutor generative adapter falls back on upstream errors, invalid output, timeout and cancellation', async () => {
  const { request, result } = await eligibleTurn();
  const base = { apiKey: 'sk-test', workspaceId: 'llm-test', region: 'cn-beijing' };

  const upstream = createTutorGenerativeV2({
    config: base,
    fetchImpl: async () => new Response('bad gateway', { status: 502 }),
  });
  const upstreamResult = await upstream.generate({ request, response: result.response });
  assert.equal(upstreamResult.attempted, true);
  assert.equal(upstreamResult.providerCalls, 1);
  assert.equal(upstreamResult.generated, false);
  assert.equal(upstreamResult.fallbackReason, 'upstream_error');

  const invalidUsages = [];
  const invalid = createTutorGenerativeV2({
    config: base,
    fetchImpl: async () => chatResponse(JSON.stringify({
      responseText: 'This is apple.',
      translation: '这是苹果。',
      action: 'chat',
    }), { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 }),
    onProviderUsage: (value) => invalidUsages.push(value),
  });
  const invalidResult = await invalid.generate({ request, response: result.response });
  assert.equal(invalidResult.attempted, true);
  assert.equal(invalidResult.providerCalls, 1);
  assert.equal(invalidResult.generated, false);
  assert.equal(invalidResult.fallbackReason, 'invalid_output');
  assert.equal(invalidUsages.length, 1, 'real usage is still accounted when the output is invalid');
  assert.equal(invalidUsages[0].totalTokens, 35);

  const network = createTutorGenerativeV2({
    config: base,
    fetchImpl: async () => { throw new TypeError('network down'); },
  });
  const networkResult = await network.generate({ request, response: result.response });
  assert.equal(networkResult.attempted, true);
  assert.equal(networkResult.providerCalls, 1);
  assert.equal(networkResult.fallbackReason, 'upstream_error');

  let timedOutAborted = false;
  const hangingFetch = async (_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => {
      timedOutAborted = true;
      reject(new DOMException('aborted', 'AbortError'));
    }, { once: true });
  });
  const timed = createTutorGenerativeV2({ config: base, fetchImpl: hangingFetch, timeoutMs: 20 });
  const startedAt = Date.now();
  const timeoutResult = await timed.generate({ request, response: result.response });
  assert.equal(timeoutResult.attempted, true);
  assert.equal(timeoutResult.providerCalls, 1);
  assert.equal(timeoutResult.fallbackReason, 'timeout');
  assert.equal(timedOutAborted, true);
  assert.ok(Date.now() - startedAt < 1000, 'timeout must settle even if fetch ignores resolve');

  let cancelledCalls = 0;
  const cancelled = createTutorGenerativeV2({
    config: base,
    fetchImpl: async () => { cancelledCalls += 1; return chatResponse(generatedContent()); },
  });
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  const cancelledBefore = await cancelled.generate({ request, response: result.response, signal: alreadyAborted.signal });
  assert.equal(cancelledBefore.attempted, false);
  assert.equal(cancelledBefore.providerCalls, 0);
  assert.equal(cancelledBefore.fallbackReason, 'cancelled');
  assert.equal(cancelledCalls, 0);

  const inFlightController = new AbortController();
  let inFlightAborted = false;
  const inFlight = createTutorGenerativeV2({
    config: base,
    timeoutMs: 1000,
    fetchImpl: async (_url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => {
        inFlightAborted = true;
        reject(new DOMException('aborted', 'AbortError'));
      }, { once: true });
    }),
  });
  const pending = inFlight.generate({ request, response: result.response, signal: inFlightController.signal });
  await delay(10);
  inFlightController.abort();
  const cancelledDuring = await pending;
  assert.equal(inFlightAborted, true);
  assert.equal(cancelledDuring.attempted, true);
  assert.equal(cancelledDuring.providerCalls, 1);
  assert.equal(cancelledDuring.fallbackReason, 'cancelled');
});

test('Tutor V2 service gates generative text behind its own flag and preserves rule decisions', async () => {
  const fixedNow = () => now;
  let forbiddenCalls = 0;
  const offService = createTutorV2Service((name) => ({ YAYA_TUTOR_V2_ENABLED: '1', YAYA_TUTOR_GENERATIVE_V2_ENABLED: '0' }[name]), {
    now: fixedNow,
    generateTutorReply: async () => { forbiddenCalls += 1; throw new Error('must not call'); },
  });
  const off = await offService.turn(makeRequest('教我 apple'));
  assert.equal(off.status, 200);
  assert.equal(off.body.generationV2, undefined);
  assert.equal(off.body.decision.token.providerCalls, 0);
  assert.equal(forbiddenCalls, 0);

  const flagAlone = createTutorV2Service((name) => ({
    YAYA_TUTOR_V2_ENABLED: '0', YAYA_TUTOR_GENERATIVE_V2_ENABLED: '1',
  })[name], { now: fixedNow, generateTutorReply: async () => { forbiddenCalls += 1; throw new Error('must not call'); } });
  const denied = await flagAlone.turn(makeRequest('教我 apple'));
  assert.equal(denied.status, 503);
  assert.equal(denied.body.error.code, 'tutor_disabled');
  assert.equal(forbiddenCalls, 0);

  const noProviderService = createTutorV2Service(envFor(), { now: fixedNow });
  const noProvider = await noProviderService.turn(makeRequest('教我 apple'));
  assert.equal(noProvider.status, 200);
  assert.equal(noProvider.body.responseText, off.body.responseText);
  assert.equal(noProvider.body.translation, off.body.translation);
  assert.equal(noProvider.body.generationV2.mode, 'rule_fallback');
  assert.equal(noProvider.body.generationV2.fallbackUsed, true);
  assert.equal(noProvider.body.generationV2.attempted, false);
  assert.equal(noProvider.body.generationV2.fallbackReason, 'not_configured');
  assert.equal(noProvider.body.generationV2.providerCalls, 0);
  assert.equal(noProvider.body.decision.token.providerCalls, 0);

  let generatorCalls = 0;
  const generatedText = 'Look! This is an apple. Say apple!';
  const generatedTranslation = '看！这是苹果。说 apple！';
  const generatedService = createTutorV2Service(envFor(), {
    now: fixedNow,
    generateTutorReply: async ({ request: generatorRequest, response: generatorResponse }) => {
      generatorCalls += 1;
      assert.equal(generatorRequest.input.text, '教我 apple');
      assert.equal(generatorResponse.responseText, off.body.responseText);
      return {
        attempted: true,
        providerCalls: 1,
        generated: true,
        fallbackUsed: false,
        model: 'fake-tutor-model',
        responseText: generatedText,
        translation: generatedTranslation,
      };
    },
  });
  const generated = await generatedService.turn(makeRequest('教我 apple'));
  assert.equal(generated.status, 200);
  assert.equal(generatorCalls, 1);
  assert.equal(generated.body.responseText, generatedText);
  assert.equal(generated.body.translation, generatedTranslation);
  assert.equal(generated.body.action, off.body.action);
  assert.equal(generated.body.difficulty, off.body.difficulty);
  assert.deepEqual(generated.body.targetConceptIds, off.body.targetConceptIds);
  assert.deepEqual(generated.body.sourceRefs, off.body.sourceRefs);
  assert.deepEqual(generated.body.evidenceProposal, off.body.evidenceProposal);
  assert.deepEqual(generated.body.state, off.body.state);
  assert.equal(generated.body.shadow, true);
  assert.deepEqual(generated.body.generationV2, {
    policyVersion: TUTOR_GENERATIVE_V2_POLICY_VERSION,
    promptVersion: TUTOR_GENERATIVE_V2_PROMPT_VERSION,
    mode: 'model',
    model: 'fake-tutor-model',
    attempted: true,
    generated: true,
    fallbackUsed: false,
    providerCalls: 1,
  });
  assert.equal(generated.body.decision.token.providerCalls, 1);
  assert.equal(generated.body.decision.strategyId, off.body.decision.strategyId);
  assert.deepEqual(generated.body.decision.why, off.body.decision.why);
  assert.deepEqual(generated.body.decision.retrieval, off.body.decision.retrieval);

  const fallbackService = createTutorV2Service(envFor(), {
    now: fixedNow,
    generateTutorReply: async () => ({
      attempted: true,
      providerCalls: 1,
      generated: false,
      fallbackUsed: true,
      fallbackReason: 'upstream_error',
      model: 'fake-tutor-model',
    }),
  });
  const fallback = await fallbackService.turn(makeRequest('教我 apple'));
  assert.equal(fallback.body.responseText, off.body.responseText);
  assert.equal(fallback.body.translation, off.body.translation);
  assert.equal(fallback.body.decision.token.providerCalls, 1);
  assert.equal(fallback.body.generationV2.mode, 'rule_fallback');
  assert.equal(fallback.body.generationV2.fallbackUsed, true);
  assert.equal(fallback.body.generationV2.fallbackReason, 'upstream_error');
  assert.equal(fallback.body.generationV2.providerCalls, 1);

  let chatCalls = 0;
  const chatService = createTutorV2Service(envFor(), {
    now: fixedNow,
    generateTutorReply: async () => { chatCalls += 1; return { attempted: true, providerCalls: 1, generated: true }; },
  });
  const chat = await chatService.turn(makeRequest('你好'));
  assert.equal(chat.status, 200);
  assert.equal(chat.body.intent, 'chat');
  assert.equal(chatCalls, 0);
  assert.equal(chat.body.generationV2.fallbackReason, 'not_applicable');
  assert.equal(chat.body.generationV2.providerCalls, 0);
  assert.equal(chat.body.decision.token.providerCalls, 0);
});

test('Node teaching turn wires the default-off tutorGenerative flag and degrades safely without provider config', { timeout: 60_000 }, async (t) => {
  let child = null;
  t.after(async () => {
    if (!child || child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await Promise.race([exited, delay(3000)]);
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await Promise.race([once(child, 'exit'), delay(1000)]);
    }
  });
  const port = await freePort();
  const env = { ...process.env };
  for (const key of Object.values(V2_FEATURE_FLAGS)) env[key] = '0';
  Object.assign(env, {
    PORT: String(port),
    HOST: '127.0.0.1',
    APP_PASSPHRASE: '',
    ADMIN_PASSWORD: '',
    DASHSCOPE_API_KEY: '',
    DASHSCOPE_WORKSPACE_ID: '',
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_TUTOR_GENERATIVE_V2_ENABLED: '1',
  });
  child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  let config = null;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${base}/api/config`);
      if (response.ok) { config = await response.json(); break; }
    } catch { /* not ready yet */ }
    await delay(100);
  }
  assert.ok(config, `test server did not become ready: ${output.slice(-1000)}`);
  assert.equal(config.v2Features.tutor, true);
  assert.equal(config.v2Features.tutorGenerative, true);
  const response = await fetch(`${base}/api/teaching/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify(makeRequest('教我 apple')),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.equal(body.action, 'demonstrate');
  assert.equal(body.intent, 'teach');
  assert.equal(body.generationV2.mode, 'rule_fallback');
  assert.equal(body.generationV2.fallbackUsed, true);
  assert.equal(body.generationV2.attempted, false);
  assert.equal(body.generationV2.providerCalls, 0);
  assert.equal(body.generationV2.fallbackReason, 'not_configured');
  assert.equal(body.decision.token.providerCalls, 0);
  assert.equal(body.shadow, true);
});
