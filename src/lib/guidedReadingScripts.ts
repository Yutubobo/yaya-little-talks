import type { CourseReadingPrompt } from './coursePackage.ts';

// 每本授权绘本的短共读脚本。问题只指向该页可观察的图文线索；选项不是对幼儿发音或理解能力的评分。
export const BUILTIN_READING_PROMPTS: Record<string, CourseReadingPrompt[]> = {
  'baby-babble': [
    {
      bookSlug: 'baby-babble', pageIndex: 0, promptEn: 'Find the peas!', promptZh: '找一找豌豆。',
      choices: [
        { id: 'peas', labelEn: 'peas', labelZh: '豌豆', emoji: '🫛' },
        { id: 'milk', labelEn: 'milk', labelZh: '牛奶', emoji: '🥛' },
        { id: 'apple', labelEn: 'apple', labelZh: '苹果', emoji: '🍎' },
      ],
      correctChoiceId: 'peas',
    },
    {
      bookSlug: 'baby-babble', pageIndex: 3, promptEn: 'Find the teddy bear!', promptZh: '找一找小熊。',
      choices: [
        { id: 'teddy', labelEn: 'teddy bear', labelZh: '小熊', emoji: '🧸' },
        { id: 'dog', labelEn: 'dog', labelZh: '狗', emoji: '🐶' },
        { id: 'cat', labelEn: 'cat', labelZh: '猫', emoji: '🐱' },
      ],
      correctChoiceId: 'teddy',
    },
    {
      bookSlug: 'baby-babble', pageIndex: 4, promptEn: 'Time to wash. Find the bath!', promptZh: '该洗澡啦，找一找浴缸。',
      choices: [
        { id: 'bath', labelEn: 'bath', labelZh: '浴缸', emoji: '🛁' },
        { id: 'milk', labelEn: 'milk', labelZh: '牛奶', emoji: '🥛' },
        { id: 'apple', labelEn: 'apple', labelZh: '苹果', emoji: '🍎' },
      ],
      correctChoiceId: 'bath',
    },
  ],
  'babys-first-family-photo': [
    {
      bookSlug: 'babys-first-family-photo', pageIndex: 1, promptEn: 'Who twirls? Find Mama!', promptZh: '谁在转圈？找一找妈妈。',
      choices: [
        { id: 'mama', labelEn: 'Mama', labelZh: '妈妈', emoji: '👩' },
        { id: 'papa', labelEn: 'Papa', labelZh: '爸爸', emoji: '👨' },
        { id: 'baby', labelEn: 'baby', labelZh: '宝宝', emoji: '👶' },
      ],
      correctChoiceId: 'mama',
    },
    {
      bookSlug: 'babys-first-family-photo', pageIndex: 2, promptEn: 'Who bows? Find Papa!', promptZh: '谁在鞠躬？找一找爸爸。',
      choices: [
        { id: 'papa', labelEn: 'Papa', labelZh: '爸爸', emoji: '👨' },
        { id: 'mama', labelEn: 'Mama', labelZh: '妈妈', emoji: '👩' },
        { id: 'baby', labelEn: 'baby', labelZh: '宝宝', emoji: '👶' },
      ],
      correctChoiceId: 'papa',
    },
    {
      bookSlug: 'babys-first-family-photo', pageIndex: 4, promptEn: 'We are ready. Find we!', promptZh: '我们准备好啦，找一找“我们”。',
      choices: [
        { id: 'we', labelEn: 'we', labelZh: '我们', emoji: '👨‍👩‍👧' },
        { id: 'he', labelEn: 'he', labelZh: '他', emoji: '👦' },
        { id: 'she', labelEn: 'she', labelZh: '她', emoji: '👧' },
      ],
      correctChoiceId: 'we',
    },
  ],
  'bathtub-safari': [
    {
      bookSlug: 'bathtub-safari', pageIndex: 1, promptEn: 'Is it going up? Find up!', promptZh: '它在往哪里去？找一找“向上”。',
      choices: [
        { id: 'up', labelEn: 'up', labelZh: '向上', emoji: '⬆️' },
        { id: 'down', labelEn: 'down', labelZh: '向下', emoji: '⬇️' },
        { id: 'round', labelEn: 'round', labelZh: '转圈', emoji: '🔄' },
      ],
      correctChoiceId: 'up',
    },
    {
      bookSlug: 'bathtub-safari', pageIndex: 2, promptEn: 'SPLASH! Find the water!', promptZh: '哗啦！找一找水。',
      choices: [
        { id: 'water', labelEn: 'water', labelZh: '水', emoji: '💦' },
        { id: 'fire', labelEn: 'fire', labelZh: '火', emoji: '🔥' },
        { id: 'sun', labelEn: 'sun', labelZh: '太阳', emoji: '☀️' },
      ],
      correctChoiceId: 'water',
    },
    {
      bookSlug: 'bathtub-safari', pageIndex: 4, promptEn: 'Who says ROAR? Find the lion!', promptZh: '谁在吼？找一找狮子。',
      choices: [
        { id: 'lion', labelEn: 'lion', labelZh: '狮子', emoji: '🦁' },
        { id: 'duck', labelEn: 'duck', labelZh: '鸭子', emoji: '🦆' },
        { id: 'fish', labelEn: 'fish', labelZh: '鱼', emoji: '🐟' },
      ],
      correctChoiceId: 'lion',
    },
  ],
  egg: [
    {
      bookSlug: 'egg', pageIndex: 0, promptEn: 'Find the egg!', promptZh: '找一找蛋。',
      choices: [
        { id: 'egg', labelEn: 'egg', labelZh: '蛋', emoji: '🥚' },
        { id: 'apple', labelEn: 'apple', labelZh: '苹果', emoji: '🍎' },
        { id: 'duck', labelEn: 'duck', labelZh: '鸭子', emoji: '🦆' },
      ],
      correctChoiceId: 'egg',
    },
    {
      bookSlug: 'egg', pageIndex: 5, promptEn: 'Our egg. Find we together!', promptZh: '我们的蛋，找一找“一起”。',
      choices: [
        { id: 'together', labelEn: 'together', labelZh: '一起', emoji: '🤝' },
        { id: 'my', labelEn: 'my', labelZh: '我的', emoji: '🙋' },
        { id: 'no', labelEn: 'no', labelZh: '不', emoji: '🙅' },
      ],
      correctChoiceId: 'together',
    },
  ],
};
