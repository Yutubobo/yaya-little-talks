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
  const generationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const playbackCallbackRef = useRef<((playing: boolean) => void) | undefined>(undefined);
  const activeKeyRef = useRef('');
  const activePromiseRef = useRef<Promise<void> | null>(null);
  const speakingRef = useRef(false);

  const finish = useCallback((generation: number) => {
    if (generation !== generationRef.current) return;
    audioRef.current = null;
    utteranceRef.current = null;
    activeKeyRef.current = '';
    activePromiseRef.current = null;
    speakingRef.current = false;
    setSpeaking(false);
    playbackCallbackRef.current?.(false);
    playbackCallbackRef.current = undefined;
  }, []);

  const stop = useCallback(() => {
    generationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (audioRef.current) {
      audioRef.current.onplay = null;
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (utteranceRef.current) {
      utteranceRef.current.onstart = null;
      utteranceRef.current.onend = null;
      utteranceRef.current.onerror = null;
      utteranceRef.current = null;
    }
    window.speechSynthesis?.cancel();
    activeKeyRef.current = '';
    activePromiseRef.current = null;
    speakingRef.current = false;
    playbackCallbackRef.current?.(false);
    playbackCallbackRef.current = undefined;
    setSpeaking(false);
  }, []);

  useEffect(() => stop, [stop]);

  const browserSpeak = useCallback((generation: number, text: string, speed: SpeechSpeed, onPlaybackChange?: (playing: boolean) => void) => {
    if (!('speechSynthesis' in window)) throw new Error('当前设备暂不支持语音播放。');
    if (generation !== generationRef.current) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utteranceRef.current = utterance;
    utterance.lang = 'zh-CN';
    utterance.rate = SPEEDS.find((item) => item.id === speed)?.rate ?? 0.82;
    utterance.pitch = 1.04;
    const chineseVoice = window.speechSynthesis.getVoices().find((voice) => voice.lang.startsWith('zh'));
    if (chineseVoice) utterance.voice = chineseVoice;
    utterance.onstart = () => {
      if (generation !== generationRef.current || utteranceRef.current !== utterance) return;
      speakingRef.current = true;
      setSpeaking(true);
      onPlaybackChange?.(true);
    };
    utterance.onend = utterance.onerror = () => {
      if (utteranceRef.current !== utterance) return;
      finish(generation);
    };
    window.speechSynthesis.speak(utterance);
  }, [finish]);

  const speak = useCallback(({ text, voice, speed, configured, onPlaybackChange }: SpeakOptions): Promise<void> => {
    const key = JSON.stringify([text, voice, speed, configured]);
    if (activeKeyRef.current === key && (activePromiseRef.current || speakingRef.current)) {
      return activePromiseRef.current || Promise.resolve();
    }

    stop();
    const generation = generationRef.current;
    activeKeyRef.current = key;
    playbackCallbackRef.current = onPlaybackChange;

    if (!configured) {
      const promise = (async () => {
        try {
          browserSpeak(generation, text, speed, onPlaybackChange);
        } catch (error) {
          finish(generation);
          throw error;
        } finally {
          if (generation === generationRef.current) activePromiseRef.current = null;
        }
      })();
      activePromiseRef.current = promise;
      return promise;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    const promise = (async () => {
      try {
        const response = await fetch(apiUrl('/speak'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice }),
          signal: controller.signal,
        });
        if (generation !== generationRef.current) return;
        if (!response.ok) {
          const data = await response.json().catch(() => null) as { error?: string } | null;
          throw new Error(data?.error || '点读语音暂时没有准备好。');
        }
        const data = await response.json() as { audioUrl: string };
        if (generation !== generationRef.current) return;
        const audio = new Audio(data.audioUrl);
        audioRef.current = audio;
        audio.playbackRate = SPEEDS.find((item) => item.id === speed)?.rate ?? 0.82;
        audio.preload = 'auto';
        audio.onplay = () => {
          if (generation !== generationRef.current || audioRef.current !== audio) return;
          speakingRef.current = true;
          setSpeaking(true);
          onPlaybackChange?.(true);
        };
        audio.onended = audio.onerror = () => {
          if (audioRef.current !== audio) return;
          finish(generation);
        };
        if (generation !== generationRef.current || audioRef.current !== audio) return;
        await audio.play();
      } catch (error) {
        if (generation !== generationRef.current || (error instanceof DOMException && error.name === 'AbortError')) return;
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          finish(generation);
          throw error;
        }
        speakingRef.current = false;
        setSpeaking(false);
        onPlaybackChange?.(false);
        browserSpeak(generation, text, speed, onPlaybackChange);
        throw new Error('百炼点读暂时不可用，已改用设备自带语音。');
      } finally {
        if (generation === generationRef.current) activePromiseRef.current = null;
      }
    })();
    activePromiseRef.current = promise;
    return promise;
  }, [browserSpeak, finish, stop]);

  return { speak, stop, speaking };
}
