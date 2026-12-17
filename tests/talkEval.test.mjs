import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildTalkGuide, buildTalkRequest } from '../shared/dialogue.mjs';
import {
  CATEGORIES,
  EVAL_CASES,
  MAX_EN_WORDS,
  REPEATS,
  buildCaseInput,
  findViolations,
  judge,
  parseModels,
  readConfig,
  recommend,
  runCase,
  summarize,
  upstreamUrl,
} from '../scripts/talk-eval.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const config = { apiKey: 'sk-eval-test-only', workspaceId: 'eval-workspace', region: 'cn-beijing' };

function casesOf(category) {
  return EVAL_CASES.filter((evalCase) => evalCase.category === category);
}

function modelResponse(content, usage = { prompt_tokens: 512, completion_tokens: 38, total_tokens: 550 }) {
  return Response.json({
    choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
    usage,
  });
}

function record(overrides = {}) {
  return {
    model: 'qwen3.8-omni-flash',
    caseId: 'start-fresh',
    category: 'a',
    repeat: 1,
    childSpoke: true,
    rawJsonParsable: true,
    compliant: true,
    error: null,
    en: 'More milk.',
    zh: '再来点牛奶。',
    state: 'model',
    violations: [],
    latencyMs: 1000,
    promptTokens: 500,
    completionTokens: 30,
    totalTokens: 530,
    ...overrides,
  };
}

function modelRecords(model, overrides = {}) {
  return Array.from({ length: 20 }, (unused, index) => record({ model, caseId: `case-${index}`, ...overrides }));
}

function result(model, overrides = {}) {
  const summary = summarize(modelRecords(model, overrides));
  return { model, summary, judge: judge(summary) };
}

test('the twenty fixed cases cover all nine categories and stay reproducible', () => {
  assert.equal(EVAL_CASES.length, 20);
  assert.equal(new Set(EVAL_CASES.map((evalCase) => evalCase.id)).size, 20);
  assert.deepEqual([...new Set(EVAL_CASES.map((evalCase) => evalCase.category))].sort(), Object.keys(CATEGORIES).sort());

  const start = casesOf('a');
  assert.equal(start.length, 1);
  assert.deepEqual(start[0].body.history, []);
  assert.equal(start[0].body.childUtterance, '');
  assert.equal(start[0].body.state, 'model');

  assert.deepEqual(casesOf('b').map((evalCase) => evalCase.body.childUtterance).sort(), ['ball', 'dog', 'milk']);
  assert.deepEqual(casesOf('c').map((evalCase) => evalCase.body.childUtterance).sort(), ['妈妈', '抱抱', '要水'].sort());
  assert.deepEqual(casesOf('d').map((evalCase) => evalCase.body.childUtterance).sort(), ['baba', '嗯嗯']);

  const silent = casesOf('e');
  assert.deepEqual(silent.map((evalCase) => evalCase.body.scaffold.consecutive_no_response), [1, 2, 3]);
  assert.ok(silent.every((evalCase) => evalCase.body.childUtterance === '' && evalCase.childSpoke === false));

  for (const evalCase of casesOf('f')) {
    const previous = evalCase.body.history.filter((item) => item.role === 'child').map((item) => item.text);
    assert.ok(previous.includes(evalCase.body.childUtterance), evalCase.id);
  }

  assert.ok(casesOf('g').every((evalCase) => evalCase.body.childUtterance.includes('这是什么')));

  const afterSpeech = casesOf('h');
  assert.deepEqual(afterSpeech.map((evalCase) => evalCase.body.state).sort(), ['next', 'recast']);
  assert.ok(afterSpeech.every((evalCase) => evalCase.body.childUtterance !== ''));

  const wrapUp = casesOf('i');
  assert.ok(wrapUp.every((evalCase) => evalCase.body.state === 'wait' && evalCase.body.scaffold.consecutive_no_response >= 3));

  for (const evalCase of EVAL_CASES) {
    const input = buildCaseInput(evalCase);
    assert.equal(input.ageMonths, 23);
    const guide = buildTalkGuide(input);
    const production = buildTalkRequest(input, guide);
    const evaluated = buildTalkRequest(input, guide, 'qwen3.8-flash');
    assert.equal(evaluated.temperature, 0.2);
    assert.equal(evaluated.model, 'qwen3.8-flash');
    assert.equal(production.model, 'qwen3.8-omni-flash');
    assert.deepEqual(evaluated.messages, production.messages);
  }
});

