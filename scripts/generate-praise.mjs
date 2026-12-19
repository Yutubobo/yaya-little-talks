#!/usr/bin/env node
// 本地运行：node --env-file=.env scripts/generate-praise.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { redactSecrets } from '../functions/security.mjs';
import { MODEL, REQUEST_TIMEOUT_MS, readConfig, upstreamUrl } from './generate-content.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const praisePath = join(root, 'content', 'praise.json');

export const PRAISE_CATEGORIES = ['said_target', 'said_other', 'vocalized', 'pointed', 'persisted'];
export const MIN_PER_CATEGORY = 6;
export const MAX_PER_CATEGORY = 8;

const GENERIC_PRAISE = /(?:\b(?:good\s+job|well\s+done|great|awesome|amazing|smart|clever|perfect|wonderful|fantastic|brilliant|excellent|super|best|wow)\b|真棒|太棒了|厉害|聪明|宝宝最棒|好孩子)/i;
const JUDGMENT = /(?:\b(?:correct|incorrect|wrong|right)\b|答对|答错|说对|说错|正确|错误)/i;
const REWARD = /(?:\b(?:reward|prize|sticker|candy|present)\b|\bif\s+you\b|\bi(?:'ll|\s+will)\b|奖励|奖品|贴纸|糖果|礼物)/i;
const BEHAVIOR = {
  said_target: /\b(?:say|said|word|voice|heard|chose|shared)\b/i,
  said_other: /\b(?:say|said|word|voice|heard|chose|shared)\b/i,
  vocalized: /\b(?:sound|voice|heard|hum)\b/i,
  pointed: /\b(?:point|pointed|finger|showed)\b/i,
  persisted: /\b(?:listen|listened|listening|heard|waited|stayed)\b/i,
};

export function normalizePraiseText(text) {
  return String(text ?? '').normalize('NFKC').toLocaleLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
}

export function praiseTextError(category, text) {
  if (typeof text !== 'string' || !text.trim()) return '句子为空。';
  const clean = text.trim();
  if (clean.length > 100 || /[\r\n]/.test(clean)) return '句子必须是不超过 100 字符的单行文本。';
  if (/[?？]/.test(clean)) return '夸奖不能提问。';
  if (GENERIC_PRAISE.test(clean)) return '含有空泛或夸张评价。';
  if (JUDGMENT.test(clean)) return '不能判断对错。';
  if (REWARD.test(clean)) return '不能承诺奖励。';
  if (!PRAISE_CATEGORIES.includes(category) || !BEHAVIOR[category].test(clean)) return '没有说到这个分类对应的具体行为。';
  const placeholders = clean.match(/\{word\}/g)?.length ?? 0;
  if ((category === 'said_target' || category === 'said_other') && placeholders !== 1) return '说词类夸奖必须且只能包含一个 {word} 占位符。';
  if (category !== 'said_target' && category !== 'said_other' && placeholders) return '这个分类不能使用 {word} 占位符。';
  return null;
}

export function validatePraiseLibrary(value) {
  const errors = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['顶层需要是按分类组织的对象。'];
  for (const key of Object.keys(value)) {
    if (!PRAISE_CATEGORIES.includes(key)) errors.push(`不认识分类 ${key}。`);
  }
  const ids = new Set();
  const texts = new Set();
  for (const category of PRAISE_CATEGORIES) {
    const entries = value[category];
    if (!Array.isArray(entries)) {
      errors.push(`${category} 需要是数组。`);
      continue;
    }
    if (entries.length < MIN_PER_CATEGORY || entries.length > MAX_PER_CATEGORY) {
      errors.push(`${category} 需要 ${MIN_PER_CATEGORY}-${MAX_PER_CATEGORY} 条，实际 ${entries.length} 条。`);
    }
    entries.forEach((entry, index) => {
      const label = `${category}[${index}]`;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        errors.push(`${label} 需要是对象。`);
        return;
      }
      if (typeof entry.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id)) errors.push(`${label}.id 格式不正确。`);
      else if (ids.has(entry.id)) errors.push(`${label}.id 重复：${entry.id}。`);
      else ids.add(entry.id);
      const textError = praiseTextError(category, entry.text);
      if (textError) errors.push(`${label}.text：${textError}`);
      const normalized = normalizePraiseText(entry.text);
      if (normalized && texts.has(normalized)) errors.push(`${label}.text 忽略大小写和标点后重复。`);
      else if (normalized) texts.add(normalized);
    });
  }
  return errors;
}

