import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectContent, compileContent, validateLibrary } from '../scripts/build-content.mjs';
import { extractBookdash } from '../scripts/extract-bookdash.mjs';
import { getMilestone, getStory, getWord, nextScene, reviewedLibrary } from '../src/lib/content.ts';

const schema = JSON.parse(readFileSync(new URL('../content/schema.json', import.meta.url), 'utf8'));
const books = JSON.parse(readFileSync(new URL('../src/lib/books.generated.json', import.meta.url), 'utf8')).books;
const committedWords = JSON.parse(readFileSync(new URL('../content/words/bookdash.json', import.meta.url), 'utf8')).words;
const storiesDir = fileURLToPath(new URL('../content/stories', import.meta.url));
const committedStories = readdirSync(storiesDir)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map((name) => JSON.parse(readFileSync(join(storiesDir, name), 'utf8')));
const generated = JSON.parse(readFileSync(new URL('../src/lib/content.generated.json', import.meta.url), 'utf8'));
const rawWord = (id) => generated.words.find((word) => word.id === id);

const FACET_KEYS = ['color', 'shape', 'action', 'sound', 'use', 'count'];

function credit(extra = {}) {
  return {
    book: 'egg',
    title: 'Egg',
    author: 'Mirna Lawrence',
    illustrator: 'Megan Naudé',
    source: 'https://bookdash.org/books/egg/',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Egg — written by Mirna Lawrence, illustrated by Megan Naudé. Published by Book Dash under CC BY 4.0.',
    ...extra,
  };
}

function bookdashScene(number = 1, extra = {}) {
  return {
    id: `egg-p${number}`,
    setup: '沙丘上有一枚蛋。',
    lines: ['Egg'],
    invite: 'Say egg!',
    waitMs: 4000,
    source: 'bookdash',
    page: { book: 'egg', number, image: `/books/egg/page-${number}.jpg`, zh: '蛋。' },
    ...extra,
  };
}

function seedScene(index = 1, extra = {}) {
  return {
    id: `egg-seed-${index}`,
    setup: '家长在餐桌上指着鸡蛋。',
    lines: ['Egg'],
    invite: 'Say egg!',
    waitMs: 4000,
    source: 'seed',
    ...extra,
  };
}

const facets = () => ({
  color: ['White egg.', 'Brown egg.'],
  shape: ['Round egg.', 'Big egg.'],
  action: ['Tap the egg.', 'Roll the egg.'],
  sound: ['Tap, tap!', 'Crack!'],
  use: ['Eat the egg.', 'Sit on the egg.'],
  count: ['One egg.', 'Two eggs.'],
});

function word(extra = {}) {
  return {
    id: 'egg',
    reviewed: false,
    milestone: 'm-first-nouns',
    en: 'egg',
    zh: '蛋',
    level: 1,
    facets: facets(),
    scenes: [bookdashScene(1), bookdashScene(2)],
    reviewLines: ['Egg!', 'My egg?'],
    credits: [credit()],
    ...extra,
  };
}

// 里程碑至少三个词，夹具里再放两个同书的兄弟词条。
function sibling(id, extra = {}) {
  return {
    ...word(),
    id,
    en: id,
    zh: id,
    scenes: [
      { ...bookdashScene(1), id: `${id}-p1`, lines: [`${id}!`], invite: `Say ${id}!` },
      { ...bookdashScene(2), id: `${id}-p2`, lines: [`${id}!`], invite: `Say ${id}!` },
    ],
    ...extra,
  };
}

const withEgg = (extra) => [word(extra), sibling('peas'), sibling('ice')];

function milestone(extra = {}) {
  return {
    id: 'm-first-nouns',
    title: '第一批具象名词',
    order: 1,
    ageMonths: 23,
    words: ['egg', 'peas', 'ice'],
    prerequisite: null,
    ...extra,
  };
}