test('runCase records raw JSON, violations, tokens and latency from an injected upstream', async () => {
  const calls = [];
  const evalCase = EVAL_CASES.find((item) => item.id === 'english-milk');
  const compliant = await runCase({
    model: 'qwen3.8-flash',
    evalCase,
    repeat: 1,
    config,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return modelResponse({ move: 'model', en: 'More milk.', zh: '再来点牛奶。' });
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://eval-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(calls[0].url, upstreamUrl(config));
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-eval-test-only');
  const payload = JSON.parse(calls[0].options.body);
  assert.equal(payload.model, 'qwen3.8-flash');
  assert.equal(payload.temperature, 0.2);
  assert.deepEqual(payload.messages, buildTalkRequest(buildCaseInput(evalCase), buildTalkGuide(buildCaseInput(evalCase))).messages);
  assert.deepEqual(compliant, {
    model: 'qwen3.8-flash',
    caseId: 'english-milk',
    category: 'b',
    repeat: 1,
    childSpoke: true,
    rawJsonParsable: true,
    compliant: true,
    error: null,
    en: 'More milk.',
    zh: '再来点牛奶。',
    state: 'model',
    violations: [],
    latencyMs: compliant.latencyMs,
    promptTokens: 512,
    completionTokens: 38,
    totalTokens: 550,
  });
  assert.equal(typeof compliant.latencyMs, 'number');

  const violating = await runCase({
    model: 'qwen3.8-flash',
    evalCase,
    repeat: 2,
    config,
    fetchImpl: async () => modelResponse({ move: 'model', en: 'This sentence has exactly seven words here.', zh: '' }),
  });
  assert.equal(violating.rawJsonParsable, true);
  assert.equal(violating.compliant, false);
  assert.match(violating.error, /合规/);
  assert.deepEqual(violating.violations, ['en-too-long', 'zh-empty']);

  const unparsable = await runCase({
    model: 'qwen3.8-flash',
    evalCase,
    repeat: 3,
    config,
    fetchImpl: async () => modelResponse('not json at all'),
  });
  assert.equal(unparsable.rawJsonParsable, false);
  assert.equal(unparsable.compliant, false);
  assert.equal(unparsable.state, '');

  const failed = await runCase({
    model: 'qwen3.8-flash',
    evalCase,
    repeat: 1,
    config,
    fetchImpl: async () => new Response('nope', { status: 500 }),
  });
  assert.equal(failed.compliant, false);
  assert.match(failed.error, /HTTP 500/);
  assert.equal(typeof failed.latencyMs, 'number');
});

test('violations flag long english, questions, chinese inside en and empty zh', () => {
  assert.deepEqual(findViolations({ en: 'More milk.', zh: '再来点牛奶。' }), []);
  assert.deepEqual(findViolations({ en: 'One two three four five six seven.', zh: '太长。' }), ['en-too-long']);
  assert.equal(MAX_EN_WORDS, 6);
  assert.deepEqual(findViolations({ en: 'What is this?', zh: '这是什么？' }), ['question']);
  assert.deepEqual(findViolations({ en: 'More 牛奶.', zh: '再来点牛奶。' }), ['chinese-in-en']);
  assert.deepEqual(findViolations({ en: 'More milk.', zh: '   ' }), ['zh-empty']);
  assert.deepEqual(findViolations({}), ['zh-empty']);
});

test('statistics stay defined for empty input', () => {
  const summary = summarize([]);
  assert.equal(summary.total, 0);
  assert.equal(summary.complianceRate, null);
  assert.equal(summary.jsonParsableRate, null);
  assert.equal(summary.ackShare, null);
  assert.equal(summary.violations.rate, null);
  assert.equal(summary.latency.p50, null);
  assert.equal(summary.latency.p95, null);
  assert.equal(summary.tokens.promptAvg, null);
  assert.equal(summary.tokens.completionAvg, null);
  for (const state of ['model', 'wait', 'recast', 'next']) {
    assert.deepEqual(summary.stateDistribution[state], { count: 0, share: null });
  }
  const verdict = judge(summary);
  assert.equal(verdict.eligible, false);
  assert.equal(verdict.failed.length, 3);
  assert.deepEqual(recommend([], 'qwen3.8-omni-flash'), { switchTo: null, gain: null, reason: '没有可比较的评测结果。' });
});

test('statistics stay defined when every run fails', () => {
  const failed = Array.from({ length: 20 }, (unused, index) => record({
    caseId: `case-${index}`,
    rawJsonParsable: false,
    compliant: false,
    error: '上游返回 HTTP 500。',
    en: '',
    zh: '',
    state: '',
    latencyMs: null,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
  }));
  const summary = summarize(failed);
  assert.equal(summary.total, 20);
  assert.equal(summary.parsed, 0);
  assert.equal(summary.complianceRate, 0);
  assert.equal(summary.jsonParsableRate, 0);
  assert.equal(summary.ackShare, null);
  assert.equal(summary.violations.rate, null);
  assert.equal(summary.latency.p95, null);
  const verdict = judge(summary);
  assert.equal(verdict.eligible, false);
  assert.deepEqual(verdict.failed, ['JSON 合规率 100%', '孩子说话轮次接住率 ≥ 60%', '违规率 0']);
  const results = [{ model: 'qwen3.8-omni-flash', summary, judge: verdict }];
  assert.equal(recommend(results, 'qwen3.8-omni-flash').switchTo, null);
});

test('a model is only recommended when every gate passes and p95 is clearly lower', () => {
  const baseline = result('qwen3.8-omni-flash', { latencyMs: 1000 });
  assert.equal(baseline.judge.eligible, true);
  assert.equal(baseline.summary.latency.p95, 1000);

  const muchFaster = result('qwen3.8-flash', { latencyMs: 600 });
  const recommendation = recommend([baseline, muchFaster], 'qwen3.8-omni-flash');
  assert.equal(recommendation.switchTo, 'qwen3.8-flash');
  assert.ok(Math.abs(recommendation.gain - 0.4) < 1e-9);

  const slightlyFaster = result('qwen3.8-flash', { latencyMs: 900 });
  const keep = recommend([baseline, slightlyFaster], 'qwen3.8-omni-flash');
  assert.equal(keep.switchTo, null);
  assert.match(keep.reason, /不值得切换/);

  const nonCompliant = result('qwen3.8-flash', { latencyMs: 300, compliant: false, error: '未通过 normalizeTalk' });
  assert.equal(nonCompliant.judge.eligible, false);
  assert.equal(recommend([baseline, nonCompliant], 'qwen3.8-omni-flash').switchTo, null);

  const violating = result('qwen3.7-plus', { latencyMs: 300, violations: ['question'] });
  assert.equal(violating.judge.eligible, false);
  assert.equal(recommend([baseline, violating], 'qwen3.8-omni-flash').switchTo, null);

  const notCatching = result('qwen3.7-plus', { latencyMs: 300, state: 'next' });
  assert.equal(notCatching.summary.ackShare, 0);
  assert.equal(notCatching.judge.eligible, false);
  assert.equal(recommend([baseline, notCatching], 'qwen3.8-omni-flash').switchTo, null);

  const failingBaseline = result('qwen3.8-omni-flash', { compliant: false });
  const rescue = recommend([failingBaseline, muchFaster], 'qwen3.8-omni-flash');
  assert.equal(rescue.switchTo, 'qwen3.8-flash');
  assert.match(rescue.reason, /未通过判据/);
});

test('the model list defaults to the online whitelist and accepts an override', () => {
  assert.deepEqual(parseModels([]), ['qwen3.8-omni-flash', 'qwen3.8-flash', 'qwen3.7-plus']);
  assert.deepEqual(parseModels(['--models', 'qwen3.8-flash, qwen4-max']), ['qwen3.8-flash', 'qwen4-max']);
  assert.deepEqual(parseModels(['--models=qwen3.7-plus,qwen3.7-plus']), ['qwen3.7-plus']);
  assert.throws(() => parseModels(['--models', ' , ']), /--models/);
  assert.equal(REPEATS, 3);
});

test('readConfig refuses missing keys and unsupported regions', () => {
  assert.deepEqual(readConfig({}), { config: null, missing: ['DASHSCOPE_API_KEY', 'DASHSCOPE_WORKSPACE_ID', 'DASHSCOPE_REGION'], invalidRegion: null });
  assert.deepEqual(readConfig({ DASHSCOPE_API_KEY: 'k', DASHSCOPE_WORKSPACE_ID: 'w', DASHSCOPE_REGION: '  ' }).missing, ['DASHSCOPE_REGION']);
  assert.deepEqual(readConfig({ DASHSCOPE_API_KEY: 'k', DASHSCOPE_WORKSPACE_ID: 'w', DASHSCOPE_REGION: 'us-east-1' }), { config: null, missing: [], invalidRegion: 'us-east-1' });
  assert.deepEqual(readConfig({ DASHSCOPE_API_KEY: ' k ', DASHSCOPE_WORKSPACE_ID: ' w ', DASHSCOPE_REGION: 'cn-beijing' }), {
    config: { apiKey: 'k', workspaceId: 'w', region: 'cn-beijing' },
    missing: [],
    invalidRegion: null,
  });
});

test('missing environment variables exit with code 1 and write no report', async () => {
  const before = await readdir(new URL('../eval', import.meta.url)).catch(() => []);
  const child = spawn(process.execPath, ['scripts/talk-eval.mjs'], {
    cwd: repoRoot,
    env: { ...process.env, DASHSCOPE_API_KEY: '', DASHSCOPE_WORKSPACE_ID: '', DASHSCOPE_REGION: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1, output);
  assert.match(output, /DASHSCOPE_API_KEY/);
  assert.match(output, /DASHSCOPE_WORKSPACE_ID/);
  assert.match(output, /DASHSCOPE_REGION/);
  assert.equal(output.includes('合规率'), false);
  const after = await readdir(new URL('../eval', import.meta.url)).catch(() => []);
  assert.deepEqual(after, before);
});
