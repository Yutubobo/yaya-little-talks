// 校验 content/ 下除绘本清单、夸奖库和生成器拒绝记录以外的所有 JSON，并生成 src/lib/content.generated.json；有任何一条不合规就报错退出，未审校的词只告警。
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { countEnglishWords } from '../shared/guideLibrary.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const contentDir = join(root, 'content');
const schemaPath = join(contentDir, 'schema.json');
const generatedPath = join(root, 'src/lib/content.generated.json');

// content/books 的结构不同，由 scripts/build-books.mjs 负责校验和生成。
const SKIPPED_DIRECTORIES = new Set(['books']);
const SCHEMA_FILE = 'schema.json';
const MILESTONES_FILE = 'milestones.json';
// 夸奖库由 src/lib/praise.ts 直接使用，结构由 scripts/generate-praise.mjs 和专门测试校验。
const PRAISE_FILE = 'praise.json';
// scripts/generate-content.mjs 把没通过校验的生成结果记在这里，内容库不把它当词条或故事。
export const REJECTED_FILE = '.rejected.json';

function listJsonFiles(dir) {
  const files = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      files.push(...listJsonFiles(join(dir, entry.name)));
    } else if (entry.name.endsWith('.json')) {
      files.push(join(dir, entry.name));
    }
  }
  return files;
}

function readCollection(raw, key, file, errors) {
  const value = raw && typeof raw === 'object' ? raw[key] : undefined;
  if (!Array.isArray(value)) {
    errors.push(`${file}：顶层需要是 ${key} 数组。`);
    return [];
  }
  return value;
}

export function collectContent(dir = contentDir) {
  const errors = [];
  const library = { milestones: [], words: [], stories: [] };

  for (const path of listJsonFiles(dir)) {
    const file = relative(dir, path).split(sep).join('/');
    if (file === SCHEMA_FILE || file === REJECTED_FILE || file === PRAISE_FILE) continue;
    let raw;
    try {
      raw = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      errors.push(`${file}：不是合法的 JSON（${error.message}）。`);
      continue;
    }
    if (file === MILESTONES_FILE) {
      library.milestones.push(...readCollection(raw, 'milestones', file, errors));
    } else if (file.startsWith('words/')) {
      // 词条两种写法：content/words/<id>.json 存一个词条，绘本提取的 content/words/bookdash.json 存一组。
      if (raw && typeof raw === 'object' && Array.isArray(raw.words)) {
        library.words.push(...raw.words);
      } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        if (typeof raw.id === 'string' && `${raw.id}.json` !== file.slice('words/'.length)) {
          errors.push(`${file}：文件名要和词条 id 一致（应为 ${raw.id}.json）。`);
        }
        library.words.push(raw);
      } else {
        errors.push(`${file}：顶层需要是词条对象或 words 数组。`);
      }
    } else if (file.startsWith('stories/')) {
      library.stories.push(raw);
    } else {
      errors.push(`${file}：不知道该按哪种结构校验。`);
    }
  }

  return { library, errors };
}

function matchesType(value, type) {
  if (type === 'null') return value === null;
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && !Number.isNaN(value);
  return typeof value === type;
}

