import type { ObjectKnowledge } from './types';

export const BUILTIN_OBJECTS: ObjectKnowledge[] = [
  {
    id: 'apple', english: 'apple', chinese: '苹果', phonetic: '/ˈæp.əl/', category: '食物',
    aliases: ['苹果', 'apple', 'apples'], example: 'I eat an apple.', exampleChinese: '我吃一个苹果。',
    facts: ['Apples can be red or green. 苹果可以是红色或绿色的。', 'An apple grows on a tree. 苹果长在树上。'],
    prompts: ['What color is it? 它是什么颜色？', 'Do you like apples? 你喜欢苹果吗？'],
  },
  {
    id: 'banana', english: 'banana', chinese: '香蕉', phonetic: '/bəˈnæn.ə/', category: '食物',
    aliases: ['香蕉', 'banana', 'bananas'], example: 'I like this banana.', exampleChinese: '我喜欢这根香蕉。',
    facts: ['A banana is yellow. 香蕉是黄色的。', 'We peel a banana. 我们剥开香蕉皮。'],
    prompts: ['Is it long? 它长长的吗？', 'Can you say banana? 你能说 banana 吗？'],
  },
  {
    id: 'book', english: 'book', chinese: '书', phonetic: '/bʊk/', category: '学习用品',
    aliases: ['书', '书本', '图书', 'book', 'books'], example: 'I read a book.', exampleChinese: '我读一本书。',
    facts: ['A book has pages. 书有一页一页的纸张。', 'We open a book to read. 我们打开书来阅读。'],
    prompts: ['What is in the book? 书里有什么？', 'Can you open it? 你能打开它吗？'],
  },
  {
    id: 'cup', english: 'cup', chinese: '杯子', phonetic: '/kʌp/', category: '生活用品',
    aliases: ['杯子', '水杯', '茶杯', 'cup', 'cups'], example: 'This is my cup.', exampleChinese: '这是我的杯子。',
    facts: ['We drink from a cup. 我们用杯子喝水。', 'A cup can be big or small. 杯子有大有小。'],
    prompts: ['What color is your cup? 你的杯子是什么颜色？', 'Is your cup big? 你的杯子大吗？'],
  },
  {
    id: 'ball', english: 'ball', chinese: '球', phonetic: '/bɔːl/', category: '玩具',
    aliases: ['球', '皮球', '小球', 'ball', 'balls'], example: 'I roll the ball.', exampleChinese: '我滚动这个球。',
    facts: ['A ball can roll. 球可以滚动。', 'We can throw and catch a ball. 我们可以抛球和接球。'],
    prompts: ['Can you roll it? 你能滚一滚它吗？', 'Is the ball round? 球是圆圆的吗？'],
  },
  {
    id: 'dog', english: 'dog', chinese: '狗', phonetic: '/dɒɡ/', category: '动物',
    aliases: ['狗', '小狗', '狗狗', 'dog', 'dogs', 'puppy'], example: 'The dog can run.', exampleChinese: '这只狗会跑。',
    facts: ['A dog says woof. 小狗汪汪叫。', 'Dogs like to play. 小狗喜欢玩耍。'],
    prompts: ['What does a dog say? 小狗怎么叫？', 'Is the dog big or small? 这只狗是大还是小？'],
  },
  {
    id: 'cat', english: 'cat', chinese: '猫', phonetic: '/kæt/', category: '动物',
    aliases: ['猫', '小猫', '猫咪', 'cat', 'cats', 'kitten'], example: 'The cat is soft.', exampleChinese: '这只猫软软的。',
    facts: ['A cat says meow. 小猫喵喵叫。', 'A cat has whiskers. 小猫有胡须。'],
    prompts: ['What does a cat say? 小猫怎么叫？', 'Can you say cat? 你能说 cat 吗？'],
  },
  {
    id: 'milk', english: 'milk', chinese: '牛奶', phonetic: '/mɪlk/', category: '食物',
    aliases: ['牛奶', '奶', 'milk'], example: 'I drink some milk.', exampleChinese: '我喝一些牛奶。',
    facts: ['Milk is a drink. 牛奶是一种饮品。', 'We can pour milk into a cup. 我们可以把牛奶倒进杯子。'],
    prompts: ['Do you like milk? 你喜欢牛奶吗？', 'What do you drink? 你喝什么？'],
  },
  {
    id: 'water', english: 'water', chinese: '水', phonetic: '/ˈwɔː.tər/', category: '食物',
    aliases: ['水', '白水', 'water'], example: 'I drink some water.', exampleChinese: '我喝一些水。',
    facts: ['We drink water. 我们喝水。', 'Water can fill a cup. 水可以装满杯子。'],
    prompts: ['Are you thirsty? 你口渴吗？', 'Can you say water? 你能说 water 吗？'],
  },
  {
    id: 'shoes', english: 'shoes', chinese: '鞋子', phonetic: '/ʃuːz/', category: '衣物',
    aliases: ['鞋', '鞋子', '小鞋', 'shoe', 'shoes'], example: 'I put on shoes.', exampleChinese: '我穿上鞋子。',
    facts: ['We wear shoes on our feet. 我们把鞋子穿在脚上。', 'Shoes can have laces. 鞋子可以有鞋带。'],
    prompts: ['Where are your shoes? 你的鞋子在哪里？', 'Are they big or small? 它们大还是小？'],
  },
  {
    id: 'hat', english: 'hat', chinese: '帽子', phonetic: '/hæt/', category: '衣物',
    aliases: ['帽子', '小帽', 'hat', 'hats', 'cap'], example: 'I wear a hat.', exampleChinese: '我戴一顶帽子。',
    facts: ['We wear a hat on our head. 我们把帽子戴在头上。', 'A hat can have many colors. 帽子可以有很多颜色。'],
    prompts: ['What color is your hat? 你的帽子是什么颜色？', 'Can you put it on? 你能戴上它吗？'],
  },
  {
    id: 'car', english: 'car', chinese: '汽车', phonetic: '/kɑːr/', category: '交通工具',
    aliases: ['汽车', '小车', '车', 'car', 'cars'], example: 'The car goes fast.', exampleChinese: '汽车开得快。',
    facts: ['A car has wheels. 汽车有轮子。', 'We sit inside a car. 我们坐在汽车里面。'],
    prompts: ['What color is the car? 汽车是什么颜色？', 'Can you count the wheels? 你能数数轮子吗？'],
  },
];

function normalize(value: string) {
  return value.trim().toLowerCase().replace(/[。！？!?.,，]/g, '');
}

export function findObjectKnowledge(query: string): ObjectKnowledge | null {
  const normalized = normalize(query);
  if (!normalized) return null;
  const exact = BUILTIN_OBJECTS.find((item) => [item.id, item.english, item.chinese, ...item.aliases]
    .some((alias) => normalize(alias) === normalized));
  if (exact) return exact;
  const matches = BUILTIN_OBJECTS
    .flatMap((item) => item.aliases.map((alias) => ({ item, alias: normalize(alias) })))
    .filter(({ alias }) => alias.length >= 2 && normalized.includes(alias))
    .sort((a, b) => b.alias.length - a.alias.length);
  return matches[0]?.item || null;
}

export function objectKnowledgeResult(item: ObjectKnowledge | null) {
  if (!item) return { found: false as const, message: '物品库没有这个物品，请只使用已识别卡片中的信息，不要编造拓展。' };
  return {
    found: true as const,
    object: {
      id: item.id,
      english: item.english,
      chinese: item.chinese,
      example: item.example,
      exampleChinese: item.exampleChinese,
      facts: item.facts,
      prompts: item.prompts,
    },
  };
}
