import { useCallback, useEffect, useRef, useState } from 'react';
import { Volume2, X } from 'lucide-react';
import { useSpeech } from '../hooks/useSpeech';
import {
  judgePick,
  pickRound,
  pointPrompt,
  POINT_GAME_POOL,
  RECENT_TARGET_LIMIT,
  roundPrompt,
  type PointGameItem,
  type PointRound,
} from '../lib/pointGame';
import type { SpeechSpeed, VoiceId } from '../lib/types';

const NEXT_ROUND_DELAY_MS = 1_600;

interface ListenAndPointProps {
  pool?: PointGameItem[];
  preferredTarget?: PointGameItem | null;
  realtimeActive: boolean;
  configured: boolean;
  voice: VoiceId;
  speed: SpeechSpeed;
  onRealtimeSpeak: (text: string, item: PointGameItem | null) => boolean;
  onExposure: (item: PointGameItem) => void;
  onAttempt: (item: PointGameItem) => void;
  onClose: () => void;
  onRequestClose?: () => void;
}

export function ListenAndPoint({
  pool = POINT_GAME_POOL,
  preferredTarget = null,
  realtimeActive,
  configured,
  voice,
  speed,
  onRealtimeSpeak,
  onExposure,
  onAttempt,
  onClose,
  onRequestClose,
}: ListenAndPointProps) {
  const { speak, stop } = useSpeech();
  const [round, setRound] = useState<PointRound | null>(null);
  const [recentTargets, setRecentTargets] = useState<string[]>([]);
  const [consecutiveMisses, setConsecutiveMisses] = useState(0);
  const [attempts, setAttempts] = useState(0);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [offline, setOffline] = useState(false);
  const advancingRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const say = useCallback(async (text: string, item: PointGameItem | null) => {
    if (realtimeActive && onRealtimeSpeak(text, item)) {
      setOffline(false);
      return;
    }
    try {
      await speak({
        text,
        voice,
        speed,
        configured,
        onPlaybackEnd: item ? () => onExposure(item) : undefined,
      });
      setOffline(!configured);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotAllowedError') return;
      setOffline(true);
    }
  }, [configured, onExposure, onRealtimeSpeak, realtimeActive, speak, speed, voice]);

  const startRound = useCallback((nextRecent: string[]) => {
    const next = pickRound(preferredTarget, pool, nextRecent);
    advancingRef.current = false;
    setRecentTargets(nextRecent);
    setRound(next);
    setAttempts(0);
    setConsecutiveMisses(0);
    setPickedId(null);
    setRevealed(false);
    if (next) void say(roundPrompt(next), next.target);
  }, [pool, preferredTarget, say]);

  useEffect(() => {
    startRound([]);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      stop();
    };
  }, []);

  const handlePick = (option: PointGameItem) => {
    if (!round || advancingRef.current) return;
    const outcome = judgePick(round, option.id);
    const misses = outcome === 'miss' ? consecutiveMisses + 1 : 0;
    const prompt = pointPrompt(round, option.id, misses);
    setAttempts((value) => value + 1);
    setConsecutiveMisses(misses);
    setPickedId(option.id);
    setRevealed(prompt.reveal);
    onAttempt(option);
    void say(prompt.text, round.target);
    if (outcome === 'hit' || prompt.reveal) {
      advancingRef.current = true;
      const nextRecent = [...recentTargets, round.target.id].slice(-RECENT_TARGET_LIMIT);
      timerRef.current = window.setTimeout(() => startRound(nextRecent), NEXT_ROUND_DELAY_MS);
    }
  };

  if (!round) {
    return (
      <section className="point-game" aria-label="听词点图">
        <p className="point-game-empty">现在没有可以点选的图片，稍后再试一次。</p>
        <button type="button" className="point-game-close" onClick={onRequestClose ?? onClose} aria-label="退出听词点图"><X size={17} /></button>
      </section>
    );
  }

  return (
    <section className="point-game" aria-label="听词点图">
      <div className="point-game-topbar">
        <span className="point-game-title"><Volume2 size={15} />听一听，点一点</span>
        <button type="button" className="point-game-close" onClick={onRequestClose ?? onClose} aria-label="退出听词点图"><X size={17} /></button>
      </div>
      <div className="point-game-options">
        {round.options.map((option) => (
          <button
            key={option.id}
            type="button"
            className={`point-option ${pickedId === option.id ? 'is-picked' : ''} ${revealed && option.id === round.target.id ? 'is-revealed' : ''}`}
            onClick={() => handlePick(option)}
            aria-label={option.english}
          >
            <span aria-hidden="true">{option.emoji}</span>
          </button>
        ))}
      </div>
      <p className="point-game-parent">家长：本轮点按 {attempts} 次</p>
      {offline && <p className="point-game-offline">当前为离线朗读</p>}
    </section>
  );
}
