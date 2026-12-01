export type VoiceId = 'Serena' | 'Momo' | 'Jennifer' | 'Aiden';
export type SpeechSpeed = 'very-slow' | 'slow' | 'natural';
export type SessionPhase = 'idle' | 'requesting' | 'connecting' | 'listening' | 'thinking' | 'speaking';

export interface TutorSettings {
  voice: VoiceId;
  speed: SpeechSpeed;
}

export interface WordCard {
  english: string;
  chinese: string;
  example: string;
  exampleChinese: string;
  phonetic?: string;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Identification extends WordCard {
  status: 'ok' | 'unclear';
  message?: string;
  bbox?: BoundingBox;
}

export interface ObjectKnowledge extends WordCard {
  id: string;
  aliases: string[];
  category: string;
  facts: string[];
  prompts: string[];
}

export interface LearningCard extends ObjectKnowledge {
  seenCount: number;
  practiceCount: number;
  successCount: number;
  lastSeenAt: string;
  source: 'builtin' | 'identified';
}

export interface LearningProfile {
  version: 1;
  cards: LearningCard[];
  currentCardId: string | null;
  recentCardIds: string[];
  sessionCount: number;
  lastLearningAt: string | null;
}

export type IdentificationTrigger = 'manual' | 'child_request' | 'automatic_timeout';

export interface IdentificationToolResult {
  status: 'ok' | 'unclear' | 'error';
  message?: string;
  answer?: string;
  card?: LearningCard;
}

export interface ChatMessage {
  id: string;
  role: 'assistant' | 'child' | 'system';
  text: string;
  pending?: boolean;
}

export interface AppConfig {
  configured: boolean;
  region: string;
  realtimeModel: string;
  visionModel: string;
  ttsModel: string;
}

export interface Point {
  x: number;
  y: number;
}