// 只实现 content/schema.json 用到的那部分 JSON Schema 关键字，不引入第三方依赖。
function validateNode(value, schema, label, errors, rootSchema) {
  if (schema.$ref) {
    const name = schema.$ref.replace('#/$defs/', '');
    validateNode(value, rootSchema.$defs[name], label, errors, rootSchema);
    return;
  }

  const types = schema.type ? (Array.isArray(schema.type) ? schema.type : [schema.type]) : null;
  if (types && !types.some((type) => matchesType(value, type))) {
    errors.push(`${label}：类型应为 ${types.join(' 或 ')}。`);
    return;
  }
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${label}：必须等于 ${JSON.stringify(schema.const)}。`);
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${label}：不在允许的取值内（${schema.enum.join('、')}）。`);
    return;
  }

  if (typeof value === 'string') {
    if (schema.minLength && value.trim().length < schema.minLength) errors.push(`${label}：不能为空。`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${label}：格式不正确。`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${label}：不能小于 ${schema.minimum}。`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${label}：不能大于 ${schema.maximum}。`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${label}：至少需要 ${schema.minItems} 项，实际 ${value.length} 项。`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push(`${label}：最多 ${schema.maxItems} 项，实际 ${value.length} 项。`);
    }
    if (schema.items) value.forEach((item, index) => validateNode(item, schema.items, `${label}[${index}]`, errors, rootSchema));
  }
  if (matchesType(value, 'object')) {
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${label}：缺少字段 ${key}。`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in (schema.properties ?? {}))) errors.push(`${label}：不允许出现字段 ${key}。`);
      }
    }
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
      if (key in value) validateNode(value[key], childSchema, `${label}.${key}`, errors, rootSchema);
    }
  }
}

const scenesOf = (word) => (Array.isArray(word?.scenes) ? word.scenes : []);
const pagesOf = (story) => (Array.isArray(story?.pages) ? story.pages : []);
const expectedImage = (book, number) => `/books/${book}/page-${number}.jpg`;

export function validateLibrary(library, schema) {
  const errors = [];
  const defs = schema.$defs;
  const { sentence: sentenceRule, facets: facetRule, scenes: sceneRule } = schema.xRules;
  const whPattern = new RegExp(`\\b(?:${sentenceRule.whWords.join('|')})\\b`, 'i');

  const checkSentence = (text, label) => {
    if (typeof text !== 'string') return;
    const words = countEnglishWords(text);
    if (words < sentenceRule.minWords || words > sentenceRule.maxWords) {
      errors.push(`${label}：句长 ${words} 个词，超出 ${sentenceRule.minWords}-${sentenceRule.maxWords}。`);
    }
    if (/\?\s*$/.test(text) && whPattern.test(text)) errors.push(`${label}：不允许 wh- 问句「${text}」。`);
  };

  library.milestones.forEach((milestone, index) => validateNode(milestone, defs.milestone, `milestones[${index}]`, errors, schema));
  library.words.forEach((word, index) => validateNode(word, defs.word, `words[${index}]`, errors, schema));
  library.stories.forEach((story, index) => validateNode(story, defs.story, `stories[${index}]`, errors, schema));

  const seenIds = new Set();
  const claim = (id, label) => {
    if (typeof id !== 'string') return;
    if (seenIds.has(id)) errors.push(`${label}：id「${id}」重复。`);
    seenIds.add(id);
  };
  library.milestones.forEach((milestone, index) => claim(milestone?.id, `milestones[${index}]`));
  library.words.forEach((word, index) => {
    claim(word?.id, `words[${index}]`);
    scenesOf(word).forEach((scene, sceneIndex) => claim(scene?.id, `words[${index}].scenes[${sceneIndex}]`));
  });
  library.stories.forEach((story, index) => claim(story?.slug, `stories[${index}]`));

  const milestoneIds = new Set(library.milestones.map((milestone) => milestone?.id));
  library.milestones.forEach((milestone, index) => {
    const label = `milestones[${index}]`;
    if (milestone?.prerequisite && !milestoneIds.has(milestone.prerequisite)) {
      errors.push(`${label}：前置里程碑「${milestone.prerequisite}」不存在。`);
    }
    for (const wordId of Array.isArray(milestone?.words) ? milestone.words : []) {
      const word = library.words.find((candidate) => candidate?.id === wordId);
      if (!word) {
        errors.push(`${label}：词条「${wordId}」不存在。`);
      } else if (word.milestone !== milestone.id) {
        errors.push(`${label}：词条「${wordId}」不属于这个里程碑。`);
      }
    }
  });
  library.words.forEach((word, index) => {
    const label = `words[${index}]`;
    if (typeof word?.milestone !== 'string' || !milestoneIds.has(word.milestone)) {
      errors.push(`${label}：里程碑「${word?.milestone}」不存在。`);
      return;
    }
    const milestone = library.milestones.find((candidate) => candidate?.id === word.milestone);
    if (Array.isArray(milestone?.words) && !milestone.words.includes(word.id)) {
      errors.push(`${label}：里程碑「${word.milestone}」的 words 里没有列这个词。`);
    }
  });

  // 计划表只是生成器的输入：词条可以还不存在，但同一个 id 不能计划两次，也不能计划到别的里程碑下面。
  const plannedOwners = new Map();
  library.milestones.forEach((milestone, index) => {
    const label = `milestones[${index}].planned`;
    for (const id of Array.isArray(milestone?.planned) ? milestone.planned : []) {
      if (plannedOwners.has(id)) {
        errors.push(`${label}：id「${id}」重复（已在 ${plannedOwners.get(id)} 的计划里）。`);
      } else {
        plannedOwners.set(id, milestone?.id);
      }
      const word = library.words.find((candidate) => candidate?.id === id);
      if (word && word.milestone !== milestone?.id) {
        errors.push(`${label}：词条「${id}」已经属于里程碑「${word.milestone}」。`);
      }
    }
  });

  library.words.forEach((word, index) => {
    const label = `words[${index}]`;
    if (word?.facets && typeof word.facets === 'object') {
      for (const [key, value] of Object.entries(word.facets)) {
        if (!Array.isArray(value)) continue;
        value.forEach((line, lineIndex) => checkSentence(line, `${label}.facets.${key}[${lineIndex}]`));
        if (value.length === 0) {
          if (!word.facetNotes?.[key]) errors.push(`${label}.facets.${key}：这个维度没有句子，要在 facetNotes.${key} 里写明原因。`);
        } else if (value.length < facetRule.min || value.length > facetRule.max) {
          errors.push(`${label}.facets.${key}：有 ${value.length} 句，应为 ${facetRule.min}-${facetRule.max} 句；不适用就写空数组并在 facetNotes 里说明。`);
        }
      }
    }
    const reviewLines = Array.isArray(word?.reviewLines) ? word.reviewLines : [];
    reviewLines.forEach((line, lineIndex) => checkSentence(line, `${label}.reviewLines[${lineIndex}]`));

    const scenes = scenesOf(word);
    scenes.forEach((scene, sceneIndex) => {
      const sceneLabel = `${label}.scenes[${sceneIndex}]`;
      const lines = Array.isArray(scene?.lines) ? scene.lines : [];
      lines.forEach((line, lineIndex) => checkSentence(line, `${sceneLabel}.lines[${lineIndex}]`));
      checkSentence(scene?.invite, `${sceneLabel}.invite`);
      if (typeof word?.en === 'string' && scene?.invite !== `Say ${word.en}!`) {
        errors.push(`${sceneLabel}：邀请句要统一成「Say ${word.en}!」。`);
      }
      if (scene?.source !== 'bookdash') return;
      const page = scene.page;
      if (!matchesType(page, 'object')) {
        errors.push(`${sceneLabel}：bookdash 场景必须指向绘本页。`);
        return;
      }
      if (page.image !== expectedImage(page.book, page.number)) {
        errors.push(`${sceneLabel}：图片路径和书名、页码对不上。`);
      }
      const credited = (Array.isArray(word.credits) ? word.credits : []).some((credit) => credit?.book === page.book);
      if (!credited) errors.push(`${sceneLabel}：词条没有保留绘本「${page.book}」的署名。`);
    });

    if (scenes.length) {
      const floor = scenes.every((scene) => scene?.source === 'bookdash') ? sceneRule.bookdashMin : sceneRule.min;
      if (scenes.length < floor) errors.push(`${label}：只有 ${scenes.length} 个场景，至少需要 ${floor} 个。`);
      if (scenes.length > sceneRule.max) errors.push(`${label}：有 ${scenes.length} 个场景，最多 ${sceneRule.max} 个。`);
    }
  });

  library.stories.forEach((story, index) => {
    pagesOf(story).forEach((page, pageIndex) => {
      const label = `stories[${index}].pages[${pageIndex}]`;
      checkSentence(page?.en, `${label}.en`);
      if (matchesType(page, 'object') && page.image !== expectedImage(story?.slug, page.number)) {
        errors.push(`${label}：图片路径和书名、页码对不上。`);
      }
    });
  });

  return errors;
}

// 场景不足 4 个的词在生成文件里标记 needsMoreScenes，界面和后续补内容都看这个标记。
// 未审校的词不是错误，只告警：内容照样生成，家长界面按 reviewed 过滤。
export function compileContent(library, schema) {
  const errors = validateLibrary(library, schema);
  if (errors.length) return { errors, warnings: [], output: null };
  const words = library.words.map((word) => ({
    ...word,
    needsMoreScenes: word.scenes.length < schema.xRules.scenes.min,
  }));
  const warnings = words.filter((word) => !word.reviewed).map((word) => `「${word.id}」`);
  return { errors, warnings, output: { milestones: library.milestones, words, stories: library.stories } };
}

function main() {
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  const { library, errors: fileErrors } = collectContent();
  const { errors: contentErrors, warnings, output } = compileContent(library, schema);
  const errors = [...fileErrors, ...contentErrors];

  if (errors.length || !output) {
    for (const error of errors) console.error(`内容库：${error}`);
    console.error(`内容库：共 ${errors.length} 处不合规，已停止生成。`);
    process.exitCode = 1;
    return;
  }

  writeFileSync(generatedPath, `${JSON.stringify(output, null, 2)}\n`);
  const sceneCount = output.words.reduce((total, word) => total + word.scenes.length, 0);
  const thinWords = output.words.filter((word) => word.needsMoreScenes).map((word) => word.id);
  console.log(`内容库：${output.milestones.length} 个里程碑、${output.words.length} 个词条、${sceneCount} 个场景、${output.stories.length} 个故事。`);
  if (thinWords.length) console.log(`内容库：${thinWords.join('、')} 的场景不足 ${schema.xRules.scenes.min} 个，已标记 needsMoreScenes。`);
  if (warnings.length) console.warn(`内容库：${warnings.length} 个词条还没审校，家长界面不会展示：${warnings.join('、')}。`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
