#!/usr/bin/env node
// 批量生成词条：按 content/milestones.json 里每个里程碑的 planned 词表，用 qwen4-max 逐个生成符合 content/schema.json 的词条。
// 只在本机运行，不进 CI：node --env-file=.env scripts/generate-content.mjs [--limit 20] [--force]
// 生成结果一律 reviewed: false，必须人工审校通过才能改成 true。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REGIONS } from '../shared/models.mjs';
import { redactSecrets } from '../functions/security.mjs';
import { REJECTED_FILE, validateLibrary } from './build-content.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const contentDir = join(root, 'content');
const schemaPath = join(contentDir, 'schema.json');

// 生成任务重、要质量：固定用最强的一档，模型名不随环境变量变。
export const MODEL = 'qwen4-max';
export const MAX_BATCH = 20;
export const REQUEST_TIMEOUT_MS = 60_000;
export const REQUIRED_ENV = ['DASHSCOPE_API_KEY', 'DASHSCOPE_WORKSPACE_ID', 'DASHSCOPE_REGION'];
const WORKSPACE_ID = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/;

export function readConfig(env = process.env) {
  const missing = REQUIRED_ENV.filter((name) => !String(env[name] ?? '').trim());
  if (missing.length) return { config: null, missing, invalid: null };

  const apiKey = String(env.DASHSCOPE_API_KEY).trim();
  const workspaceId = String(env.DASHSCOPE_WORKSPACE_ID).trim();
  const region = String(env.DASHSCOPE_REGION).trim();
  // 区域和空间 ID 会拼进上游域名，格式不对就不发请求，免得把密钥发到别处。
  if (!REGIONS[region]) {
    return { config: null, missing: [], invalid: `DASHSCOPE_REGION=${region} 不受支持，只支持 ${Object.keys(REGIONS).join('、')}。` };
  }
  if (!WORKSPACE_ID.test(workspaceId)) return { config: null, missing: [], invalid: 'DASHSCOPE_WORKSPACE_ID 格式不正确。' };
  return { config: { apiKey, workspaceId, region }, missing: [], invalid: null };
}