function story(extra = {}) {
  return {
    slug: 'bathtub-safari',
    title: 'Bathtub Safari',
    author: 'Tracy Chemaly',
    illustrator: 'Robert McEwan',
    source: 'https://bookdash.org/books/bathtub-safari/',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Bathtub Safari — written by Tracy Chemaly, illustrated by Robert McEwan. Published by Book Dash under CC BY 4.0.',
    pages: [{ number: 1, image: '/books/bathtub-safari/page-1.jpg', en: 'And then…', zh: '然后呢……' }],
    ...extra,
  };
}

function content(extra = {}) {
  return { milestones: [milestone()], words: [word(), sibling('peas'), sibling('ice')], stories: [], ...extra };
}

const errorsOf = (library) => validateLibrary(library, schema);

test('英文句子超出 1-5 个词或一个词都没有时被拒', () => {
  const longLine = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1, { lines: ['Tap the big white egg gently now.'] }), bookdashScene(2)] }) }));
  assert.ok(longLine.some((error) => error.includes('lines[0]：句长 7 个词，超出 1-5')));

  const emptyLine = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1, { lines: ['...'] }), bookdashScene(2)] }) }));
  assert.ok(emptyLine.some((error) => error.includes('lines[0]：句长 0 个词')));

  const longFacet = errorsOf(content({ words: withEgg({ facets: { ...facets(), color: ['A white egg on the sand.'] } }) }));
  assert.ok(longFacet.some((error) => error.includes('facets.color[0]：句长 6 个词')));

  const longReview = errorsOf(content({ words: withEgg({ reviewLines: ['Egg!', 'Tap the big white egg gently now.'] }) }));
  assert.ok(longReview.some((error) => error.includes('reviewLines[1]：句长 7 个词')));

  assert.deepEqual(errorsOf(content()), []);
});

test('wh- 问句被拒，绘本里的回声问句保留', () => {
  const whQuestion = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1, { lines: ['What is in the box?'] }), bookdashScene(2)] }) }));
  assert.ok(whQuestion.some((error) => error.includes('不允许 wh- 问句')));

  const pointing = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1, { lines: ['Which one?'] }), bookdashScene(2)] }) }));
  assert.ok(pointing.some((error) => error.includes('不允许 wh- 问句')));

  const echo = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1, { lines: ['My egg?'] }), bookdashScene(2)] }) }));
  assert.deepEqual(echo, []);

  const yesNo = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1, { lines: ['Is it a dog?'] }), bookdashScene(2)] }) }));
  assert.deepEqual(yesNo, []);
});

test('场景不足的词条被拒，bookdash 来源可以只有 2 个', () => {
  const oneScene = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1)] }) }));
  assert.ok(oneScene.some((error) => error.includes('只有 1 个场景，至少需要 2 个')));

  const seedThree = errorsOf(content({ words: withEgg({ scenes: [seedScene(1), seedScene(2), seedScene(3)] }) }));
  assert.ok(seedThree.some((error) => error.includes('只有 3 个场景，至少需要 4 个')));

  const seedFour = errorsOf(content({ words: withEgg({ scenes: [seedScene(1), seedScene(2), seedScene(3), seedScene(4)] }) }));
  assert.deepEqual(seedFour, []);
  assert.deepEqual(errorsOf(content()), []);
});

test('场景超过 6 个或邀请句不统一时被拒', () => {
  const sevenScenes = errorsOf(content({ words: withEgg({ scenes: [1, 2, 3, 4, 5, 6, 7].map((index) => seedScene(index)) }) }));
  assert.ok(sevenScenes.some((error) => error.includes('有 7 个场景，最多 6 个')));

  const otherInvite = errorsOf(content({ words: withEgg({ scenes: [seedScene(1, { invite: 'Say it!' }), seedScene(2), seedScene(3), seedScene(4)] }) }));
  assert.ok(otherInvite.some((error) => error.includes('邀请句要统一成「Say egg!」')));

  assert.deepEqual(errorsOf(content()), []);
});

