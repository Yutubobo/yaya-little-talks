import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_BATCH,
  MODEL,
  generateWords,
  parseArgs,
  readConfig,
  upstreamUrl,
} from '../scripts/generate-content.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const schema = JSON.parse(await readFile(new URL('../content/schema.json', import.meta.url), 'utf8'));
const config = { apiKey: 'sk-generate-test-only', workspaceId: 'generate-workspace', region: 'cn-beijing' };

function milestone(planned) {
  return {
    id: 'm-fruit',
    title: '水果',
    order: 1,
    ageMonths: 23,
    words: ['apple', 'banana', 'pear'],
    planned,
    prerequisite: null,
  };
}

function modelWord(id, extra = {}) {
  return {
    id,
    reviewed: false,
    milestone: 'm-fruit',
    en: id,
    zh: `${id}的中文`,
    level: 1,
    facets: {
      color: [`Orange ${id}.`, `Green ${id}.`],
      shape: [`Round ${id}.`, `Big ${id}.`],
      action: [`Hold the ${id}.`, `Wash the ${id}.`],
      sound: ['Crunch, crunch!', 'Pop!'],
      use: [`Eat the ${id}.`, `Share the ${id}.`],
      count: [`One ${id}.`, `Two ${id}s.`],
    },
    scenes: [1, 2, 3, 4].map((index) => ({
      id: `${id}-s${index}`,
      setup: `孩子拿着${id}。`,
      lines: [`${id}!`],
      invite: `Say ${id}!`,
      waitMs: 4000,
      source: 'generated',
    })),
    reviewLines: [`${id}!`, `Big ${id}.`],
    ...extra,
  };
}

async function contentFixture({ planned = ['orange'], words = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'yaya-generate-'));
  await mkdir(join(dir, 'words'), { recursive: true });
  await writeFile(join(dir, 'milestones.json'), `${JSON.stringify({ milestones: [milestone(planned)] }, null, 2)}\n`);
  const files = { apple: modelWord('apple'), banana: modelWord('banana'), pear: modelWord('pear'), ...words };
  for (const [id, word] of Object.entries(files)) {
    await writeFile(join(dir, 'words', `${id}.json`), `${JSON.stringify(word, null, 2)}\n`);
  }
  return dir;
}

const targetOf = (body) => body.messages.at(-1).content.match(/目标词：([a-z0-9-]+)/)[1];

function fetchStub(respond) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    const content = respond({ index: calls.length, body });
    return Response.json({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] });
  };
  return { calls, fetchImpl };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

test('通过的词条写进 words，并从 planned 移到 words', async () => {
  const dir = await contentFixture({ planned: ['orange', 'grape'] });
  const { calls, fetchImpl } = fetchStub(({ body }) => modelWord(targetOf(body)));

  const result = await generateWords({ dir, schema, config, fetchImpl });

  assert.deepEqual(result, { generated: ['orange', 'grape'], skipped: [], rejected: [] });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, upstreamUrl(config));
  assert.equal(calls[0].headers.Authorization, `Bearer ${config.apiKey}`);
  assert.equal(calls[0].body.model, MODEL);

  const system = calls[0].body.messages[0].content;
  for (const key of ['color', 'shape', 'action', 'sound', 'use', 'count']) assert.ok(system.includes(key), key);
  assert.match(system, /1–5 个英文词/);
  assert.match(system, /禁止 wh- 问句/);
  assert.match(system, /禁止评价性表达/);
  assert.match(system, /scenes 写 4–6 个/);
  assert.match(system, /Say <英文词>!/);
  assert.match(system, /不引入本里程碑词表之外的词/);

  for (const id of ['orange', 'grape']) {
    assert.deepEqual(await readJson(join(dir, 'words', `${id}.json`)), modelWord(id));
  }
  const { milestones } = await readJson(join(dir, 'milestones.json'));
  assert.deepEqual(milestones[0].planned, []);
  assert.deepEqual(milestones[0].words, ['apple', 'banana', 'pear', 'orange', 'grape']);
  assert.equal(await readJson(join(dir, '.rejected.json')), null);
});

test('校验不通过就重试一次，仍不通过只记进 .rejected.json，不写正式文件', async () => {
  const dir = await contentFixture({ planned: ['orange'] });
  const tooFewScenes = modelWord('orange', { scenes: modelWord('orange').scenes.slice(0, 3) });
  const { calls, fetchImpl } = fetchStub(() => tooFewScenes);
  const milestonesBefore = await readFile(join(dir, 'milestones.json'), 'utf8');

  const result = await generateWords({ dir, schema, config, fetchImpl });

  assert.equal(calls.length, 2);
  assert.deepEqual(result.generated, []);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.rejected.map((entry) => entry.id), ['orange']);
  assert.equal(calls[1].body.messages.at(-1).content.includes('上一次输出没有通过校验'), true);

  assert.equal(await readJson(join(dir, 'words', 'orange.json')), null);
  assert.equal(await readFile(join(dir, 'milestones.json'), 'utf8'), milestonesBefore);

  const { rejected } = await readJson(join(dir, '.rejected.json'));
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].id, 'orange');
  assert.equal(rejected[0].milestone, 'm-fruit');
  assert.ok(rejected[0].errors.some((error) => error.includes('只有 3 个场景，至少需要 4 个')));
  assert.deepEqual(rejected[0].word, tooFewScenes);
});

