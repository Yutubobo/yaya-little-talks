import type { NewQueuedRecording } from './recordingQueue';
import type { RecordingConsent } from './recordingPrivacy';

export const RECORDING_PRE_ROLL_MS = 5_000;
export const RECORDING_POST_ROLL_MS = 5_000;
const RECORDING_SEGMENT_LIMIT_MS = 60_000;

interface RecordingChunk {
  data: Blob;
  at: number;
}

interface ActiveClip {
  chunks: RecordingChunk[];
  startedAt: number;
  speaking: boolean;
}

export class RecordingChunkWindow {
  private chunks: RecordingChunk[] = [];
  private active: ActiveClip | null = null;

  append(data: Blob, at: number) {
    if (!data.size) return;
    const chunk = { data, at };
    this.chunks.push(chunk);
    const cutoff = at - RECORDING_PRE_ROLL_MS;
    while (this.chunks.length > 1 && this.chunks[1].at <= cutoff) this.chunks.shift();
    this.active?.chunks.push(chunk);
  }

  begin(at: number) {
    if (this.active) {
      this.active.speaking = true;
      return;
    }
    const cutoff = at - RECORDING_PRE_ROLL_MS;
    this.active = {
      chunks: this.chunks.filter((chunk, index) => chunk.at >= cutoff || (index === 0 && this.chunks[1]?.at >= cutoff)),
      startedAt: at,
      speaking: true,
    };
  }

  end() {
    if (this.active) this.active.speaking = false;
  }

  isSpeaking() {
    return this.active?.speaking === true;
  }

  finish(): { blob: Blob; startedAt: number } | null {
    if (!this.active) return null;
    const { chunks, startedAt } = this.active;
    this.active = null;
    return { blob: new Blob(chunks.map((chunk) => chunk.data), { type: chunks[0]?.data.type || 'audio/webm' }), startedAt };
  }

  clear() {
    this.chunks = [];
    this.active = null;
  }
}

interface ChildClipRecorderOptions {
  stream: MediaStream;
  sessionId: string;
  date: string;
  consent: RecordingConsent;
  onClip: (clip: NewQueuedRecording) => Promise<void>;
  onError: (message: string) => void;
}

export class ChildClipRecorder {
  private options: ChildClipRecorderOptions;
  private recorder: MediaRecorder | null = null;
  private window = new RecordingChunkWindow();
  private postTimer: ReturnType<typeof setTimeout> | null = null;
  private segmentTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private sequence = 0;

  constructor(options: ChildClipRecorderOptions) {
    this.options = options;
  }

  start() {
    if (typeof MediaRecorder === 'undefined') throw new Error('当前浏览器不支持本地录音。');
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm'].find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error('当前浏览器不支持保存 WebM 录音，请使用最新版 Edge 或 Chrome。');
    this.recorder = new MediaRecorder(this.options.stream, { mimeType });
    this.recorder.ondataavailable = (event) => {
      if (!this.disposed) this.window.append(event.data, Date.now());
    };
    this.recorder.onerror = () => this.options.onError('本地录音暂时不可用，本次片段没有保存。');
    this.recorder.start(250);
  }

  speechStarted() {
    if (this.disposed || !this.recorder) return;
    if (this.postTimer) clearTimeout(this.postTimer);
    this.postTimer = null;
    this.window.begin(Date.now());
    if (!this.segmentTimer) {
      this.segmentTimer = setTimeout(() => {
        const speaking = this.window.isSpeaking();
        this.finish();
        if (speaking && !this.disposed) this.speechStarted();
      }, RECORDING_SEGMENT_LIMIT_MS);
    }
  }

  speechStopped() {
    if (this.disposed || !this.recorder) return;
    this.window.end();
    if (this.postTimer) clearTimeout(this.postTimer);
    this.postTimer = setTimeout(() => this.finish(), RECORDING_POST_ROLL_MS);
  }

  private finish() {
    if (this.postTimer) clearTimeout(this.postTimer);
    if (this.segmentTimer) clearTimeout(this.segmentTimer);
    this.postTimer = null;
    this.segmentTimer = null;
    const clip = this.window.finish();
    if (!clip || this.disposed) return;
    const createdAt = Date.now();
    const id = `clip_${createdAt.toString(36)}_${this.sequence++}`;
    const filename = `${id}.webm`;
    void this.options.onClip({
      id,
      key: `recordings/${this.options.date}/${this.options.sessionId}/${filename}`,
      date: this.options.date,
      sessionId: this.options.sessionId,
      clip: filename,
      consentVersion: this.options.consent.version,
      acceptedAt: this.options.consent.acceptedAt,
      blob: clip.blob,
      createdAt,
    }).catch((error) => this.options.onError(error instanceof Error ? error.message : '录音片段未能加入上传队列。'));
  }

  reset() {
    if (this.postTimer) clearTimeout(this.postTimer);
    if (this.segmentTimer) clearTimeout(this.segmentTimer);
    this.postTimer = null;
    this.segmentTimer = null;
    this.window.clear();
  }

  dispose() {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
    if (this.recorder) {
      this.recorder.ondataavailable = null;
      this.recorder.onerror = null;
      if (this.recorder.state !== 'inactive') this.recorder.stop();
    }
    this.recorder = null;
  }
}
