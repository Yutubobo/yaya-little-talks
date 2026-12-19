import type { NewQueuedRecording } from './recordingQueue';

export const SPRITE_TIMELINE_KEY = 'mengbao-sprite-timeline-v1';
const SPRITE_TIMELINE_LIMIT = 200;

export interface SpriteTimelineEvent {
  id: string;
  type: 'cry' | 'interrupted';
  at: string;
  key?: string;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
}

function browserStorage() {
  return typeof window === 'undefined' ? null : window.localStorage;
}

function validEvent(value: Partial<SpriteTimelineEvent> | null): value is SpriteTimelineEvent {
  return Boolean(
    value && typeof value.id === 'string' && (value.type === 'cry' || value.type === 'interrupted')
    && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at))
    && (value.key === undefined || typeof value.key === 'string')
    && (value.startedAt === undefined || typeof value.startedAt === 'number')
    && (value.endedAt === undefined || typeof value.endedAt === 'number')
    && (value.durationMs === undefined || typeof value.durationMs === 'number'),
  );
}

export function loadSpriteTimeline(storage: Storage | null = browserStorage()): SpriteTimelineEvent[] {
  try {
    const value = JSON.parse(storage?.getItem(SPRITE_TIMELINE_KEY) || '[]') as Array<Partial<SpriteTimelineEvent>>;
    if (!Array.isArray(value)) return [];
    return value.filter(validEvent).slice(0, SPRITE_TIMELINE_LIMIT);
  } catch {
    return [];
  }
}

export function appendSpriteTimelineEvent(event: SpriteTimelineEvent, storage: Storage | null = browserStorage()) {
  const events = [event, ...loadSpriteTimeline(storage).filter((item) => item.id !== event.id)];
  try {
    storage?.setItem(SPRITE_TIMELINE_KEY, JSON.stringify(events));
  } catch {
    return loadSpriteTimeline(storage);
  }
  return events;
}

export function recordSpriteInterruption(at = new Date(), storage: Storage | null = browserStorage()) {
  return appendSpriteTimelineEvent({ id: `interrupted_${at.getTime().toString(36)}`, type: 'interrupted', at: at.toISOString() }, storage);
}

export function recordSpriteClip(clip: NewQueuedRecording, storage: Storage | null = browserStorage()) {
  if (clip.source !== 'sprite' || clip.trigger !== 'cry' || clip.startedAt === undefined || clip.endedAt === undefined || clip.durationMs === undefined) {
    throw new Error('萌宝精灵片段缺少起止时间。');
  }
  return appendSpriteTimelineEvent({
    id: clip.id,
    type: 'cry',
    at: new Date(clip.startedAt).toISOString(),
    key: clip.key,
    startedAt: clip.startedAt,
    endedAt: clip.endedAt,
    durationMs: clip.durationMs,
  }, storage);
}

export function removeSpriteClipEvents(storage: Storage | null = browserStorage()) {
  const events = loadSpriteTimeline(storage).filter((event) => event.type !== 'cry');
  try {
    storage?.setItem(SPRITE_TIMELINE_KEY, JSON.stringify(events));
  } catch {
    return loadSpriteTimeline(storage);
  }
  return events;
}
