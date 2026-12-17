export const COURSE_OBJECTS = [
  { key: 'dog', zh: '小狗', category: 'animal', aliases: ['dog', 'puppy', 'pup', 'doggy'] },
  { key: 'cat', zh: '小猫', category: 'animal', aliases: ['cat', 'kitten', 'kitty'] },
  { key: 'bird', zh: '小鸟', category: 'animal', aliases: ['bird', 'birdie'] },
  { key: 'duck', zh: '鸭子', category: 'animal', aliases: ['duck', 'duckling'] },
  { key: 'fish', zh: '小鱼', category: 'animal', aliases: ['fish', 'fishy'] },
  { key: 'apple', zh: '苹果', category: 'plant', aliases: ['apple'] },
  { key: 'banana', zh: '香蕉', category: 'plant', aliases: ['banana'] },
  { key: 'tree', zh: '树', category: 'plant', aliases: ['tree', 'sapling'] },
  { key: 'flower', zh: '花', category: 'plant', aliases: ['flower', 'blossom'] },
  { key: 'bread', zh: '面包', category: 'object', aliases: ['bread', 'toast'] },
  { key: 'milk', zh: '牛奶', category: 'object', aliases: ['milk'] },
  { key: 'water', zh: '水', category: 'object', aliases: ['water'] },
  { key: 'cup', zh: '杯子', category: 'object', aliases: ['cup', 'mug'] },
  { key: 'spoon', zh: '勺子', category: 'object', aliases: ['spoon'] },
  { key: 'bowl', zh: '碗', category: 'object', aliases: ['bowl'] },
  { key: 'ball', zh: '球', category: 'object', aliases: ['ball', 'toy ball'] },
  { key: 'book', zh: '书', category: 'object', aliases: ['book', 'storybook'] },
  { key: 'shoes', zh: '鞋子', category: 'object', aliases: ['shoe', 'sneaker', 'boot'] },
  { key: 'hat', zh: '帽子', category: 'object', aliases: ['hat', 'cap'] },
  { key: 'door', zh: '门', category: 'object', aliases: ['door'] },
  { key: 'bed', zh: '床', category: 'object', aliases: ['bed', 'crib'] },
  { key: 'light', zh: '灯', category: 'object', aliases: ['light', 'lamp'] },
  { key: 'car', zh: '车', category: 'object', aliases: ['car', 'toy car'] },
  { key: 'towel', zh: '毛巾', category: 'object', aliases: ['towel', 'washcloth'] },
  { key: 'toothbrush', zh: '牙刷', category: 'object', aliases: ['toothbrush', 'tooth brush'] },
  { key: 'toy', zh: '玩具', category: 'object', aliases: ['toy', 'plaything'] },
  { key: 'sun', zh: '太阳', category: 'weather', aliases: ['sun', 'sunshine'] },
  { key: 'rain', zh: '雨', category: 'weather', aliases: ['rain', 'raindrop'] },
  { key: 'hand', zh: '手', category: 'body', aliases: ['hand', 'palm'] },
  { key: 'foot', zh: '脚', category: 'body', aliases: ['foot', 'feet', 'toe'] },
  { key: 'nose', zh: '鼻子', category: 'body', aliases: ['nose'] },
  { key: 'mouth', zh: '嘴巴', category: 'body', aliases: ['mouth', 'lips'] },
  { key: 'eye', zh: '眼睛', category: 'body', aliases: ['eye'] },
  { key: 'ear', zh: '耳朵', category: 'body', aliases: ['ear'] },
  { key: 'mommy', zh: '妈妈', category: 'family', aliases: ['mommy', 'mom', 'mama', 'mother'] },
  { key: 'daddy', zh: '爸爸', category: 'family', aliases: ['daddy', 'dad', 'dada', 'father'] },
];

// 五个日常场景：检索键之一，句卡 scenario 和课程单元主题都按 keywords 映射到这里。
export const GUIDE_SCENES = [
  { id: 'meal', zh: '吃饭', keywords: ['吃饭', '用餐', '早餐', '午餐', '晚餐', '辅食', '餐桌', '喝水', '喝奶', '吃'] },
  { id: 'bath', zh: '洗澡', keywords: ['洗澡', '擦干', '刷牙', '牙刷', '毛巾', '浴室', '洗脸', '洗手', '澡'] },
  { id: 'dressing', zh: '穿衣', keywords: ['穿衣', '穿鞋', '衣服', '鞋子', '帽子', '出门', '拉链', '换衣', '穿'] },
  { id: 'play', zh: '玩', keywords: ['玩', '玩具', '游戏', '轮流', '收拾', '整理', '户外', '散步', '公园', '球'] },
  { id: 'reading', zh: '看书', keywords: ['看书', '读书', '共读', '绘本', '翻页', '故事', '书'] },
];

