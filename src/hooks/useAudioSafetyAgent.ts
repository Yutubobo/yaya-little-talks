import { useEffect, useRef, useState } from 'react';
import {
  createAudioSafetyState,
  measureAudioFrame,
  processAudioFrame,
  type AudioSafetySignal,
} from '../lib/audioSafety';

interface UseAudioSafetyAgentOptions {
  enabled: boolean;
  stream: MediaStream | null;
  onSignal: (signal: AudioSafetySignal) => void;
}

interface AudioContextWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

// 独立的本机声音守护代理：只读取现有实时麦克风流的音量/频谱统计，不录音、不联网、不参与教学决策。
export function useAudioSafetyAgent({ enabled, stream, onSignal }: UseAudioSafetyAgentOptions) {
  const onSignalRef = useRef(onSignal);
  const [monitoring, setMonitoring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onSignalRef.current = onSignal;
  }, [onSignal]);

  useEffect(() => {
    if (!enabled || !stream || stream.getAudioTracks().length === 0) {
      setMonitoring(false);
      return;
    }
    if (typeof window === 'undefined') return;
    const AudioContextClass = window.AudioContext || (window as AudioContextWindow).webkitAudioContext;
    if (!AudioContextClass) {
      setMonitoring(false);
      setError('当前浏览器不支持本机声音分析，声音守护没有启动。');
      return;
    }

    let context: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let timer: number | null = null;
    let cancelled = false;
    let tracker = createAudioSafetyState();
    try {
      context = new AudioContextClass();
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.4;
      source.connect(analyser);
      const time = new Float32Array(analyser.fftSize);
      const frequency = new Float32Array(analyser.frequencyBinCount);
      const sampleRate = context.sampleRate;
      const tick = () => {
        if (cancelled || !analyser) return;
        try {
          analyser.getFloatTimeDomainData(time);
          analyser.getFloatFrequencyData(frequency);
          const frame = measureAudioFrame({ time, frequency, sampleRate });
          const result = processAudioFrame(tracker, frame, performance.now());
          tracker = result.state;
          if (result.signal) onSignalRef.current(result.signal);
        } catch {
          // 一次采样失败不应打断课堂；持续失败会在 unmount/stop 时释放资源。
        }
      };
      void context.resume().catch(() => undefined);
      tick();
      timer = window.setInterval(tick, 250);
      setError(null);
      setMonitoring(true);
    } catch {
      setMonitoring(false);
      setError('声音守护未能开始分析当前麦克风，请检查浏览器媒体权限。');
    }
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
      try { source?.disconnect(); } catch { /* already disconnected */ }
      try { analyser?.disconnect(); } catch { /* already disconnected */ }
      void context?.close().catch(() => undefined);
      setMonitoring(false);
    };
  }, [enabled, stream]);

  return { monitoring, error };
}
