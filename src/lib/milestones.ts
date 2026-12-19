import { State } from 'ts-fsrs';
import type { SentenceRecord } from './curriculum.ts';
import {
  createMoveCounts,
  SESSION_MOVES,
  type SessionMoveCounts,
  type SessionRecord,
  type SpeakEvent,
} from './sessions.ts';

const VOCALIZATION_TOKENS = new Set(['um', 'uh', 'er', 'ah', 'oh', 'hmm', 'mm', 'eh', 'hm', 'huh']);
const MAX_TRANSCRIPT_WORDS = 24;

export interface TodaySpeakEvent {
  sessionStartedAt: string;
  event: SpeakEvent;
}

export interface TodaySummary {
  date: string;
  words: string[];
  spokenWords: string[];
  firstSpoken: string[];
  childUtterances: number;
  durationMs: number;
  moveCounts: SessionMoveCounts;
  speakEvents: TodaySpeakEvent[];
  hasSpeakEvents: boolean;
}

export interface DailyTrend {
  date: string;
  childUtterances: number;
  durationMs: number;
}

export interface FirstSpokenWord {
  wordId: string;
  at: string;
}

export interface CumulativeMilestones {
  totalChildUtterances: number;
  streakDays: number;
  firstSpoken: FirstSpokenWord[];
  reviewWordIds: string[];
}

export function localDateKey(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(year, month - 1, day);
  shifted.setDate(shifted.getDate() + days);
  return localDateKey(shifted);
}

