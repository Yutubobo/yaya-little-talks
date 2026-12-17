import type { DailyPlanCandidate } from './types.ts';

export interface BookPhrase {
  readonly en: string;
  readonly zh: string;
}

export interface CoreWord {
  readonly en: string;
  readonly zh: string;
}

export interface BookPattern {
  readonly id: string;
  readonly title: string;
  readonly patterns: readonly BookPhrase[];
  readonly coreWords: readonly CoreWord[];
}

export interface ParsedBookTheme {
  readonly kind: 'book';
  readonly theme: string;
  readonly book: BookPattern;
  readonly patterns: readonly BookPhrase[];
  readonly coreWords: readonly CoreWord[];
}

export interface ParsedCustomTheme {
  readonly kind: 'custom';
  readonly theme: string;
  readonly book: null;
  readonly patterns: readonly [];
  readonly coreWords: readonly [];
}

export type ParsedParentTheme = ParsedBookTheme | ParsedCustomTheme;

export const BOOK_PATTERNS: readonly BookPattern[] = [
  {
    id: 'brown-bear',
    title: 'Brown Bear',
    patterns: [
      { en: 'I see a dog.', zh: '我看见一只狗。' },
      { en: 'What do you see?', zh: '你看见了什么？' },
      { en: 'Look at the cat.', zh: '看看这只猫。' },
    ],
    coreWords: [
      { en: 'bear', zh: '熊' },
      { en: 'dog', zh: '狗' },
      { en: 'cat', zh: '猫' },
      { en: 'see', zh: '看见' },
    ],
  },
  {
    id: 'from-head-to-toe',
    title: 'From Head to Toe',
    patterns: [
      { en: 'Can you do it?', zh: '你能做到吗？' },
      { en: 'I can do it!', zh: '我能做到！' },
      { en: 'Clap your hands.', zh: '拍拍你的双手。' },
    ],
    coreWords: [
      { en: 'head', zh: '头' },
      { en: 'toe', zh: '脚趾' },
      { en: 'hands', zh: '双手' },
      { en: 'clap', zh: '拍手' },
    ],
  },
  {
    id: 'wheres-spot',
    title: "Where's Spot",
    patterns: [
      { en: "Where's the ball?", zh: '球在哪里？' },
      { en: 'Open the door.', zh: '打开门。' },
      { en: 'Look under the bed.', zh: '看看床底下。' },
    ],
    coreWords: [
      { en: 'ball', zh: '球' },
      { en: 'door', zh: '门' },
      { en: 'bed', zh: '床' },
      { en: 'under', zh: '在下面' },
    ],
  },
  {
    id: 'knuffle-bunny',
    title: 'Knuffle Bunny',
    patterns: [
      { en: "That's my cup!", zh: '那是我的杯子！' },
      { en: 'This is my bunny.', zh: '这是我的小兔。' },
      { en: 'I want my bunny.', zh: '我想要我的小兔。' },
    ],
    coreWords: [
      { en: 'bunny', zh: '小兔' },
      { en: 'cup', zh: '杯子' },
      { en: 'my', zh: '我的' },
    ],
  },
  {
    id: 'dont-push-the-button',
    title: "Don't Push the Button",
    patterns: [
      { en: "Don't touch!", zh: '不要碰！' },
      { en: 'Press the button.', zh: '按一下按钮。' },
      { en: 'Wait, please.', zh: '请等一等。' },
    ],
    coreWords: [
      { en: 'button', zh: '按钮' },
      { en: 'touch', zh: '触摸' },
      { en: 'press', zh: '按' },
      { en: 'wait', zh: '等待' },
    ],
  },
  {
    id: 'goodnight-gorilla',
    title: 'Goodnight Gorilla',
    patterns: [
      { en: 'Good night, bear.', zh: '晚安，小熊。' },
      { en: 'Good night, zoo.', zh: '晚安，动物园。' },
      { en: 'Time to sleep.', zh: '该睡觉了。' },
    ],
    coreWords: [
      { en: 'night', zh: '夜晚' },
      { en: 'bear', zh: '熊' },
      { en: 'gorilla', zh: '大猩猩' },
      { en: 'sleep', zh: '睡觉' },
    ],
  },
  {
    id: 'dear-zoo',
    title: 'Dear Zoo',
    patterns: [
      { en: 'He sent me a dog.', zh: '他送给我一只狗。' },
      { en: 'It is too big.', zh: '它太大了。' },
      { en: 'I kept him.', zh: '我留下了它。' },
    ],
    coreWords: [
      { en: 'dog', zh: '狗' },
      { en: 'big', zh: '大的' },
      { en: 'small', zh: '小的' },
      { en: 'pet', zh: '宠物' },
    ],
  },
  {
    id: 'see-touch-and-feel',
    title: 'See Touch and Feel',
    patterns: [
      { en: 'Touch the ball.', zh: '摸摸球。' },
      { en: 'Feel the soft fur.', zh: '摸摸柔软的毛。' },
      { en: 'Pat the bunny.', zh: '拍拍小兔。' },
    ],
    coreWords: [
      { en: 'touch', zh: '触摸' },
      { en: 'feel', zh: '感受' },
      { en: 'ball', zh: '球' },
      { en: 'soft', zh: '柔软的' },
    ],
  },
  {
    id: 'how-to-bath-your-little-dinosaur',
    title: 'How to Bath Your Little Dinosaur',
    patterns: [
      { en: 'Bath time!', zh: '洗澡时间到！' },
      { en: 'Wash the hands.', zh: '洗洗小手。' },
      { en: 'Dry with a towel.', zh: '用毛巾擦干。' },
    ],
    coreWords: [
      { en: 'bath', zh: '洗澡' },
      { en: 'wash', zh: '清洗' },
      { en: 'hands', zh: '小手' },
      { en: 'towel', zh: '毛巾' },
    ],
  },
  {
    id: 'one-banana-two-bananas',
    title: 'One Banana, Two Bananas',
    patterns: [
      { en: 'One, two.', zh: '一、二。' },
      { en: 'Two bananas.', zh: '两根香蕉。' },
      { en: 'One for you.', zh: '一根给你。' },
    ],
    coreWords: [
      { en: 'one', zh: '一' },
      { en: 'two', zh: '二' },
      { en: 'banana', zh: '香蕉' },
      { en: 'count', zh: '数数' },
    ],
  },
  {
    id: 'the-very-hungry-caterpillar',
    title: 'The Very Hungry Caterpillar',
    patterns: [
      { en: 'The caterpillar eats.', zh: '毛毛虫吃东西。' },
      { en: 'One red apple.', zh: '一个红苹果。' },
      { en: 'I am hungry.', zh: '我饿了。' },
    ],
    coreWords: [
      { en: 'caterpillar', zh: '毛毛虫' },
      { en: 'apple', zh: '苹果' },
      { en: 'hungry', zh: '饿' },
      { en: 'eat', zh: '吃' },
    ],
  },
  {
    id: 'where-is-babys-belly-button',
    title: "Where Is Baby's Belly Button",
    patterns: [
      { en: "Where is baby's nose?", zh: '宝宝的鼻子在哪里？' },
      { en: 'Touch your toes.', zh: '摸摸你的脚趾。' },
      { en: 'Here is your belly.', zh: '你的肚子在这里。' },
    ],
    coreWords: [
      { en: 'baby', zh: '宝宝' },
      { en: 'nose', zh: '鼻子' },
      { en: 'toes', zh: '脚趾' },
      { en: 'belly', zh: '肚子' },
    ],
  },
];