test('facets 每个维度 2-4 句，空数组要在 facetNotes 里说明原因', () => {
  const oneLine = errorsOf(content({ words: withEgg({ facets: { ...facets(), color: ['White egg.'] } }) }));
  assert.ok(oneLine.some((error) => error.includes('facets.color：有 1 句，应为 2-4 句')));

  const fiveLines = errorsOf(content({ words: withEgg({ facets: { ...facets(), shape: ['Round egg.', 'Big egg.', 'Small egg.', 'Long egg.', 'Thin egg.'] } }) }));
  assert.ok(fiveLines.some((error) => error.includes('facets.shape：有 5 句，应为 2-4 句')));

  const emptyWithoutNote = errorsOf(content({ words: withEgg({ facets: { ...facets(), sound: [] } }) }));
  assert.ok(emptyWithoutNote.some((error) => error.includes('facets.sound：这个维度没有句子，要在 facetNotes.sound 里写明原因')));

  const emptyWithNote = errorsOf(content({ words: withEgg({ facets: { ...facets(), sound: [] }, facetNotes: { sound: '鸡蛋没有声音，敲一敲才有。' } }) }));
  assert.deepEqual(emptyWithNote, []);

  const unknownNote = errorsOf(content({ words: withEgg({ facetNotes: { smell: '多余的维度' } }) }));
  assert.ok(unknownNote.some((error) => error.includes('不允许出现字段 smell')));
});

test('复习句必须 2-3 句', () => {
  const oneReview = errorsOf(content({ words: withEgg({ reviewLines: ['Egg!'] }) }));
  assert.ok(oneReview.some((error) => error.includes('reviewLines：至少需要 2 项，实际 1 项')));

  const fourReviews = errorsOf(content({ words: withEgg({ reviewLines: ['Egg!', 'My egg?', 'Our egg.', 'Big egg.'] }) }));
  assert.ok(fourReviews.some((error) => error.includes('reviewLines：最多 3 项，实际 4 项')));

  assert.deepEqual(errorsOf(content()), []);
});

test('缺署名或署名为空的词条和故事被拒', () => {
  const noCredits = errorsOf(content({ words: withEgg({ credits: [] }) }));
  assert.ok(noCredits.some((error) => error.includes('没有保留绘本「egg」的署名')));

  const blankAuthor = errorsOf(content({ words: withEgg({ credits: [credit({ author: '  ' })] }) }));
  assert.ok(blankAuthor.some((error) => error.includes('credits[0].author：不能为空')));

  const wrongLicense = errorsOf(content({ words: withEgg({ credits: [credit({ license: 'CC BY-NC 4.0' })] }) }));
  assert.ok(wrongLicense.some((error) => error.includes('credits[0].license：必须等于')));

  const wrongPage = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1, { page: { book: 'egg', number: 3, image: '/books/egg/page-1.jpg', zh: '蛋。' } }), bookdashScene(2)] }) }));
  assert.ok(wrongPage.some((error) => error.includes('图片路径和书名、页码对不上')));

  const blankAttribution = errorsOf(content({ stories: [story({ attribution: '' })] }));
  assert.ok(blankAttribution.some((error) => error.includes('stories[0].attribution：不能为空')));

  const { author, ...storyWithoutAuthor } = story();
  const missingAuthor = errorsOf(content({ stories: [storyWithoutAuthor] }));
  assert.ok(missingAuthor.some((error) => error.includes('stories[0]：缺少字段 author')));

  assert.deepEqual(errorsOf(content({ stories: [story()] })), []);
});