function englishTokens(text: string): string[] {
  return text.toLowerCase().match(/[a-z]+(?:['’][a-z]+)?/g) || [];
}

export function wordId(word: string): string {
  return englishTokens(word).join('-').replace(/['’]/g, '-').replace(/-+/g, '-').slice(0, 60);
}

function tokensContainWord(tokens: readonly string[], id: string): boolean {
  const parts = id.split('-').filter(Boolean);
  if (!parts.length || parts.length > tokens.length) return false;
  return tokens.some((_, index) => parts.every((part, offset) => tokens[index + offset] === part));
}

export function targetWordIdsInText(text: string, targetWords: readonly string[]): string[] {
  const tokens = englishTokens(text);
  return [...new Set(targetWords.map(wordId).filter((id) => id && tokensContainWord(tokens, id)))];
}

export function classifySpeechTranscript(
  transcript: string,
  targetWords: readonly string[],
): Pick<SpeakEvent, 'kind' | 'wordIds'> {
  const targets = targetWordIdsInText(transcript, targetWords);
  const otherWords = englishTokens(transcript)
    .filter((word) => !VOCALIZATION_TOKENS.has(word))
    .map(wordId)
    .filter(Boolean)
    .slice(0, MAX_TRANSCRIPT_WORDS);
  const wordIds = [...new Set([...targets, ...otherWords])];
  return {
    kind: targets.length ? 'target' : wordIds.length ? 'other' : 'vocalized',
    wordIds,
  };
}

function bySessionTime(sessions: readonly SessionRecord[]) {
  return sessions.map((session, index) => ({ session, index }))
    .sort((a, b) => Date.parse(a.session.startedAt) - Date.parse(b.session.startedAt) || a.index - b.index);
}

export function refreshSessionSpeechFacts(sessions: readonly SessionRecord[]): SessionRecord[] {
  const spoken = new Set<string>();
  const facts = new Map<number, { events: SpeakEvent[]; firstSpoken: string[] }>();
  for (const { session, index } of bySessionTime(sessions)) {
    if (!session.speakEvents) continue;
    const events = session.speakEvents.map((event, eventIndex) => ({ event, eventIndex }))
      .sort((a, b) => Date.parse(a.event.at) - Date.parse(b.event.at) || a.eventIndex - b.eventIndex)
      .map(({ event }) => ({ ...event, wordIds: [...event.wordIds] }));
    const firstSpoken: string[] = [];
    for (const event of events) {
      for (const id of event.wordIds) {
        if (spoken.has(id)) continue;
        spoken.add(id);
        firstSpoken.push(id);
      }
    }
    facts.set(index, { events, firstSpoken });
  }
  return sessions.map((session, index) => {
    const fact = facts.get(index);
    return fact ? {
      ...session,
      childUtterances: fact.events.length,
      speakEvents: fact.events,
      firstSpoken: fact.firstSpoken,
    } : session;
  });
}

export function prepareSessionRecord(
  previousSessions: readonly SessionRecord[],
  record: SessionRecord,
): SessionRecord {
  return refreshSessionSpeechFacts([...previousSessions, record]).at(-1) || record;
}

export function reviseSessionSpeakEvent(
  sessions: readonly SessionRecord[],
  startedAt: string,
  eventId: string,
  action: 'remove' | 'vocalized',
): SessionRecord[] {
  let changed = false;
  const revised = sessions.map((session) => {
    if (session.startedAt !== startedAt || !session.speakEvents?.some((event) => event.id === eventId)) return session;
    changed = true;
    return {
      ...session,
      speakEvents: action === 'remove'
        ? session.speakEvents.filter((event) => event.id !== eventId)
        : session.speakEvents.map((event) => event.id === eventId ? { ...event, kind: 'vocalized' as const, wordIds: [] } : event),
    };
  });
  return changed ? refreshSessionSpeechFacts(revised) : sessions as SessionRecord[];
}

export function appendSessionSpeakEvent(
  sessions: readonly SessionRecord[],
  startedAt: string,
  event: SpeakEvent,
): SessionRecord[] {
  let changed = false;
  const revised = sessions.map((session) => {
    if (session.startedAt !== startedAt || !session.speakEvents || session.speakEvents.some((item) => item.id === event.id)) return session;
    changed = true;
    return { ...session, speakEvents: [...session.speakEvents, { ...event, wordIds: [...event.wordIds] }] };
  });
  return changed ? refreshSessionSpeechFacts(revised) : sessions as SessionRecord[];
}

export function summarizeToday(sessions: readonly SessionRecord[], now: Date | string = new Date()): TodaySummary {
  const date = localDateKey(now);
  const today = sessions.filter((session) => localDateKey(session.startedAt) === date);
  const moveCounts = createMoveCounts();
  for (const session of today) {
    if (!session.moveCounts) continue;
    for (const move of SESSION_MOVES) moveCounts[move] += session.moveCounts[move];
  }
  return {
    date,
    words: [...new Set(today.flatMap((session) => session.words || []))],
    spokenWords: [...new Set(today.flatMap((session) => session.speakEvents?.flatMap((event) => event.wordIds) || []))],
    firstSpoken: [...new Set(today.flatMap((session) => session.firstSpoken || []))],
    childUtterances: today.reduce((total, session) => total + session.childUtterances, 0),
    durationMs: today.reduce((total, session) => total + session.durationMs, 0),
    moveCounts,
    speakEvents: today.flatMap((session) => (session.speakEvents || []).map((event) => ({ sessionStartedAt: session.startedAt, event }))),
    hasSpeakEvents: today.some((session) => Boolean(session.speakEvents)),
  };
}

export function sevenDayTrend(sessions: readonly SessionRecord[], now: Date | string = new Date()): DailyTrend[] {
  const today = localDateKey(now);
  return Array.from({ length: 7 }, (_, index) => {
    const date = shiftDate(today, index - 6);
    const daily = sessions.filter((session) => localDateKey(session.startedAt) === date);
    return {
      date,
      childUtterances: daily.reduce((total, session) => total + session.childUtterances, 0),
      durationMs: daily.reduce((total, session) => total + session.durationMs, 0),
    };
  });
}

export function learningStreakDays(sessions: readonly SessionRecord[], now: Date | string = new Date()): number {
  const today = localDateKey(now);
  const learnedDates = new Set(sessions.map((session) => localDateKey(session.startedAt)).filter(Boolean));
  let cursor = learnedDates.has(today) ? today : shiftDate(today, -1);
  let streak = 0;
  while (learnedDates.has(cursor)) {
    streak += 1;
    cursor = shiftDate(cursor, -1);
  }
  return streak;
}

export function cumulativeMilestones(
  sessions: readonly SessionRecord[],
  sentenceRecords: readonly Pick<SentenceRecord, 'en' | 'state'>[],
  now: Date | string = new Date(),
): CumulativeMilestones {
  const firstSpoken = new Map<string, string>();
  for (const { session } of bySessionTime(sessions)) {
    const events = [...(session.speakEvents || [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const event of events) {
      for (const id of event.wordIds) {
        if (!firstSpoken.has(id)) firstSpoken.set(id, event.at);
      }
    }
  }
  const learnedWords = new Set(sessions.flatMap((session) => session.words || []));
  const reviewRecords = sentenceRecords.filter((record) => record.state === State.Review);
  const reviewWordIds = [...learnedWords].filter((id) => reviewRecords.some((record) => tokensContainWord(englishTokens(record.en), id)));
  return {
    totalChildUtterances: sessions.reduce((total, session) => total + session.childUtterances, 0),
    streakDays: learningStreakDays(sessions, now),
    firstSpoken: [...firstSpoken].map(([id, at]) => ({ wordId: id, at })),
    reviewWordIds,
  };
}
