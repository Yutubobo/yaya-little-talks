import { useCallback, useEffect, useRef, useState } from 'react';
import { LocalCryDetector, extractAudioFeatures, type CryDetectionModel } from '../lib/cryDetection';
import type { NewQueuedRecording } from '../lib/recordingQueue';
import { SpriteClipRecorder } from '../lib/spriteClipRecorder';
import type { SpriteConsent } from '../lib/spritePrivacy';

interface WakeLockSentinelLike {
  release(): Promise<void>;
  onrelease: (() => void) | null;
}

interface BabySpriteOptions {
  onClip: (clip: NewQueuedRecording) => Promise<void>;
  onInterrupted: () => void;
  detector?: CryDetectionModel;
}

function localDate(now: Date) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function useBabySprite(options: BabySpriteOptions) {
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [status, setStatus] = useState('默认关闭，不会请求麦克风权限。');
  const [error, setError] = useState('');
  const callbacksRef = useRef(options);
  callbacksRef.current = options;
  const generationRef = useRef(0);
  const activeRef = useRef(false);
  const startingRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const recorderRef = useRef<SpriteClipRecorder | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const frameTimerRef = useRef<number | null>(null);
  const writesRef = useRef(new Set<Promise<void>>());

  const halt = useCallback((reason: 'manual' | 'hidden' | 'wakeLock' | 'track') => {
    const wasActive = activeRef.current;
    generationRef.current += 1;
    activeRef.current = false;
    startingRef.current = false;
    if (frameTimerRef.current !== null) window.clearTimeout(frameTimerRef.current);
    frameTimerRef.current = null;
    recorderRef.current?.dispose();
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    streamRef.current = null;
    if (contextRef.current) void contextRef.current.close().catch(() => undefined);
    contextRef.current = null;
    if (wakeLockRef.current) {
      wakeLockRef.current.onrelease = null;
      void wakeLockRef.current.release().catch(() => undefined);
    }
    wakeLockRef.current = null;
    setActive(false);
    setStarting(false);
    if (reason !== 'manual' && wasActive) {
      callbacksRef.current.onInterrupted();
      setStatus(reason === 'hidden' ? '监控中断：页面已隐藏或锁屏，采集已停止。回到前台后需由家长重新开启。' : '监控中断：屏幕常亮或麦克风已失效，采集已停止。');
    } else {
      setStatus('已关闭，不会继续采集。');
    }
  }, []);

  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState === 'hidden' && (activeRef.current || startingRef.current)) halt('hidden');
    };
    const pageHide = () => {
      if (activeRef.current || startingRef.current) halt('hidden');
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pageHide);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pageHide);
      halt('manual');
    };
  }, [halt]);

  const start = useCallback(async (consent: SpriteConsent) => {
    if (activeRef.current || startingRef.current) return;
    const generation = ++generationRef.current;
    startingRef.current = true;
    setStarting(true);
    setError('');
    setStatus('正在请求屏幕常亮和麦克风权限…');
    let wakeLock: WakeLockSentinelLike | null = null;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let recorder: SpriteClipRecorder | null = null;
    try {
      if (document.visibilityState !== 'visible') throw new Error('请先回到前台，再开启萌宝精灵。');
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('请通过 HTTPS 使用支持麦克风的新版浏览器。');
      const wakeLockNavigator = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } };
      if (!wakeLockNavigator.wakeLock) throw new Error('当前浏览器不支持屏幕常亮，因此不能开启；请使用支持 Wake Lock 的前台浏览器。');
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        void Notification.requestPermission().catch(() => undefined);
      }
      wakeLock = await wakeLockNavigator.wakeLock.request('screen');
      if (generation !== generationRef.current || document.visibilityState !== 'visible') throw new DOMException('页面已离开前台。', 'AbortError');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      });
      if (generation !== generationRef.current || document.visibilityState !== 'visible') throw new DOMException('页面已离开前台。', 'AbortError');
      context = new AudioContext();
      await context.resume();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.2;
      const source = context.createMediaStreamSource(stream);
      source.connect(analyser);
      const sessionId = `sprite_${Date.now().toString(36)}`;
      recorder = new SpriteClipRecorder({
        stream,
        sessionId,
        date: localDate(new Date()),
        consent,
        onClip: (clip) => {
          const write = callbacksRef.current.onClip(clip).finally(() => {
            if (activeRef.current) setStatus('前台聆听中；只有再次粗判为疑似哭声时才保存随后 10 秒。');
          });
          writesRef.current.add(write);
          void write.then(() => writesRef.current.delete(write), () => writesRef.current.delete(write));
          return write;
        },
        onError: setError,
      });
      recorder.prepare();
      if (generation !== generationRef.current || document.visibilityState !== 'visible') throw new DOMException('页面已离开前台。', 'AbortError');
      streamRef.current = stream;
      contextRef.current = context;
      recorderRef.current = recorder;
      wakeLockRef.current = wakeLock;
      activeRef.current = true;
      startingRef.current = false;
      setActive(true);
      setStarting(false);
      setStatus('前台聆听中；只有粗判为疑似哭声时才保存随后 10 秒。');
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) audioTrack.onended = () => {
        if (generation === generationRef.current) halt('track');
      };
      wakeLock.onrelease = () => {
        if (generation === generationRef.current) halt('wakeLock');
      };
      const detector = options.detector || new LocalCryDetector();
      const timeDomain = new Float32Array(analyser.fftSize);
      const frequencies = new Uint8Array(analyser.frequencyBinCount);
      const frame = () => {
        if (generation !== generationRef.current || !activeRef.current) return;
        if (document.visibilityState !== 'visible') {
          halt('hidden');
          return;
        }
        analyser.getFloatTimeDomainData(timeDomain);
        analyser.getByteFrequencyData(frequencies);
        const features = extractAudioFeatures(timeDomain, frequencies, context?.sampleRate || 48000);
        if (detector.observe(features, Date.now()) && recorder?.trigger() !== null) {
          setStatus('检测到疑似哭声，正在录制触发后的 10 秒；这只是粗判，可能误报或漏报。');
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState === 'visible') {
            try {
              new Notification('萌宝精灵：检测到疑似哭声', { body: '正在保存触发后的 10 秒片段。请家长自行查看，本提醒不能替代看护。', tag: `sprite-${Date.now()}` });
            } catch {
              // 系统通知不可用时仍保留家长时间线。
            }
          }
        }
        frameTimerRef.current = window.setTimeout(frame, 100);
      };
      frame();
    } catch (cause) {
      recorder?.dispose();
      stream?.getTracks().forEach((track) => track.stop());
      if (context) void context.close().catch(() => undefined);
      if (wakeLock) void wakeLock.release().catch(() => undefined);
      if (generation === generationRef.current) {
        activeRef.current = false;
        startingRef.current = false;
        setActive(false);
        setStarting(false);
        setStatus('未能开启，当前没有采集。');
        if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError(cause instanceof Error ? cause.message : '开启失败，请检查浏览器权限。');
      }
    }
  }, [halt, options.detector]);

  const stop = useCallback(() => halt('manual'), [halt]);
  const settle = useCallback(async () => {
    await Promise.all([...writesRef.current]);
  }, []);

  return { active, starting, status, error, start, stop, settle };
}