test('模型没给出 JSON 时重试一次后拒绝，不写正式文件', async () => {
  const dir = await contentFixture({ planned: ['orange'] });
  const { calls, fetchImpl } = fetchStub(() => '抱歉，我不能生成这个内容。');

  const result = await generateWords({ dir, schema, config, fetchImpl });

  assert.equal(calls.length, 2);
  assert.deepEqual(result.generated, []);
  assert.deepEqual(result.rejected[0].errors, ['模型没有返回 JSON 对象。']);
  assert.equal(await readJson(join(dir, 'words', 'orange.json')), null);
});

test('已审校通过的词默认跳过：不发请求也不改文件', async () => {
  const reviewed = modelWord('orange', { reviewed: true });
  const dir = await contentFixture({ planned: ['orange'], words: { orange: reviewed } });
  const { calls, fetchImpl } = fetchStub(({ body }) => modelWord(targetOf(body)));
  const before = await readFile(join(dir, 'words', 'orange.json'), 'utf8');

  const result = await generateWords({ dir, schema, config, fetchImpl });

  assert.deepEqual(calls, []);
  assert.deepEqual(result, { generated: [], skipped: ['orange'], rejected: [] });
  assert.equal(await readFile(join(dir, 'words', 'orange.json'), 'utf8'), before);
});

test('--force 覆盖已审校通过的词，覆盖后回到未审校', async () => {
  const dir = await contentFixture({
    planned: ['orange'],
    words: { orange: modelWord('orange', { reviewed: true, zh: '旧的释义' }) },
  });
  const { calls, fetchImpl } = fetchStub(({ body }) => modelWord(targetOf(body), { zh: '新的释义' }));

  const result = await generateWords({ dir, schema, config, fetchImpl, force: true });

  assert.equal(calls.length, 1);
  assert.deepEqual(result.generated, ['orange']);
  const word = await readJson(join(dir, 'words', 'orange.json'));
  assert.equal(word.reviewed, false);
  assert.equal(word.zh, '新的释义');
});

test('上游报错时整批停下，错误信息里不带密钥', async () => {
  const dir = await contentFixture({ planned: ['orange'] });
  const fetchImpl = async () => Response.json(
    { code: 'InvalidParameter', message: `model ${MODEL} not found for ${config.apiKey} in ${config.workspaceId}` },
    { status: 400 },
  );
  const before = await readFile(join(dir, 'milestones.json'), 'utf8');

  await assert.rejects(generateWords({ dir, schema, config, fetchImpl }), (error) => {
    assert.match(error.message, /上游返回 HTTP 400/);
    assert.equal(error.message.includes(config.apiKey), false);
    assert.equal(error.message.includes(config.workspaceId), false);
    return true;
  });

  assert.equal(await readJson(join(dir, 'words', 'orange.json')), null);
  assert.equal(await readFile(join(dir, 'milestones.json'), 'utf8'), before);
});

test('每批最多生成 20 个词', async () => {
  const planned = Array.from({ length: 25 }, (unused, index) => `word${index}`);
  const dir = await contentFixture({ planned });
  const { calls, fetchImpl } = fetchStub(({ body }) => modelWord(targetOf(body)));

  const result = await generateWords({ dir, schema, config, fetchImpl });

  assert.equal(MAX_BATCH, 20);
  assert.equal(calls.length, MAX_BATCH);
  assert.equal(result.generated.length, MAX_BATCH);
  assert.deepEqual((await readJson(join(dir, 'milestones.json'))).milestones[0].planned, planned.slice(MAX_BATCH));

  assert.deepEqual(parseArgs([]), { force: false, limit: MAX_BATCH });
  assert.deepEqual(parseArgs(['--force', '--limit=3']), { force: true, limit: 3 });
  assert.throws(() => parseArgs(['--limit', '21']), /每批最多生成 20 个词/);
  assert.throws(() => parseArgs(['--limit', 'abc']), /每批最多生成 20 个词/);
});

test('readConfig 拒绝缺项和不支持的区域', () => {
  assert.deepEqual(readConfig({}), {
    config: null,
    missing: ['DASHSCOPE_API_KEY', 'DASHSCOPE_WORKSPACE_ID', 'DASHSCOPE_REGION'],
    invalid: null,
  });
  assert.deepEqual(readConfig({ DASHSCOPE_API_KEY: 'k', DASHSCOPE_WORKSPACE_ID: 'w', DASHSCOPE_REGION: '  ' }).missing, ['DASHSCOPE_REGION']);
  assert.match(readConfig({ DASHSCOPE_API_KEY: 'k', DASHSCOPE_WORKSPACE_ID: 'w', DASHSCOPE_REGION: 'us-east-1' }).invalid, /不受支持/);
  assert.match(readConfig({ DASHSCOPE_API_KEY: 'k', DASHSCOPE_WORKSPACE_ID: 'ws/../evil', DASHSCOPE_REGION: 'cn-beijing' }).invalid, /格式不正确/);
  assert.deepEqual(readConfig({ DASHSCOPE_API_KEY: ' k ', DASHSCOPE_WORKSPACE_ID: ' w ', DASHSCOPE_REGION: 'cn-beijing' }), {
    config: { apiKey: 'k', workspaceId: 'w', region: 'cn-beijing' },
    missing: [],
    invalid: null,
  });
});

test('缺环境变量时退出码 1，不产生任何文件', async () => {
  const contentDir = join(repoRoot, 'content');
  const before = (await readdir(contentDir)).sort();

  const child = spawn(process.execPath, ['scripts/generate-content.mjs'], {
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
  assert.deepEqual((await readdir(contentDir)).sort(), before);
});
