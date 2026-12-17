import { Rating, State, dateDiffInDays, fsrs, type CardInput, type Grade } from 'ts-fsrs';

export const CURRICULUM_STORAGE_KEY = 'yaya-curriculum-v1';
export const CURRICULUM_VERSION = 1 as const;
export const DEFAULT_AGE_MONTHS = 23;
export const MAX_NEW_SENTENCES_PER_DAY = 5;
export const MAX_DAILY_SENTENCES = 20;

const DAY_MS = 24 * 60 * 60 * 1000;
const LOW_FREQUENCY_INTERVAL_DAYS = 3;
const LEARNED_EXPOSURES = 6;
const UNIT_COMPLETE_REPS = 3;
const MIGRATED_DIFFICULTY = 5;
const MAX_COUNT = 100_000_000;

// 参数固定：启用 fuzz、不启用短期记忆步，不做个体化参数优化
const scheduler = fsrs({ enable_fuzz: true, enable_short_term: false });

export type DateInput = Date | string;
export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface Stage {
  id: string;
  fromMonths: number;
  toMonths: number;
  focus: string;
  coreWords: string[];
}

export interface SentenceDefinition {
  id: string;
  en: string;
  zh: string;
}

export interface Unit {
  id: string;
  stageId: string;
  theme: string;
  sourceBooks: string[];
  targetSentences: SentenceDefinition[];
  coreWords: string[];
  durationWeeks: number;
}

export interface SentenceRecord {
  sentenceId: string;
  en: string;
  zh: string;
  exposureCount: number;
  firstHeardAt: string | null;
  lastHeardAt: string | null;
  childRespondedCount: number;
  heardDates: string[];
  // FSRS 卡片字段；state 取 ts-fsrs 的 State：0 新卡、1 学习中、2 复习、3 重学
  due: string | null;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  state: number;
  last_review: string | null;
}

export interface CurriculumMilestones {
  firstUtteranceAt: string | null;
  firstTwoWordUtteranceAt: string | null;
  hundredExposuresAt: string | null;
  firstUnitCompletedAt: string | null;
}

export interface CurriculumState {
  version: 1;
  birthDate: string | null;
  currentUnitId: string;
  records: SentenceRecord[];
  reviewSentenceIds: string[];
  completedUnitIds: string[];
  totalExposureCount: number;
  milestones: CurriculumMilestones;
  lastSelectedSentenceId: string | null;
}

export interface DailySentence extends SentenceRecord {
  unitId: string;
  isNew: boolean;
}

export interface ExposureOptions {
  childResponded?: boolean;
  participationSignal?: boolean;
}

// 评级只表达"完整播放"和可选的"参与信号"，不判断孩子说得对不对
export function exposureGrade(options: ExposureOptions = {}): Grade {
  return options.participationSignal === true && options.childResponded === true ? Rating.Easy : Rating.Good;
}

export const STAGES: Stage[] = [
  {
    id: 'stage-23-25',
    fromMonths: 23,
    toMonths: 25,
    focus: '极短表达、现在时，在吃饭和游戏中反复听与指认。',
    coreWords: ['more', 'milk', 'eat', 'play', 'ball', 'again'],
  },
  {
    id: 'stage-25-27',
    fromMonths: 25,
    toMonths: 27,
    focus: '两到三个词的生活短句，在洗澡和穿衣中建立动作联系。',
    coreWords: ['wash', 'water', 'dry', 'shirt', 'shoes', 'on'],
  },
  {
    id: 'stage-27-30',
    fromMonths: 27,
    toMonths: 30,
    focus: '熟悉句型的替换与组合，在共读和户外观察中增加理解。',
    coreWords: ['book', 'look', 'see', 'bird', 'tree', 'go'],
  },
  {
    id: 'stage-30-36',
    fromMonths: 30,
    toMonths: 36,
    focus: '连贯生活表达与简单轮流对话，在整理和帮忙中自然复现。',
    coreWords: ['help', 'clean', 'find', 'put', 'ready', 'together'],
  },
];

