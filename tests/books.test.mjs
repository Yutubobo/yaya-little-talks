import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { countEnglishWords, requiresChildAnswer } from '../shared/guideLibrary.mjs';
import { maxGuideLevelForAge } from '../shared/guides.mjs';
import {
  BOOK_LICENSE,
  MAX_BOOK_IMAGE_BYTES,
  bookPagesForLevel,
  bookQuestionNeedsAnswer,
  countBookWords,
  loadBookManifest,
  maxBookLevelForAge,
  validateBookManifest,
} from '../src/lib/books.ts';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const sourceManifest = JSON.parse(readFileSync(new URL('../content/books/manifest.json', import.meta.url), 'utf8'));

function page(extra = {}) {
  return { image: '/books/baby-babble/page-1.jpg', en: 'More peas!', zh: '还要豌豆！', level: 1, ...extra };
}

function book(extra = {}) {
  return {
    slug: 'baby-babble',
    title: 'Baby Babble',
    author: 'Katherine Graham',
    illustrator: 'Nicola Anne Smith',
    designer: 'Sarah Slater',
    editor: 'Nicola Rijsdijk',
    source: 'https://bookdash.org/books/baby-babble/',
    license: BOOK_LICENSE,
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Baby Babble by Katherine Graham, illustrated by Nicola Anne Smith, Book Dash, CC BY 4.0',
    pages: [page()],
    ...extra,
  };
}

function validate(books, options) {
  return validateBookManifest({ books }, options);
}

test('绘本词数与问句判定和阶段 15 的服务端规则保持一致', () => {
  const samples = [
    'More peas!', 'All gone!', 'Night night!', 'Time to wash.', 'Teddy bear!',
    "Where's the dog?", 'Which one is the dog?', 'What is that?', 'Is it a dog?',
    "Mama's hat", 'Ice is nice.', '',
  ];
  for (const sample of samples) {
    assert.equal(countBookWords(sample), countEnglishWords(sample), sample);
    assert.equal(bookQuestionNeedsAnswer(sample), requiresChildAnswer(sample), sample);
  }
});

test('绘本月龄上限和引导句月龄上限一致，23 个月只给 level 1', () => {
  for (let age = 0; age <= 60; age += 1) {
    assert.equal(maxBookLevelForAge(age), maxGuideLevelForAge(age), `${age} 个月`);
  }
  assert.equal(maxBookLevelForAge(23), 1);
  assert.equal(maxBookLevelForAge(25), 2);
  assert.equal(maxBookLevelForAge(30), 3);
});

test('缺署名、缺作者或缺插画师的书整本剔除并报警', () => {
  for (const missing of ['attribution', 'author', 'illustrator', 'title']) {
    const result = validate([book({ [missing]: '   ' })]);
    assert.deepEqual(result.books, []);
    assert.equal(result.warnings.length > 0, true);
    assert.ok(result.warnings.some((warning) => warning.includes('已剔除整本')), missing);
  }
});