function lookupKey(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, '');
}

function cleanTheme(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
}

export function findBookPattern(idOrTitle: string): BookPattern | null {
  const key = lookupKey(idOrTitle);
  if (!key) return null;
  return BOOK_PATTERNS.find((book) => lookupKey(book.id) === key || lookupKey(book.title) === key) || null;
}

export function parseParentThemes(themes: readonly string[]): ParsedParentTheme[] {
  return themes
    .map(cleanTheme)
    .filter(Boolean)
    .slice(0, 3)
    .map<ParsedParentTheme>((theme) => {
      const book = findBookPattern(theme);
      if (!book) return { kind: 'custom', theme, book: null, patterns: [], coreWords: [] };
      return {
        kind: 'book',
        theme: book.title,
        book,
        patterns: book.patterns,
        coreWords: book.coreWords,
      };
    });
}

export function themeSentenceCandidates(themes: readonly string[], recentSentences: readonly string[] = []): DailyPlanCandidate[] {
  const recent = new Set(recentSentences.map((sentence) => sentence.trim().toLowerCase()));
  const seen = new Set<string>();
  return parseParentThemes(themes).flatMap((item) => item.kind === 'book'
    ? item.patterns.flatMap((pattern, index) => {
      const normalized = pattern.en.toLowerCase();
      if (seen.has(normalized)) return [];
      seen.add(normalized);
      return [{
        id: `book-${item.book.id}-${index + 1}`,
        en: pattern.en,
        zh: pattern.zh,
        isNew: !recent.has(normalized),
      }];
    })
    : []);
}

// 承接词和动作/指物词不跟单元进度走：每天的候选句都带上，模型才有词可以接住孩子。
// 它们永远算复习句：不占每天 5 句新句的名额，也不会把单元里的新句挤掉。
export const ACK_ACTION_PHRASES: readonly BookPhrase[] = [
  { en: 'Yes.', zh: '对，是的。' },
  { en: 'Okay.', zh: '好。' },
  { en: 'Good job.', zh: '做得好。' },
  { en: "That's right.", zh: '没错。' },
  { en: 'Look!', zh: '看！' },
  { en: 'Here!', zh: '在这里！' },
  { en: 'Come here.', zh: '过来。' },
];

export function ackActionSentenceCandidates(): DailyPlanCandidate[] {
  return ACK_ACTION_PHRASES.map((phrase, index) => ({
    id: `shared-ack-action-${index + 1}`,
    en: phrase.en,
    zh: phrase.zh,
    isNew: false,
  }));
}
