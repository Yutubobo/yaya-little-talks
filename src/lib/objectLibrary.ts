import type { ObjectKnowledge } from './types';

export const BUILTIN_OBJECTS: ObjectKnowledge[] = [
  {
    id: 'apple', english: 'apple', chinese: '苹果', phonetic: '/ˈæp.əl/', category: '食物',
    aliases: ['苹果', 'apple', 'apples'], example: 'I eat an apple.', exampleChinese: '我吃一个苹果。',
    facts: ['Apples can be red or green. 苹果可以是红色或绿色的。', 'An apple grows on a tree. 苹果长在树上。'],
    prompts: ['Red apple. 红苹果。', 'Find the apple. 指一指苹果。'],
  },
  {
    id: 'banana', english: 'banana', chinese: '香蕉', phonetic: '/bəˈnæn.ə/', category: '食物',
    aliases: ['香蕉', 'banana', 'bananas'], example: 'I like this banana.', exampleChinese: '我喜欢这根香蕉。',
    facts: ['A banana is yellow. 香蕉是黄色的。', 'We peel a banana. 我们剥开香蕉皮。'],
    prompts: ['Yellow banana. 黄色的香蕉。', 'Peel the banana. 剥开香蕉。'],
  },
  {
    id: 'book', english: 'book', chinese: '书', phonetic: '/bʊk/', category: '学习用品',
    aliases: ['书', '书本', '图书', 'book', 'books'], example: 'I read a book.', exampleChinese: '我读一本书。',
    facts: ['A book has pages. 书有一页一页的纸张。', 'We open a book to read. 我们打开书来阅读。'],
    prompts: ['Open the book. 打开书。', 'Turn the page. 翻一页。'],
  },
  {
    id: 'cup', english: 'cup', chinese: '杯子', phonetic: '/kʌp/', category: '生活用品',
    aliases: ['杯子', '水杯', '茶杯', 'cup', 'cups'], example: 'This is my cup.', exampleChinese: '这是我的杯子。',
    facts: ['We drink from a cup. 我们用杯子喝水。', 'A cup can be big or small. 杯子有大有小。'],
    prompts: ['Your cup. 你的杯子。', 'Take a sip. 喝一口。'],
  },
  {
    id: 'ball', english: 'ball', chinese: '球', phonetic: '/bɔːl/', category: '玩具',
    aliases: ['球', '皮球', '小球', 'ball', 'balls'], example: 'I roll the ball.', exampleChinese: '我滚动这个球。',
    facts: ['A ball can roll. 球可以滚动。', 'We can throw and catch a ball. 我们可以抛球和接球。'],
    prompts: ['Big ball. 大球。', 'Roll the ball. 滚球。'],
  },
  {
    id: 'dog', english: 'dog', chinese: '狗', phonetic: '/dɒɡ/', category: '动物',
    aliases: ['狗', '小狗', '狗狗', 'dog', 'dogs', 'puppy'], example: 'The dog can run.', exampleChinese: '这只狗会跑。',
    facts: ['A dog says woof. 小狗汪汪叫。', 'Dogs like to play. 小狗喜欢玩耍。'],
    prompts: ['A dog. 一只狗。', 'Woof, woof. 汪汪。'],
  },
  {
    id: 'cat', english: 'cat', chinese: '猫', phonetic: '/kæt/', category: '动物',
    aliases: ['猫', '小猫', '猫咪', 'cat', 'cats', 'kitten'], example: 'The cat is soft.', exampleChinese: '这只猫软软的。',
    facts: ['A cat says meow. 小猫喵喵叫。', 'A cat has whiskers. 小猫有胡须。'],
    prompts: ['Soft cat. 软软的猫。', 'Meow, meow. 喵喵。'],
  },
  {
    id: 'milk', english: 'milk', chinese: '牛奶', phonetic: '/mɪlk/', category: '食物',
    aliases: ['牛奶', '奶', 'milk'], example: 'I drink some milk.', exampleChinese: '我喝一些牛奶。',
    facts: ['Milk is a drink. 牛奶是一种饮品。', 'We can pour milk into a cup. 我们可以把牛奶倒进杯子。'],
    prompts: ['More milk. 再来点牛奶。', 'Drink some milk. 喝些牛奶。'],
  },
  {
    id: 'water', english: 'water', chinese: '水', phonetic: '/ˈwɔː.tər/', category: '食物',
    aliases: ['水', '白水', 'water'], example: 'I drink some water.', exampleChinese: '我喝一些水。',
    facts: ['We drink water. 我们喝水。', 'Water can fill a cup. 水可以装满杯子。'],
    prompts: ['More water. 再来点水。', 'Drink some water. 喝些水。'],
  },
  {
    id: 'shoes', english: 'shoes', chinese: '鞋子', phonetic: '/ʃuːz/', category: '衣物',
    aliases: ['鞋', '鞋子', '小鞋', 'shoe', 'shoes'], example: 'I put on shoes.', exampleChinese: '我穿上鞋子。',
    facts: ['We wear shoes on our feet. 我们把鞋子穿在脚上。', 'Shoes can have laces. 鞋子可以有鞋带。'],
    prompts: ['Your shoes. 你的鞋子。', 'Put on shoes. 穿上鞋子。'],
  },
  {
    id: 'hat', english: 'hat', chinese: '帽子', phonetic: '/hæt/', category: '衣物',
    aliases: ['帽子', '小帽', 'hat', 'hats', 'cap'], example: 'I wear a hat.', exampleChinese: '我戴一顶帽子。',
    facts: ['We wear a hat on our head. 我们把帽子戴在头上。', 'A hat can have many colors. 帽子可以有很多颜色。'],
    prompts: ['Your hat. 你的帽子。', 'Put it on. 戴上它。'],
  },
  {
    id: 'car', english: 'car', chinese: '汽车', phonetic: '/kɑːr/', category: '交通工具',
    aliases: ['汽车', '小车', '车', 'car', 'cars'], example: 'The car goes fast.', exampleChinese: '汽车开得快。',
    facts: ['A car has wheels. 汽车有轮子。', 'We sit inside a car. 我们坐在汽车里面。'],
    prompts: ['Red car. 红色的汽车。', 'See the car. 看汽车。'],
  },
  {
    id: 'spoon', english: 'spoon', chinese: '勺子', phonetic: '/spuːn/', category: '餐具',
    aliases: ['勺子', '小勺', 'spoon', 'spoons'], example: 'A spoon.', exampleChinese: '一把勺子。',
    facts: ['We eat with a spoon. 我们用勺子吃饭。'],
    prompts: ['A spoon. 一把勺子。', 'Scoop some food. 舀一点食物。'],
  },
  {
    id: 'bowl', english: 'bowl', chinese: '碗', phonetic: '/bəʊl/', category: '餐具',
    aliases: ['碗', '小碗', 'bowl', 'bowls'], example: 'A bowl.', exampleChinese: '一个碗。',
    facts: ['A bowl can hold food. 碗可以盛食物。'],
    prompts: ['A bowl. 一个碗。', 'Hold the bowl. 扶好碗。'],
  },
  {
    id: 'door', english: 'door', chinese: '门', phonetic: '/dɔːr/', category: '生活用品',
    aliases: ['门', '房门', 'door', 'doors'], example: 'The door.', exampleChinese: '这扇门。',
    facts: ['We open a door. 我们开门。', 'A door can close. 门可以关上。'],
    prompts: ['Open the door. 打开门。', 'Close the door. 关上门。'],
  },
  {
    id: 'bed', english: 'bed', chinese: '床', phonetic: '/bed/', category: '生活用品',
    aliases: ['床', '小床', 'bed', 'beds'], example: 'A bed.', exampleChinese: '一张床。',
    facts: ['We sleep in a bed. 我们在床上睡觉。'],
    prompts: ['A bed. 一张床。', 'Lie down. 躺下来。'],
  },
  {
    id: 'light', english: 'light', chinese: '灯', phonetic: '/laɪt/', category: '生活用品',
    aliases: ['灯', '电灯', 'light', 'lights'], example: 'A light.', exampleChinese: '一盏灯。',
    facts: ['A light helps us see. 灯帮助我们看清。'],
    prompts: ['A light. 一盏灯。', 'Light on. 把灯打开。'],
  },
  {
    id: 'bread', english: 'bread', chinese: '面包', phonetic: '/bred/', category: '食物',
    aliases: ['面包', 'bread'], example: 'Some bread.', exampleChinese: '一些面包。',
    facts: ['We can eat bread. 我们可以吃面包。'],
    prompts: ['Some bread. 一些面包。', 'Take a bite. 吃一口。'],
  },
  {
    id: 'egg', english: 'egg', chinese: '鸡蛋', phonetic: '/eɡ/', category: '食物',
    aliases: ['鸡蛋', '蛋', 'egg', 'eggs'], example: 'An egg.', exampleChinese: '一个鸡蛋。',
    facts: ['An egg has a shell. 鸡蛋有蛋壳。'],
    prompts: ['An egg. 一个鸡蛋。', 'Peel the egg. 剥鸡蛋。'],
  },
  {
    id: 'towel', english: 'towel', chinese: '毛巾', phonetic: '/ˈtaʊ.əl/', category: '生活用品',
    aliases: ['毛巾', '小毛巾', 'towel', 'towels'], example: 'A towel.', exampleChinese: '一条毛巾。',
    facts: ['A towel can dry our hands. 毛巾可以擦干我们的手。'],
    prompts: ['A towel. 一条毛巾。', 'Dry your hands. 擦干小手。'],
  },
  {
    id: 'toothbrush', english: 'toothbrush', chinese: '牙刷', phonetic: '/ˈtuːθ.brʌʃ/', category: '生活用品',
    aliases: ['牙刷', '小牙刷', 'toothbrush', 'toothbrushes'], example: 'A toothbrush.', exampleChinese: '一把牙刷。',
    facts: ['A toothbrush cleans teeth. 牙刷清洁牙齿。'],
    prompts: ['A toothbrush. 一把牙刷。', 'Brush your teeth. 刷刷牙。'],
  },
  {
    id: 'toy', english: 'toy', chinese: '玩具', phonetic: '/tɔɪ/', category: '玩具',
    aliases: ['玩具', '小玩具', 'toy', 'toys'], example: 'A toy.', exampleChinese: '一个玩具。',
    facts: ['We play with toys. 我们玩玩具。', 'We put toys away. 我们收拾好玩具。'],
    prompts: ['Toy time. 玩玩具时间到。', 'Put it away. 把它收好。'],
  },
  {
    id: 'mommy', english: 'mommy', chinese: '妈妈', phonetic: '/ˈmɑː.mi/', category: '家人',
    aliases: ['妈妈', '妈咪', 'mom', 'mommy'], example: 'Mommy is here.', exampleChinese: '妈妈在这里。',
    facts: ['Mommy can give a hug. 妈妈可以给一个拥抱。'],
    prompts: ['Mommy is here. 妈妈在这里。', 'Come to Mommy. 来找妈妈。'],
  },
  {
    id: 'daddy', english: 'daddy', chinese: '爸爸', phonetic: '/ˈdæd.i/', category: '家人',
    aliases: ['爸爸', '爹地', 'dad', 'daddy'], example: 'Daddy is here.', exampleChinese: '爸爸在这里。',
    facts: ['Daddy can give a hug. 爸爸可以给一个拥抱。'],
    prompts: ['Daddy is here. 爸爸在这里。', 'Come to Daddy. 来找爸爸。'],
  },
  {
    id: 'hug', english: 'hug', chinese: '抱抱', phonetic: '/hʌɡ/', category: '动作',
    aliases: ['抱抱', '拥抱', 'hug', 'hugs'], example: 'A hug.', exampleChinese: '一个拥抱。',
    facts: ['A hug can feel warm. 抱抱可以让人感到温暖。'],
    prompts: ['A big hug. 一个大大的拥抱。', 'Hug me. 抱抱我。'],
  },
  {
    id: 'sleep', english: 'sleep', chinese: '睡觉', phonetic: '/sliːp/', category: '动作',
    aliases: ['睡觉', '入睡', 'sleep', 'sleepy'], example: 'Sleepy time.', exampleChinese: '睡觉时间到。',
    facts: ['We sleep in a bed. 我们在床上睡觉。'],
    prompts: ['Sleep well. 好好睡觉。', 'Close your eyes. 闭上眼睛。'],
  },
  {
    id: 'bath', english: 'bath', chinese: '洗澡', phonetic: '/bɑːθ/', category: '动作',
    aliases: ['洗澡', '沐浴', 'bath', 'baths'], example: 'Bath time.', exampleChinese: '洗澡时间到。',
    facts: ['We use water to wash. 我们用水洗澡。'],
    prompts: ['Bath time. 洗澡时间到。', 'Wash your hands. 洗洗手。'],
  },
  {
    id: 'happy', english: 'happy', chinese: '开心', phonetic: '/ˈhæp.i/', category: '感受',
    aliases: ['开心', '高兴', 'happy'], example: 'I am happy.', exampleChinese: '我很开心。',
    facts: ['A smile can show happiness. 微笑可以表示开心。'],
    prompts: ['Happy! 开心！', 'You look happy. 你看起来很开心。'],
  },
  {
    id: 'bye', english: 'bye', chinese: '再见', phonetic: '/baɪ/', category: '社交',
    aliases: ['再见', '拜拜', 'bye', 'goodbye'], example: 'Bye bye.', exampleChinese: '再见。',
    facts: ['We wave goodbye. 我们挥手说再见。'],
    prompts: ['Bye bye. 再见。', 'Wave bye. 挥挥手。'],
  },
  {
    id: 'thank-you', english: 'thank you', chinese: '谢谢', phonetic: '/ˈθæŋk juː/', category: '社交',
    aliases: ['谢谢', '感谢', 'thanks', 'thank you'], example: 'Thank you.', exampleChinese: '谢谢。',
    facts: ['We say thank you. 我们说谢谢。'],
    prompts: ['Thank you. 谢谢。', 'Say thanks. 说谢谢。'],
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
