export type VoiceId = 'Serena' | 'Momo' | 'Jennifer' | 'Aiden';
export type SpeechSpeed = 'very-slow' | 'slow' | 'natural';
export type SessionMinutes = 4 | 8 | 12;
export type AgeBand = '2-3' | '3-4' | '4-6';
export type SessionPhase = 'idle' | 'requesting' | 'connecting' | 'listening' | 'thinking' | 'speaking';

export interface VersionedTag {
  id: string;
  label: string;
  version: number;
}

export interface TutorPersona {
  schemaVersion: 1;
  id: string;
  version: number;
  name: string;
  opening: string;
  guidance: string;
  knowledgeVersion: number;
  tags: VersionedTag[];
}

export interface TutorSettings {
  voice: VoiceId;
  speed: SpeechSpeed;
  sessionMinutes: SessionMinutes;
  ageBand: AgeBand;
  birthDate: string;
  weeklyThemes: string[];
  participationSignal: boolean;
  soundSafetyEnabled: boolean;
  voiceOnlyMode: boolean;
  persona: TutorPersona;
}

export interface PersonaRegressionCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface PersonaVersion {
  id: string;
  version: number;
  savedAt: string;
  status: 'draft' | 'tested' | 'active';
  settings: TutorSettings;
  regression: {
    checkedAt: string;
    checks: PersonaRegressionCheck[];
  } | null;
}

export interface PersonaTrialResult {
  id: string;
  label: string;
  input: string;
  output: string;
  passed: boolean;
  detail: string;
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
  exposureCount: number;
  pointAttempts: number;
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
export type VisionTaskStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled' | 'expired';

export interface VisionTaskIdentity {
  taskId: string;
  sessionId: string;
  captureSeq: number;
}

export interface IdentificationToolResult extends VisionTaskIdentity {
  status: 'ok' | 'unclear' | 'error';
  taskStatus: VisionTaskStatus;
  message?: string;
  answer?: string;
  card?: LearningCard;
  requestId: string;
  cancelled?: boolean;
}

export interface GuideCandidate {
  id: string;
  text: string;
  zhAnchor: string | null;
  score: number;
}

export type GuideQuestionType = 'naming' | 'comparing' | 'action' | 'imagination' | 'feeling';

export interface DialogueScaffoldState {
  level: number;
  consecutiveNoResponse: number;
  consecutiveEnglishResponses: number;
  effectiveLevel: number;
  questionType: GuideQuestionType | null;
  degraded: boolean;
}

export type DialogueEvent =
  | { type: 'child_output'; text: string; targetMatch?: 'target_phrase_heard' | 'partial_target' | 'other_speech'; confidence?: number }
  | { type: 'no_response' };

export interface ChatMessage {
  id: string;
  role: 'assistant' | 'child' | 'system';
  text: string;
  translation?: string;
  pending?: boolean;
}

export type TalkState = 'model' | 'wait' | 'recast' | 'next';

export interface DailyPlanCandidate {
  id: string;
  en: string;
  zh: string;
  isNew: boolean;
}

export interface DailyPlanRequest {
  date: string;
  recentSentences: string[];
  ageMonths?: number;
  themes?: string[];
  unitId?: string;
  courseContext?: CourseContext;
  sentenceCandidates?: DailyPlanCandidate[];
}

export interface TalkHistoryItem {
  role: 'child' | 'assistant';
  text: string;
}

export interface TalkResult {
  en: string;
  zh: string;
  state: TalkState;
}

export interface AppConfig {
  configured: boolean;
  passphraseRequired?: boolean;
  region: string;
  realtimeModel: string;
  visionModel: string;
  ttsModel: string;
  guideMode?: 'js' | 'python' | 'remote';
  liveMode?: 'chat' | 'cards';
  v2Features?: {
    knowledge: boolean;
    tutor: boolean;
    tutorGenerative?: boolean;
    tutorEvaluator?: boolean;
    tutorSession?: boolean;
    tutorMainline?: boolean;
    tutorEvidence?: boolean;
    tutorSessionBinding?: boolean;
    memory: boolean;
    obsidian: boolean;
    activity?: boolean;
    narrative?: boolean;
    readAloudFeedback?: boolean;
    parentReport?: boolean;
    adminObservability?: boolean;
    realtimeUsage?: boolean;
    realtimeUsageReporting?: boolean;
    strategy?: boolean;
    strategyExecution?: boolean;
    songs?: boolean;
  };
}

export interface Point {
  x: number;
  y: number;
}
import type { CourseContext } from './coursePackage.ts';