export const UNITS: Unit[] = [
  {
    id: 'unit-23-meals',
    stageId: 'stage-23-25',
    theme: '吃饭与喝水',
    sourceBooks: ['The Very Hungry Caterpillar'],
    durationWeeks: 2,
    coreWords: ['more', 'milk', 'eat', 'water'],
    targetSentences: [
      { id: 'meal-more-milk', en: 'More milk.', zh: '再来点牛奶。' },
      { id: 'meal-sit-down', en: 'Sit down.', zh: '坐下来。' },
      { id: 'meal-time-eat', en: 'Time to eat.', zh: '吃饭啦。' },
      { id: 'meal-open-wide', en: 'Open wide.', zh: '张开嘴。' },
      { id: 'meal-all-done', en: 'All done.', zh: '吃完了。' },
      { id: 'meal-more-water', en: 'More water.', zh: '再来点水。' },
      { id: 'meal-ack-yes', en: 'Yes.', zh: '对，是的。' },
      { id: 'meal-ack-okay', en: 'Okay.', zh: '好。' },
      { id: 'meal-ack-good-job', en: 'Good job.', zh: '做得好。' },
      { id: 'meal-ack-thats-right', en: "That's right.", zh: '没错。' },
      { id: 'meal-action-look', en: 'Look!', zh: '看！' },
      { id: 'meal-action-here', en: 'Here!', zh: '在这里！' },
      { id: 'meal-action-come-here', en: 'Come here.', zh: '过来。' },
    ],
  },
  {
    id: 'unit-23-play',
    stageId: 'stage-23-25',
    theme: '轮流与收拾玩具',
    sourceBooks: ['Brown Bear, Brown Bear, What Do You See?'],
    durationWeeks: 3,
    coreWords: ['play', 'ball', 'turn', 'away', 'again'],
    targetSentences: [
      { id: 'play-lets-play', en: "Let's play.", zh: '我们来玩吧。' },
      { id: 'play-roll-ball', en: 'Roll the ball.', zh: '把球滚过来。' },
      { id: 'play-my-turn', en: 'My turn.', zh: '轮到我了。' },
      { id: 'play-your-turn', en: 'Your turn.', zh: '轮到你了。' },
      { id: 'play-put-away', en: 'Put it away.', zh: '把它收起来。' },
      { id: 'play-again', en: 'Play again.', zh: '再玩一次。' },
      { id: 'play-ack-you-did-it', en: 'You did it!', zh: '你做到了！' },
      { id: 'play-ack-nice-try', en: 'Nice try.', zh: '不错的尝试。' },
      { id: 'play-ack-well-done', en: 'Well done.', zh: '干得好。' },
      { id: 'play-ack-i-see', en: 'I see.', zh: '我看见了。' },
      { id: 'play-action-this-one', en: 'This one.', zh: '这一个。' },
      { id: 'play-action-take-it', en: 'Take it.', zh: '拿着它。' },
      { id: 'play-action-hold-it', en: 'Hold it.', zh: '拿稳。' },
    ],
  },
  {
    id: 'unit-25-bath',
    stageId: 'stage-25-27',
    theme: '洗澡与擦干',
    sourceBooks: ['Time for Bed'],
    durationWeeks: 2,
    coreWords: ['wash', 'water', 'soap', 'dry'],
    targetSentences: [
      { id: 'bath-time-bath', en: 'Time for bath.', zh: '洗澡时间到了。' },
      { id: 'bath-wash-hands', en: 'Wash your hands.', zh: '洗洗你的手。' },
      { id: 'bath-warm-water', en: 'Warm water.', zh: '温温的水。' },
      { id: 'bath-soap-on', en: 'Soap on.', zh: '抹上香皂。' },
      { id: 'bath-splash-water', en: 'Splash the water.', zh: '拍拍水。' },
      { id: 'bath-dry-off', en: 'Dry off.', zh: '擦干身体。' },
      { id: 'bath-ack-thats-it', en: "That's it.", zh: '就是这样。' },
      { id: 'bath-ack-good-try', en: 'Good try.', zh: '试得好。' },
      { id: 'bath-ack-i-hear-you', en: 'I hear you.', zh: '我听见你了。' },
      { id: 'bath-ack-right', en: 'Right!', zh: '对！' },
      { id: 'bath-action-try-it', en: 'Try it.', zh: '试一试。' },
      { id: 'bath-action-open-it', en: 'Open it.', zh: '打开它。' },
      { id: 'bath-action-put-it-here', en: 'Put it here.', zh: '放在这里。' },
    ],
  },
  {
    id: 'unit-25-dressing',
    stageId: 'stage-25-27',
    theme: '穿衣与出门准备',
    sourceBooks: ['Froggy Gets Dressed'],
    durationWeeks: 3,
    coreWords: ['shirt', 'on', 'shoes', 'hat', 'ready'],
    targetSentences: [
      { id: 'dress-shirt-on', en: 'Shirt on.', zh: '穿上衬衫。' },
      { id: 'dress-arms-in', en: 'Arms in.', zh: '把手伸进来。' },
      { id: 'dress-shoes-on', en: 'Shoes on.', zh: '穿上鞋。' },
      { id: 'dress-hat-on', en: 'Hat on.', zh: '戴上帽子。' },
      { id: 'dress-zip-up', en: 'Zip up.', zh: '拉上拉链。' },
      { id: 'dress-all-ready', en: 'All ready.', zh: '准备好了。' },
      { id: 'dress-ack-sure', en: 'Sure.', zh: '当然。' },
      { id: 'dress-ack-all-right', en: 'All right.', zh: '好的。' },
      { id: 'dress-ack-me-too', en: 'Me too!', zh: '我也是！' },
      { id: 'dress-ack-i-like-it', en: 'I like it.', zh: '我喜欢。' },
      { id: 'dress-action-follow-me', en: 'Follow me.', zh: '跟我来。' },
      { id: 'dress-action-stand-up', en: 'Stand up.', zh: '站起来。' },
      { id: 'dress-action-show-me', en: 'Show me.', zh: '给我看看。' },
    ],
  },
  {
    id: 'unit-27-books',
    stageId: 'stage-27-30',
    theme: '共读与翻页',
    sourceBooks: ['Dear Zoo'],
    durationWeeks: 3,
    coreWords: ['book', 'look', 'page', 'see'],
    targetSentences: [
      { id: 'book-open-book', en: 'Open the book.', zh: '打开书。' },
      { id: 'book-look-here', en: 'Look here.', zh: '看这里。' },
      { id: 'book-turn-page', en: 'Turn the page.', zh: '翻一页。' },
      { id: 'book-what-see', en: 'What do you see?', zh: '你看到了什么？' },
      { id: 'book-see-dog', en: 'I see a dog.', zh: '我看见一只狗。' },
      { id: 'book-read-again', en: 'Read it again.', zh: '再读一遍。' },
      { id: 'book-ack-uh-huh', en: 'Uh-huh.', zh: '嗯嗯。' },
      { id: 'book-ack-good', en: 'Good!', zh: '好！' },
      { id: 'book-ack-nice', en: 'Nice!', zh: '真棒！' },
      { id: 'book-ack-so-good', en: 'So good!', zh: '真好！' },
      { id: 'book-action-look-at-this', en: 'Look at this.', zh: '看这个。' },
      { id: 'book-action-touch-it', en: 'Touch it.', zh: '摸摸它。' },
      { id: 'book-action-point-to-it', en: 'Point to it.', zh: '指一指它。' },
    ],
  },
  {
    id: 'unit-27-outdoors',
    stageId: 'stage-27-30',
    theme: '户外观察与行走',
    sourceBooks: ['We’re Going on a Bear Hunt'],
    durationWeeks: 4,
    coreWords: ['go', 'look', 'bird', 'tree', 'flower'],
    targetSentences: [
      { id: 'out-lets-go', en: "Let's go.", zh: '我们走吧。' },
      { id: 'out-look-bird', en: 'Look at the bird.', zh: '看那只鸟。' },
      { id: 'out-see-tree', en: 'I see a tree.', zh: '我看见一棵树。' },
      { id: 'out-smell-flower', en: 'Smell the flower.', zh: '闻闻花。' },
      { id: 'out-walk-me', en: 'Walk with me.', zh: '和我一起走。' },
      { id: 'out-stop-look', en: 'Stop and look.', zh: '停下来看看。' },
      { id: 'out-ack-wow', en: 'Wow!', zh: '哇！' },
      { id: 'out-ack-yay', en: 'Yay!', zh: '耶！' },
      { id: 'out-ack-great', en: 'Great!', zh: '太棒了！' },
      { id: 'out-ack-i-see-you', en: 'I see you.', zh: '我看见你了。' },
      { id: 'out-action-over-there', en: 'Over there.', zh: '在那边。' },
      { id: 'out-action-go-get-it', en: 'Go get it.', zh: '去拿过来。' },
      { id: 'out-action-come-with-me', en: 'Come with me.', zh: '跟我来。' },
    ],
  },
  {
    id: 'unit-30-tidying',
    stageId: 'stage-30-36',
    theme: '整理与归位',
    sourceBooks: ['Clean Up, Up, Up!'],
    durationWeeks: 3,
    coreWords: ['clean', 'put', 'away', 'find', 'together'],
    targetSentences: [
      { id: 'tidy-clean-up', en: "Let's clean up.", zh: '我们一起收拾吧。' },
      { id: 'tidy-put-blocks', en: 'Put the blocks away.', zh: '把积木收起来。' },
      { id: 'tidy-find-book', en: 'Find your book.', zh: '找找你的书。' },
      { id: 'tidy-book-shelf', en: 'Put it on the shelf.', zh: '把它放到架子上。' },
      { id: 'tidy-help-me', en: 'Can you help me?', zh: '你能帮帮我吗？' },
      { id: 'tidy-all-together', en: 'We did it together.', zh: '我们一起完成了。' },
      { id: 'tidy-ack-good-work', en: 'Good work.', zh: '干得好。' },
      { id: 'tidy-ack-thats-great', en: "That's great.", zh: '太棒了。' },
      { id: 'tidy-ack-you-can', en: 'You can!', zh: '你可以！' },
      { id: 'tidy-ack-i-know', en: 'I know!', zh: '我知道！' },
      { id: 'tidy-action-tidy-up', en: 'Tidy up.', zh: '收拾一下。' },
      { id: 'tidy-action-put-it-down', en: 'Put it down.', zh: '把它放下。' },
      { id: 'tidy-action-clap', en: 'Clap!', zh: '拍拍手！' },
    ],
  },
  {
    id: 'unit-30-helping',
    stageId: 'stage-30-36',
    theme: '帮忙与日常合作',
    sourceBooks: ['Just Helping My Dad'],
    durationWeeks: 4,
    coreWords: ['help', 'carry', 'give', 'thank', 'ready'],
    targetSentences: [
      { id: 'help-carry-bag', en: 'Carry the small bag.', zh: '拿这个小袋子。' },
      { id: 'help-give-cup', en: 'Give me the cup.', zh: '把杯子给我。' },
      { id: 'help-thank-you', en: 'Thank you for helping.', zh: '谢谢你帮忙。' },
      { id: 'help-open-door', en: 'Open the door, please.', zh: '请把门打开。' },
      { id: 'help-set-table', en: "Let's set the table.", zh: '我们一起摆桌子吧。' },
      { id: 'help-ready-go', en: 'We are ready to go.', zh: '我们准备好出发了。' },
      { id: 'help-ack-nice-job', en: 'Nice job.', zh: '做得好。' },
      { id: 'help-ack-good-idea', en: 'Good idea!', zh: '好主意！' },
      { id: 'help-ack-thank-you', en: 'Thank you.', zh: '谢谢你。' },
      { id: 'help-ack-so-helpful', en: 'So helpful!', zh: '真能干！' },
      { id: 'help-action-wave', en: 'Wave!', zh: '挥挥手！' },
      { id: 'help-action-jump', en: 'Jump!', zh: '跳一跳！' },
      { id: 'help-action-turn-around', en: 'Turn around.', zh: '转个身。' },
    ],
  },
];

