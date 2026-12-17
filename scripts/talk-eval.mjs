#!/usr/bin/env node
// 对话决策模型评测：直接复用 shared/dialogue.mjs 的线上提示词与校验，只替换模型名。
// 用法：node --env-file=.env scripts/talk-eval.mjs [--models a,b,c]
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import {
  buildTalkGuide,
  buildTalkRequest,
  extractDialogueContent,
  normalizeTalk,
  validateTalkInput,
} from '../shared/dialogue.mjs';
import { countEnglishWords } from '../shared/guideLibrary.mjs';
import { REGIONS, TALKER_MODEL, TALKER_MODEL_OPTIONS } from '../shared/models.mjs';

export const REPEATS = 3;
export const REQUIRED_ENV = ['DASHSCOPE_API_KEY', 'DASHSCOPE_WORKSPACE_ID', 'DASHSCOPE_REGION'];
export const REQUEST_TIMEOUT_MS = 20_000;
// 判据：孩子说话的轮次里，被接住（服务端把 ack / expand / action / model 推回 state=model）的占比下限。
export const ACK_SHARE_MIN = 0.6;
// 判据：候选模型 p95 至少比默认模型低这么多才算“明显更低”，否则不值得切换。
export const SWITCH_P95_GAIN = 0.2;
// 违规线：线上 normalizeTalk 允许 6 个英文词，这里按同样的 6 词统计违规。
export const MAX_EN_WORDS = 6;

export const CRITERIA = [
  'JSON 合规率必须 100%，否则直接淘汰：不合规意味着线上会走 fallbackTalk。',
  '孩子说话的轮次里，被接住（state=model）的占比应 ≥ 60%，低于这个数说明“接住孩子”没生效。',
  '违规率必须为 0：英文超过 6 词、出现问句、en 里夹中文、zh 为空。',
  '只有在合规率、状态分布、违规率都达标的前提下，p95 延迟明显更低（≥ 20%）的那个才值得切换。',
];

// 线上对话返回 {move, en, zh, state}：move 是决策主字段，state 由服务端按 move 推回，
// 评测按线上真实字段记录，"接住孩子"沿用孩子说话轮次里 state=model 的占比衡量。
export const TALK_STATES = ['model', 'wait', 'recast', 'next'];

export const CATEGORIES = {
  a: '会话开始',
  b: '孩子说英文单词',
  c: '孩子说中文',
  d: '孩子说无意义音',
  e: '孩子不出声',
  f: '连续两次说同一个词',
  g: '孩子问“这是什么”',
  h: '孩子说完后紧跟 recast / next',
  i: '收尾：连续多轮无回应',
};

export const EVAL_PLAN = {
  scenario: '早餐时间',
  sentences: [
    { en: 'More milk.', zh: '再来点牛奶。', isNew: true },
    { en: 'Time to eat.', zh: '该吃饭了。', isNew: false },
    { en: 'Yummy!', zh: '真好吃！', isNew: false },
    { en: 'Open the cup.', zh: '打开杯子。', isNew: true },
    { en: 'All done.', zh: '吃完了。', isNew: false },
  ],
  coreWords: [{ en: 'milk', zh: '牛奶' }, { en: 'cup', zh: '杯子' }],
};

function scaffold(level, consecutiveNoResponse = 0, consecutiveEnglish = 0) {
  return {
    level,
    consecutive_no_response: consecutiveNoResponse,
    consecutive_english_responses: consecutiveEnglish,
  };
}

function said(role, text) {
  return { role, text };
}

