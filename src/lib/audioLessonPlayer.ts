import {
  LESSON_PAUSE_SECONDS,
  defaultSegmentSeconds,
  sentenceKey,
  sentencesWithinPrefetchWindow,
  type AudioLessonManifest,
  type AudioLessonSegment,
  type AudioLessonSentence,
} from './audioLesson.ts';

export type AudioLessonStatus = 'idle' | 'playing' | 'paused' | 'finished';

export interface AudioElementLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  playbackRate: number;
  defaultPlaybackRate: number;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface AudioLessonSkip {
  id: string;
  en: string;
  reason: string;
}

export interface AudioLessonSnapshot {
  status: AudioLessonStatus;
  segmentIndex: number;
  sentenceIndex: number;
  ready: boolean;
  skipped: AudioLessonSkip[];
  // 这一课里有句子改用了浏览器离线朗读；界面必须如实标注，不能当成锁屏可用的音频课。
  offline: boolean;
  // 最近一次跳句给家长看的提示。
  notice: string | null;
}

export interface AudioLessonPlayerOptions {
  manifest: AudioLessonManifest;
  audio: AudioElementLike;
  pauseUrl: string;
  playbackRate?: number;
  loadSpeechUrl: (sentence: AudioLessonSentence) => Promise<string>;
  // 合成失败时的降级朗读：返回 true 表示这一句读完了，返回 false 表示当前设备读不了。
  fallbackSpeak?: (sentence: AudioLessonSentence) => Promise<boolean>;
  cancelFallbackSpeak?: () => void;
  onExposure: (sentence: AudioLessonSentence) => void;
  onSkip: (sentence: AudioLessonSentence, reason: string) => void;
  onChange: (snapshot: AudioLessonSnapshot) => void;
  onError: (message: string) => void;
}

// 合成失败重试一次，所以一共两次请求。
const SPEECH_ATTEMPTS = 2;

export const SLOW_NETWORK_SKIP_NOTICE = '网络较慢，已跳过这一句';
export const OFFLINE_SPEECH_NOTICE = '当前为离线朗读，锁屏后可能停止';

export function isSlowNetworkFailure(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'TimeoutError' || error.name === 'AbortError' || error.name === 'NetworkError';
  }
  const message = error instanceof Error ? error.message : '';
  return /网络|超时|timeout|timed out|network|failed to fetch|\b5\d\d\b|\b429\b/i.test(message);
}

function describeFailure(error: unknown): string {
  if (isSlowNetworkFailure(error)) return SLOW_NETWORK_SKIP_NOTICE;
  return error instanceof Error && error.message ? error.message : '语音合成失败';
}

export class AudioLessonPlayer {
  private readonly manifest: AudioLessonManifest;
  private readonly audio: AudioElementLike;
  private readonly pauseUrl: string;
  private readonly loadSpeechUrl: (sentence: AudioLessonSentence) => Promise<string>;
  private readonly fallbackSpeak: ((sentence: AudioLessonSentence) => Promise<boolean>) | null;
  private readonly cancelFallbackSpeak: (() => void) | null;
  private readonly onExposure: (sentence: AudioLessonSentence) => void;
  private readonly onSkip: (sentence: AudioLessonSentence, reason: string) => void;
  private readonly onChange: (snapshot: AudioLessonSnapshot) => void;
  private readonly onError: (message: string) => void;

  private status: AudioLessonStatus = 'idle';
  private segmentIndex = -1;
  // 当前片段已经写进 audio.src；用来丢弃过期事件，避免重复切段。
  private loaded = false;
  // 每次切段、跳句、停止都 +1，过期的异步结果直接丢弃。
  private token = 0;
  private playbackRate = 1;
  private disposed = false;
  private preparing: Promise<boolean> | null = null;
  private readonly speechUrls = new Map<string, string>();
  private readonly pendingUrls = new Map<string, Promise<string>>();
  // 合成失败过的句子按文本记住，之后不再重复请求。
  private readonly failures = new Map<string, unknown>();
  // 决定整句跳过的文本。
  private readonly failedKeys = new Set<string>();
  private readonly skippedIndices = new Set<number>();
  private readonly skips: AudioLessonSkip[] = [];
  private readonly speechSeconds = new Map<string, number>();
  private offline = false;
  private offlineActive = false;
  private notice: string | null = null;
  private readonly handleEnded = () => {
    if (!this.loaded) return;
    void this.advance();
  };

  private readonly handleTimeUpdate = () => {
    this.rememberDuration();
    this.prefetchAhead();
  };

  private readonly handleMediaErrorEvent = () => {
    this.handleMediaError();
  };