test('id 重复、里程碑引用不存在、facets 不齐都会被拒', () => {
  const duplicatedWord = errorsOf(content({ words: [word(), word({ en: 'eggs' }), sibling('peas'), sibling('ice')] }));
  assert.ok(duplicatedWord.some((error) => error.includes('id「egg」重复')));

  const duplicatedScene = errorsOf(content({ words: withEgg({ scenes: [bookdashScene(1), bookdashScene(1)] }) }));
  assert.ok(duplicatedScene.some((error) => error.includes('id「egg-p1」重复')));

  const unknownMilestone = errorsOf(content({ words: withEgg({ milestone: 'm-missing' }) }));
  assert.ok(unknownMilestone.some((error) => error.includes('里程碑「m-missing」不存在')));

  const unknownPrerequisite = errorsOf(content({ milestones: [milestone({ prerequisite: 'm-missing' })] }));
  assert.ok(unknownPrerequisite.some((error) => error.includes('前置里程碑「m-missing」不存在')));

  const unknownWord = errorsOf(content({ milestones: [milestone({ words: ['egg', 'peas', 'ice', 'dog'] })] }));
  assert.ok(unknownWord.some((error) => error.includes('词条「dog」不存在')));

  const unlistedWord = errorsOf(content({ milestones: [milestone({ words: ['egg', 'peas', 'dog'] })] }));
  assert.ok(unlistedWord.some((error) => error.includes('的 words 里没有列这个词')));

  const crossListed = errorsOf(content({
    milestones: [milestone(), { id: 'm-other', title: '别的里程碑', order: 2, ageMonths: 24, words: ['egg', 'peas', 'ice'], prerequisite: null }],
  }));
  assert.ok(crossListed.some((error) => error.includes('milestones[1]：词条「egg」不属于这个里程碑')));

  const thinMilestone = errorsOf(content({ milestones: [milestone({ words: ['egg'] })] }));
  assert.ok(thinMilestone.some((error) => error.includes('words：至少需要 3 项，实际 1 项')));

  const { count, ...facetsWithoutCount } = facets();
  const missingFacet = errorsOf(content({ words: withEgg({ facets: facetsWithoutCount }) }));
  assert.ok(missingFacet.some((error) => error.includes('缺少字段 count')));

  const extraField = errorsOf(content({ words: withEgg({ note: '多余的字段' }) }));
  assert.ok(extraField.some((error) => error.includes('不允许出现字段 note')));

  const missingReviewed = (() => {
    const { reviewed, ...wordWithoutReviewed } = word();
    return errorsOf(content({ words: [wordWithoutReviewed, sibling('peas'), sibling('ice')] }));
  })();
  assert.ok(missingReviewed.some((error) => error.includes('缺少字段 reviewed')));
});

test('计划表里的 id 重复或计划到别的里程碑都会被拒', () => {
  const planned = errorsOf(content({ milestones: [milestone({ planned: ['orange', 'grape'] })] }));
  assert.deepEqual(planned, []);

  const duplicated = errorsOf(content({ milestones: [milestone({ planned: ['dog', 'dog'] })] }));
  assert.ok(duplicated.some((error) => error.includes('planned：id「dog」重复')));

  const other = { id: 'm-other', title: '别的里程碑', order: 2, ageMonths: 24, words: ['egg', 'peas', 'ice'], prerequisite: null };
  const twice = errorsOf(content({ milestones: [milestone({ planned: ['dog'] }), { ...other, planned: ['dog'] }] }));
  assert.ok(twice.some((error) => error.includes('milestones[1].planned：id「dog」重复')));

  const foreign = errorsOf(content({ milestones: [milestone(), { ...other, planned: ['egg'] }] }));
  assert.ok(foreign.some((error) => error.includes('milestones[1].planned：词条「egg」已经属于里程碑「m-first-nouns」')));
});

test('生成器的拒绝记录不参与内容库校验', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yaya-content-'));
  mkdirSync(join(dir, 'words'));
  writeFileSync(join(dir, 'milestones.json'), JSON.stringify({ milestones: [milestone({ planned: ['orange'] })] }));
  writeFileSync(join(dir, 'words', 'egg.json'), JSON.stringify(word()));
  writeFileSync(join(dir, '.rejected.json'), JSON.stringify({ rejected: [{ id: 'orange', errors: ['句长 7 个词，超出 1-5。'] }] }));

  const collected = collectContent(dir);
  assert.deepEqual(collected.errors, []);
  assert.deepEqual(collected.library.words.map((entry) => entry.id), ['egg']);
});

