import type { DailyPlan } from './dailyPlan.ts';
import type { SessionRecord } from './sessions.ts';

export const DEFAULT_LESSON_SENTENCE_COUNT = 12;
// 停顿片段只有一段，全课复用；长度落在 3–8 秒内。
export const LESSON_PAUSE_SECONDS = 5;
export const PREFETCH_WINDOW_SECONDS = 30;

const SILENCE_SAMPLE_RATE = 8000;

export type AudioLessonSegmentKind = 'model' | 'pause' | 'recast';

export interface AudioLessonSentence {
  id: string;
  en: string;
  zh: string;
  isNew: boolean;
}

export interface AudioLessonSegment {
  index: number;
  kind: AudioLessonSegmentKind;
  sentenceIndex: number;
  sentence: AudioLessonSentence;
}

export interface AudioLessonManifest {
  date: string;
  scenario: string;
  sentences: AudioLessonSentence[];
  segments: AudioLessonSegment[];
}

export interface LessonCursor {
  segmentIndex: number;
  elapsed: number;
}

export function sentenceKey(en: string): string {
  return en.trim().toLowerCase();
}

function toLessonSentence(sentence: { id: string; en: string; zh: string; isNew?: boolean }): AudioLessonSentence {
  return { id: sentence.id, en: sentence.en, zh: sentence.zh, isNew: sentence.isNew === true };
}

// 句卡不够时按原顺序循环补齐，循环衔接处不连着播同一句。
function pickLessonSentences(sentences: AudioLessonSentence[], target: number): AudioLessonSentence[] {
  const base: AudioLessonSentence[] = [];
  const seen = new Set<string>();
  for (const sentence of sentences) {
    const key = sentenceKey(sentence.en);
    if (!key || !sentence.zh.trim() || seen.has(key)) continue;
    seen.add(key);
    base.push(sentence);
  }
  if (!base.length) return [];
  const picked = base.slice(0, target);
  let cursor = 0;
  while (picked.length < target) {
    const candidate = base[cursor % base.length];
    cursor += 1;
    const previous = picked[picked.length - 1];
    if (base.length > 1 && sentenceKey(previous.en) === sentenceKey(candidate.en)) continue;
    picked.push(candidate);
  }
  return picked;
}

export function buildAudioLesson(
  plan: Pick<DailyPlan, 'date' | 'scenario' | 'sentences'>,
  sentenceCount: number = DEFAULT_LESSON_SENTENCE_COUNT,
): AudioLessonManifest {
  const target = Number.isFinite(sentenceCount) ? Math.max(1, Math.min(20, Math.round(sentenceCount))) : DEFAULT_LESSON_SENTENCE_COUNT;
  const sentences = pickLessonSentences(plan.sentences.map(toLessonSentence), target);
  const segments: AudioLessonSegment[] = [];
  sentences.forEach((sentence, sentenceIndex) => {
    for (const kind of ['model', 'pause', 'recast', 'pause'] as const) {
      segments.push({ index: segments.length, kind, sentenceIndex, sentence });
    }
  });
  return { date: plan.date, scenario: plan.scenario, sentences, segments };
}

export interface AudioLessonSession {
  startedAt: number;
  sentences: number;
}

// 音频课也记一条会话汇总：只有时长和播完的句数，不记对错，也不记孩子有没有出声。
export function beginAudioLessonSession(now: number): AudioLessonSession {
  return { startedAt: now, sentences: 0 };
}

// 提前结束、播完、切到实时对话都走这里；没开始播放过就不留记录。
export function finishAudioLessonSession(session: AudioLessonSession | null, now: number): SessionRecord | null {
  if (!session) return null;
  return {
    startedAt: new Date(session.startedAt).toISOString(),
    durationMs: Math.max(0, now - session.startedAt),
    turns: session.sentences,
    childUtterances: 0,
    // 音频课没有麦克风也不做决策，只标模式，不记对话动作。
    mode: 'audio',
  };
}

// 只用于预取时机：音频还没加载时按词数估个大概时长。
export function estimateSpeechSeconds(en: string): number {
  const words = en.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(8, Math.max(2, 1.2 + words * 0.45));
}

export function defaultSegmentSeconds(segment: AudioLessonSegment): number {
  return segment.kind === 'pause' ? LESSON_PAUSE_SECONDS : estimateSpeechSeconds(segment.sentence.en);
}

export function secondsUntilSentence(
  manifest: AudioLessonManifest,
  cursor: LessonCursor,
  sentenceIndex: number,
  segmentSeconds: (segment: AudioLessonSegment) => number = defaultSegmentSeconds,
): number {
  const first = manifest.segments.findIndex((segment) => segment.sentenceIndex === sentenceIndex);
  const current = manifest.segments[cursor.segmentIndex];
  if (first < 0 || !current) return Number.POSITIVE_INFINITY;
  if (first <= cursor.segmentIndex) return 0;
  let seconds = Math.max(0, segmentSeconds(current) - Math.max(0, cursor.elapsed));
  for (let index = cursor.segmentIndex + 1; index < first; index += 1) seconds += segmentSeconds(manifest.segments[index]);
  return seconds;
}

export function sentencesWithinPrefetchWindow(
  manifest: AudioLessonManifest,
  cursor: LessonCursor,
  segmentSeconds: (segment: AudioLessonSegment) => number = defaultSegmentSeconds,
): number[] {
  const current = manifest.segments[cursor.segmentIndex];
  if (!current) return [];
  const indices: number[] = [];
  for (let sentenceIndex = current.sentenceIndex + 1; sentenceIndex < manifest.sentences.length; sentenceIndex += 1) {
    if (secondsUntilSentence(manifest, cursor, sentenceIndex, segmentSeconds) <= PREFETCH_WINDOW_SECONDS) indices.push(sentenceIndex);
  }
  return indices;
}

function writeAscii(view: DataView, offset: number, value: string) {
  for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
}

// 16 位单声道 PCM，全零采样就是静音；整节课只生成一次。
export function createSilenceWav(seconds: number, sampleRate = SILENCE_SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 1;
  const frames = Math.max(1, Math.round(safeSeconds * sampleRate));
  const dataLength = frames * 2;
  const bytes = new Uint8Array(44 + dataLength);
  const view = new DataView(bytes.buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataLength, true);
  return bytes;
}
