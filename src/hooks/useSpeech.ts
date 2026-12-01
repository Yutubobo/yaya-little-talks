import { useCallback, useEffect, useRef, useState } from 'react';
import type { SpeechSpeed, VoiceId } from '../lib/types';
import { SPEEDS } from '../lib/data';
import { apiUrl } from '../lib/api';

interface SpeakOptions {
  text: string;
  voice: VoiceId;
  speed: SpeechSpeed;
  configured: boolean;
  onPlaybackChange?: (playing: boolean) => void;
}

export function useSpeech() {
  const [speaking, setSpeaking] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playbackCallbackRef = useRef<((playing: boolean) => void) | undefined>(undefined);

  const stop = useCallback(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    window.speechSynthesis?.cancel();
    playbackCallbackRef.current?.(false);
    playbackCallbackRef.current = undefined;
    setSpeaking(false);
  }, []);

  useEffect(() => stop, [stop]);

  const browserSpeak = useCallback((text: string, speed: SpeechSpeed, onPlaybackChange?: (playing: boolean) => void) => {
    if (!('speechSynthesis' in window)) throw new Error('当前设备暂不支持语音播放。');
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'zh-CN';
    utterance.rate = SPEEDS.find((item) => item.id === speed)?.rate ?? 0.82;
    utterance.pitch = 1.04;
    const chineseVoice = window.speechSynthesis.getVoices().find((voice) => voice.lang.startsWith('zh'));
    if (chineseVoice) utterance.voice = chineseVoice;
    utterance.onstart = () => {
      setSpeaking(true);
      onPlaybackChange?.(true);
    };
    utterance.onend = utterance.onerror = () => {
      setSpeaking(false);
      onPlaybackChange?.(false);
    };
    window.speechSynthesis.speak(utterance);
  }, []);

  const speak = useCallback(async ({ text, voice, speed, configured, onPlaybackChange }: SpeakOptions) => {
    stop();
    playbackCallbackRef.current = onPlaybackChange;
    if (!configured) {
      browserSpeak(text, speed, onPlaybackChange);
      return;
    }

    try {
      const response = await fetch(apiUrl('/speak'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(data?.error || '点读语音暂时没有准备好。');
      }
      const data = await response.json() as { audioUrl: string };
      const audio = new Audio(data.audioUrl);
      audioRef.current = audio;
      audio.playbackRate = SPEEDS.find((item) => item.id === speed)?.rate ?? 0.82;
      audio.preload = 'auto';
      audio.onplay = () => {
        setSpeaking(true);
        onPlaybackChange?.(true);
      };
      audio.onended = audio.onerror = () => {
        setSpeaking(false);
        onPlaybackChange?.(false);
      };
      await audio.play();
    } catch (error) {
      onPlaybackChange?.(false);
      setSpeaking(false);
      if (error instanceof DOMException && error.name === 'NotAllowedError') throw error;
      browserSpeak(text, speed, onPlaybackChange);
      throw new Error('百炼点读暂时不可用，已改用设备自带语音。');
    }
  }, [browserSpeak, stop]);

  return { speak, stop, speaking };
}
