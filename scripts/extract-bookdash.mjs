// 从 src/lib/books.generated.json 提取具象名词词条和故事素材：
// 词条写进 content/words/bookdash.json，没被词条用掉的页写进 content/stories/<slug>.json。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BOOK_PAGE_PAUSE_MS } from '../src/lib/books.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const booksPath = join(root, 'src/lib/books.generated.json');
const wordsPath = join(root, 'content/words/bookdash.json');
const storiesDir = join(root, 'content/stories');

const LEVEL = 1;

// 绘本数据里只有句子和图片，词条的中文、facets、复习句和每页情境写在这里；
// 页面原句、图片、中文释义和署名一律从绘本清单里取，不在这里重复。
// 一个词只在一页出现时，再挂同一本书里讲同一件事的另一页，保证每个词至少有两个场景。
const WORD_TABLE = [
  {
    id: 'egg',
    milestone: 'm-eating',
    en: 'egg',
    zh: '蛋',
    book: 'egg',
    facets: {
      color: ['White egg.', 'Brown egg.', 'Speckled egg.'],
      shape: ['Round egg.', 'Big egg.', 'Small egg.'],
      action: ['Tap the egg.', 'Roll the egg.', 'Crack the egg.'],
      sound: ['Tap, tap!', 'Crack!'],
      use: ['Eat the egg.', 'Sit on the egg.'],
      count: ['One egg.', 'Two eggs.'],
    },
    reviewLines: ['Egg!', 'My egg?', 'Our egg.'],
    pages: [
      { number: 1, setup: '沙丘上有一枚带斑点的白色大蛋，一只瓢虫在旁边爬。' },
      { number: 2, setup: '鳄鱼看着蛋，脑子里是小鳄鱼破壳的样子。' },
      { number: 3, setup: '鳄鱼走开了，蛋还留在沙丘上。' },
      { number: 4, setup: '企鹅看着蛋，脑子里是小企鹅破壳的样子。' },
      { number: 5, setup: '企鹅也走开了，蛋还留在沙丘上。' },
      { number: 6, setup: '一只大鸟趴在蛋上，另一只大鸟站在旁边，瓢虫飞过。' },
    ],
  },
  {
    id: 'peas',
    milestone: 'm-eating',
    en: 'peas',
    zh: '豌豆',
    book: 'baby-babble',
    facets: {
      color: ['Green peas.', 'Yellow peas.'],
      shape: ['Round peas.', 'Small peas.'],
      action: ['Scoop the peas.', 'Eat the peas.'],
      sound: ['Pop, pop!', 'Munch, munch!'],
      use: ['Eat the peas.', 'Share the peas.'],
      count: ['One pea.', 'Two peas.', 'More peas!'],
    },
    reviewLines: ['Peas!', 'More peas!', 'Green peas.'],
    pages: [
      { number: 1, setup: '宝宝举着手、张着嘴，勺子里盛着青豆。' },
      { number: 2, setup: '宝宝拍着饱饱的肚子，豌豆吃光了。' },
    ],
  },
  {
    id: 'ice',
    milestone: 'm-eating',
    en: 'ice',
    zh: '冰',
    book: 'baby-babble',
    facets: {
      color: ['White ice.', 'Pink ice.', 'Brown ice.'],
      shape: ['Round scoop.', 'Big scoop.', 'Small scoop.'],
      action: ['Hold the ice.', 'Lick the ice.', 'Eat the ice.'],
      sound: ['Crunch, crunch!', 'Slurp, slurp!'],
      use: ['Eat the ice.', 'Share the ice.'],
      count: ['One scoop.', 'Two scoops.', 'More ice!'],
    },
    reviewLines: ['Ice!', 'Ice is nice.', 'Cold ice.'],
    pages: [
      { number: 3, setup: '宝宝抱着一个正在融化的冰淇淋甜筒。' },
      { number: 2, setup: '宝宝拍着饱饱的肚子，冰淇淋吃光了。' },
    ],
  },
  {
    id: 'teddy',
    milestone: 'm-play',
    en: 'teddy',
    zh: '泰迪熊',
    book: 'baby-babble',
    facets: {
      color: ['Brown teddy.', 'White teddy.'],
      shape: ['Soft, round teddy.', 'Small teddy.', 'Big teddy.'],
      action: ['Hug the teddy.', 'Hold the teddy.', 'Kiss the teddy.'],
      sound: ['Squeak, squeak!', 'Shh, shh!'],
      use: ['Sleep with teddy.', 'Put teddy in bed.'],
      count: ['One teddy.', 'Two teddies.'],
    },
    reviewLines: ['Teddy!', 'Teddy bear!', 'Hug the teddy.'],
    pages: [
      { number: 4, setup: '宝宝抱着一只棕色的小熊。' },
      { number: 6, setup: '宝宝盖着被子睡着了，怀里抱着小熊。' },
    ],
  },
  {
    id: 'bear',
    milestone: 'm-animals',
    en: 'bear',
    zh: '熊',
    book: 'baby-babble',
    facets: {
      color: ['Brown bear.', 'White bear.', 'Black bear.'],
      shape: ['Big bear.', 'Small bear.', 'Round bear.'],
      action: ['Hug the bear.', 'Feed the bear.', 'Look at the bear.'],
      sound: ['Growl, growl!', 'Roar!'],
      use: ['Hug the bear.', 'Find the bear.'],
      count: ['One bear.', 'Two bears.', 'More bears!'],
    },
    reviewLines: ['Bear!', 'Teddy bear!', 'Big brown bear.'],
    pages: [
      { number: 4, setup: '宝宝抱着一只棕色的小熊。' },
      { number: 6, setup: '宝宝盖着被子睡着了，怀里抱着小熊。' },
    ],
  },
];