  constructor(options: AudioLessonPlayerOptions) {
    this.manifest = options.manifest;
    this.audio = options.audio;
    this.pauseUrl = options.pauseUrl;
    this.loadSpeechUrl = options.loadSpeechUrl;
    this.fallbackSpeak = options.fallbackSpeak ?? null;
    this.cancelFallbackSpeak = options.cancelFallbackSpeak ?? null;
    this.onExposure = options.onExposure;
    this.onSkip = options.onSkip;
    this.onChange = options.onChange;
    this.onError = options.onError;
    this.playbackRate = options.playbackRate ?? 1;
    this.audio.addEventListener('ended', this.handleEnded);
    this.audio.addEventListener('timeupdate', this.handleTimeUpdate);
    this.audio.addEventListener('error', this.handleMediaErrorEvent);
  }

  dispose(): void {
    this.disposed = true;
    this.audio.removeEventListener('ended', this.handleEnded);
    this.audio.removeEventListener('timeupdate', this.handleTimeUpdate);
    this.audio.removeEventListener('error', this.handleMediaErrorEvent);
    this.token += 1;
    this.cancelOffline();
    this.status = 'idle';
    this.loaded = false;
    this.audio.pause();
  }

  snapshot(): AudioLessonSnapshot {
    const segment = this.manifest.segments[this.segmentIndex] || null;
    return {
      status: this.status,
      segmentIndex: this.segmentIndex,
      sentenceIndex: segment ? segment.sentenceIndex : -1,
      ready: this.canStart(),
      skipped: this.skips.map((skip) => ({ ...skip })),
      offline: this.offline,
      notice: this.notice,
    };
  }

  canStart(): boolean {
    const sentenceIndex = this.firstPlayableSentence();
    if (sentenceIndex < 0) return false;
    const key = sentenceKey(this.manifest.sentences[sentenceIndex].en);
    if (this.speechUrls.has(key)) return true;
    return this.fallbackSpeak !== null && this.failures.has(key);
  }

  // 只合成第一句：第一句就绪后，"开始"才能在用户手势里同步播放。
  prepare(): Promise<boolean> {
    if (!this.preparing) this.preparing = this.prepareFirstSentence();
    return this.preparing;
  }

  start(): boolean {
    if (this.status !== 'idle' && this.status !== 'finished') return false;
    const sentenceIndex = this.firstPlayableSentence();
    if (sentenceIndex < 0) return false;
    const key = sentenceKey(this.manifest.sentences[sentenceIndex].en);
    const url = this.speechUrls.get(key);
    if (!url && !(this.fallbackSpeak && this.failures.has(key))) return false;
    this.status = 'playing';
    this.segmentIndex = this.firstSegmentOf(sentenceIndex);
    this.loaded = false;
    if (url) {
      this.playUrl(url);
      this.emit();
      this.prefetchAhead();
      return true;
    }
    this.token += 1;
    const token = this.token;
    this.emit();
    if (this.startOffline(this.manifest.segments[this.segmentIndex], token)) return true;
    this.skipSentence(sentenceIndex, this.failures.get(key));
    const next = this.nextPlayableSegment(this.segmentIndex);
    if (next < 0) {
      this.finish();
      return true;
    }
    void this.playSegment(next);
    return true;
  }

  async advance(): Promise<void> {
    if (this.status !== 'playing' && this.status !== 'paused') return;
    const segment = this.manifest.segments[this.segmentIndex];
    this.loaded = false;
    // 只有重述片段自然播完才算完整播放一句；跳句、暂停都不记。
    if (segment && segment.kind === 'recast' && this.status === 'playing') this.onExposure(segment.sentence);
    const next = this.nextPlayableSegment(this.segmentIndex);
    if (next < 0) {
      this.finish();
      return;
    }
    await this.playSegment(next);
  }

  pause(): void {
    if (this.status !== 'playing') return;
    this.status = 'paused';
    this.token += 1;
    // 离线朗读没法精确停在句子中间：取消后"继续"会从这一段重新读。
    this.cancelOffline();
    if (this.loaded) this.audio.pause();
    this.emit();
  }

  async resume(): Promise<void> {
    if (this.status !== 'paused') return;
    this.status = 'playing';
    this.emit();
    if (!this.loaded) {
      await this.playSegment(this.segmentIndex);
      return;
    }
    this.token += 1;
    try {
      await this.audio.play();
    } catch (error) {
      this.handlePlayFailure(error);
    }
  }

  stop(): void {
    this.token += 1;
    this.cancelOffline();
    this.status = 'idle';
    this.segmentIndex = -1;
    this.loaded = false;
    this.audio.pause();
    this.emit();
  }

  async next(): Promise<void> {
    if (this.status !== 'playing' && this.status !== 'paused') return;
    const current = this.manifest.segments[this.segmentIndex];
    this.token += 1;
    this.cancelOffline();
    this.audio.pause();
    const target = this.sentenceStart((current ? current.sentenceIndex : -1) + 1);
    if (target < 0) {
      this.finish();
      return;
    }
    await this.playSegment(target);
  }