export const GUIDE_LIBRARY = [
  { id: 'dog-1-naming-1', object: 'dog', level: 1, question_type: 'naming', text: 'Look! A dog.', zh_anchor: '看！一只小狗。', tags: ['dog', 'pet'], scene: ['play'] },
  { id: 'dog-1-action-1', object: 'dog', level: 1, question_type: 'action', text: 'Touch the dog.', zh_anchor: '摸摸小狗。', tags: ['dog', 'pet'], scene: ['play'] },
  { id: 'dog-2-naming-1', object: 'dog', level: 2, question_type: 'naming', text: "Where's the dog?", zh_anchor: '小狗在哪里？', tags: ['dog', 'pet'], scene: ['play'] },
  { id: 'dog-2-action-1', object: 'dog', level: 2, question_type: 'action', text: 'Give the dog a ball.', zh_anchor: '给小狗一个球。', tags: ['dog', 'pet', 'play'], scene: ['play'] },
  { id: 'dog-3-comparing-1', object: 'dog', level: 3, question_type: 'comparing', text: 'Is the dog bigger than the cat?', zh_anchor: '小狗比小猫大吗？', tags: ['dog', 'cat', 'comparison'], scene: ['play'] },

  { id: 'cat-1-naming-1', object: 'cat', level: 1, question_type: 'naming', text: 'Look! A cat.', zh_anchor: '看！一只小猫。', tags: ['cat', 'pet'], scene: ['play'] },
  { id: 'cat-1-action-1', object: 'cat', level: 1, question_type: 'action', text: 'Pat the cat.', zh_anchor: '拍拍小猫。', tags: ['cat', 'pet'], scene: ['play'] },
  { id: 'cat-2-naming-1', object: 'cat', level: 2, question_type: 'naming', text: 'Where is the cat?', zh_anchor: '小猫在哪里？', tags: ['cat', 'pet'], scene: ['play'] },
  { id: 'cat-2-action-1', object: 'cat', level: 2, question_type: 'action', text: 'Meow like a cat.', zh_anchor: '像小猫一样喵喵叫。', tags: ['cat', 'pet'], sound: true, scene: ['play'] },
  { id: 'cat-3-feeling-1', object: 'cat', level: 3, question_type: 'feeling', text: 'Is the cat happy?', zh_anchor: '小猫开心吗？', tags: ['cat', 'pet', 'feeling'], scene: ['play'] },

  { id: 'bird-1-naming-1', object: 'bird', level: 1, question_type: 'naming', text: 'Look! A bird.', zh_anchor: '看！一只小鸟。', tags: ['bird', 'outdoor'], scene: ['play'] },
  { id: 'bird-1-action-1', object: 'bird', level: 1, question_type: 'action', text: 'Feed the bird.', zh_anchor: '喂喂小鸟。', tags: ['bird', 'outdoor'], scene: ['play'] },
  { id: 'bird-2-naming-1', object: 'bird', level: 2, question_type: 'naming', text: "Where's the bird?", zh_anchor: '小鸟在哪里？', tags: ['bird', 'outdoor'], scene: ['play'] },
  { id: 'bird-2-action-1', object: 'bird', level: 2, question_type: 'action', text: 'Tweet like a bird.', zh_anchor: '像小鸟一样啾啾叫。', tags: ['bird', 'outdoor'], sound: true, scene: ['play'] },
  { id: 'bird-3-comparing-1', object: 'bird', level: 3, question_type: 'comparing', text: 'Is the bird smaller than the duck?', zh_anchor: '小鸟比鸭子小吗？', tags: ['bird', 'duck', 'comparison'], scene: ['play'] },

  { id: 'duck-1-naming-1', object: 'duck', level: 1, question_type: 'naming', text: 'Look! A duck.', zh_anchor: '看！一只鸭子。', tags: ['duck', 'outdoor'], scene: ['bath', 'play'] },
  { id: 'duck-1-action-1', object: 'duck', level: 1, question_type: 'action', text: 'Feed the duck.', zh_anchor: '喂喂鸭子。', tags: ['duck', 'outdoor'], scene: ['bath', 'play'] },
  { id: 'duck-2-naming-1', object: 'duck', level: 2, question_type: 'naming', text: "Where's the duck?", zh_anchor: '鸭子在哪里？', tags: ['duck', 'outdoor'], scene: ['bath', 'play'] },
  { id: 'duck-2-action-1', object: 'duck', level: 2, question_type: 'action', text: 'Quack like a duck.', zh_anchor: '像鸭子一样嘎嘎叫。', tags: ['duck', 'sound'], sound: true, scene: ['bath', 'play'] },
  { id: 'duck-3-imagination-1', object: 'duck', level: 3, question_type: 'imagination', text: 'What would the duck say?', zh_anchor: '鸭子会说什么呢？', tags: ['duck', 'imagination'], scene: ['bath', 'play'] },

  { id: 'fish-1-naming-1', object: 'fish', level: 1, question_type: 'naming', text: 'Look! A fish.', zh_anchor: '看！一条小鱼。', tags: ['fish', 'water'], scene: ['bath', 'play'] },
  { id: 'fish-1-action-1', object: 'fish', level: 1, question_type: 'action', text: 'Splash, splash.', zh_anchor: '扑通，扑通。', tags: ['fish', 'water'], sound: true, scene: ['bath', 'play'] },
  { id: 'fish-2-naming-1', object: 'fish', level: 2, question_type: 'naming', text: "Where's the fish?", zh_anchor: '小鱼在哪里？', tags: ['fish', 'water'], scene: ['bath', 'play'] },
  { id: 'fish-2-action-1', object: 'fish', level: 2, question_type: 'action', text: 'Can the fish swim?', zh_anchor: '小鱼会游泳吗？', tags: ['fish', 'water'], scene: ['bath', 'play'] },
  { id: 'fish-3-imagination-1', object: 'fish', level: 3, question_type: 'imagination', text: 'What could the fish see?', zh_anchor: '小鱼能看到什么呢？', tags: ['fish', 'imagination'], scene: ['bath', 'play'] },

  { id: 'apple-1-naming-1', object: 'apple', level: 1, question_type: 'naming', text: 'Look! An apple.', zh_anchor: '看！一个苹果。', tags: ['apple', 'food'], scene: ['meal'] },
  { id: 'apple-1-action-1', object: 'apple', level: 1, question_type: 'action', text: 'Eat the apple.', zh_anchor: '吃苹果。', tags: ['apple', 'food'], scene: ['meal'] },
  { id: 'apple-2-naming-1', object: 'apple', level: 2, question_type: 'naming', text: "Where's the apple?", zh_anchor: '苹果在哪里？', tags: ['apple', 'food'], scene: ['meal'] },
  { id: 'apple-2-action-1', object: 'apple', level: 2, question_type: 'action', text: 'Take a big bite.', zh_anchor: '咬一大口。', tags: ['apple', 'food'], sound: true, scene: ['meal'] },
  { id: 'apple-3-comparing-1', object: 'apple', level: 3, question_type: 'comparing', text: 'Is the apple bigger than the banana?', zh_anchor: '苹果比香蕉大吗？', tags: ['apple', 'banana', 'comparison'], scene: ['meal'] },

  { id: 'banana-1-naming-1', object: 'banana', level: 1, question_type: 'naming', text: 'Yummy banana!', zh_anchor: '好吃的香蕉！', tags: ['banana', 'food'], scene: ['meal'] },
  { id: 'banana-1-action-1', object: 'banana', level: 1, question_type: 'action', text: 'Peel the banana.', zh_anchor: '剥香蕉。', tags: ['banana', 'food'], scene: ['meal'] },
  { id: 'banana-2-naming-1', object: 'banana', level: 2, question_type: 'naming', text: "Where's the banana?", zh_anchor: '香蕉在哪里？', tags: ['banana', 'food'], scene: ['meal'] },
  { id: 'banana-2-action-1', object: 'banana', level: 2, question_type: 'action', text: 'Share the banana.', zh_anchor: '分享香蕉。', tags: ['banana', 'food'], scene: ['meal'] },
  { id: 'banana-3-comparing-1', object: 'banana', level: 3, question_type: 'comparing', text: 'Is the banana longer than the apple?', zh_anchor: '香蕉比苹果长吗？', tags: ['banana', 'apple', 'comparison'], scene: ['meal'] },

  { id: 'bread-1-naming-1', object: 'bread', level: 1, question_type: 'naming', text: 'Yummy bread!', zh_anchor: '好吃的面包！', tags: ['bread', 'food'], scene: ['meal'] },
  { id: 'bread-1-action-1', object: 'bread', level: 1, question_type: 'action', text: 'Eat the bread.', zh_anchor: '吃面包。', tags: ['bread', 'food'], scene: ['meal'] },
  { id: 'bread-2-naming-1', object: 'bread', level: 2, question_type: 'naming', text: 'More bread, please.', zh_anchor: '请再来点面包。', tags: ['bread', 'food'], scene: ['meal'] },
  { id: 'bread-2-action-1', object: 'bread', level: 2, question_type: 'action', text: 'Can you hold the bread?', zh_anchor: '你能拿着面包吗？', tags: ['bread', 'food'], scene: ['meal'] },
  { id: 'bread-3-feeling-1', object: 'bread', level: 3, question_type: 'feeling', text: 'Do you like the bread?', zh_anchor: '你喜欢面包吗？', tags: ['bread', 'food', 'feeling'], scene: ['meal'] },

  { id: 'milk-1-naming-1', object: 'milk', level: 1, question_type: 'naming', text: 'More milk?', zh_anchor: '还要牛奶吗？', tags: ['milk', 'drink'], scene: ['meal'] },
  { id: 'milk-1-action-1', object: 'milk', level: 1, question_type: 'action', text: 'Drink the milk.', zh_anchor: '喝牛奶。', tags: ['milk', 'drink'], scene: ['meal'] },
  { id: 'milk-2-naming-1', object: 'milk', level: 2, question_type: 'naming', text: "Where's the milk?", zh_anchor: '牛奶在哪里？', tags: ['milk', 'drink'], scene: ['meal'] },
  { id: 'milk-2-action-1', object: 'milk', level: 2, question_type: 'action', text: 'Give me some milk.', zh_anchor: '给我一些牛奶。', tags: ['milk', 'drink'], scene: ['meal'] },
  { id: 'milk-3-comparing-1', object: 'milk', level: 3, question_type: 'comparing', text: 'Is the milk cold or warm?', zh_anchor: '牛奶是凉的还是热的？', tags: ['milk', 'drink', 'comparison'], scene: ['meal'] },

  { id: 'water-1-naming-1', object: 'water', level: 1, question_type: 'naming', text: 'More water?', zh_anchor: '还要水吗？', tags: ['water', 'drink'], scene: ['meal', 'bath'] },
  { id: 'water-1-action-1', object: 'water', level: 1, question_type: 'action', text: 'Drink some water.', zh_anchor: '喝点水。', tags: ['water', 'drink'], scene: ['meal', 'bath'] },
  { id: 'water-2-naming-1', object: 'water', level: 2, question_type: 'naming', text: "Where's the water?", zh_anchor: '水在哪里？', tags: ['water', 'drink'], scene: ['meal', 'bath'] },
  { id: 'water-2-action-1', object: 'water', level: 2, question_type: 'action', text: 'Splash in the water.', zh_anchor: '在水里扑腾。', tags: ['water', 'play'], sound: true, scene: ['meal', 'bath'] },
  { id: 'water-3-feeling-1', object: 'water', level: 3, question_type: 'feeling', text: 'Is the water cold?', zh_anchor: '水凉吗？', tags: ['water', 'drink', 'feeling'], scene: ['meal', 'bath'] },

  { id: 'cup-1-naming-1', object: 'cup', level: 1, question_type: 'naming', text: 'Look! A cup.', zh_anchor: '看！一个杯子。', tags: ['cup', 'kitchen'], scene: ['meal'] },
  { id: 'cup-1-action-1', object: 'cup', level: 1, question_type: 'action', text: 'Hold the cup.', zh_anchor: '拿着杯子。', tags: ['cup', 'kitchen'], scene: ['meal'] },
  { id: 'cup-2-naming-1', object: 'cup', level: 2, question_type: 'naming', text: "Where's my cup?", zh_anchor: '我的杯子在哪里？', tags: ['cup', 'kitchen'], scene: ['meal'] },
  { id: 'cup-2-action-1', object: 'cup', level: 2, question_type: 'action', text: 'Put the cup down.', zh_anchor: '把杯子放下。', tags: ['cup', 'kitchen'], sound: true, scene: ['meal'] },
  { id: 'cup-3-comparing-1', object: 'cup', level: 3, question_type: 'comparing', text: 'Is the cup bigger than the bowl?', zh_anchor: '杯子比碗大吗？', tags: ['cup', 'bowl', 'comparison'], scene: ['meal'] },

  { id: 'spoon-1-naming-1', object: 'spoon', level: 1, question_type: 'naming', text: 'Look! A spoon.', zh_anchor: '看！一把勺子。', tags: ['spoon', 'kitchen'], scene: ['meal'] },
  { id: 'spoon-1-action-1', object: 'spoon', level: 1, question_type: 'action', text: 'Hold the spoon.', zh_anchor: '拿着勺子。', tags: ['spoon', 'kitchen'], scene: ['meal'] },
  { id: 'spoon-2-naming-1', object: 'spoon', level: 2, question_type: 'naming', text: "Where's the spoon?", zh_anchor: '勺子在哪里？', tags: ['spoon', 'kitchen'], scene: ['meal'] },
  { id: 'spoon-2-action-1', object: 'spoon', level: 2, question_type: 'action', text: 'Scoop with the spoon.', zh_anchor: '用勺子舀。', tags: ['spoon', 'kitchen'], scene: ['meal'] },
  { id: 'spoon-3-imagination-1', object: 'spoon', level: 3, question_type: 'imagination', text: 'What could the spoon hold?', zh_anchor: '勺子里能装什么呢？', tags: ['spoon', 'kitchen', 'imagination'], scene: ['meal'] },

  { id: 'bowl-1-naming-1', object: 'bowl', level: 1, question_type: 'naming', text: 'Look! A bowl.', zh_anchor: '看！一个碗。', tags: ['bowl', 'kitchen'], scene: ['meal'] },
  { id: 'bowl-1-action-1', object: 'bowl', level: 1, question_type: 'action', text: 'Fill the bowl.', zh_anchor: '把碗装满。', tags: ['bowl', 'kitchen'], scene: ['meal'] },
  { id: 'bowl-2-naming-1', object: 'bowl', level: 2, question_type: 'naming', text: "Where's the bowl?", zh_anchor: '碗在哪里？', tags: ['bowl', 'kitchen'], scene: ['meal'] },
  { id: 'bowl-2-action-1', object: 'bowl', level: 2, question_type: 'action', text: 'Put the bowl down.', zh_anchor: '把碗放下。', tags: ['bowl', 'kitchen'], sound: true, scene: ['meal'] },
  { id: 'bowl-3-comparing-1', object: 'bowl', level: 3, question_type: 'comparing', text: 'Is the bowl bigger than the cup?', zh_anchor: '碗比杯子大吗？', tags: ['bowl', 'cup', 'comparison'], scene: ['meal'] },

  { id: 'ball-1-naming-1', object: 'ball', level: 1, question_type: 'naming', text: 'Look! A ball.', zh_anchor: '看！一个球。', tags: ['ball', 'toy'], scene: ['play'] },
  { id: 'ball-1-action-1', object: 'ball', level: 1, question_type: 'action', text: 'Roll the ball.', zh_anchor: '滚一滚球。', tags: ['ball', 'toy'], scene: ['play'] },
  { id: 'ball-2-naming-1', object: 'ball', level: 2, question_type: 'naming', text: "Where's the ball?", zh_anchor: '球在哪里？', tags: ['ball', 'toy'], scene: ['play'] },
  { id: 'ball-2-action-1', object: 'ball', level: 2, question_type: 'action', text: 'Throw the ball to me.', zh_anchor: '把球扔给我。', tags: ['ball', 'toy', 'play'], scene: ['play'] },
  { id: 'ball-3-comparing-1', object: 'ball', level: 3, question_type: 'comparing', text: 'Is the ball bigger than the cup?', zh_anchor: '球比杯子大吗？', tags: ['ball', 'cup', 'comparison'], scene: ['play'] },

  { id: 'book-1-naming-1', object: 'book', level: 1, question_type: 'naming', text: 'Look! A book.', zh_anchor: '看！一本书。', tags: ['book', 'reading'], scene: ['reading'] },
  { id: 'book-1-action-1', object: 'book', level: 1, question_type: 'action', text: 'Open the book.', zh_anchor: '打开书。', tags: ['book', 'reading'], sound: true, scene: ['reading'] },
  { id: 'book-2-naming-1', object: 'book', level: 2, question_type: 'naming', text: "Where's the book?", zh_anchor: '书在哪里？', tags: ['book', 'reading'], scene: ['reading'] },
  { id: 'book-2-action-1', object: 'book', level: 2, question_type: 'action', text: 'Read the book with me.', zh_anchor: '和我一起看书。', tags: ['book', 'reading'], scene: ['reading'] },
  { id: 'book-3-imagination-1', object: 'book', level: 3, question_type: 'imagination', text: 'What could be in the book?', zh_anchor: '书里会有什么呢？', tags: ['book', 'reading', 'imagination'], scene: ['reading'] },

  { id: 'shoes-1-naming-1', object: 'shoes', level: 1, question_type: 'naming', text: 'Look! A shoe.', zh_anchor: '看！一只鞋。', tags: ['shoes', 'clothes'], scene: ['dressing'] },
  { id: 'shoes-1-action-1', object: 'shoes', level: 1, question_type: 'action', text: 'Put on shoes.', zh_anchor: '穿上鞋。', tags: ['shoes', 'clothes'], scene: ['dressing'] },
  { id: 'shoes-2-naming-1', object: 'shoes', level: 2, question_type: 'naming', text: "Where's my shoe?", zh_anchor: '我的鞋在哪里？', tags: ['shoes', 'clothes'], scene: ['dressing'] },
  { id: 'shoes-2-action-1', object: 'shoes', level: 2, question_type: 'action', text: 'Tap your shoes.', zh_anchor: '用鞋子敲敲地。', tags: ['shoes', 'clothes'], sound: true, scene: ['dressing'] },
  { id: 'shoes-3-comparing-1', object: 'shoes', level: 3, question_type: 'comparing', text: 'Is your shoe bigger than mine?', zh_anchor: '你的鞋比我的大吗？', tags: ['shoes', 'clothes', 'comparison'], scene: ['dressing'] },

  { id: 'hat-1-naming-1', object: 'hat', level: 1, question_type: 'naming', text: 'Look! A hat.', zh_anchor: '看！一顶帽子。', tags: ['hat', 'clothes'], scene: ['dressing'] },
  { id: 'hat-1-action-1', object: 'hat', level: 1, question_type: 'action', text: 'Wear the hat.', zh_anchor: '戴上帽子。', tags: ['hat', 'clothes'], scene: ['dressing'] },
  { id: 'hat-2-naming-1', object: 'hat', level: 2, question_type: 'naming', text: "Where's the hat?", zh_anchor: '帽子在哪里？', tags: ['hat', 'clothes'], scene: ['dressing'] },
  { id: 'hat-2-action-1', object: 'hat', level: 2, question_type: 'action', text: 'Put the hat on.', zh_anchor: '把帽子戴上。', tags: ['hat', 'clothes'], scene: ['dressing'] },
  { id: 'hat-3-feeling-1', object: 'hat', level: 3, question_type: 'feeling', text: 'Do you like your hat?', zh_anchor: '你喜欢你的帽子吗？', tags: ['hat', 'clothes', 'feeling'], scene: ['dressing'] },

  { id: 'door-1-naming-1', object: 'door', level: 1, question_type: 'naming', text: 'Look! A door.', zh_anchor: '看！一扇门。', tags: ['door', 'home'], scene: ['dressing'] },
  { id: 'door-1-action-1', object: 'door', level: 1, question_type: 'action', text: 'Open the door.', zh_anchor: '打开门。', tags: ['door', 'home'], sound: true, scene: ['dressing'] },
  { id: 'door-2-naming-1', object: 'door', level: 2, question_type: 'naming', text: "Where's the door?", zh_anchor: '门在哪里？', tags: ['door', 'home'], scene: ['dressing'] },
  { id: 'door-2-action-1', object: 'door', level: 2, question_type: 'action', text: 'Knock, knock.', zh_anchor: '咚咚，敲敲门。', tags: ['door', 'home'], sound: true, scene: ['dressing'] },
  { id: 'door-3-imagination-1', object: 'door', level: 3, question_type: 'imagination', text: 'Who could be at the door?', zh_anchor: '门外会是谁呢？', tags: ['door', 'home', 'imagination'], scene: ['dressing'] },

  { id: 'bed-1-naming-1', object: 'bed', level: 1, question_type: 'naming', text: 'Look! A bed.', zh_anchor: '看！一张床。', tags: ['bed', 'home'], scene: ['reading'] },
  { id: 'bed-1-action-1', object: 'bed', level: 1, question_type: 'action', text: 'Go to bed.', zh_anchor: '去睡觉。', tags: ['bed', 'sleep'], scene: ['reading'] },
  { id: 'bed-2-naming-1', object: 'bed', level: 2, question_type: 'naming', text: "Where's the bed?", zh_anchor: '床在哪里？', tags: ['bed', 'home'], scene: ['reading'] },
  { id: 'bed-2-action-1', object: 'bed', level: 2, question_type: 'action', text: 'Time to sleep.', zh_anchor: '该睡觉了。', tags: ['bed', 'sleep'], scene: ['reading'] },
  { id: 'bed-3-feeling-1', object: 'bed', level: 3, question_type: 'feeling', text: 'Is the bed soft?', zh_anchor: '床软吗？', tags: ['bed', 'home', 'feeling'], scene: ['reading'] },

  { id: 'light-1-naming-1', object: 'light', level: 1, question_type: 'naming', text: 'Look! A light.', zh_anchor: '看！一盏灯。', tags: ['light', 'home'], scene: ['reading'] },
  { id: 'light-1-action-1', object: 'light', level: 1, question_type: 'action', text: 'Light on!', zh_anchor: '开灯！', tags: ['light', 'home'], scene: ['reading'] },
  { id: 'light-2-naming-1', object: 'light', level: 2, question_type: 'naming', text: "Where's the light?", zh_anchor: '灯在哪里？', tags: ['light', 'home'], scene: ['reading'] },
  { id: 'light-2-action-1', object: 'light', level: 2, question_type: 'action', text: 'Turn off the light.', zh_anchor: '把灯关掉。', tags: ['light', 'home'], scene: ['reading'] },
  { id: 'light-3-comparing-1', object: 'light', level: 3, question_type: 'comparing', text: 'Is the light brighter than the sun?', zh_anchor: '灯比太阳亮吗？', tags: ['light', 'sun', 'comparison'], scene: ['reading'] },

  { id: 'car-1-naming-1', object: 'car', level: 1, question_type: 'naming', text: 'Look! A car.', zh_anchor: '看！一辆车。', tags: ['car', 'toy'], scene: ['play'] },
  { id: 'car-1-action-1', object: 'car', level: 1, question_type: 'action', text: 'Push the car.', zh_anchor: '推一推车。', tags: ['car', 'toy'], sound: true, scene: ['play'] },
  { id: 'car-2-naming-1', object: 'car', level: 2, question_type: 'naming', text: "Where's the car?", zh_anchor: '车在哪里？', tags: ['car', 'toy'], scene: ['play'] },
  { id: 'car-2-action-1', object: 'car', level: 2, question_type: 'action', text: 'Can the car go fast?', zh_anchor: '车能跑得快吗？', tags: ['car', 'toy'], scene: ['play'] },
  { id: 'car-3-imagination-1', object: 'car', level: 3, question_type: 'imagination', text: 'Where could the car go?', zh_anchor: '车会开去哪里呢？', tags: ['car', 'imagination'], scene: ['play'] },

  { id: 'towel-1-naming-1', object: 'towel', level: 1, question_type: 'naming', text: 'Look! A towel.', zh_anchor: '看！一条毛巾。', tags: ['towel', 'bath'], scene: ['bath'] },
  { id: 'towel-1-action-1', object: 'towel', level: 1, question_type: 'action', text: 'Use the towel.', zh_anchor: '用毛巾。', tags: ['towel', 'bath'], scene: ['bath'] },
  { id: 'towel-2-naming-1', object: 'towel', level: 2, question_type: 'naming', text: "Where's the towel?", zh_anchor: '毛巾在哪里？', tags: ['towel', 'bath'], scene: ['bath'] },
  { id: 'towel-2-action-1', object: 'towel', level: 2, question_type: 'action', text: 'Dry your hands.', zh_anchor: '擦干手。', tags: ['towel', 'bath'], scene: ['bath'] },
  { id: 'towel-3-feeling-1', object: 'towel', level: 3, question_type: 'feeling', text: 'Is the towel soft?', zh_anchor: '毛巾软吗？', tags: ['towel', 'bath', 'feeling'], scene: ['bath'] },

  { id: 'toothbrush-1-naming-1', object: 'toothbrush', level: 1, question_type: 'naming', text: 'Look! A toothbrush.', zh_anchor: '看！一把牙刷。', tags: ['toothbrush', 'bath'], scene: ['bath'] },
  { id: 'toothbrush-1-action-1', object: 'toothbrush', level: 1, question_type: 'action', text: 'Brush your teeth.', zh_anchor: '刷刷牙。', tags: ['toothbrush', 'bath'], sound: true, scene: ['bath'] },
  { id: 'toothbrush-2-naming-1', object: 'toothbrush', level: 2, question_type: 'naming', text: "Where's the toothbrush?", zh_anchor: '牙刷在哪里？', tags: ['toothbrush', 'bath'], scene: ['bath'] },
  { id: 'toothbrush-2-action-1', object: 'toothbrush', level: 2, question_type: 'action', text: 'Time to brush teeth.', zh_anchor: '该刷牙了。', tags: ['toothbrush', 'bath'], scene: ['bath'] },
  { id: 'toothbrush-3-comparing-1', object: 'toothbrush', level: 3, question_type: 'comparing', text: 'Is the toothbrush bigger than the spoon?', zh_anchor: '牙刷比勺子大吗？', tags: ['toothbrush', 'spoon', 'comparison'], scene: ['bath'] },

  { id: 'toy-1-naming-1', object: 'toy', level: 1, question_type: 'naming', text: 'Look! A toy.', zh_anchor: '看！一个玩具。', tags: ['toy', 'play'], scene: ['play'] },
  { id: 'toy-1-action-1', object: 'toy', level: 1, question_type: 'action', text: 'Play with toys.', zh_anchor: '玩玩具。', tags: ['toy', 'play'], sound: true, scene: ['play'] },
  { id: 'toy-2-naming-1', object: 'toy', level: 2, question_type: 'naming', text: "Where's the toy?", zh_anchor: '玩具在哪里？', tags: ['toy', 'play'], scene: ['play'] },
  { id: 'toy-2-action-1', object: 'toy', level: 2, question_type: 'action', text: 'Can you share the toy?', zh_anchor: '你能分享玩具吗？', tags: ['toy', 'play'], scene: ['play'] },
  { id: 'toy-3-imagination-1', object: 'toy', level: 3, question_type: 'imagination', text: 'What could the toy be?', zh_anchor: '这个玩具会是什么呢？', tags: ['toy', 'play', 'imagination'], scene: ['play'] },

  { id: 'tree-1-naming-1', object: 'tree', level: 1, question_type: 'naming', text: 'Look! A tree.', zh_anchor: '看！一棵树。', tags: ['tree', 'outdoor'], scene: ['play'] },
  { id: 'tree-1-action-1', object: 'tree', level: 1, question_type: 'action', text: 'Touch the tree.', zh_anchor: '摸摸树。', tags: ['tree', 'outdoor'], scene: ['play'] },
  { id: 'tree-2-naming-1', object: 'tree', level: 2, question_type: 'naming', text: "Where's the tree?", zh_anchor: '树在哪里？', tags: ['tree', 'outdoor'], scene: ['play'] },
  { id: 'tree-2-action-1', object: 'tree', level: 2, question_type: 'action', text: 'Shake the tree.', zh_anchor: '摇一摇树。', tags: ['tree', 'outdoor'], sound: true, scene: ['play'] },
  { id: 'tree-3-imagination-1', object: 'tree', level: 3, question_type: 'imagination', text: 'What could live in the tree?', zh_anchor: '树上会住着什么呢？', tags: ['tree', 'outdoor', 'imagination'], scene: ['play'] },

  { id: 'flower-1-naming-1', object: 'flower', level: 1, question_type: 'naming', text: 'Look! A flower.', zh_anchor: '看！一朵花。', tags: ['flower', 'outdoor'], scene: ['play'] },
  { id: 'flower-1-action-1', object: 'flower', level: 1, question_type: 'action', text: 'Smell the flower.', zh_anchor: '闻闻花。', tags: ['flower', 'outdoor'], scene: ['play'] },
  { id: 'flower-2-naming-1', object: 'flower', level: 2, question_type: 'naming', text: "Where's the flower?", zh_anchor: '花在哪里？', tags: ['flower', 'outdoor'], scene: ['play'] },
  { id: 'flower-2-action-1', object: 'flower', level: 2, question_type: 'action', text: 'Smell the pretty flower.', zh_anchor: '闻一闻漂亮的花。', tags: ['flower', 'outdoor'], scene: ['play'] },
  { id: 'flower-3-feeling-1', object: 'flower', level: 3, question_type: 'feeling', text: 'Do you like the flower?', zh_anchor: '你喜欢这朵花吗？', tags: ['flower', 'outdoor', 'feeling'], scene: ['play'] },

  { id: 'sun-1-naming-1', object: 'sun', level: 1, question_type: 'naming', text: 'Look! The sun.', zh_anchor: '看！太阳。', tags: ['sun', 'sky'], scene: ['play'] },
  { id: 'sun-1-action-1', object: 'sun', level: 1, question_type: 'action', text: 'Feel the sun.', zh_anchor: '感受一下太阳。', tags: ['sun', 'sky'], scene: ['play'] },
  { id: 'sun-2-naming-1', object: 'sun', level: 2, question_type: 'naming', text: "Where's the sun?", zh_anchor: '太阳在哪里？', tags: ['sun', 'sky'], scene: ['play'] },
  { id: 'sun-2-action-1', object: 'sun', level: 2, question_type: 'action', text: 'The sun is warm.', zh_anchor: '太阳暖洋洋的。', tags: ['sun', 'sky', 'warm'], scene: ['play'] },
  { id: 'sun-3-comparing-1', object: 'sun', level: 3, question_type: 'comparing', text: 'Is the sun bigger than the tree?', zh_anchor: '太阳比树大吗？', tags: ['sun', 'tree', 'comparison'], scene: ['play'] },

  { id: 'rain-1-naming-1', object: 'rain', level: 1, question_type: 'naming', text: 'Look! Rain.', zh_anchor: '看！下雨了。', tags: ['rain', 'weather'], scene: ['dressing'] },
  { id: 'rain-1-action-1', object: 'rain', level: 1, question_type: 'action', text: 'Feel the rain.', zh_anchor: '感受一下雨。', tags: ['rain', 'weather'], scene: ['dressing'] },
  { id: 'rain-2-naming-1', object: 'rain', level: 2, question_type: 'naming', text: 'Is it raining?', zh_anchor: '下雨了吗？', tags: ['rain', 'weather'], scene: ['dressing'] },
  { id: 'rain-2-action-1', object: 'rain', level: 2, question_type: 'action', text: 'Wear your rain boots.', zh_anchor: '穿上雨靴。', tags: ['rain', 'weather', 'clothes'], scene: ['dressing'] },
  { id: 'rain-3-feeling-1', object: 'rain', level: 3, question_type: 'feeling', text: 'Do you like the rain?', zh_anchor: '你喜欢下雨吗？', tags: ['rain', 'weather', 'feeling'], scene: ['dressing'] },

  { id: 'hand-1-naming-1', object: 'hand', level: 1, question_type: 'naming', text: 'Look! Your hand.', zh_anchor: '看！你的手。', tags: ['hand', 'body'], scene: ['play'] },
  { id: 'hand-1-action-1', object: 'hand', level: 1, question_type: 'action', text: 'Clap your hands.', zh_anchor: '拍拍手。', tags: ['hand', 'body'], sound: true, scene: ['play'] },
  { id: 'hand-2-naming-1', object: 'hand', level: 2, question_type: 'naming', text: "Where's your hand?", zh_anchor: '你的手在哪里？', tags: ['hand', 'body'], scene: ['play'] },
  { id: 'hand-2-action-1', object: 'hand', level: 2, question_type: 'action', text: 'Can you wave your hand?', zh_anchor: '你能挥挥手吗？', tags: ['hand', 'body'], scene: ['play'] },
  { id: 'hand-3-comparing-1', object: 'hand', level: 3, question_type: 'comparing', text: 'Is your hand bigger than mine?', zh_anchor: '你的手比我的大吗？', tags: ['hand', 'body', 'comparison'], scene: ['play'] },

  { id: 'foot-1-naming-1', object: 'foot', level: 1, question_type: 'naming', text: 'Look! Your foot.', zh_anchor: '看！你的脚。', tags: ['foot', 'body'], scene: ['dressing'] },
  { id: 'foot-1-action-1', object: 'foot', level: 1, question_type: 'action', text: 'Stamp your feet.', zh_anchor: '跺跺脚。', tags: ['foot', 'body'], sound: true, scene: ['dressing'] },
  { id: 'foot-2-naming-1', object: 'foot', level: 2, question_type: 'naming', text: "Where's your foot?", zh_anchor: '你的脚在哪里？', tags: ['foot', 'body'], scene: ['dressing'] },
  { id: 'foot-2-action-1', object: 'foot', level: 2, question_type: 'action', text: 'Can you wiggle your toes?', zh_anchor: '你能动动脚趾吗？', tags: ['foot', 'body'], scene: ['dressing'] },
  { id: 'foot-3-comparing-1', object: 'foot', level: 3, question_type: 'comparing', text: 'Is your foot bigger than mine?', zh_anchor: '你的脚比我的大吗？', tags: ['foot', 'body', 'comparison'], scene: ['dressing'] },

  { id: 'nose-1-naming-1', object: 'nose', level: 1, question_type: 'naming', text: 'Look! Your nose.', zh_anchor: '看！你的鼻子。', tags: ['nose', 'body'], scene: ['bath'] },
  { id: 'nose-1-action-1', object: 'nose', level: 1, question_type: 'action', text: 'Touch your nose.', zh_anchor: '摸摸鼻子。', tags: ['nose', 'body'], scene: ['bath'] },
  { id: 'nose-2-naming-1', object: 'nose', level: 2, question_type: 'naming', text: "Where's your nose?", zh_anchor: '你的鼻子在哪里？', tags: ['nose', 'body'], scene: ['bath'] },
  { id: 'nose-2-action-1', object: 'nose', level: 2, question_type: 'action', text: 'Can you wiggle your nose?', zh_anchor: '你能动动鼻子吗？', tags: ['nose', 'body'], scene: ['bath'] },
  { id: 'nose-3-imagination-1', object: 'nose', level: 3, question_type: 'imagination', text: 'What could your nose smell?', zh_anchor: '你的鼻子能闻到什么？', tags: ['nose', 'body', 'imagination'], scene: ['bath'] },

  { id: 'mouth-1-naming-1', object: 'mouth', level: 1, question_type: 'naming', text: 'Look! Your mouth.', zh_anchor: '看！你的嘴巴。', tags: ['mouth', 'body'], scene: ['meal'] },
  { id: 'mouth-1-action-1', object: 'mouth', level: 1, question_type: 'action', text: 'Open your mouth.', zh_anchor: '张开嘴巴。', tags: ['mouth', 'body'], scene: ['meal'] },
  { id: 'mouth-2-naming-1', object: 'mouth', level: 2, question_type: 'naming', text: "Where's your mouth?", zh_anchor: '你的嘴巴在哪里？', tags: ['mouth', 'body'], scene: ['meal'] },
  { id: 'mouth-2-action-1', object: 'mouth', level: 2, question_type: 'action', text: 'Can you say hello?', zh_anchor: '你能说声你好吗？', tags: ['mouth', 'body'], sound: true, scene: ['meal'] },
  { id: 'mouth-3-feeling-1', object: 'mouth', level: 3, question_type: 'feeling', text: 'Is your mouth full?', zh_anchor: '你的嘴巴装满了吗？', tags: ['mouth', 'body', 'feeling'], scene: ['meal'] },

  { id: 'eye-1-naming-1', object: 'eye', level: 1, question_type: 'naming', text: 'Look! Your eyes.', zh_anchor: '看！你的眼睛。', tags: ['eye', 'body'], scene: ['reading'] },
  { id: 'eye-1-action-1', object: 'eye', level: 1, question_type: 'action', text: 'Close your eyes.', zh_anchor: '闭上眼睛。', tags: ['eye', 'body'], scene: ['reading'] },
  { id: 'eye-2-naming-1', object: 'eye', level: 2, question_type: 'naming', text: 'Where are your eyes?', zh_anchor: '你的眼睛在哪里？', tags: ['eye', 'body'], scene: ['reading'] },
  { id: 'eye-2-action-1', object: 'eye', level: 2, question_type: 'action', text: 'Can you blink your eyes?', zh_anchor: '你能眨眨眼吗？', tags: ['eye', 'body'], scene: ['reading'] },
  { id: 'eye-3-comparing-1', object: 'eye', level: 3, question_type: 'comparing', text: 'Are your eyes bigger than mine?', zh_anchor: '你的眼睛比我的大吗？', tags: ['eye', 'body', 'comparison'], scene: ['reading'] },

  { id: 'ear-1-naming-1', object: 'ear', level: 1, question_type: 'naming', text: 'Look! Your ear.', zh_anchor: '看！你的耳朵。', tags: ['ear', 'body'], scene: ['play'] },
  { id: 'ear-1-action-1', object: 'ear', level: 1, question_type: 'action', text: 'Touch your ear.', zh_anchor: '摸摸耳朵。', tags: ['ear', 'body'], scene: ['play'] },
  { id: 'ear-2-naming-1', object: 'ear', level: 2, question_type: 'naming', text: 'Where are your ears?', zh_anchor: '你的耳朵在哪里？', tags: ['ear', 'body'], scene: ['play'] },
  { id: 'ear-2-action-1', object: 'ear', level: 2, question_type: 'action', text: 'Can you hear the bird?', zh_anchor: '你能听到小鸟吗？', tags: ['ear', 'body'], sound: true, scene: ['play'] },
  { id: 'ear-3-imagination-1', object: 'ear', level: 3, question_type: 'imagination', text: 'What could your ears hear?', zh_anchor: '你的耳朵能听到什么？', tags: ['ear', 'body', 'imagination'], scene: ['play'] },

  { id: 'mommy-1-naming-1', object: 'mommy', level: 1, question_type: 'naming', text: 'Look! Mama.', zh_anchor: '看！妈妈。', tags: ['mommy', 'family'], scene: ['meal', 'play'] },
  { id: 'mommy-1-action-1', object: 'mommy', level: 1, question_type: 'action', text: 'Hug Mama.', zh_anchor: '抱抱妈妈。', tags: ['mommy', 'family'], scene: ['meal', 'play'] },
  { id: 'mommy-2-naming-1', object: 'mommy', level: 2, question_type: 'naming', text: "Where's Mama?", zh_anchor: '妈妈在哪里？', tags: ['mommy', 'family'], scene: ['meal', 'play'] },
  { id: 'mommy-2-action-1', object: 'mommy', level: 2, question_type: 'action', text: 'Can you wave to Mama?', zh_anchor: '你能向妈妈挥手吗？', tags: ['mommy', 'family'], scene: ['meal', 'play'] },
  { id: 'mommy-3-feeling-1', object: 'mommy', level: 3, question_type: 'feeling', text: 'Do you love Mama?', zh_anchor: '你爱妈妈吗？', tags: ['mommy', 'family', 'feeling'], scene: ['meal', 'play'] },

  { id: 'daddy-1-naming-1', object: 'daddy', level: 1, question_type: 'naming', text: 'Look! Dada.', zh_anchor: '看！爸爸。', tags: ['daddy', 'family'], scene: ['meal', 'play'] },
  { id: 'daddy-1-action-1', object: 'daddy', level: 1, question_type: 'action', text: 'Hug Dada.', zh_anchor: '抱抱爸爸。', tags: ['daddy', 'family'], scene: ['meal', 'play'] },
  { id: 'daddy-2-naming-1', object: 'daddy', level: 2, question_type: 'naming', text: "Where's Dada?", zh_anchor: '爸爸在哪里？', tags: ['daddy', 'family'], scene: ['meal', 'play'] },
  { id: 'daddy-2-action-1', object: 'daddy', level: 2, question_type: 'action', text: 'Can you wave to Dada?', zh_anchor: '你能向爸爸挥手吗？', tags: ['daddy', 'family'], scene: ['meal', 'play'] },
  { id: 'daddy-3-feeling-1', object: 'daddy', level: 3, question_type: 'feeling', text: 'Do you love Dada?', zh_anchor: '你爱爸爸吗？', tags: ['daddy', 'family', 'feeling'], scene: ['meal', 'play'] },
];

