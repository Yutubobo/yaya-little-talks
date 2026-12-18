import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Headphones, LoaderCircle, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { appPassphraseHeaders, reportAppPassphraseRejected } from '../lib/access';
import { LESSON_PAUSE_SECONDS, buildAudioLesson, createSilenceWav, type AudioLessonSentence } from '../lib/audioLesson';
import { AudioLessonPlayer, OFFLINE_SPEECH_NOTICE, type AudioLessonSnapshot, type AudioLessonStatus } from '../lib/audioLessonPlayer';
import { SPEEDS } from '../lib/data';
import type { DailyPlan } from '../lib/dailyPlan';
import type { LessonSentenceCount, SpeechSpeed, VoiceId } from '../lib/types';

const LESSON_TITLE = '芽芽 · 今日跟读';
const LESSON_ARTIST = '芽芽';
// 单句合成超时：弱网时宁可跳过这一句，也不要整节课卡住。
const SPEECH_TIMEOUT_MS = 8000;
// 离线朗读迟迟不开始时，按"读不了"处理。
const OFFLINE_START_TIMEOUT_MS = 1500;

const IDLE_SNAPSHOT: AudioLessonSnapshot = { status: 'idle', segmentIndex: -1, sentenceIndex: -1, ready: false, skipped: [], offline: false, notice: null };

interface AudioLessonPanelProps {
  plan: DailyPlan | null;
  preparing: boolean;
  voice: VoiceId;
  speed: SpeechSpeed;
  sentenceCount: LessonSentenceCount;
  onExposure: (sentence: { id: string; en: string; zh: string }) => void;
  onStart: () => void;
  onFinish: () => void;
  onEnd: () => void;
  onError: (message: string) => void;
}