function pageNumber(page) {
  const matched = page.image.match(/page-(\d+)\.jpg$/);
  if (!matched) throw new Error(`绘本页 ${page.image} 的文件名里没有页码。`);
  return Number(matched[1]);
}

function creditOf(book) {
  return {
    book: book.slug,
    title: book.title,
    author: book.author,
    illustrator: book.illustrator,
    source: book.source,
    license: book.license,
    licenseUrl: book.licenseUrl,
    attribution: book.attribution,
  };
}

export function extractBookdash(books) {
  const booksBySlug = new Map(books.map((book) => [book.slug, book]));
  const usedPages = new Set();

  const words = WORD_TABLE.map((entry) => {
    const book = booksBySlug.get(entry.book);
    if (!book) throw new Error(`绘本清单里没有 ${entry.book}。`);
    const pagesByNumber = new Map(book.pages.map((page) => [pageNumber(page), page]));

    const scenes = entry.pages.map(({ number, setup }) => {
      const page = pagesByNumber.get(number);
      if (!page) throw new Error(`绘本 ${entry.book} 没有第 ${number} 页。`);
      usedPages.add(`${entry.book}#${number}`);
      return {
        id: `${entry.id}-p${number}`,
        setup,
        lines: [page.en],
        invite: `Say ${entry.en}!`,
        waitMs: BOOK_PAGE_PAUSE_MS,
        source: 'bookdash',
        page: { book: entry.book, number, image: page.image, zh: page.zh },
      };
    });

    return {
      id: entry.id,
      reviewed: false,
      milestone: entry.milestone,
      en: entry.en,
      zh: entry.zh,
      level: LEVEL,
      facets: entry.facets,
      scenes,
      reviewLines: entry.reviewLines,
      credits: [creditOf(book)],
    };
  });

  const stories = books
    .map((book) => {
      const pages = book.pages
        .map((page) => ({ number: pageNumber(page), image: page.image, en: page.en, zh: page.zh }))
        .filter((page) => !usedPages.has(`${book.slug}#${page.number}`));
      if (!pages.length) return null;
      return {
        slug: book.slug,
        title: book.title,
        author: book.author,
        illustrator: book.illustrator,
        designer: book.designer,
        editor: book.editor,
        source: book.source,
        license: book.license,
        licenseUrl: book.licenseUrl,
        attribution: book.attribution,
        pages,
      };
    })
    .filter((story) => story !== null);

  return { words, stories };
}

function main() {
  const { books } = JSON.parse(readFileSync(booksPath, 'utf8'));
  const { words, stories } = extractBookdash(books);

  mkdirSync(dirname(wordsPath), { recursive: true });
  writeFileSync(wordsPath, `${JSON.stringify({ words }, null, 2)}\n`);
  mkdirSync(storiesDir, { recursive: true });
  for (const story of stories) {
    writeFileSync(join(storiesDir, `${story.slug}.json`), `${JSON.stringify(story, null, 2)}\n`);
  }

  const sceneCount = words.reduce((total, word) => total + word.scenes.length, 0);
  const storyPageCount = stories.reduce((total, story) => total + story.pages.length, 0);
  console.log(`绘本提取：${words.length} 个词条、${sceneCount} 个场景；${stories.length} 个故事、${storyPageCount} 页。`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