export const GUIDE_SCENE_IDS = GUIDE_SCENES.map((scene) => scene.id);

// 场景命中分略高于类别兜底（0.5），低于标签命中（0.8），所以物品和句卡关键词永远排在场景前面。
export const SCENE_SCORE = 0.6;
export const MIN_ENTRIES_PER_SCENE = 10;

const QUESTION_TYPES = new Set(['naming', 'comparing', 'action', 'imagination', 'feeling']);
const LEVELS = new Set([1, 2, 3]);
const LEVEL_WORD_LIMITS = new Map([[1, [1, 3]], [2, [1, 5]], [3, [1, 8]]]);
const LEVEL_THREE_ONLY_TYPES = new Set(['comparing', 'imagination', 'feeling']);
const ANSWER_REQUIRED_OPENERS = /^(?:what|why|how|who|when|which)\b/i;
const POINTING_QUESTION = /^which\s+one\b/i;
const MIN_ENTRIES_PER_OBJECT = 3;
const MAX_ENTRIES_PER_OBJECT = 6;
const MIN_LIBRARY_SIZE = 150;
const MAX_LIBRARY_SIZE = 300;
const ES_PLURAL_ENDINGS = ['ses', 'xes', 'zes', 'ches', 'shes'];

function singularize(word) {
  if (word.length > 3 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 2 && ES_PLURAL_ENDINGS.some((ending) => word.endsWith(ending))) return word.slice(0, -2);
  if (word.length > 1 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

export function normalizeGuideLabel(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(singularize)
    .join(' ');
}

export function countEnglishWords(text) {
  if (typeof text !== 'string') return 0;
  return text.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)?.length ?? 0;
}

export function requiresChildAnswer(text) {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed.endsWith('?')) return false;
  if (!ANSWER_REQUIRED_OPENERS.test(trimmed)) return false;
  return !POINTING_QUESTION.test(trimmed);
}

