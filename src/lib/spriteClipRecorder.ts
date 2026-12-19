import type { NewQueuedRecording } from './recordingQueue';
import type { SpriteConsent } from './spritePrivacy';

export const SPRITE_CLIP_DURATION_MS = 10_000;

interface ActiveSpriteClip {
  chunks: Blob[];
  startedAt: number;
  endedAt: number | null;
}

interface SpriteClipRecorderOptions {
  stream: MediaStream;
  sessionId: string;
  date: string;
  consent: SpriteConsent;
  onClip: (clip: NewQueuedRecording) => Promise<void>;
  onError: (message: string) => void;
  now?: () => number;
  recorderFactory?: (stream: MediaStream, mimeType: string) => MediaRecorder;
  setTimeoutFn?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout>) => void;
}

export class SpriteClipRecorder {
  private options: SpriteClipRecorderOptions;
  private now: () => number;
  private schedule: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  private cancel: (timer: ReturnType<typeof setTimeout>) => void;
  private recorder: MediaRecorder | null = null;
  private active: ActiveSpriteClip | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private sequence = 0;
  private writes = new Set<Promise<void>>();

  constructor(options: SpriteClipRecorderOptions) {
    this.options = options;
    this.now = options.now || Date.now;
    this.schedule = options.setTimeoutFn || ((callback, delay) => setTimeout(callback, delay));
    this.cancel = options.clearTimeoutFn || ((timer) => clearTimeout(timer));
  }

  prepare() {
    if (this.disposed || this.recorder) return;
    if (!this.options.recorderFactory && typeof MediaRecorder === 'undefined') throw new Error('当前浏览器不支持本地片段录制。');
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm'].find((type) => this.options.recorderFactory || MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error('当前浏览器不支持保存 10 秒 WebM 片段。');
    const recorder = this.options.recorderFactory
      ? this.options.recorderFactory(this.options.stream, mimeType)
      : new MediaRecorder(this.options.stream, { mimeType });
    recorder.ondataavailable = (event) => {
      if (!this.disposed && this.active && event.data.size) this.active.chunks.push(event.data);
    };
    recorder.onstop = () => this.complete();
    recorder.onerror = () => {
      if (this.timer) this.cancel(this.timer);
      this.timer = null;
      this.active = null;
      if (!this.disposed) this.options.onError('片段录制中断，这次没有保存。');
    };
    this.recorder = recorder;
  }

  trigger() {
    if (this.disposed || !this.recorder || this.active || this.recorder.state !== 'inactive') return null;
    const startedAt = this.now();
    this.active = { chunks: [], startedAt, endedAt: null };
    this.recorder.start(250);
    this.timer = this.schedule(() => this.finish(), SPRITE_CLIP_DURATION_MS);
    return startedAt;
  }

  private finish() {
    if (!this.active || !this.recorder || this.recorder.state !== 'recording') return;
    this.active.endedAt = this.now();
    if (this.timer) this.cancel(this.timer);
    this.timer = null;
    this.recorder.stop();
  }

  private complete() {
    const clip = this.active;
    this.active = null;
    if (!clip || this.disposed) return;
    const endedAt = clip.endedAt ?? this.now();
    const blob = new Blob(clip.chunks, { type: clip.chunks[0]?.type || 'audio/webm' });
    if (!blob.size) {
      this.options.onError('这次片段为空，没有保存或提醒家长回放。');
      return;
    }
    const id = `cry_${clip.startedAt.toString(36)}_${this.sequence++}`;
    const filename = `${id}.webm`;
    const write = Promise.resolve(this.options.onClip({
      id,
      key: `recordings/${this.options.date}/${this.options.sessionId}/${filename}`,
      date: this.options.date,
      sessionId: this.options.sessionId,
      clip: filename,
      consentVersion: this.options.consent.version,
      acceptedAt: this.options.consent.acceptedAt,
      blob,
      createdAt: endedAt,
      source: 'sprite',
      trigger: 'cry',
      startedAt: clip.startedAt,
      endedAt,
      durationMs: endedAt - clip.startedAt,
    })).catch((error) => {
      if (!this.disposed) this.options.onError(error instanceof Error ? error.message : '片段未能加入本机队列。');
    });
    this.writes.add(write);
    void write.finally(() => this.writes.delete(write));
  }

  async waitForWrites() {
    await Promise.all([...this.writes]);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active = null;
    if (this.timer) this.cancel(this.timer);
    this.timer = null;
    if (this.recorder) {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
      this.recorder.onerror = null;
      if (this.recorder.state !== 'inactive') this.recorder.stop();
    }
    this.recorder = null;
  }
}
