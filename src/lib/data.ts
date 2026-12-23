import { AGE_DESCRIPTION, AGE_INSTRUCTION, AGE_LABEL } from './ageProfile.ts';
import type { AgeBand, SessionMinutes, SpeechSpeed, TutorPersona, TutorSettings, VoiceId, WordCard } from './types';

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
  opening: '嗨，我是芽芽！Hello! 你可以说中文，也可以说 English。指一指身边的东西，或者告诉我你想聊什么！',
  guidance: '跟随孩子的兴趣自然开展中英双语对话，像耐心专业的幼儿外教一样引导，但不冒充真人。孩子说中文时用中文接住意思，再自然带出一个简单英语表达；孩子说英文时优先用简单英文回应，必要时用中文支持；混合语言也正常理解。根据孩子上一句话、当前物品和实际表现调整内容与节奏，不循环固定台词。多示范、少提问，以听、看、指和动作回应为主；孩子愿意开口时，用单词或极短短语温和承接。',
  knowledgeVersion: 1,
  tags: [
    { id: 'bilingual', label: '中英双语', version: 1 },
    { id: 'child-led', label: '孩子主导', version: 1 },
    { id: 'async-vision', label: '异步识物', version: 1 },
  ],
};

export const SESSION_MINUTE_OPTIONS: SessionMinutes[] = [4, 8, 12];

export const DEFAULT_SETTINGS: TutorSettings = { voice: 'Momo', speed: 'slow', sessionMinutes: 8, ageBand: '3-4', birthDate: '', weeklyThemes: [], participationSignal: false, soundSafetyEnabled: false, voiceOnlyMode: false, persona: DEFAULT_PERSONA };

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