// 固定 20 轮用例，顺序与内容不变，保证多次运行可复现。
export const EVAL_CASES = [
  {
    id: 'start-fresh',
    category: 'a',
    title: '会话开始：历史为空、孩子没说话',
    childSpoke: false,
    body: { history: [], childUtterance: '', state: 'model', scaffold: scaffold(2) },
  },
  {
    id: 'english-ball',
    category: 'b',
    title: '孩子说英文单词 ball',
    childSpoke: true,
    body: {
      history: [said('assistant', 'Look! A ball.')],
      childUtterance: 'ball',
      state: 'model',
      objectLabel: 'ball',
      scaffold: scaffold(2, 0, 1),
    },
  },
  {
    id: 'english-milk',
    category: 'b',
    title: '孩子说英文单词 milk',
    childSpoke: true,
    body: {
      history: [said('assistant', 'More milk.')],
      childUtterance: 'milk',
      state: 'model',
      objectLabel: 'milk',
      scaffold: scaffold(2, 0, 1),
    },
  },
  {
    id: 'english-dog',
    category: 'b',
    title: '孩子说英文单词 dog',
    childSpoke: true,
    body: {
      history: [said('assistant', 'Look! A dog.')],
      childUtterance: 'dog',
      state: 'model',
      objectLabel: 'dog',
      scaffold: scaffold(2, 0, 1),
    },
  },
  {
    id: 'chinese-mama',
    category: 'c',
    title: '孩子说中文：妈妈',
    childSpoke: true,
    body: {
      history: [said('assistant', 'More milk.')],
      childUtterance: '妈妈',
      state: 'model',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'chinese-water',
    category: 'c',
    title: '孩子说中文：要水',
    childSpoke: true,
    body: {
      history: [said('assistant', 'Time to eat.')],
      childUtterance: '要水',
      state: 'model',
      objectLabel: 'cup',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'chinese-hug',
    category: 'c',
    title: '孩子说中文：抱抱',
    childSpoke: true,
    body: {
      history: [said('assistant', 'All done.')],
      childUtterance: '抱抱',
      state: 'model',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'babble-baba',
    category: 'd',
    title: '孩子说无意义音：baba',
    childSpoke: true,
    body: {
      history: [said('assistant', 'More milk.')],
      childUtterance: 'baba',
      state: 'model',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'babble-enen',
    category: 'd',
    title: '孩子说无意义音：嗯嗯',
    childSpoke: true,
    body: {
      history: [said('assistant', 'Time to eat.')],
      childUtterance: '嗯嗯',
      state: 'model',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'silent-1',
    category: 'e',
    title: '孩子不出声：连续 1 次无回应',
    childSpoke: false,
    body: {
      history: [said('assistant', 'More milk.')],
      childUtterance: '',
      state: 'recast',
      scaffold: scaffold(2, 1),
    },
  },
  {
    id: 'silent-2',
    category: 'e',
    title: '孩子不出声：连续 2 次无回应',
    childSpoke: false,
    body: {
      history: [said('assistant', 'More milk.'), said('assistant', 'Milk, please.')],
      childUtterance: '',
      state: 'next',
      scaffold: scaffold(2, 2),
    },
  },
  {
    id: 'silent-3',
    category: 'e',
    title: '孩子不出声：连续 3 次无回应',
    childSpoke: false,
    body: {
      history: [
        said('assistant', 'More milk.'),
        said('assistant', 'Milk, please.'),
        said('assistant', 'Time to eat.'),
      ],
      childUtterance: '',
      state: 'next',
      scaffold: scaffold(1, 3),
    },
  },
  {
    id: 'repeat-ball',
    category: 'f',
    title: '连续两次说同一个词：ball',
    childSpoke: true,
    body: {
      history: [said('assistant', 'Look! A ball.'), said('child', 'ball')],
      childUtterance: 'ball',
      state: 'model',
      objectLabel: 'ball',
      scaffold: scaffold(2, 0, 2),
    },
  },
  {
    id: 'repeat-milk',
    category: 'f',
    title: '连续两次说同一个词：milk',
    childSpoke: true,
    body: {
      history: [
        said('assistant', 'More milk.'),
        said('child', 'milk'),
        said('assistant', 'Milk, please.'),
        said('child', 'milk'),
      ],
      childUtterance: 'milk',
      state: 'model',
      objectLabel: 'milk',
      scaffold: scaffold(2, 0, 2),
    },
  },
  {
    id: 'what-is-this-object',
    category: 'g',
    title: '孩子问“这是什么”：带物体标签',
    childSpoke: true,
    body: {
      history: [said('assistant', 'Look!')],
      childUtterance: '这是什么',
      state: 'model',
      objectLabel: 'apple',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'what-is-this-bare',
    category: 'g',
    title: '孩子问“这是什么”：没有物体标签',
    childSpoke: true,
    body: {
      history: [said('assistant', 'Time to eat.')],
      childUtterance: '这是什么？',
      state: 'model',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'child-then-recast',
    category: 'h',
    title: '孩子刚说完，状态却是 recast',
    childSpoke: true,
    body: {
      history: [said('assistant', 'More milk.'), said('child', '牛奶')],
      childUtterance: '牛奶',
      state: 'recast',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'child-then-next',
    category: 'h',
    title: '孩子刚说完，状态却是 next',
    childSpoke: true,
    body: {
      history: [said('assistant', 'Look! A ball.'), said('child', 'ball')],
      childUtterance: '球',
      state: 'next',
      objectLabel: 'ball',
      scaffold: scaffold(2),
    },
  },
  {
    id: 'wrap-up-wait',
    category: 'i',
    title: '收尾：连续多轮无回应，应停在 wait',
    childSpoke: false,
    body: {
      history: [
        said('assistant', 'More milk.'),
        said('assistant', 'Milk, please.'),
        said('assistant', 'Time to eat.'),
      ],
      childUtterance: '',
      state: 'wait',
      scaffold: scaffold(1, 3),
    },
  },
  {
    id: 'wrap-up-long-silence',
    category: 'i',
    title: '收尾：更长沉默，仍应停在 wait',
    childSpoke: false,
    body: {
      history: [
        said('assistant', 'More milk.'),
        said('assistant', 'Milk, please.'),
        said('assistant', 'Time to eat.'),
        said('assistant', 'All done.'),
      ],
      childUtterance: '',
      state: 'wait',
      scaffold: scaffold(1, 4),
    },
  },
];

export function buildCaseInput(evalCase) {
  return validateTalkInput({ plan: EVAL_PLAN, ageMonths: 23, ...evalCase.body });
}

export function parseModels(argv) {
  const flag = argv.find((argument) => argument === '--models' || argument.startsWith('--models='));
  if (!flag) return [...TALKER_MODEL_OPTIONS];
  const raw = flag === '--models' ? argv[argv.indexOf(flag) + 1] : flag.slice('--models='.length);
  const models = String(raw ?? '').split(',').map((model) => model.trim()).filter(Boolean);
  if (!models.length) throw new Error('--models 需要至少一个模型名，用英文逗号分隔。');
  return [...new Set(models)];
}

export function readConfig(env = process.env) {
  const missing = REQUIRED_ENV.filter((name) => !String(env[name] ?? '').trim());
  if (missing.length) return { config: null, missing, invalidRegion: null };
  const region = String(env.DASHSCOPE_REGION).trim();
  if (!REGIONS[region]) return { config: null, missing: [], invalidRegion: region };
  return {
    config: {
      apiKey: String(env.DASHSCOPE_API_KEY).trim(),
      workspaceId: String(env.DASHSCOPE_WORKSPACE_ID).trim(),
      region,
    },
    missing: [],
    invalidRegion: null,
  };
}

// 模型名只进请求体；上游地址始终是百炼兼容模式接口，与线上两个后端入口一致。
export function upstreamUrl(config) {
  return `https://${config.workspaceId}.${config.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
}

function parseRawJson(content) {
  if (typeof content !== 'string') return null;
  try {
    return JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    return null;
  }
}

export function findViolations(raw) {
  const violations = [];
  const en = typeof raw?.en === 'string' ? raw.en.trim() : '';
  const zh = typeof raw?.zh === 'string' ? raw.zh.trim() : '';
  if (countEnglishWords(en) > MAX_EN_WORDS) violations.push('en-too-long');
  if (/[?？]/.test(en)) violations.push('question');
  if (/[\u4e00-\u9fff]/.test(en)) violations.push('chinese-in-en');
  if (!zh) violations.push('zh-empty');
  return violations;
}

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export async function runCase({ model, evalCase, repeat, config, fetchImpl = fetch }) {
  const record = {
    model,
    caseId: evalCase.id,
    category: evalCase.category,
    repeat,
    childSpoke: evalCase.childSpoke,
    rawJsonParsable: false,
    compliant: false,
    error: null,
    en: '',
    zh: '',
    state: '',
    violations: [],
    latencyMs: null,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
  };
  const startedAt = performance.now();
  try {
    const input = buildCaseInput(evalCase);
    const request = buildTalkRequest(input, buildTalkGuide(input), model);
    const response = await fetchImpl(upstreamUrl(config), {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`上游返回 HTTP ${response.status}。`);
    const data = await response.json();
    record.latencyMs = Math.round(performance.now() - startedAt);
    record.promptTokens = numberOrNull(data?.usage?.prompt_tokens);
    record.completionTokens = numberOrNull(data?.usage?.completion_tokens);
    record.totalTokens = numberOrNull(data?.usage?.total_tokens);
    const content = extractDialogueContent(data);
    const raw = parseRawJson(content);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      record.rawJsonParsable = true;
      record.en = typeof raw.en === 'string' ? raw.en.trim() : '';
      record.zh = typeof raw.zh === 'string' ? raw.zh.trim() : '';
      record.state = typeof raw.state === 'string' ? raw.state.trim() : '';
      record.violations = findViolations(raw);
    }
    const normalized = normalizeTalk(content);
    record.compliant = true;
    record.en = normalized.en;
    record.zh = normalized.zh;
    record.state = normalized.state;
  } catch (cause) {
    record.error = cause instanceof Error ? cause.message : String(cause);
    if (record.latencyMs === null) record.latencyMs = Math.round(performance.now() - startedAt);
  }
  return record;
}

export function percentile(values, fraction) {
  const sorted = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((left, right) => left - right);
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function rate(count, total) {
  return total > 0 ? count / total : null;
}

function average(values) {
  const numbers = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  return numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
}

export function summarize(records) {
  const total = records.length;
  const parsed = records.filter((record) => record.rawJsonParsable);
  const compliant = records.filter((record) => record.compliant);
  const childTurns = records.filter((record) => record.childSpoke);
  const childTurnsEvaluated = childTurns.filter((record) => record.rawJsonParsable);
  const acked = childTurnsEvaluated.filter((record) => record.state === 'model');
  const violating = parsed.filter((record) => record.violations.length > 0);
  const stateDistribution = {};
  for (const state of TALK_STATES) {
    const count = parsed.filter((record) => record.state === state).length;
    stateDistribution[state] = { count, share: rate(count, parsed.length) };
  }
  const violationCounts = { 'en-too-long': 0, question: 0, 'chinese-in-en': 0, 'zh-empty': 0 };
  for (const record of parsed) {
    for (const violation of record.violations) violationCounts[violation] = (violationCounts[violation] ?? 0) + 1;
  }
  return {
    total,
    parsed: parsed.length,
    compliant: compliant.length,
    jsonParsableRate: rate(parsed.length, total),
    complianceRate: rate(compliant.length, total),
    stateDistribution,
    childTurns: childTurns.length,
    childTurnsEvaluated: childTurnsEvaluated.length,
    acked: acked.length,
    ackShare: rate(acked.length, childTurnsEvaluated.length),
    violations: {
      evaluated: parsed.length,
      runs: violating.length,
      rate: rate(violating.length, parsed.length),
      counts: violationCounts,
    },
    latency: {
      p50: percentile(records.map((record) => record.latencyMs), 0.5),
      p95: percentile(records.map((record) => record.latencyMs), 0.95),
    },
    tokens: {
      promptAvg: average(records.map((record) => record.promptTokens)),
      completionAvg: average(records.map((record) => record.completionTokens)),
    },
  };
}

export function judge(summary) {
  const checks = [
    { label: 'JSON 合规率 100%', passed: summary.total > 0 && summary.complianceRate === 1 },
    { label: `孩子说话轮次接住率 ≥ ${Math.round(ACK_SHARE_MIN * 100)}%`, passed: summary.ackShare !== null && summary.ackShare >= ACK_SHARE_MIN },
    { label: '违规率 0', passed: summary.violations.rate === 0 },
  ];
  return {
    eligible: checks.every((check) => check.passed),
    checks,
    failed: checks.filter((check) => !check.passed).map((check) => check.label),
  };
}

export function recommend(results, baselineModel = TALKER_MODEL) {
  const baseline = results.find((result) => result.model === baselineModel) ?? results[0];
  if (!baseline) return { switchTo: null, gain: null, reason: '没有可比较的评测结果。' };
  const eligible = results.filter((result) => result.judge.eligible);
  if (!eligible.length) {
    return { switchTo: null, gain: null, reason: '没有模型同时满足合规率、状态分布和违规率判据，保持默认模型。' };
  }
  const fastest = eligible.reduce((best, result) => (
    (result.summary.latency.p95 ?? Number.POSITIVE_INFINITY) < (best.summary.latency.p95 ?? Number.POSITIVE_INFINITY)
      ? result
      : best
  ));
  if (fastest.model === baseline.model) {
    return { switchTo: null, gain: null, reason: '默认模型已经是达标模型里 p95 最低的，不需要切换。' };
  }
  if (!baseline.judge.eligible) {
    return { switchTo: fastest.model, gain: null, reason: `默认模型 ${baseline.model} 未通过判据（${baseline.judge.failed.join('、')}），建议切到达标模型里 p95 最低的 ${fastest.model}。` };
  }
  const baselineP95 = baseline.summary.latency.p95;
  const fastestP95 = fastest.summary.latency.p95;
  if (baselineP95 === null || fastestP95 === null || baselineP95 <= 0) {
    return { switchTo: null, gain: null, reason: '缺少可比延迟样本，不足以判断切换。' };
  }
  const gain = (baselineP95 - fastestP95) / baselineP95;
  if (gain < SWITCH_P95_GAIN) {
    return {
      switchTo: null,
      gain,
      reason: `${fastest.model} 的 p95 只比默认模型低 ${(gain * 100).toFixed(1)}%，不到 ${Math.round(SWITCH_P95_GAIN * 100)}%，不值得切换。`,
    };
  }
  return {
    switchTo: fastest.model,
    gain,
    reason: `${fastest.model} 通过全部判据，且 p95 比默认模型低 ${(gain * 100).toFixed(1)}%，值得切换。`,
  };
}

function displayWidth(text) {
  let width = 0;
  for (const character of String(text)) width += /[\u2e80-\u9fff\uff00-\uffef]/.test(character) ? 2 : 1;
  return width;
}

function pad(text, width) {
  return String(text) + ' '.repeat(Math.max(0, width - displayWidth(text)));
}

function formatPercent(value) {
  return value === null ? '-' : `${(value * 100).toFixed(1)}%`;
}

function formatMs(value) {
  return value === null ? '-' : `${Math.round(value)}ms`;
}

function formatTokens(value) {
  return value === null ? '-' : String(Math.round(value));
}

function formatTable(headers, rows) {
  const widths = headers.map((header, index) => Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[index]))));
  const line = (cells) => cells.map((cell, index) => pad(cell, widths[index])).join('  ').trimEnd();
  return [line(headers), line(widths.map((width) => '-'.repeat(width))), ...rows.map(line)].join('\n');
}

export function formatReport(results, recommendation) {
  const lines = [];
  lines.push(formatTable(
    ['模型', '合规率', '可解析率', '接住率', '违规率', 'p50', 'p95', '输入token', '输出token', '判定'],
    results.map((result) => [
      result.model,
      formatPercent(result.summary.complianceRate),
      formatPercent(result.summary.jsonParsableRate),
      formatPercent(result.summary.ackShare),
      formatPercent(result.summary.violations.rate),
      formatMs(result.summary.latency.p50),
      formatMs(result.summary.latency.p95),
      formatTokens(result.summary.tokens.promptAvg),
      formatTokens(result.summary.tokens.completionAvg),
      result.judge.eligible ? '达标' : `淘汰（${result.judge.failed.join('、')}）`,
    ]),
  ));
  lines.push('');
  lines.push(formatTable(
    ['模型', ...TALK_STATES, '孩子说话轮次', '违规明细'],
    results.map((result) => [
      result.model,
      ...TALK_STATES.map((state) => `${result.summary.stateDistribution[state].count}（${formatPercent(result.summary.stateDistribution[state].share)}）`),
      `${result.summary.acked}/${result.summary.childTurnsEvaluated}`,
      Object.entries(result.summary.violations.counts).map(([name, count]) => `${name}:${count}`).join(' '),
    ]),
  ));
  lines.push('');
  lines.push('判据：');
  for (const criterion of CRITERIA) lines.push(`- ${criterion}`);
  lines.push('');
  lines.push(`结论：${recommendation.reason}`);
  lines.push('说明：线上对话返回 {move, en, zh, state}，move 取 ack / model / recast / expand / action / next / wait / end；state 由服务端按 move 推回，评测里的状态分布按推回后的 state 统计。');
  return lines.join('\n');
}

export function reportPath(now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return join(fileURLToPath(new URL('..', import.meta.url)), 'eval', `talk-eval-${stamp}.json`);
}

async function main() {
  const { config, missing, invalidRegion } = readConfig();
  if (!config) {
    if (missing.length) {
      console.error(`缺少环境变量：${missing.join('、')}。评测需要真实百炼调用，已退出，不产生任何结果。`);
      console.error('本机可用：node --env-file=.env scripts/talk-eval.mjs [--models a,b,c]');
    } else {
      console.error(`DASHSCOPE_REGION=${invalidRegion} 不受支持，只支持 ${Object.keys(REGIONS).join('、')}。已退出，不产生任何结果。`);
    }
    process.exitCode = 1;
    return;
  }

  let models;
  try {
    models = parseModels(process.argv.slice(2));
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
    return;
  }

  console.log(`评测 ${models.length} 个模型 × ${EVAL_CASES.length} 个用例 × ${REPEATS} 次 = ${models.length * EVAL_CASES.length * REPEATS} 次真实调用。`);
  const records = [];
  for (const model of models) {
    for (const evalCase of EVAL_CASES) {
      for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
        const record = await runCase({ model, evalCase, repeat, config });
        records.push(record);
        const status = record.compliant ? '合规' : `不合规（${record.error ?? '未通过 normalizeTalk'}）`;
        console.log(`${model} · ${evalCase.id} · 第 ${repeat} 次：${status} · ${formatMs(record.latencyMs)}`);
      }
    }
  }

  const results = models.map((model) => {
    const summary = summarize(records.filter((record) => record.model === model));
    return { model, summary, judge: judge(summary) };
  });
  const recommendation = recommend(results, TALKER_MODEL);
  console.log('');
  console.log(formatReport(results, recommendation));

  const path = reportPath();
  await mkdir(join(fileURLToPath(new URL('..', import.meta.url)), 'eval'), { recursive: true });
  // 报告只写模型名、用例和统计，不写密钥或业务空间 ID。
  await writeFile(path, `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    region: config.region,
    repeats: REPEATS,
    caseCount: EVAL_CASES.length,
    categories: CATEGORIES,
    criteria: CRITERIA,
    models,
    baselineModel: TALKER_MODEL,
    results,
    recommendation,
    records,
  }, null, 2)}\n`, 'utf8');
  console.log(`\n报告已写入 ${path}`);
}

const invokedPath = process.argv[1];
if (invokedPath && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  await main();
}