// 孩子看不见屏幕时这些表达整句失效：句卡里可以保留，但动作回合和只听模式都不能用。
const VISION_REQUIRED_WORDS = /\b(?:look|here|this one|see|watch|find|where|point|show)\b/i;

export function requiresVision(text) {
  if (typeof text !== 'string') return false;
  return VISION_REQUIRED_WORDS.test(text);
}

// 动作回合永远不用需要看屏幕的句子；只听模式下任何需要看屏幕的句子都不能出现。
export function screenDependent(entry, listenOnly = false) {
  if (!entry || typeof entry.text !== 'string') return false;
  if (!requiresVision(entry.text)) return false;
  return listenOnly === true || entry.question_type === 'action';
}

export function validateGuideLibrary(library = GUIDE_LIBRARY, courseObjects = COURSE_OBJECTS) {
  const errors = [];
  const entries = Array.isArray(library) ? library : [];
  const course = Array.isArray(courseObjects) ? courseObjects : [];
  const courseIndex = new Map(course.map((object) => [object.key, object]));
  const counts = new Map(course.map((object) => [object.key, 0]));
  const sceneCounts = new Map(GUIDE_SCENE_IDS.map((id) => [id, 0]));
  const sceneObjects = new Set();
  const seen = new Set();

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      errors.push('词表条目格式不正确。');
      continue;
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id) {
      errors.push('词表条目缺少 id。');
      continue;
    }
    if (seen.has(id)) errors.push(`id 重复：${id}`);
    seen.add(id);

    const courseObject = courseIndex.get(entry.object);
    if (!courseObject) {
      errors.push(`${id}：物品 ${entry.object} 不在课程词表内。`);
    } else {
      counts.set(entry.object, counts.get(entry.object) + 1);
      if (entry.object_category !== undefined && entry.object_category !== courseObject.category) {
        errors.push(`${id}：物品类别与课程词表不一致。`);
      }
    }

    if (!LEVELS.has(entry.level)) errors.push(`${id}：难度级别不正确。`);
    if (!QUESTION_TYPES.has(entry.question_type)) {
      errors.push(`${id}：引导句类型不正确。`);
    } else if (LEVEL_THREE_ONLY_TYPES.has(entry.question_type) && entry.level !== 3) {
      errors.push(`${id}：${entry.question_type} 只能出现在 level 3。`);
    }

    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    if (!text) {
      errors.push(`${id}：英文句子不能为空。`);
    } else {
      const limits = LEVEL_WORD_LIMITS.get(entry.level);
      const words = countEnglishWords(text);
      if (limits && (words < limits[0] || words > limits[1])) {
        errors.push(`${id}：level ${entry.level} 句长 ${words} 个词，超出 ${limits[0]}-${limits[1]}。`);
      }
      if (entry.level !== 3 && requiresChildAnswer(text)) {
        errors.push(`${id}：level ${entry.level} 不允许需要孩子作答的问句。`);
      }
      if (entry.question_type === 'action' && requiresVision(text)) {
        errors.push(`${id}：动作回合不得依赖孩子看屏幕。`);
      }
    }

    if (entry.sound !== undefined && (typeof entry.sound !== 'boolean' || entry.question_type !== 'action')) {
      errors.push(`${id}：sound 标记只能用在动作类引导句上。`);
    }

    if (typeof entry.zh_anchor !== 'string' || !entry.zh_anchor.trim()) {
      errors.push(`${id}：zh_anchor 不能为空。`);
    }
    if (!Array.isArray(entry.tags) || entry.tags.some((tag) => typeof tag !== 'string' || !tag.trim())) {
      errors.push(`${id}：tags 格式不正确。`);
    }
    if (!Array.isArray(entry.scene) || entry.scene.length === 0 || entry.scene.some((scene) => !GUIDE_SCENE_IDS.includes(scene))) {
      errors.push(`${id}：scene 格式不正确。`);
    } else {
      for (const scene of new Set(entry.scene)) sceneCounts.set(scene, sceneCounts.get(scene) + 1);
      sceneObjects.add(entry.object);
    }
  }

  for (const [scene, count] of sceneCounts) {
    if (count < MIN_ENTRIES_PER_SCENE) {
      errors.push(`场景 ${scene} 只有 ${count} 条，需要至少 ${MIN_ENTRIES_PER_SCENE} 条。`);
    }
  }
  for (const key of counts.keys()) {
    if (!sceneObjects.has(key)) errors.push(`物品 ${key} 没有标注场景的引导句。`);
  }

  for (const [key, count] of counts) {
    if (count < MIN_ENTRIES_PER_OBJECT || count > MAX_ENTRIES_PER_OBJECT) {
      errors.push(`物品 ${key} 只有 ${count} 条，需要 ${MIN_ENTRIES_PER_OBJECT}-${MAX_ENTRIES_PER_OBJECT} 条。`);
    }
  }
  if (entries.length < MIN_LIBRARY_SIZE || entries.length > MAX_LIBRARY_SIZE) {
    errors.push(`词表共 ${entries.length} 条，需要 ${MIN_LIBRARY_SIZE}-${MAX_LIBRARY_SIZE} 条。`);
  }
  return errors;
}

