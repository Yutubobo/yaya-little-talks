import type { SpeechSpeed, TutorSettings, VoiceId, WordCard } from './types';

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

export const DEFAULT_SETTINGS: TutorSettings = { voice: 'Momo', speed: 'slow' };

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