const UNIT_BY_ID = new Map(UNITS.map((unit) => [unit.id, unit]));
const SENTENCE_BY_ID = new Map(UNITS.flatMap((unit) => unit.targetSentences).map((sentence) => [sentence.id, sentence]));

function parseDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const text = typeof value === 'string' ? value.trim() : value;
  if (typeof text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(`${text}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text ? date : null;
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function timestampOrNull(value: unknown): string | null {
  return parseDate(value)?.toISOString() || null;
}

function dateOnlyOrNull(value: unknown): string | null {
  return parseDate(value)?.toISOString().slice(0, 10) || null;
}

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function cleanText(value: unknown, maxLength = 120): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function cleanCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(MAX_COUNT, Math.floor(value)))
    : 0;
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function emptyMilestones(): CurriculumMilestones {
  return {
    firstUtteranceAt: null,
    firstTwoWordUtteranceAt: null,
    hundredExposuresAt: null,
    firstUnitCompletedAt: null,
  };
}

export function emptyCurriculumState(): CurriculumState {
  return {
    version: CURRICULUM_VERSION,
    birthDate: null,
    currentUnitId: UNITS[0].id,
    records: [],
    reviewSentenceIds: [],
    completedUnitIds: [],
    totalExposureCount: 0,
    milestones: emptyMilestones(),
    lastSelectedSentenceId: null,
  };
}

export function calculateAgeMonths(birthDate?: DateInput | null, now: DateInput = new Date()): number {
  if (birthDate === undefined || birthDate === null || birthDate === '') return DEFAULT_AGE_MONTHS;
  const birth = parseDate(birthDate);
  const reference = parseDate(now);
  if (!birth || !reference) return DEFAULT_AGE_MONTHS;
  let months = (reference.getUTCFullYear() - birth.getUTCFullYear()) * 12
    + reference.getUTCMonth() - birth.getUTCMonth();
  if (reference.getUTCDate() < birth.getUTCDate()) months -= 1;
  return Math.max(0, months);
}

export function stageForAge(ageMonths: number): Stage {
  const age = Number.isFinite(ageMonths) ? ageMonths : DEFAULT_AGE_MONTHS;
  if (age < STAGES[0].fromMonths) return STAGES[0];
  if (age >= STAGES[STAGES.length - 1].toMonths) return STAGES[STAGES.length - 1];
  return STAGES.find((stage) => age >= stage.fromMonths && age < stage.toMonths) || STAGES[0];
}

export function unitsForStage(stageId: string): Unit[] {
  return UNITS.filter((unit) => unit.stageId === stageId);
}

export function getUnit(unitId: string): Unit | null {
  return UNIT_BY_ID.get(unitId) || null;
}

export function getCurrentUnit(state: CurriculumState): Unit {
  return getUnit(state.currentUnitId) || UNITS[0];
}

export function createCurriculumState(birthDate: DateInput | null = null, now: DateInput = new Date()): CurriculumState {
  const state = emptyCurriculumState();
  const normalizedBirthDate = dateOnlyOrNull(birthDate);
  const stage = stageForAge(calculateAgeMonths(normalizedBirthDate, now));
  return {
    ...state,
    birthDate: normalizedBirthDate,
    currentUnitId: unitsForStage(stage.id)[0].id,
  };
}

export function syncStageForAge(state: CurriculumState, ageMonths: number): CurriculumState {
  const stage = stageForAge(ageMonths);
  if (getCurrentUnit(state).stageId === stage.id) return state;
  return {
    ...state,
    currentUnitId: unitsForStage(stage.id)[0].id,
    reviewSentenceIds: [],
    lastSelectedSentenceId: null,
  };
}

function blankRecord(definition: SentenceDefinition): SentenceRecord {
  return {
    sentenceId: definition.id,
    en: definition.en,
    zh: definition.zh,
    exposureCount: 0,
    firstHeardAt: null,
    lastHeardAt: null,
    childRespondedCount: 0,
    heardDates: [],
    due: null,
    stability: 0,
    difficulty: 0,
    elapsed_days: 0,
    scheduled_days: 0,
    reps: 0,
    state: State.New,
    last_review: null,
  };
}

function copyRecord(record: SentenceRecord): SentenceRecord {
  return { ...record, heardDates: Array.isArray(record.heardDates) ? [...record.heardDates] : [] };
}

function lastHeardTime(record: SentenceRecord): number {
  const timestamp = parseDate(record.lastHeardAt)?.getTime();
  if (timestamp !== undefined) return timestamp;
  const dates = Array.isArray(record.heardDates) ? record.heardDates : [];
  return parseDate(dates[dates.length - 1])?.getTime() || 0;
}

function dueTime(record: SentenceRecord): number {
  return parseDate(record.due)?.getTime() ?? Number.POSITIVE_INFINITY;
}

function isNewCard(record: SentenceRecord | undefined): boolean {
  return !record || record.state === State.New;
}

function ownerUnitId(sentenceId: string, fallbackUnitId: string): string {
  return UNITS.find((unit) => unit.targetSentences.some((sentence) => sentence.id === sentenceId))?.id || fallbackUnitId;
}

function fsrsCard(record: SentenceRecord, now: Date): CardInput {
  return {
    due: record.due || now,
    stability: record.stability,
    difficulty: record.difficulty,
    scheduled_days: record.scheduled_days,
    learning_steps: 0,
    reps: record.reps,
    lapses: 0,
    state: record.state as State,
    last_review: record.last_review,
  };
}

export function selectDailySentences(
  state: CurriculumState,
  now: DateInput = new Date(),
  previousSentenceId: string | null = state.lastSelectedSentenceId,
): DailySentence[] {
  const reference = parseDate(now);
  if (!reference) return [];
  const unit = getCurrentUnit(state);
  const records = new Map(state.records.map((record) => [record.sentenceId, record]));
  const referenceTime = reference.getTime();

  const newSentences: DailySentence[] = unit.targetSentences
    .filter((definition) => isNewCard(records.get(definition.id)))
    .slice(0, MAX_NEW_SENTENCES_PER_DAY)
    .map((definition) => {
      const record = records.get(definition.id);
      return { ...copyRecord(record || blankRecord(definition)), unitId: unit.id, isNew: true };
    });

  const dueSentences: DailySentence[] = state.records
    .filter((record) => !isNewCard(record) && dueTime(record) <= referenceTime)
    .sort((a, b) => dueTime(a) - dueTime(b) || a.sentenceId.localeCompare(b.sentenceId))
    .map((record) => ({ ...copyRecord(record), unitId: ownerUnitId(record.sentenceId, unit.id), isNew: false }));

  const poolIds = new Set([...unit.targetSentences.map((sentence) => sentence.id), ...state.reviewSentenceIds]);
  const lowFrequencySentences: DailySentence[] = [...poolIds].flatMap((id) => {
    const record = records.get(id);
    if (!record || isNewCard(record) || dueTime(record) <= referenceTime) return [];
    if (referenceTime - lastHeardTime(record) < LOW_FREQUENCY_INTERVAL_DAYS * DAY_MS) return [];
    return [{ ...copyRecord(record), unitId: ownerUnitId(id, unit.id), isNew: false }];
  }).sort((a, b) => lastHeardTime(a) - lastHeardTime(b) || a.sentenceId.localeCompare(b.sentenceId));

  // 同一句英文只留一张：共享承接词和单元句子可能指向同一条英文，重复会让服务端判候选句格式不正确。
  const card = [...newSentences, ...dueSentences, ...lowFrequencySentences]
    .filter((sentence, index, all) => all.findIndex((item) => item.en.toLowerCase() === sentence.en.toLowerCase()) === index)
    .slice(0, MAX_DAILY_SENTENCES);
  if (!previousSentenceId || card.length === 0 || card[0].sentenceId !== previousSentenceId) return card;
  if (card.length === 1) return [];
  return [card[1], card[0], ...card.slice(2)];
}

export function recordSentenceExposure(
  state: CurriculumState,
  sentence: string | SentenceDefinition | SentenceRecord,
  now: DateInput = new Date(),
  options: ExposureOptions = {},
): CurriculumState {
  const timestamp = timestampOrNull(now);
  if (!timestamp) return state;
  const sentenceId = cleanText(typeof sentence === 'string'
    ? sentence
    : 'sentenceId' in sentence ? sentence.sentenceId : sentence.id, 100);
  if (!sentenceId) return state;
  const existing = state.records.find((record) => record.sentenceId === sentenceId) || null;
  const definition = SENTENCE_BY_ID.get(sentenceId);
  if (!existing && !definition && typeof sentence === 'string') return state;
  const base = existing || blankRecord(definition || {
    id: sentenceId,
    en: typeof sentence === 'string' ? '' : sentence.en,
    zh: typeof sentence === 'string' ? '' : sentence.zh,
  });
  const heardDate = dateKey(new Date(timestamp));
  const firstHeardAt = base.firstHeardAt && base.firstHeardAt <= timestamp ? base.firstHeardAt : timestamp;
  const lastHeardAt = base.lastHeardAt && base.lastHeardAt > timestamp ? base.lastHeardAt : timestamp;
  const reviewTime = new Date(timestamp);
  const previousReview = parseDate(base.last_review);
  const elapsedDays = previousReview ? Math.max(0, dateDiffInDays(previousReview, reviewTime)) : 0;
  const { card } = scheduler.next(fsrsCard(base, reviewTime), reviewTime, exposureGrade(options));
  const updated: SentenceRecord = {
    ...base,
    en: base.en || definition?.en || '',
    zh: base.zh || definition?.zh || '',
    exposureCount: Math.min(MAX_COUNT, base.exposureCount + 1),
    firstHeardAt,
    lastHeardAt,
    childRespondedCount: base.childRespondedCount + (options.childResponded ? 1 : 0),
    heardDates: [...new Set([...(Array.isArray(base.heardDates) ? base.heardDates : []), heardDate])].sort(),
    due: timestampOrNull(card.due) || timestamp,
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: elapsedDays,
    scheduled_days: card.scheduled_days,
    reps: card.reps,
    state: card.state,
    last_review: timestampOrNull(card.last_review) || timestamp,
  };
  const records = existing
    ? state.records.map((record) => record.sentenceId === sentenceId ? updated : record)
    : [...state.records, updated];
  const totalExposureCount = Math.min(MAX_COUNT, state.totalExposureCount + 1);
  const milestones = totalExposureCount >= 100 && !state.milestones.hundredExposuresAt
    ? { ...state.milestones, hundredExposuresAt: timestamp }
    : state.milestones;
  return {
    ...state,
    records,
    totalExposureCount,
    milestones,
    lastSelectedSentenceId: sentenceId,
  };
}

function hasConsecutiveWords(utterance: string): boolean {
  const twoEnglishWords = /[a-z]+(?:['’-][a-z]+)?(?:\s+|\s*[,，.!?。！？;；:：]\s*)[a-z]+(?:['’-][a-z]+)?/i;
  const twoChineseCharacters = /[\u3400-\u4dbf\u4e00-\u9fff]{2}/;
  return twoEnglishWords.test(utterance) || twoChineseCharacters.test(utterance);
}

export function recordChildUtterance(
  state: CurriculumState,
  utterance: string,
  now: DateInput = new Date(),
  sentenceId?: string,
): CurriculumState {
  const text = cleanText(utterance, 500);
  const timestamp = timestampOrNull(now);
  if (!text || !timestamp) return state;
  let milestones = state.milestones;
  if (!milestones.firstUtteranceAt || (!milestones.firstTwoWordUtteranceAt && hasConsecutiveWords(text))) {
    milestones = {
      ...milestones,
      firstUtteranceAt: milestones.firstUtteranceAt || timestamp,
      firstTwoWordUtteranceAt: !milestones.firstTwoWordUtteranceAt && hasConsecutiveWords(text)
        ? timestamp
        : milestones.firstTwoWordUtteranceAt,
    };
  }

  let records = state.records;
  if (sentenceId) {
    const existing = state.records.find((record) => record.sentenceId === sentenceId);
    const definition = SENTENCE_BY_ID.get(sentenceId);
    if (existing || definition) {
      const base = existing || blankRecord(definition as SentenceDefinition);
      const updated = { ...base, childRespondedCount: base.childRespondedCount + 1 };
      records = existing
        ? state.records.map((record) => record.sentenceId === sentenceId ? updated : record)
        : [...state.records, updated];
    }
  }
  if (milestones === state.milestones && records === state.records) return state;
  return { ...state, milestones, records };
}

export function isUnitComplete(
  state: CurriculumState,
  unitId: string = state.currentUnitId,
): boolean {
  const unit = getUnit(unitId);
  if (!unit || unit.targetSentences.length === 0) return false;
  const records = new Map(state.records.map((record) => [record.sentenceId, record]));
  return unit.targetSentences.every((sentence) => {
    const record = records.get(sentence.id);
    return record !== undefined && record.state === State.Review && record.reps >= UNIT_COMPLETE_REPS;
  });
}

export function advanceUnitIfComplete(state: CurriculumState, now: DateInput = new Date()): CurriculumState {
  const timestamp = timestampOrNull(now);
  if (!timestamp || !isUnitComplete(state)) return state;
  const unit = getCurrentUnit(state);
  const unitIndex = UNITS.findIndex((candidate) => candidate.id === unit.id);
  const nextUnit = UNITS[unitIndex + 1] || null;
  if (!nextUnit && state.completedUnitIds.includes(unit.id)) return state;

  const records = new Map(state.records.map((record) => [record.sentenceId, record]));
  const carryCount = Math.max(1, Math.ceil(unit.targetSentences.length * 0.3));
  const carryIds = unit.targetSentences
    .filter((sentence) => (records.get(sentence.id)?.exposureCount || 0) > 0)
    .slice(0, carryCount)
    .map((sentence) => sentence.id);
  const completedUnitIds = state.completedUnitIds.includes(unit.id)
    ? state.completedUnitIds
    : [...state.completedUnitIds, unit.id];
  return {
    ...state,
    currentUnitId: nextUnit?.id || unit.id,
    reviewSentenceIds: carryIds,
    completedUnitIds,
    milestones: {
      ...state.milestones,
      firstUnitCompletedAt: state.milestones.firstUnitCompletedAt || timestamp,
    },
  };
}

function cleanMeasure(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(MAX_COUNT, value)) : 0;
}

function hasCardFields(raw: Record<string, unknown>): boolean {
  return typeof raw.state === 'number' && Number.isInteger(raw.state) && raw.state >= 0 && raw.state <= 3
    && typeof raw.reps === 'number' && Number.isFinite(raw.reps);
}

// 旧记录没有记忆强度信息：0 次为新卡，1–5 次为学习中，≥6 次为已学；稳定性按曝光次数保守估计（天）
function migratedCardFields(exposureCount: number, lastHeardAt: string | null) {
  if (exposureCount <= 0) {
    return {
      due: null,
      stability: 0,
      difficulty: 0,
      elapsed_days: 0,
      scheduled_days: 0,
      reps: 0,
      state: State.New,
      last_review: null,
    };
  }
  const learned = exposureCount >= LEARNED_EXPOSURES;
  const scheduledDays = learned ? exposureCount : 0;
  const lastReview = parseDate(lastHeardAt);
  return {
    due: lastReview ? new Date(lastReview.getTime() + scheduledDays * DAY_MS).toISOString() : null,
    stability: exposureCount,
    difficulty: MIGRATED_DIFFICULTY,
    elapsed_days: 0,
    scheduled_days: scheduledDays,
    reps: exposureCount,
    state: learned ? State.Review : State.Learning,
    last_review: lastHeardAt,
  };
}

function sanitizeRecord(value: unknown, index: number): SentenceRecord | null {
  const raw = objectValue(value);
  if (!raw) return null;
  const sentenceId = cleanText(raw.sentenceId, 100) || cleanText(raw.id, 100) || `legacy-sentence-${index + 1}`;
  const definition = SENTENCE_BY_ID.get(sentenceId);
  const firstHeardAt = timestampOrNull(raw.firstHeardAt) || timestampOrNull(raw.lastHeardAt);
  const lastHeardAt = timestampOrNull(raw.lastHeardAt) || timestampOrNull(raw.firstHeardAt);
  const heardDates = new Set<string>();
  if (Array.isArray(raw.heardDates)) {
    for (const value of raw.heardDates) {
      const date = dateOnlyOrNull(value);
      if (date) heardDates.add(date);
    }
  }
  const firstDate = dateOnlyOrNull(firstHeardAt);
  const lastDate = dateOnlyOrNull(lastHeardAt);
  if (firstDate) heardDates.add(firstDate);
  if (lastDate) heardDates.add(lastDate);
  const exposureCount = cleanCount(raw.exposureCount);
  const card = hasCardFields(raw)
    ? {
      due: timestampOrNull(raw.due),
      stability: cleanMeasure(raw.stability),
      difficulty: cleanMeasure(raw.difficulty),
      elapsed_days: cleanCount(raw.elapsed_days),
      scheduled_days: cleanCount(raw.scheduled_days),
      reps: cleanCount(raw.reps),
      state: raw.state as State,
      last_review: timestampOrNull(raw.last_review),
    }
    : migratedCardFields(exposureCount, lastHeardAt);
  return {
    sentenceId,
    en: cleanText(raw.en, 180) || definition?.en || '',
    zh: cleanText(raw.zh, 180) || definition?.zh || '',
    exposureCount,
    firstHeardAt,
    lastHeardAt,
    childRespondedCount: cleanCount(raw.childRespondedCount),
    heardDates: [...heardDates].sort(),
    ...card,
  };
}

function legacyRecordValues(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const raw = objectValue(value);
  if (!raw) return [];
  return Object.entries(raw).map(([id, record]) => {
    const valueObject = objectValue(record);
    return valueObject && !valueObject.sentenceId && !valueObject.id
      ? { ...valueObject, sentenceId: id }
      : record;
  });
}

function legacyIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === 'string') return [cleanText(item, 100)];
    const raw = objectValue(item);
    const id = cleanText(raw?.sentenceId, 100) || cleanText(raw?.id, 100);
    return id ? [id] : [];
  }).filter(Boolean);
}

export function migrateCurriculumState(input: unknown): CurriculumState {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return emptyCurriculumState();
    }
  }
  const raw = objectValue(value);
  if (!raw) return emptyCurriculumState();

  const records: SentenceRecord[] = [];
  const recordIds = new Set<string>();
  const sourceRecords = legacyRecordValues(raw.records ?? raw.sentenceRecords ?? raw.sentences);
  sourceRecords.forEach((record, index) => {
    const sanitized = sanitizeRecord(record, index);
    if (!sanitized || recordIds.has(sanitized.sentenceId)) return;
    recordIds.add(sanitized.sentenceId);
    records.push(sanitized);
  });

  const completedUnitIds = [...new Set(legacyIds(raw.completedUnitIds ?? raw.completedUnits))]
    .filter((id) => UNIT_BY_ID.has(id));
  const stageId = cleanText(raw.stageId, 100);
  const stageUnits = unitsForStage(stageId);
  const requestedUnitId = cleanText(raw.currentUnitId, 100) || cleanText(raw.unitId, 100);
  const fallbackUnit = stageUnits[0]
    || UNITS.find((unit) => !completedUnitIds.includes(unit.id))
    || UNITS[UNITS.length - 1];
  const currentUnitId = UNIT_BY_ID.has(requestedUnitId) ? requestedUnitId : fallbackUnit.id;
  const availableSentenceIds = new Set([...recordIds, ...SENTENCE_BY_ID.keys()]);
  const reviewSentenceIds = [...new Set(legacyIds(raw.reviewSentenceIds ?? raw.carriedSentenceIds ?? raw.reviewPool))]
    .filter((id) => availableSentenceIds.has(id));
  const lastSelected = cleanText(raw.lastSelectedSentenceId, 100);
  const rawMilestones = objectValue(raw.milestones) || {};
  const exposureSum = records.reduce((total, record) => total + record.exposureCount, 0);

  return {
    version: CURRICULUM_VERSION,
    birthDate: dateOnlyOrNull(raw.birthDate ?? raw.birthday),
    currentUnitId,
    records,
    reviewSentenceIds,
    completedUnitIds,
    totalExposureCount: Math.max(cleanCount(raw.totalExposureCount), exposureSum),
    milestones: {
      firstUtteranceAt: timestampOrNull(rawMilestones.firstUtteranceAt ?? rawMilestones.firstChildUtteranceAt),
      firstTwoWordUtteranceAt: timestampOrNull(rawMilestones.firstTwoWordUtteranceAt ?? rawMilestones.firstTwoWordsAt),
      hundredExposuresAt: timestampOrNull(rawMilestones.hundredExposuresAt ?? rawMilestones.hundredthExposureAt),
      firstUnitCompletedAt: timestampOrNull(rawMilestones.firstUnitCompletedAt ?? rawMilestones.firstUnitCompletionAt),
    },
    lastSelectedSentenceId: availableSentenceIds.has(lastSelected) ? lastSelected : null,
  };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadCurriculumState(storage: StorageLike | null = browserStorage()): CurriculumState {
  if (!storage) return emptyCurriculumState();
  try {
    return migrateCurriculumState(storage.getItem(CURRICULUM_STORAGE_KEY));
  } catch {
    return emptyCurriculumState();
  }
}

export function saveCurriculumState(state: CurriculumState, storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(CURRICULUM_STORAGE_KEY, JSON.stringify(migrateCurriculumState(state)));
    return true;
  } catch {
    return false;
  }
}

export const load = loadCurriculumState;
export const save = saveCurriculumState;
export const migrate = migrateCurriculumState;
