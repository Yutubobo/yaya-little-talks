import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOK_PATTERNS,
  findBookPattern,
  parseParentThemes,
} from '../src/lib/bookPatterns.ts';

const REQUIRED_BOOKS = [
  'Brown Bear',
  'From Head to Toe',
  "Where's Spot",
  'Knuffle Bunny',
  "Don't Push the Button",
  'Goodnight Gorilla',
  'Dear Zoo',
  'See Touch and Feel',
  'How to Bath Your Little Dinosaur',
  'One Banana, Two Bananas',
];

const EXAMPLE_PHRASES = new Map([
  ['Brown Bear', ['I see a dog.', 'What do you see?']],
  ['From Head to Toe', ['Can you do it?', 'I can do it!']],
  ["Where's Spot", ["Where's the ball?"]],
  ['Knuffle Bunny', ["That's my cup!"]],
  ["Don't Push the Button", ["Don't touch!"]],
  ['Goodnight Gorilla', ['Good night, bear.']],
  ['Dear Zoo', ['He sent me a dog.']],
  ['See Touch and Feel', ['Touch the ball.']],
  ['How to Bath Your Little Dinosaur', ['Bath time!', 'Wash the hands.']],
  ['One Banana, Two Bananas', ['One, two.']],
]);

function englishWordCount(value) {
  return (value.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) || []).length;
}

test('book library has 12 unique, complete toddler book entries', () => {
  assert.ok(BOOK_PATTERNS.length >= 12 && BOOK_PATTERNS.length <= 15);
  assert.equal(BOOK_PATTERNS.length, 12);
  assert.equal(new Set(BOOK_PATTERNS.map((book) => book.id)).size, BOOK_PATTERNS.length);
  assert.equal(new Set(BOOK_PATTERNS.map((book) => book.title)).size, BOOK_PATTERNS.length);
  for (const title of REQUIRED_BOOKS) assert.ok(findBookPattern(title), `missing ${title}`);

  for (const book of BOOK_PATTERNS) {
    assert.ok(book.id.trim() && book.title.trim(), book.id);
    assert.ok(Array.isArray(book.patterns) && book.patterns.length >= 2 && book.patterns.length <= 4, book.id);
    assert.ok(Array.isArray(book.coreWords) && book.coreWords.length >= 3 && book.coreWords.length <= 6, book.id);
    for (const item of [...book.patterns, ...book.coreWords]) {
      assert.equal(typeof item.en, 'string', `${book.id} en`);
      assert.equal(typeof item.zh, 'string', `${book.id} zh`);
      assert.ok(item.en.trim(), `${book.id} has an empty English item`);
      assert.ok(item.zh.trim(), `${book.id} has an empty Chinese item`);
      assert.match(item.zh, /[\u3400-\u9fff]/, `${book.id} needs a Chinese translation`);
    }
  }
});

test('all English patterns contain one to five words and no paragraph text', () => {
  for (const book of BOOK_PATTERNS) {
    for (const pattern of book.patterns) {
      const count = englishWordCount(pattern.en);
      assert.ok(count >= 1 && count <= 5, `${book.id}: ${pattern.en} has ${count} words`);
      assert.equal(pattern.en, pattern.en.trim());
      assert.doesNotMatch(pattern.en, /[\r\n]/);
    }
  }
});

test('required books include the requested short phrase directions', () => {
  for (const [title, phrases] of EXAMPLE_PHRASES) {
    const book = findBookPattern(title);
    assert.ok(book, title);
    for (const phrase of phrases) {
      assert.ok(book.patterns.some((pattern) => pattern.en === phrase), `${title}: ${phrase}`);
    }
  }
});

test('findBookPattern resolves only exact normalized ids or titles', () => {
  const brownBear = findBookPattern('brown-bear');
  assert.equal(brownBear, findBookPattern('  BROWN BEAR  '));
  assert.equal(findBookPattern("Where's Spot?")?.id, 'wheres-spot');
  assert.equal(findBookPattern('dont-push-the-button')?.title, "Don't Push the Button");
  assert.equal(findBookPattern('An Unlisted Book'), null);
  assert.equal(findBookPattern('Brown Bear adventure'), null);
  assert.equal(findBookPattern('   '), null);
});

test('Brown Bear parent themes resolve to only its curated phrases and words', () => {
  const book = findBookPattern('brown-bear');
  assert.ok(book);
  const byId = parseParentThemes([' brown-bear ']);
  const byTitle = parseParentThemes(['Brown Bear']);
  assert.deepEqual(byId, byTitle);
  assert.equal(byId.length, 1);
  assert.equal(byId[0].kind, 'book');
  assert.equal(byId[0].theme, 'Brown Bear');
  assert.equal(byId[0].book, book);
  assert.equal(byId[0].patterns, book.patterns);
  assert.equal(byId[0].coreWords, book.coreWords);
  assert.deepEqual(byId[0].patterns.slice(0, 2).map((pattern) => pattern.en), [
    'I see a dog.',
    'What do you see?',
  ]);
});

test('parent theme parsing keeps at most three non-empty cleaned inputs without mutating them', () => {
  const inputs = ['', ' Brown Bear ', 'Dear Zoo', 'See Touch and Feel', 'Goodnight Gorilla'];
  const snapshot = [...inputs];
  const parsed = parseParentThemes(inputs);
  assert.deepEqual(inputs, snapshot);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.map((item) => item.book?.id), ['brown-bear', 'dear-zoo', 'see-touch-and-feel']);
});

test('custom and unknown themes stay empty instead of inventing books or phrases', () => {
  const parsed = parseParentThemes(['  消防车\n和火车  ', 'An Unlisted Book']);
  assert.deepEqual(parsed, [
    { kind: 'custom', theme: '消防车 和火车', book: null, patterns: [], coreWords: [] },
    { kind: 'custom', theme: 'An Unlisted Book', book: null, patterns: [], coreWords: [] },
  ]);
  for (const item of parsed) {
    assert.equal(item.kind, 'custom');
    assert.equal(item.book, null);
    assert.equal(item.patterns.length, 0);
    assert.equal(item.coreWords.length, 0);
  }
  assert.deepEqual(parseParentThemes([]), []);
  assert.deepEqual(parseParentThemes([' ', '\n\t']), []);
});