function parseItems(raw) {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function systemPrompt(category) {
  const behavior = {
    said_target: '孩子说出了当前目标词。',
    said_other: '孩子说出了另一个英文词。',
    vocalized: '孩子只是出声，没有可辨认的英文词。',
    pointed: '孩子主动指物。',
    persisted: '孩子坚持听完。',
  }[category];
  return [
    '你为 23–36 个月幼儿的英语陪伴产品写具体行为夸奖。',
    `分类：${category}，行为：${behavior}`,
    '只输出 JSON：{"items":["..."]}，items 恰好 8 条，每条是一句简短英文。',
    '必须描述孩子刚才实际做的行为，不提问，不判断对错，不承诺奖励。',
    '禁止 Good job、Great、Well done、Amazing、Smart、Perfect、Best、Wow、真棒、厉害、聪明、宝宝最棒、太棒了等空泛或夸张评价。',
    category === 'said_target' || category === 'said_other'
      ? '每条必须且只能包含一个字面量 {word} 占位符，运行时会替换成孩子说的词。'
      : '不要出现 {word} 占位符。',
  ].join('\n');
}

async function requestCategory({ category, config, fetchImpl, existing }) {
  const response = await fetchImpl(upstreamUrl(config), {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: systemPrompt(category) },
        { role: 'user', content: `为 ${category} 写 8 条。已有句子不要重复：${existing.map((entry) => entry.text).join('；') || '无'}` },
      ],
      response_format: { type: 'json_object' },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const reason = redactSecrets(detail?.message ?? detail?.code ?? '', config);
    throw new Error(`上游返回 HTTP ${response.status}。${reason ? ` ${reason}` : ''}`);
  }
  const data = await response.json();
  return parseItems(data?.choices?.[0]?.message?.content);
}

function emptyLibrary() {
  return Object.fromEntries(PRAISE_CATEGORIES.map((category) => [category, []]));
}

function nextId(category, entries, ids) {
  const prefix = category.replaceAll('_', '-');
  let number = entries.length + 1;
  while (ids.has(`${prefix}-${String(number).padStart(2, '0')}`)) number += 1;
  return `${prefix}-${String(number).padStart(2, '0')}`;
}

export async function generatePraise({ config, fetchImpl = fetch, existing = emptyLibrary(), log = () => {} }) {
  const library = emptyLibrary();
  const discarded = [];
  const ids = new Set();
  const texts = new Set();

  for (const category of PRAISE_CATEGORIES) {
    const kept = library[category];
    for (const entry of Array.isArray(existing?.[category]) ? existing[category] : []) {
      const error = praiseTextError(category, entry?.text);
      const normalized = normalizePraiseText(entry?.text);
      if (error || typeof entry?.id !== 'string' || !entry.id || ids.has(entry.id) || texts.has(normalized) || kept.length >= MAX_PER_CATEGORY) {
        discarded.push({ category, text: entry?.text ?? '', reason: error || '已有内容重复或数量已满。' });
        continue;
      }
      kept.push({ id: entry.id, text: entry.text.trim() });
      ids.add(entry.id);
      texts.add(normalized);
    }

    if (kept.length < MAX_PER_CATEGORY) {
      const items = await requestCategory({ category, config, fetchImpl, existing: kept });
      for (const text of items) {
        if (kept.length >= MAX_PER_CATEGORY) break;
        const error = praiseTextError(category, text);
        const normalized = normalizePraiseText(text);
        if (error || texts.has(normalized)) {
          discarded.push({ category, text: String(text ?? ''), reason: error || '忽略大小写和标点后重复。' });
          log(`丢弃 ${category}：${error || '重复'}。`);
          continue;
        }
        const id = nextId(category, kept, ids);
        kept.push({ id, text: text.trim() });
        ids.add(id);
        texts.add(normalized);
      }
    }
  }

  return { library, discarded };
}

async function main() {
  const { config, missing, invalid } = readConfig();
  if (!config) {
    console.error(missing.length ? `缺少环境变量：${missing.join('、')}。` : invalid);
    console.error('本机可用：node --env-file=.env scripts/generate-praise.mjs');
    process.exitCode = 1;
    return;
  }

  let existing = emptyLibrary();
  try {
    existing = JSON.parse(await readFile(praisePath, 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error('content/praise.json 不是合法 JSON，已退出。');
      process.exitCode = 1;
      return;
    }
  }

  try {
    const { library, discarded } = await generatePraise({ config, existing, log: console.log });
    const errors = validatePraiseLibrary(library);
    if (errors.length) throw new Error(errors.join('\n'));
    await writeFile(praisePath, `${JSON.stringify(library, null, 2)}\n`);
    console.log(`夸奖内容已更新；丢弃 ${discarded.length} 条不合格或重复候选。`);
  } catch (error) {
    console.error(`生成中断：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
