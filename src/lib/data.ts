import { AGE_DESCRIPTION, AGE_INSTRUCTION, AGE_LABEL } from './ageProfile.ts';
import { DEFAULT_TALKER_MODEL } from './modelInfo.ts';
import type { AgeBand, DefaultPlayMode, LessonSentenceCount, SessionMinutes, SpeechSpeed, TutorPersona, TutorSettings, VoiceId, WordCard } from './types';

export const VOICES: Array<{
  id: VoiceId;
  name: string;
  description: string;
  tone: string;
}> = [
  { id: 'Momo', name: '茉兔', description: '甜美俏皮，活泼可亲', tone: '甜美女声' },
  { id: 'Serena', name: '苏瑶', description: '温柔小姐姐', tone: '温柔清晰' },
  { id: 'Jennifer', name: '詹妮弗', description: '自然、有质感的美语女声', tone: '地道美语' },
  { id: 'Aiden', name: '艾登', description: '阳光、亲切的美语男声', tone: '阳光男声' },
];

export const SPEEDS: Array<{ id: SpeechSpeed; name: string; rate: number; description: string }> = [
  { id: 'very-slow', name: '很慢', rate: 0.68, description: '一词一顿，适合初次跟读' },
  { id: 'slow', name: '慢速', rate: 0.82, description: '清楚示范，留出开口时间' },
  { id: 'natural', name: '自然', rate: 1, description: '仍然温和，不过度拖长' },
];

const FIXED_AGE_BAND = { name: AGE_LABEL, description: AGE_DESCRIPTION, instruction: AGE_INSTRUCTION };

export const AGE_BANDS: Array<{ id: AgeBand; name: string; description: string; instruction: string }> = [
  { id: '2-3', ...FIXED_AGE_BAND },
  { id: '3-4', ...FIXED_AGE_BAND },
  { id: '4-6', ...FIXED_AGE_BAND },
];

export const DEFAULT_PERSONA: TutorPersona = {
  schemaVersion: 1,
  id: 'yaya-bilingual-teacher',
  version: 1,
  name: '芽芽 · 中英双语启蒙外教',
  opening: '嗨，我是芽芽！Hello! 我们一起看、一起听。指一指身边的东西，或者说一个词，芽芽就接着说。',
  guidance: '按 23 个月幼儿的节奏做中英双语启蒙：先听、先看、先指，再等孩子自己出声，不冒充真人。每轮只说一个词或两三个词的短句，英文用现在时，不问需要孩子作答的问题，也不说“你想聊什么”“跟芽芽说一句”这类要孩子描述或跟读整句的话。孩子说中文就用中文接住意思，再自然带出一个英文词；孩子说英文就用简单英文回应，必要时补一句中文；中英混合也照常理解。跟着孩子正在看的东西和刚刚发出的声音走，不循环固定台词，不追问“听懂了吗”，孩子不出声时安静等一等或再示范一次。',
  knowledgeVersion: 1,
  tags: [
    { id: 'bilingual', label: '中英双语', version: 1 },
    { id: 'child-led', label: '孩子主导', version: 1 },
    { id: 'async-vision', label: '异步识物', version: 1 },
  ],
};

export const SESSION_MINUTE_OPTIONS: SessionMinutes[] = [4, 8, 12];

export const DEFAULT_PLAY_MODES: Array<{ id: DefaultPlayMode; name: string; description: string }> = [
  { id: 'realtime', name: '实时对话', description: '打开后直接进入实时对话' },
  { id: 'audio-lesson', name: '音频课', description: '打开后直接开始今天的音频课' },
  { id: 'ask', name: '每次询问', description: '每次打开先选今天用哪种' },
];

export const LESSON_SENTENCE_COUNT_OPTIONS: LessonSentenceCount[] = [8, 12, 15];

export const DEFAULT_SETTINGS: TutorSettings = { voice: 'Momo', speed: 'slow', sessionMinutes: 8, ageBand: '2-3', birthDate: '', weeklyThemes: [], participationSignal: false, listenOnly: false, defaultMode: 'realtime', lessonSentenceCount: 12, talkerModel: DEFAULT_TALKER_MODEL, persona: DEFAULT_PERSONA };

export interface DemoObject extends WordCard {
  id: 'apple' | 'banana' | 'book' | 'cup';
  prompt: string;
}

export const DEMO_OBJECTS: DemoObject[] = [
  {
    id: 'apple',
    english: 'apple',
    chinese: '苹果',
    phonetic: '/ˈæp.əl/',
    example: 'I eat an apple.',
    exampleChinese: '我吃一个苹果。',
    prompt: 'Apple, apple. 红红的苹果。',
  },
  {
    id: 'banana',
    english: 'banana',
    chinese: '香蕉',
    phonetic: '/bəˈnæn.ə/',
    example: 'I like bananas.',
    exampleChinese: '我喜欢香蕉。',
    prompt: 'Banana, banana. 弯弯的香蕉。',
  },
  {
    id: 'book',
    english: 'book',
    chinese: '书',
    phonetic: '/bʊk/',
    example: 'I read a book.',
    exampleChinese: '我读一本书。',
    prompt: 'Book, book. 我们一起看书。',
  },
  {
    id: 'cup',
    english: 'cup',
    chinese: '杯子',
    phonetic: '/kʌp/',
    example: 'This is my cup.',
    exampleChinese: '这是我的杯子。',
    prompt: 'Cup, cup. 用小杯子喝水。',
  },
];

export const INITIAL_MESSAGE = '嗨，我是芽芽！指一指身边的东西，再问我：“这是什么？”我们一起发现新单词吧。';