  async previous(): Promise<void> {
    if (this.status !== 'playing' && this.status !== 'paused') return;
    const current = this.manifest.segments[this.segmentIndex];
    const sentenceIndex = current ? current.sentenceIndex : 0;
    this.token += 1;
    this.cancelOffline();
    this.audio.pause();
    const target = this.sentenceStart(Math.max(0, sentenceIndex - 1));
    if (target < 0) {
      this.finish();
      return;
    }
    await this.playSegment(target);
  }

  setPlaybackRate(rate: number): void {
    if (!Number.isFinite(rate) || rate <= 0) return;
    this.playbackRate = rate;
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
  }

  private async prepareFirstSentence(): Promise<boolean> {
    for (;;) {
      const sentenceIndex = this.firstPlayableSentence();
      if (sentenceIndex < 0) return false;
      try {
        await this.resolveSpeech(sentenceIndex);
        this.emit();
        return true;
      } catch {
        this.emit();
        // 有离线朗读就还能开始，播放时再决定这一句怎么读。
        if (this.fallbackSpeak) return true;
      }
    }
  }

  private async playSegment(index: number): Promise<void> {
    const segment = this.manifest.segments[index];
    if (!segment) {
      this.finish();
      return;
    }
    this.token += 1;
    const token = this.token;
    this.cancelOffline();
    this.segmentIndex = index;
    this.loaded = false;
    this.emit();
    if (segment.kind === 'pause') {
      if (token !== this.token || this.status !== 'playing') return;
      this.playUrl(this.pauseUrl);
      this.emit();
      this.prefetchAhead();
      return;
    }
    let url: string | null = null;
    let failure: unknown = null;
    try {
      url = await this.resolveSpeech(segment.sentenceIndex);
    } catch (error) {
      failure = error;
    }
    if (token !== this.token || this.status !== 'playing') return;
    if (url) {
      this.playUrl(url);
      this.emit();
      this.prefetchAhead();
      return;
    }
    if (this.startOffline(segment, token)) return;
    this.skipSentence(segment.sentenceIndex, failure);
    const next = this.nextPlayableSegment(index);
    if (next < 0) {
      this.finish();
      return;
    }
    await this.playSegment(next);
  }

  // 必须同步写入 src 并 play()，这样 iOS 才认这次用户手势。
  private playUrl(url: string): void {
    this.token += 1;
    this.loaded = true;
    this.audio.defaultPlaybackRate = this.playbackRate;
    this.audio.playbackRate = this.playbackRate;
    this.audio.src = url;
    void this.audio.play().catch((error: unknown) => this.handlePlayFailure(error));
  }

  // 离线朗读不走 <audio>：调用必须同步发起，否则 iOS 不认这次用户手势。
  private startOffline(segment: AudioLessonSegment, token: number): boolean {
    if (!this.fallbackSpeak) return false;
    this.audio.pause();
    this.loaded = false;
    this.offlineActive = true;
    this.emit();
    const settle = (spoken: boolean) => {
      if (token !== this.token || this.status !== 'playing') return;
      this.offlineActive = false;
      if (spoken) {
        // 只有真的读出来才标注离线；读不了的句子按跳过处理，不能假装成音频课。
        this.offline = true;
        void this.advance();
        return;
      }
      this.skipSentence(segment.sentenceIndex, this.failures.get(sentenceKey(segment.sentence.en)) ?? new Error('离线朗读没有成功'));
      const next = this.nextPlayableSegment(this.segmentIndex);
      if (next < 0) {
        this.finish();
        return;
      }
      void this.playSegment(next);
    };
    let speaking: Promise<boolean>;
    try {
      speaking = this.fallbackSpeak(segment.sentence);
    } catch {
      this.offlineActive = false;
      return false;
    }
    void speaking.then(settle, () => settle(false));
    return true;
  }

  private cancelOffline(): void {
    if (!this.offlineActive) return;
    this.offlineActive = false;
    this.cancelFallbackSpeak?.();
  }

  private resolveSpeech(sentenceIndex: number): Promise<string> {
    const sentence = this.manifest.sentences[sentenceIndex];
    const key = sentenceKey(sentence.en);
    const cached = this.speechUrls.get(key);
    if (cached) return Promise.resolve(cached);
    const known = this.failures.get(key);
    if (known) return Promise.reject(known);
    const pending = this.pendingUrls.get(key);
    if (pending) return pending;
    const request = this.loadWithRetry(sentence)
      .then((url) => {
        this.speechUrls.set(key, url);
        return url;
      })
      .catch((error: unknown) => {
        this.failures.set(key, error);
        // 没有离线朗读可退时直接跳过，家长能提前看到这一句播不了。
        if (!this.fallbackSpeak) this.skipSentence(sentenceIndex, error);
        throw error;
      })
      .finally(() => {
        this.pendingUrls.delete(key);
      });
    this.pendingUrls.set(key, request);
    return request;
  }