export function AudioLessonPanel({ plan, preparing, voice, speed, sentenceCount, onExposure, onStart, onFinish, onEnd, onError }: AudioLessonPanelProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playerRef = useRef<AudioLessonPlayer | null>(null);
  const callbacksRef = useRef({ onExposure, onStart, onFinish, onError });
  const voiceRef = useRef(voice);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const previousStatusRef = useRef<AudioLessonStatus>('idle');
  const [snapshot, setSnapshot] = useState<AudioLessonSnapshot>(IDLE_SNAPSHOT);
  const [synthesizing, setSynthesizing] = useState(false);

  const manifest = useMemo(() => (plan ? buildAudioLesson(plan, sentenceCount) : null), [plan, sentenceCount]);
  const [pauseUrl, setPauseUrl] = useState<string | null>(null);
  const playbackRate = SPEEDS.find((item) => item.id === speed)?.rate ?? 0.82;
  const playbackRateRef = useRef(playbackRate);

  useEffect(() => {
    callbacksRef.current = { onExposure, onStart, onFinish, onError };
  }, [onExposure, onStart, onFinish, onError]);

  useEffect(() => {
    voiceRef.current = voice;
  }, [voice]);

  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  // 静音片段只生成一次，全课所有停顿共用这一段。创建和释放必须放在同一个副作用里：
  // StrictMode 会把副作用跑两遍，单独用 useMemo 创建、在 cleanup 里释放会把还在用的地址作废。
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([createSilenceWav(LESSON_PAUSE_SECONDS)], { type: 'audio/wav' }));
    setPauseUrl(url);
    return () => URL.revokeObjectURL(url);
  }, []);

  const loadSpeechUrl = useCallback(async (sentence: AudioLessonSentence) => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), SPEECH_TIMEOUT_MS);
    try {
      const response = await fetch(apiUrl('/speak'), {
        method: 'POST',
        headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ text: sentence.en, voice: voiceRef.current }),
        signal: controller.signal,
      });
      reportAppPassphraseRejected(response);
      // 网关或托管平台返回 HTML 时 Safari 会抛 DOMException，这里统一转成家长看得懂的提示。
      const data = await response.json().catch(() => null) as { audioUrl?: string; error?: string } | null;
      if (!response.ok || !data?.audioUrl) throw new Error(data?.error || `语音合成失败（${response.status}）`);
      return data.audioUrl;
    } finally {
      window.clearTimeout(timer);
    }
  }, []);

  // 离线降级：合成失败且浏览器支持 speechSynthesis 时改用它朗读。
  // speak() 必须在同一个调用栈里发起，否则 iOS 不认这次用户手势。
  const speakOffline = useCallback((sentence: AudioLessonSentence) => new Promise<boolean>((resolve) => {
    const synthesis = typeof window === 'undefined' ? null : window.speechSynthesis;
    if (!synthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      resolve(false);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(sentence.en);
    let settled = false;
    let started = false;
    let watchdog = 0;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(watchdog);
      if (utteranceRef.current === utterance) utteranceRef.current = null;
      resolve(value);
    };
    utteranceRef.current = utterance;
    utterance.lang = 'en-US';
    utterance.rate = playbackRateRef.current;
    utterance.onstart = () => { started = true; };
    utterance.onend = () => finish(true);
    utterance.onerror = () => finish(false);
    // 有些设备 speak() 之后既不开始也不报错；不开始就当作读不了，别让整节课卡住。
    watchdog = window.setTimeout(() => { if (!started) finish(false); }, OFFLINE_START_TIMEOUT_MS);
    try {
      synthesis.cancel();
      synthesis.speak(utterance);
    } catch {
      finish(false);
    }
  }), []);

  const cancelOfflineSpeak = useCallback(() => {
    window.speechSynthesis?.cancel();
    utteranceRef.current = null;
  }, []);

  const handleExposure = useCallback((sentence: AudioLessonSentence) => callbacksRef.current.onExposure(sentence), []);
  const handleError = useCallback((message: string) => callbacksRef.current.onError(message), []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!manifest || !audio || !pauseUrl) return;
    const player = new AudioLessonPlayer({
      manifest,
      audio,
      pauseUrl,
      playbackRate,
      loadSpeechUrl,
      fallbackSpeak: speakOffline,
      cancelFallbackSpeak: cancelOfflineSpeak,
      onExposure: handleExposure,
      onSkip: () => undefined,
      onChange: setSnapshot,
      onError: handleError,
    });
    playerRef.current = player;
    let cancelled = false;
    setSynthesizing(true);
    void player.prepare().then((ready) => {
      if (cancelled) return;
      setSynthesizing(false);
      if (!ready) handleError('今天的句子都没能合成语音，请稍后再试。');
    });
    return () => {
      cancelled = true;
      player.dispose();
      playerRef.current = null;
      setSnapshot(IDLE_SNAPSHOT);
    };
  }, [cancelOfflineSpeak, handleError, handleExposure, loadSpeechUrl, manifest, pauseUrl, speakOffline]);

  // 语速只更新播放器参数，不重建播放器，否则会把正在播的课掐掉。
  useEffect(() => {
    playerRef.current?.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  // 开始播放和自然播完都要通知家长端：前者开一条会话记录，后者落盘。
  useEffect(() => {
    const previous = previousStatusRef.current;
    previousStatusRef.current = snapshot.status;
    if (snapshot.status === 'playing' && previous !== 'playing' && previous !== 'paused') callbacksRef.current.onStart();
    if (snapshot.status === 'finished' && previous !== 'finished') callbacksRef.current.onFinish();
  }, [snapshot.status]);

  useEffect(() => {
    const mediaSession = navigator.mediaSession;
    if (!mediaSession || typeof MediaMetadata === 'undefined') return;
    mediaSession.metadata = new MediaMetadata({ title: LESSON_TITLE, artist: LESSON_ARTIST });
    const handlers: Array<[MediaSessionAction, () => void]> = [
      ['play', () => { void playerRef.current?.resume(); }],
      ['pause', () => { playerRef.current?.pause(); }],
      ['previoustrack', () => { void playerRef.current?.previous(); }],
      ['nexttrack', () => { void playerRef.current?.next(); }],
    ];
    for (const [action, handler] of handlers) {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        // 这个浏览器不支持该动作，锁屏上就不显示对应按钮。
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          mediaSession.setActionHandler(action, null);
        } catch {
          // 同上。
        }
      }
      mediaSession.metadata = null;
    };
  }, []);

  useEffect(() => {
    const mediaSession = navigator.mediaSession;
    if (!mediaSession) return;
    mediaSession.playbackState = snapshot.status === 'playing' ? 'playing' : snapshot.status === 'paused' ? 'paused' : 'none';
  }, [snapshot.status]);

  const { status, sentenceIndex, ready, skipped, offline, notice } = snapshot;
  const active = status === 'playing' || status === 'paused';
  const total = manifest?.sentences.length ?? 0;
  const current = manifest && sentenceIndex >= 0 ? manifest.sentences[sentenceIndex] : null;
  const next = manifest && sentenceIndex >= 0 ? manifest.sentences[sentenceIndex + 1] ?? null : null;
  const statusText = !manifest
    ? (preparing ? '正在准备今天的句子…' : '今天的句卡还没有准备好。')
    : (synthesizing || !pauseUrl) && !ready
      ? '正在合成第一句的语音…'
      : status === 'playing'
        ? `正在播放第 ${sentenceIndex + 1} 句，共 ${total} 句。`
        : status === 'paused'
          ? '已暂停，点“继续”接着听。'
          : status === 'finished'
            ? '今天的音频课播放结束啦。'
            : '点“开始”后可以锁屏，音频会继续播放。';

  return (
    <section className="audio-lesson" aria-label="音频课">
      <div className="audio-lesson-topbar">
        <span className="audio-lesson-title"><Headphones size={15} />今日跟读 · 音频课</span>
        <button type="button" className="audio-lesson-close" onClick={onEnd} aria-label="退出音频课"><X size={17} /></button>
      </div>
      <p className="audio-lesson-notice">只听，不互动：不打开麦克风和摄像头，锁屏后也能继续播放。</p>
      {manifest ? (
        <>
          <div className="audio-lesson-now">
            <div className="audio-lesson-current">
              <small>当前句</small>
              <strong>{current ? current.en : '点“开始”播放第一句'}</strong>
              {current && <span>{current.zh}</span>}
            </div>
            <div className="audio-lesson-next">
              <small>下一句</small>
              <strong>{next ? next.en : current ? '这是最后一句' : '—'}</strong>
              {next && <span>{next.zh}</span>}
            </div>
          </div>
          <progress className="audio-lesson-progress" value={sentenceIndex < 0 ? 0 : sentenceIndex + 1} max={total || 1} aria-label="播放进度" />
          <ol className="audio-lesson-sentences">
            {manifest.sentences.map((sentence, index) => (
              <li key={`${index}-${sentence.id}`} className={index === sentenceIndex ? 'is-current' : ''}>
                <div><strong>{sentence.en}</strong><span>{sentence.zh}</span></div>
                {sentence.isNew && <em>新句</em>}
              </li>
            ))}
          </ol>
          <div className="audio-lesson-controls">
            <button type="button" onClick={() => void playerRef.current?.previous()} disabled={!active} aria-label="上一句"><SkipBack size={18} /></button>
            {status === 'playing' ? (
              <button type="button" className="audio-lesson-primary" onClick={() => playerRef.current?.pause()}><Pause size={18} />暂停</button>
            ) : (
              <button
                type="button"
                className="audio-lesson-primary"
                onClick={() => {
                  if (status === 'paused') void playerRef.current?.resume();
                  else playerRef.current?.start();
                }}
                disabled={status === 'paused' ? false : !ready}
              >
                {synthesizing && !ready ? <LoaderCircle className="spin" size={18} /> : <Play size={18} />}
                {status === 'paused' ? '继续' : status === 'finished' ? '再来一遍' : '开始'}
              </button>
            )}
            <button type="button" onClick={() => void playerRef.current?.next()} disabled={!active} aria-label="下一句"><SkipForward size={18} /></button>
          </div>
          <p className="audio-lesson-status">{statusText}</p>
          {offline && <p className="audio-lesson-offline">{OFFLINE_SPEECH_NOTICE}</p>}
          {notice && <p className="audio-lesson-skip-notice">{notice}</p>}
          {skipped.length > 0 && (
            <p className="audio-lesson-skipped">有 {skipped.length} 句语音没有准备好，已跳过：{skipped.map((skip) => skip.en).join('、')}</p>
          )}
          <button type="button" className="audio-lesson-end" onClick={onEnd}>提前结束</button>
        </>
      ) : <p className="audio-lesson-empty">{statusText}</p>}
      <audio ref={audioRef} playsInline preload="auto" aria-hidden="true" />
    </section>
  );
}