test('许可不是 CC BY 4.0 或许可链接不对的书整本剔除', () => {
  const wrongLicense = validate([book({ license: 'CC BY-NC 4.0' })]);
  assert.deepEqual(wrongLicense.books, []);
  assert.ok(wrongLicense.warnings.some((warning) => warning.includes('CC BY 4.0')));

  const wrongUrl = validate([book({ licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/' })]);
  assert.deepEqual(wrongUrl.books, []);
  assert.ok(wrongUrl.warnings.some((warning) => warning.includes('许可链接不正确')));

  const missingLicense = validate([book({ license: '' })]);
  assert.deepEqual(missingLicense.books, []);
});

test('来源不是 Book Dash、slug 非法或重复的书整本剔除', () => {
  const wrongSource = validate([book({ source: 'https://example.com/books/baby-babble/' })]);
  assert.deepEqual(wrongSource.books, []);
  assert.ok(wrongSource.warnings.some((warning) => warning.includes('来源链接不是 Book Dash 地址')));

  const badSlug = validate([book({ slug: 'Baby Babble' })]);
  assert.deepEqual(badSlug.books, []);
  assert.ok(badSlug.warnings.some((warning) => warning.includes('slug 不正确')));

  const duplicated = validate([book(), book({ title: 'Another' })]);
  assert.equal(duplicated.books.length, 1);
  assert.ok(duplicated.warnings.some((warning) => warning.includes('slug 重复')));
});

test('句子超出该 level 词数上限的页被剔除并报警', () => {
  const long = validate([book({ pages: [page({ en: 'Please, please! More peas!', level: 1 })] })]);
  assert.deepEqual(long.books, []);
  assert.ok(long.warnings.some((warning) => warning.includes('level 1 句长 4 个词，超出 1-3')));

  const levelTwo = validate([book({ pages: [page({ en: 'Please, please! More peas!', level: 2 })] })]);
  assert.equal(levelTwo.books.length, 1);
  assert.deepEqual(levelTwo.warnings, []);

  const empty = validate([book({ pages: [page({ en: '...' })] })]);
  assert.deepEqual(empty.books, []);
  assert.ok(empty.warnings.some((warning) => warning.includes('level 1 句长 0 个词')));
});

test('level 1 和 level 2 不允许需要孩子作答的问句，level 3 才放开', () => {
  for (const level of [1, 2]) {
    const result = validate([book({ pages: [page({ en: "Who's there?", level })] })]);
    assert.deepEqual(result.books, [], `level ${level}`);
    assert.ok(result.warnings.some((warning) => warning.includes('需要孩子作答的问句')));
  }
  const pointing = validate([book({ pages: [page({ en: 'Which one?', level: 1 })] })]);
  assert.equal(pointing.books.length, 1);
  const levelThree = validate([book({ pages: [page({ en: 'What is in the box?', level: 3 })] })]);
  assert.equal(levelThree.books.length, 1);
});

test('缺图、图不存在、缺英文或缺中文的页被剔除', () => {
  const cases = [
    [{ image: '' }, '缺少图片路径'],
    [{ image: '/books/baby-babble/page-1.png' }, '缺少图片路径'],
    [{ en: '' }, '缺少英文句子'],
    [{ zh: '' }, '缺少中文释义'],
    [{ level: 4 }, 'level 不正确'],
  ];
  for (const [extra, expected] of cases) {
    const result = validate([book({ pages: [page(extra)] })]);
    assert.deepEqual(result.books, [], expected);
    assert.ok(result.warnings.some((warning) => warning.includes(expected)), expected);
  }

  const missingFile = validate([book()], { imageExists: () => false });
  assert.deepEqual(missingFile.books, []);
  assert.ok(missingFile.warnings.some((warning) => warning.includes('不存在')));
});

test('不合规的页被剔除后仍保留合规页，整本无合规页才剔除', () => {
  const mixed = validate([book({ pages: [page(), page({ en: 'Splish, splosh! Time to wash.', image: '/books/baby-babble/page-2.jpg' })] })]);
  assert.equal(mixed.books.length, 1);
  assert.equal(mixed.books[0].pages.length, 1);
  assert.equal(mixed.warnings.length, 1);

  const none = validate([book({ pages: [page({ en: '' })] })]);
  assert.deepEqual(none.books, []);
  assert.ok(none.warnings.some((warning) => warning.includes('没有任何合规的页')));

  const noPages = validate([book({ pages: [] })]);
  assert.deepEqual(noPages.books, []);
  assert.ok(noPages.warnings.some((warning) => warning.includes('没有页')));

  const notArray = validate([book({ pages: 'page-1.jpg' })]);
  assert.deepEqual(notArray.books, []);
});

test('按月龄过滤页时只保留不超过上限的 level', () => {
  const entry = book({ pages: [page(), page({ en: 'Splish, splosh!', level: 2 }), page({ en: 'What is in the box?', level: 3 })] });
  assert.equal(bookPagesForLevel(entry, 1).length, 1);
  assert.equal(bookPagesForLevel(entry, 2).length, 2);
  assert.equal(bookPagesForLevel(entry, 3).length, 3);
});

test('清单格式不对时不抛错，只返回警告', () => {
  assert.deepEqual(validateBookManifest(null).books, []);
  assert.deepEqual(validateBookManifest({ books: 'nope' }).books, []);
  assert.deepEqual(validateBookManifest({ books: [null, 42] }).books, []);
  assert.ok(validateBookManifest({ books: [] }).warnings.length > 0);
});

test('随包发布的生成清单和源清单重新校验的结果一致', () => {
  const revalidated = validateBookManifest(sourceManifest, {
    imageExists: (image) => existsSync(`${publicDir}${image}`),
  });
  assert.deepEqual(loadBookManifest().books, revalidated.books);
});

test('仓库里的绘本满足署名、许可、页数与图片大小要求', () => {
  const { books } = loadBookManifest();
  assert.ok(books.length >= 3 && books.length <= 5, `共 ${books.length} 本`);

  for (const entry of books) {
    assert.match(entry.source, /^https:\/\/bookdash\.org\//);
    assert.equal(entry.license, BOOK_LICENSE);
    assert.equal(entry.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
    assert.ok(entry.attribution.includes(entry.author), entry.slug);
    assert.ok(entry.attribution.includes(entry.illustrator), entry.slug);
    assert.ok(entry.pages.length >= 4 && entry.pages.length <= 6, `${entry.slug} 共 ${entry.pages.length} 页`);

    for (const item of entry.pages) {
      assert.match(item.image, new RegExp(`^/books/${entry.slug}/page-\\d+\\.jpg$`));
      const file = `${publicDir}${item.image}`;
      assert.ok(existsSync(file), file);
      assert.ok(statSync(file).size <= MAX_BOOK_IMAGE_BYTES, `${file} 超过 200KB`);
      assert.ok(countBookWords(item.en) >= 1 && countBookWords(item.en) <= 3, item.en);
      assert.equal(item.level, 1);
    }
  }
});

test('public/books 下没有整书 PDF 或其他未署名素材', () => {
  const root = `${publicDir}/books`;
  const files = readdirSync(root, { recursive: true }).map((name) => String(name).replace(/\\/g, '/'));
  assert.ok(files.length > 0);
  for (const name of files) {
    assert.doesNotMatch(name, /\.pdf$/i, name);
    if (/\.(jpg|jpeg|png)$/i.test(name)) {
      assert.match(name, /^[a-z0-9-]+\/page-\d+\.jpg$/, name);
    }
  }
  assert.ok(files.includes('book-dash-logo.svg'));
});