  private async loadWithRetry(sentence: AudioLessonSentence): Promise<string> {
    let lastError: unknown = new Error('语音合成失败');
    for (let attempt = 0; attempt < SPEECH_ATTEMPTS; attempt += 1) {
      try {
        const url = await this.loadSpeechUrl(sentence);
        if (typeof url === 'string' && url) return url;
        lastError = new Error('语音服务没有返回音频');
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('语音合成失败');
  }

  private skipSentence(sentenceIndex: number, error: unknown): void {
    const sentence = this.manifest.sentences[sentenceIndex];
    if (!sentence) return;
    const key = sentenceKey(sentence.en);
    const reason = describeFailure(error);
    this.notice = reason;
    if (!this.failedKeys.has(key)) {
      this.failedKeys.add(key);
      this.manifest.sentences.forEach((candidate, index) => {
        if (sentenceKey(candidate.en) !== key || this.skippedIndices.has(index)) return;
        this.skippedIndices.add(index);
        this.skips.push({ id: candidate.id, en: candidate.en, reason });
        this.onSkip(candidate, reason);
      });
    }
    this.emit();
  }

  private prefetchAhead(): void {
    if (this.segmentIndex < 0) return;
    const elapsed = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
    const indices = sentencesWithinPrefetchWindow(
      this.manifest,
      { segmentIndex: this.segmentIndex, elapsed },
      (segment) => this.segmentSeconds(segment),
    );
    for (const sentenceIndex of indices) {
      const key = sentenceKey(this.manifest.sentences[sentenceIndex].en);
      if (this.speechUrls.has(key) || this.pendingUrls.has(key) || this.failures.has(key)) continue;
      void this.resolveSpeech(sentenceIndex).catch(() => undefined);
    }
  }

  private segmentSeconds(segment: AudioLessonSegment): number {
    if (segment.kind === 'pause') return LESSON_PAUSE_SECONDS;
    const known = this.speechSeconds.get(sentenceKey(segment.sentence.en));
    return known && known > 0 ? known : defaultSegmentSeconds(segment);
  }

  private rememberDuration(): void {
    const segment = this.manifest.segments[this.segmentIndex];
    if (!segment || segment.kind === 'pause') return;
    const duration = this.audio.duration;
    if (Number.isFinite(duration) && duration > 0) this.speechSeconds.set(sentenceKey(segment.sentence.en), duration);
  }

  private handleMediaError(): void {
    if (!this.loaded) return;
    if (this.status !== 'playing' && this.status !== 'paused') return;
    const segment = this.manifest.segments[this.segmentIndex];
    if (!segment) return;
    this.loaded = false;
    if (segment.kind === 'pause') {
      this.finish();
      return;
    }
    // 音频没加载出来多半是网络断了：先试离线朗读，再决定跳过。
    if (this.startOffline(segment, this.token)) return;
    this.skipSentence(segment.sentenceIndex, new Error('网络较慢，音频没有加载成功'));
    const next = this.nextPlayableSegment(this.segmentIndex);
    if (next < 0) {
      this.finish();
      return;
    }
    void this.playSegment(next);
  }

  private handlePlayFailure(error: unknown): void {
    if (this.status !== 'playing' || !this.loaded) return;
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      this.status = 'paused';
      this.emit();
      this.onError('请再点一下“继续”，让设备允许播放。');
      return;
    }
    this.handleMediaError();
  }

  private nextPlayableSegment(from: number): number {
    for (let index = from + 1; index < this.manifest.segments.length; index += 1) {
      if (!this.failedKeys.has(sentenceKey(this.manifest.segments[index].sentence.en))) return index;
    }
    return -1;
  }

  private sentenceStart(fromSentence: number): number {
    for (let index = 0; index < this.manifest.segments.length; index += 1) {
      const segment = this.manifest.segments[index];
      if (segment.sentenceIndex < fromSentence) continue;
      if (this.failedKeys.has(sentenceKey(segment.sentence.en))) continue;
      return index;
    }
    return -1;
  }

  private firstSegmentOf(sentenceIndex: number): number {
    return this.manifest.segments.findIndex((segment) => segment.sentenceIndex === sentenceIndex);
  }

  private firstPlayableSentence(): number {
    return this.manifest.sentences.findIndex((sentence) => !this.failedKeys.has(sentenceKey(sentence.en)));
  }

  private finish(): void {
    this.token += 1;
    this.cancelOffline();
    this.status = 'finished';
    this.loaded = false;
    this.audio.pause();
    this.emit();
  }

  private emit(): void {
    if (this.disposed) return;
    this.onChange(this.snapshot());
  }
}