function termScore(entry, term, aliases, category) {
  if (aliases.some((alias) => normalizeGuideLabel(alias) === term)) return 1;
  if ((Array.isArray(entry.tags) ? entry.tags : []).some((tag) => normalizeGuideLabel(tag) === term)) return 0.8;
  if (normalizeGuideLabel(category) === term) return 0.5;
  return 0;
}

// 物体标签和句卡关键词走同一套打分取最高；都没命中时才看场景，避免场景把物品命中挤下去。
function scoreEntry(entry, terms, aliases, category, scenes) {
  let best = 0;
  for (const term of terms) {
    const score = termScore(entry, term, aliases, category);
    if (score > best) best = score;
  }
  if (best > 0) return best;
  const entryScenes = Array.isArray(entry.scene) ? entry.scene : [];
  return scenes.some((scene) => entryScenes.includes(scene)) ? SCENE_SCORE : 0;
}

function soundPriority(entry) {
  return entry.sound === true && entry.question_type === 'action' ? 1 : 0;
}

export function createGuideSearch(library = GUIDE_LIBRARY, courseObjects = COURSE_OBJECTS) {
  const entries = Array.isArray(library) ? library : [];
  const courseIndex = new Map((Array.isArray(courseObjects) ? courseObjects : []).map((object) => [object.key, object]));
  const aliasesOf = (entry) => {
    if (Array.isArray(entry.aliases)) return entry.aliases;
    const courseObject = courseIndex.get(entry.object);
    if (courseObject) return courseObject.aliases;
    return entry.object ? [entry.object] : [];
  };
  const categoryOf = (entry) => entry.object_category ?? courseIndex.get(entry.object)?.category ?? '';
  return function guideSearch({ objectLabel, level, allowedQuestionTypes, topK, listenOnly = false, scenes = [], keywords = [] } = {}) {
    const terms = [...new Set([
      normalizeGuideLabel(objectLabel),
      ...(Array.isArray(keywords) ? keywords.map(normalizeGuideLabel) : []),
    ].filter(Boolean))];
    const sceneIds = Array.isArray(scenes) ? [...new Set(scenes.filter((scene) => typeof scene === 'string' && scene))] : [];
    if ((!terms.length && !sceneIds.length) || !Number.isInteger(level) || level < 1 || level > 3) return [];
    if (!Array.isArray(allowedQuestionTypes) || allowedQuestionTypes.length === 0) return [];
    if (!Number.isInteger(topK) || topK < 1) return [];
    const allowed = new Set(allowedQuestionTypes);
    const listenOnlyMode = listenOnly === true;
    return entries
      .map((entry, index) => ({ entry, index, score: scoreEntry(entry, terms, aliasesOf(entry), categoryOf(entry), sceneIds) }))
      .filter(({ entry, score }) => score >= 0.5
        && entry.level <= level
        && allowed.has(entry.question_type)
        && !screenDependent(entry, listenOnlyMode))
      // 场景命中（同分）时声音类动作句优先；物品命中保持词表顺序，候选才稳定。
      .sort((left, right) => right.score - left.score
        || (left.score < 1 ? soundPriority(right.entry) - soundPriority(left.entry) : 0)
        || left.index - right.index)
      .slice(0, topK)
      .map(({ entry, score }) => ({
        id: entry.id,
        object_category: categoryOf(entry),
        level: entry.level,
        question_type: entry.question_type,
        text: entry.text,
        zh_anchor: entry.zh_anchor ?? null,
        tags: entry.tags,
        score,
      }));
  };
}

export const guideSearch = createGuideSearch();