// 上游地址与线上两个后端入口一致：百炼兼容模式接口。
export function upstreamUrl(config) {
  return `https://${config.workspaceId}.${config.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
}

export function parseArgs(argv) {
  const force = argv.includes('--force');
  const flag = argv.find((argument) => argument === '--limit' || argument.startsWith('--limit='));
  if (!flag) return { force, limit: MAX_BATCH };

  const raw = flag === '--limit' ? argv[argv.indexOf(flag) + 1] : flag.slice('--limit='.length);
  const limit = Number(String(raw ?? '').trim());
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH) {
    throw new Error(`--limit 需要 1-${MAX_BATCH} 的整数：每批最多生成 ${MAX_BATCH} 个词。`);
  }
  return { force, limit };
}

export function buildSystemPrompt(milestone) {
  return [
    '你是「芽芽·一起说」的课程内容作者，按 Yakka Dee 的方式给幼儿写一个词的词条。',
    '只输出一个 JSON 对象，不要解释，不要代码块。',
    '',
    'JSON 结构（字段不能多也不能少）：',
    '{',
    '  "id": "<词条 id>",',
    '  "reviewed": false,',
    '  "milestone": "<里程碑 id>",',
    '  "en": "<英文词>",',
    '  "zh": "<中文释义>",',
    '  "level": 1,',
    '  "facets": { "color": [], "shape": [], "action": [], "sound": [], "use": [], "count": [] },',
    '  "facetNotes": { "color": "<这个维度不适用时，这里写中文原因>" },',
    '  "scenes": [',
    '    { "id": "<词条 id>-s1", "setup": "<中文情境>", "lines": ["<英文句子>"], "invite": "Say <英文词>!", "waitMs": 4000, "source": "generated" }',
    '  ],',
    '  "reviewLines": ["<英文句子>"]',
    '}',
    '',
    '规则：',
    `1. 月龄：句子要像 ${milestone.ageMonths} 个月的幼儿能听懂、愿意跟着说的样子。`,
    '2. 英文句子（facets、lines、invite、reviewLines）用现在时、祈使句或名词短语，每句 1–5 个英文词。',
    '3. 禁止 wh- 问句：不出现 what、why、how、who、when、where、which、whose。',
    '4. 禁止评价性表达：不夸奖、不打分，不写 Good job、Great、Well done、棒、真棒 这类句子。',
    '5. facets 的六个维度 color、shape、action、sound、use、count 都要写，每个维度 2–4 句；这个维度对这个词不适用时写空数组，并在 facetNotes 里写明原因，不要硬凑。',
    '6. scenes 写 4–6 个：setup 用中文描述情境，lines 写 1–2 句英文，invite 固定写成 "Say <英文词>!"，waitMs 固定 4000，source 固定 "generated"。',
    '7. reviewLines 写 2–3 句。',
    '8. 只围绕目标词写，不引入本里程碑词表之外的词。',
    '9. 不输出 credits、page、needsMoreScenes 等字段。',
  ].join('\n');
}

export function buildUserPrompt({ id, milestone, previousErrors }) {
  const lines = [
    `目标词：${id}（英文和 id 相同，中文释义由你来写）。`,
    `里程碑：${milestone.id}（${milestone.title}，适龄 ${milestone.ageMonths} 个月）。`,
    `本里程碑的词表：${[...milestone.words, ...(milestone.planned ?? [])].join('、')}。`,
    '请输出这个目标词的词条 JSON。',
  ];
  if (previousErrors?.length) {
    lines.push('', '上一次输出没有通过校验：', ...previousErrors.map((error) => `- ${error}`), '请按规则修正后重新输出完整的 JSON。');
  }
  return lines.join('\n');
}

function parseRawJson(content) {
  if (typeof content !== 'string') return null;
  try {
    return JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    return null;
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

async function requestWord({ id, milestone, config, fetchImpl, previousErrors }) {
  const response = await fetchImpl(upstreamUrl(config), {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: buildSystemPrompt(milestone) },
        { role: 'user', content: buildUserPrompt({ id, milestone, previousErrors }) },
      ],
      response_format: { type: 'json_object' },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    // 上游的报错正文里会带模型名和参数说明，对排查最有用；先过一遍脱敏再抛出去。
    const detail = await response.json().catch(() => null);
    const reason = redactSecrets(detail?.message ?? detail?.code ?? '', config);
    throw new Error(`上游返回 HTTP ${response.status}。${reason ? ` ${reason}` : ''}`);
  }
  const data = await response.json();
  return data?.choices?.[0]?.message?.content;
}

// 校验只看目标词和它所属的里程碑：同里程碑的词条一起参与，planned 不参与。
async function validateCandidate({ dir, milestone, id, word, schema }) {
  const siblings = [];
  for (const siblingId of milestone.words) {
    if (siblingId === id) continue;
    const sibling = await readJson(join(dir, 'words', `${siblingId}.json`));
    if (!sibling) throw new Error(`里程碑「${milestone.id}」的词条「${siblingId}」读不出来，先运行 npm run content:build 检查内容库。`);
    siblings.push(sibling);
  }

  const { planned, ...rest } = milestone;
  const listed = rest.words.includes(id) ? rest.words : [...rest.words, id];
  return validateLibrary({ milestones: [{ ...rest, words: listed }], words: [...siblings, word], stories: [] }, schema);
}

// 没通过校验就带着错误再要一次；第二次仍不通过就整条拒绝，不写进正式文件。
async function generateWord({ dir, id, milestone, schema, config, fetchImpl }) {
  let errors = null;
  let raw = null;
  let word = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    raw = await requestWord({ id, milestone, config, fetchImpl, previousErrors: errors });
    const parsed = parseRawJson(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      errors = ['模型没有返回 JSON 对象。'];
      word = null;
      continue;
    }
    // 审校状态永远由脚本写死：模型说审校通过也不算数。
    word = { ...parsed, reviewed: false };
    errors = await validateCandidate({ dir, milestone, id, word, schema });
    if (!errors.length) return { word, errors: null, raw };
  }
  return { word, errors, raw };
}

// milestones.json 里数组写成一行，和文件现在的排版一致，生成后 diff 只动计划表和词表。
function formatMilestones(milestones) {
  const entries = milestones.map((milestone) => {
    const fields = Object.entries(milestone).map(([key, value]) => {
      const text = Array.isArray(value) ? `[${value.map((item) => JSON.stringify(item)).join(', ')}]` : JSON.stringify(value);
      return `      ${JSON.stringify(key)}: ${text}`;
    });
    return `    {\n${fields.join(',\n')}\n    }`;
  });
  return `{\n  "milestones": [\n${entries.join(',\n')}\n  ]\n}\n`;
}

export async function generateWords({
  dir = contentDir,
  schema,
  config,
  fetchImpl = fetch,
  force = false,
  limit = MAX_BATCH,
  log = () => {},
}) {
  const milestonesPath = join(dir, 'milestones.json');
  const wordsDir = join(dir, 'words');
  const rejectedPath = join(dir, REJECTED_FILE);

  const { milestones } = JSON.parse(await readFile(milestonesPath, 'utf8'));
  const targets = milestones.flatMap((milestone) => (
    (Array.isArray(milestone.planned) ? milestone.planned : []).map((id) => ({ milestone, id }))
  ));
  const rejectedLog = [...((await readJson(rejectedPath))?.rejected ?? [])];
  const result = { generated: [], skipped: [], rejected: [] };

  let attempts = 0;
  for (const { milestone, id } of targets) {
    if (attempts >= limit) break;

    const existing = await readJson(join(wordsDir, `${id}.json`));
    if (existing?.reviewed && !force) {
      result.skipped.push(id);
      log(`跳过 ${id}：已经审校通过，加 --force 才会覆盖。`);
      continue;
    }

    attempts += 1;
    const { word, errors, raw } = await generateWord({ dir, id, milestone, schema, config, fetchImpl });
    if (errors) {
      const entry = { id, milestone: milestone.id, errors, word, raw, at: new Date().toISOString() };
      result.rejected.push(entry);
      rejectedLog.push(entry);
      await writeFile(rejectedPath, `${JSON.stringify({ rejected: rejectedLog }, null, 2)}\n`);
      log(`拒绝 ${id}：${errors[0]}`);
      continue;
    }

    await mkdir(wordsDir, { recursive: true });
    await writeFile(join(wordsDir, `${id}.json`), `${JSON.stringify(word, null, 2)}\n`);
    milestone.planned = milestone.planned.filter((planned) => planned !== id);
    if (!milestone.words.includes(id)) milestone.words.push(id);
    // 每生成一个就落盘一次：中途断掉时 content/ 也始终是能通过校验的状态。
    await writeFile(milestonesPath, formatMilestones(milestones));
    result.generated.push(id);
    log(`生成 ${id}（${milestone.id}）。`);
  }

  return result;
}

async function main() {
  const { config, missing, invalid } = readConfig();
  if (!config) {
    if (missing.length) console.error(`缺少环境变量：${missing.join('、')}。批量生成需要真实百炼调用，已退出，没有生成任何词条。`);
    else console.error(`${invalid}已退出，没有生成任何词条。`);
    console.error('本机可用：node --env-file=.env scripts/generate-content.mjs [--limit 20] [--force]');
    process.exitCode = 1;
    return;
  }

  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
    return;
  }

  const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
  let result;
  try {
    result = await generateWords({ schema, config, force: options.force, limit: options.limit, log: console.log });
  } catch (cause) {
    console.error(`生成中断：${cause instanceof Error ? cause.message : String(cause)}`);
    process.exitCode = 1;
    return;
  }

  console.log(`批量生成：生成 ${result.generated.length} 个，跳过 ${result.skipped.length} 个（已审校），拒绝 ${result.rejected.length} 个。`);
  if (result.rejected.length) {
    console.log(`被拒绝的词：${result.rejected.map((entry) => entry.id).join('、')}，详情见 content/${REJECTED_FILE}。`);
  }
  if (result.generated.length) {
    console.log('生成的词都是 reviewed: false，家长界面不会展示；逐词审校通过后改成 true，再运行 npm run content:build。');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