test('提取结果与绘本清单一致，22 页句子一条不丢', () => {
  const extracted = extractBookdash(books);
  assert.deepEqual(extracted.words, committedWords);
  assert.deepEqual(extracted.stories, committedStories);
  assert.deepEqual(extracted.words.map((entry) => entry.id), ['egg', 'peas', 'ice', 'teddy', 'bear']);
  assert.ok(extracted.words.every((entry) => entry.reviewed === false));

  const numberOf = (page) => Number(page.image.match(/page-(\d+)\.jpg$/)[1]);
  const sourcePages = new Map();
  for (const book of books) {
    for (const page of book.pages) sourcePages.set(`${book.slug}#${numberOf(page)}`, page);
  }

  const covered = new Set();
  for (const entry of extracted.words) {
    assert.ok(entry.scenes.every((scene) => scene.source === 'bookdash'), entry.id);
    assert.ok(entry.scenes.every((scene) => scene.invite === `Say ${entry.en}!`), entry.id);
    for (const scene of entry.scenes) {
      const source = sourcePages.get(`${scene.page.book}#${scene.page.number}`);
      assert.ok(source, `${scene.id} 指向了不存在的绘本页`);
      assert.equal(scene.page.image, source.image);
      assert.equal(scene.page.zh, source.zh);
      assert.deepEqual(scene.lines, [source.en]);
      covered.add(`${scene.page.book}#${scene.page.number}`);
    }
    for (const item of entry.credits) {
      const book = books.find((candidate) => candidate.slug === item.book);
      assert.equal(item.title, book.title);
      assert.equal(item.author, book.author);
      assert.equal(item.illustrator, book.illustrator);
      assert.equal(item.source, book.source);
      assert.equal(item.license, 'CC BY 4.0');
      assert.equal(item.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
      assert.equal(item.attribution, book.attribution);
    }
  }

  for (const item of extracted.stories) {
    const book = books.find((candidate) => candidate.slug === item.slug);
    assert.equal(item.title, book.title);
    assert.equal(item.author, book.author);
    assert.equal(item.illustrator, book.illustrator);
    assert.equal(item.source, book.source);
    assert.equal(item.license, book.license);
    assert.equal(item.attribution, book.attribution);
    for (const page of item.pages) {
      const source = sourcePages.get(`${item.slug}#${page.number}`);
      assert.ok(source, `${item.slug} 第 ${page.number} 页在绘本清单里不存在`);
      assert.equal(page.image, source.image);
      assert.equal(page.en, source.en);
      assert.equal(page.zh, source.zh);
      covered.add(`${item.slug}#${page.number}`);
    }
  }

  assert.equal(sourcePages.size, 22);
  assert.deepEqual([...covered].sort(), [...sourcePages.keys()].sort());
});

test('nextScene 按顺序循环，一轮之内不重复', () => {
  const egg = rawWord('egg');
  const ids = egg.scenes.map((scene) => scene.id);
  const visited = [];
  let current = null;
  for (let step = 0; step < ids.length; step += 1) {
    const scene = nextScene(egg, current);
    visited.push(scene.id);
    current = scene.id;
  }
  assert.deepEqual(visited, ids);
  assert.equal(new Set(visited).size, ids.length);
  assert.equal(nextScene(egg, current).id, ids[0]);

  const peas = rawWord('peas');
  assert.equal(nextScene(peas).id, 'peas-p1');
  assert.equal(nextScene(peas, 'peas-p1').id, 'peas-p2');
  assert.equal(nextScene(peas, 'peas-p2').id, 'peas-p1');
  assert.equal(nextScene(peas, '不存在的场景').id, 'peas-p1');
});

test('随包发布的生成文件和重新校验的结果一致', () => {
  const collected = collectContent();
  assert.deepEqual(collected.errors, []);

  const { errors, output } = compileContent(collected.library, schema);
  assert.deepEqual(errors, []);
  assert.deepEqual(output, generated);

  const thin = output.words.filter((entry) => entry.needsMoreScenes).map((entry) => entry.id).sort();
  assert.deepEqual(thin, ['bear', 'ice', 'peas', 'teddy']);
});

test('未审校的词只告警，不影响生成', () => {
  const unreviewed = compileContent(content(), schema);
  assert.deepEqual(unreviewed.errors, []);
  assert.deepEqual(unreviewed.warnings, ['「egg」', '「peas」', '「ice」']);

  const reviewed = compileContent(content({ words: [word({ reviewed: true }), sibling('peas'), sibling('ice')] }), schema);
  assert.deepEqual(reviewed.errors, []);
  assert.deepEqual(reviewed.warnings, ['「peas」', '「ice」']);

  const collected = collectContent();
  const { warnings, output } = compileContent(collected.library, schema);
  assert.deepEqual(warnings, output.words.filter((entry) => !entry.reviewed).map((entry) => `「${entry.id}」`));
});

test('十个里程碑都有词，每个至少三个，词条全部归类', () => {
  const { milestones } = collectContent().library;
  const titles = ['水果', '吃饭', '洗澡', '穿衣', '玩', '看书', '身体', '动物', '自然', '家里'];
  assert.deepEqual(milestones.map((milestone) => milestone.title).sort(), [...titles].sort());

  for (const milestone of milestones) {
    assert.ok(milestone.words.length >= 3, `${milestone.title} 只有 ${milestone.words.length} 个词`);
    for (const id of milestone.words) assert.ok(rawWord(id), `${milestone.title} 里的 ${id} 不在内容库里`);
  }

  const assigned = milestones.flatMap((milestone) => milestone.words).sort();
  assert.deepEqual(assigned, generated.words.map((entry) => entry.id).sort());
});

test('每个词的 facets、场景和复习句都齐全', () => {
  const { facets: facetRule, scenes: sceneRule } = schema.xRules;
  assert.ok(generated.words.length >= 45, `只有 ${generated.words.length} 个词条`);

  for (const entry of generated.words) {
    for (const key of FACET_KEYS) {
      const lines = entry.facets[key];
      if (lines.length === 0) {
        assert.ok(entry.facetNotes?.[key], `${entry.id}.${key} 是空的但没有写原因`);
      } else {
        assert.ok(lines.length >= facetRule.min && lines.length <= facetRule.max, `${entry.id}.${key} 有 ${lines.length} 句`);
      }
    }

    const nonBookdash = entry.scenes.some((scene) => scene.source !== 'bookdash');
    assert.ok(entry.scenes.length <= sceneRule.max, `${entry.id} 有 ${entry.scenes.length} 个场景`);
    if (nonBookdash) assert.ok(entry.scenes.length >= sceneRule.min, `${entry.id} 只有 ${entry.scenes.length} 个场景`);
    for (const scene of entry.scenes) {
      assert.ok(['seed', 'bookdash', 'generated'].includes(scene.source), scene.id);
      assert.equal(scene.invite, `Say ${entry.en}!`, scene.id);
      assert.equal(scene.waitMs, 4000, scene.id);
      assert.ok(scene.setup.length > 0, scene.id);
      assert.ok(scene.lines.length >= 1, scene.id);
    }

    assert.ok(entry.reviewLines.length >= 2 && entry.reviewLines.length <= 3, entry.id);
  }
});

test('家长界面不展示未审校的词', () => {
  const visible = reviewedLibrary({
    milestones: [milestone()],
    words: [word({ reviewed: true }), sibling('peas'), sibling('ice', { reviewed: true })],
    stories: [],
  });
  assert.deepEqual(visible.words.map((entry) => entry.id), ['egg', 'ice']);
  assert.deepEqual(visible.milestones[0].words, ['egg', 'ice']);

  // 内容库里的词现在都还没审校，所以家长界面一个词也看不到，故事不受影响。
  assert.ok(rawWord('apple'));
  assert.equal(getWord('apple'), undefined);
  assert.equal(getWord('egg'), undefined);
  assert.deepEqual(getMilestone('m-fruit').words, []);
  assert.equal(getMilestone('m-missing'), undefined);

  const safari = getStory('bathtub-safari');
  assert.equal(safari.pages.length, 5);
  assert.equal(safari.pages[2].en, 'SPLASH!');
  assert.ok(safari.attribution.includes('Tracy Chemaly'));
  assert.equal(getStory('egg'), undefined);
});
