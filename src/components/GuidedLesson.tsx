import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Check, RotateCcw, SkipForward, Volume2, X } from 'lucide-react';
import { useSpeech } from '../hooks/useSpeech';
import {
  answerGuidedPick,
  createGuidedLessonState,
  getGuidedTarget,
  guidedPrompt,
  summarizeGuidedLesson,
  type GuidedAnswer,
  type GuidedLesson,
  type GuidedLessonEvidence,
  type GuidedLessonState,
  type GuidedLessonSummary,
} from '../lib/guidedLesson';
import type { SpeechSpeed, VoiceId } from '../lib/types';

const FEEDBACK_PAUSE_MS = 1_300;

type GuidedUiPhase = 'example' | 'prompting' | 'awaiting' | 'feedback' | 'finished';

interface GuidedLessonProps {
  lesson: GuidedLesson;
  voice: VoiceId;
  speed: SpeechSpeed;
  configured: boolean;
  replanStrategyId?: string | null;
  onEvidence?: (event: GuidedLessonEvidence) => void;
  onComplete: (summary: GuidedLessonSummary) => void;
  onClose: () => void;
  onRequestClose?: () => void;
  onSkip?: () => void;
}

export function GuidedLesson({ lesson, voice, speed, configured, replanStrategyId, onEvidence, onComplete, onClose, onRequestClose, onSkip }: GuidedLessonProps) {
  const { speak, stop } = useSpeech();
  const [state, setState] = useState<GuidedLessonState>(() => createGuidedLessonState(lesson));
  const [phase, setPhase] = useState<GuidedUiPhase>('prompting');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [revealId, setRevealId] = useState<string | null>(null);
  const [answer, setAnswer] = useState<GuidedAnswer | null>(null);
  const [summary, setSummary] = useState<GuidedLessonSummary | null>(null);
  // 一旦本 decision 已产生终态 outcome（finished/onComplete），即使“再练一次”回到 prompting 也不再显示跳过，
  // 避免 outcome 仍 completed/incomplete 却被标成 parent_skip 的口径冲突（skip 只适用于尚无终态的活动）。
  const [outcomeSettled, setOutcomeSettled] = useState(false);
  const [offline, setOffline] = useState(!configured);
  const tokenRef = useRef(0);
  const nextTimerRef = useRef<number | null>(null);
  const onCompleteRef = useRef(onComplete);
  const onEvidenceRef = useRef(onEvidence);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    onEvidenceRef.current = onEvidence;
  }, [onEvidence]);

  const clearNextTimer = useCallback(() => {
    if (nextTimerRef.current !== null) window.clearTimeout(nextTimerRef.current);
    nextTimerRef.current = null;
  }, []);

  // 百炼合成失败时 useSpeech 会切到设备语音并抛出说明；此时仍等 onPlaybackEnd，避免截断朗读。
  const handleSpeechFailure = useCallback((token: number, onReady: () => void, error: unknown) => {
    if (token !== tokenRef.current) return;
    setOffline(true);
    if (error instanceof Error && error.message.includes('已改用设备自带语音')) return;
    onReady();
  }, []);

  const startPrompt = useCallback((lessonState: GuidedLessonState, repeat = false) => {
    const target = getGuidedTarget(lesson, lessonState.currentTargetId);
    if (!target) {
      setPhase('finished');
      return;
    }
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    clearNextTimer();
    stop();
    setPickedId(null);
    setRevealId(null);
    setAnswer(null);
    setOffline(!configured);
    setPhase('prompting');
    const ready = () => {
      if (token === tokenRef.current) setPhase('awaiting');
    };
    void speak({
      text: guidedPrompt(target),
      voice,
      speed,
      configured,
      onPlaybackEnd: () => {
        if (token === tokenRef.current) onEvidenceRef.current?.({ kind: 'exposure', targetId: target.id });
        ready();
      },
    }).catch((error: unknown) => handleSpeechFailure(token, ready, error));
    if (repeat) clearNextTimer();
  }, [clearNextTimer, configured, handleSpeechFailure, lesson, speak, speed, stop, voice]);

  useEffect(() => {
    const initial = createGuidedLessonState(lesson);
    setState(initial);
    setSummary(null);
    if (replanStrategyId === 'show_visual_example') {
      setPhase('example');
    } else {
      startPrompt(initial);
    }
    return () => {
      tokenRef.current += 1;
      clearNextTimer();
      stop();
    };
    // 只在进入另一本书或重开时启动，避免父组件重渲染打断语音。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lesson.unitId]);

  const restart = () => {
    const fresh = createGuidedLessonState(lesson);
    setState(fresh);
    setSummary(null);
    startPrompt(fresh);
  };

  const beginFromExample = () => {
    // 示范只展示目标词，不产生理解证据；开始后仍需独立点选。
    startPrompt(createGuidedLessonState(lesson));
  };

  const finishFeedback = useCallback((token: number, completed: GuidedAnswer) => {
    if (token !== tokenRef.current) return;
    if (completed.state.phase === 'finished') {
      setPhase('finished');
      setOutcomeSettled(true);
      onCompleteRef.current(completed.summary);
      return;
    }
    startPrompt(completed.state);
  }, [startPrompt]);

  const handlePick = (optionId: string) => {
    if (phase !== 'awaiting' || state.phase !== 'active') return;
    const result = answerGuidedPick(state, optionId, lesson);
    if (!result) return;
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    clearNextTimer();
    stop();
    setState(result.state);
    setPickedId(optionId);
    setRevealId(result.revealed ? result.answeredTargetId : null);
    setAnswer(result);
    setSummary(result.state.phase === 'finished' ? result.summary : null);
    setPhase('feedback');
    onEvidenceRef.current?.({
      kind: 'selection',
      targetId: result.answeredTargetId,
      outcome: result.outcome,
      independent: result.independent,
      supported: result.supported,
      revealed: result.revealed,
    });
    const afterFeedback = () => {
      if (token !== tokenRef.current) return;
      nextTimerRef.current = window.setTimeout(() => {
        nextTimerRef.current = null;
        finishFeedback(token, result);
      }, FEEDBACK_PAUSE_MS);
    };
    void speak({
      text: result.feedback,
      voice,
      speed,
      configured,
      onPlaybackEnd: afterFeedback,
    }).catch((error: unknown) => handleSpeechFailure(token, afterFeedback, error));
  };

  const target = getGuidedTarget(lesson, state.currentTargetId);
  const listening = phase === 'prompting' || phase === 'feedback';
  const readyForNextLesson = summary !== null && summary.independentCount === summary.targetCount;
  const finishedSummary = summary || summarizeGuidedLesson(state, lesson);
  const answeredTarget = answer ? getGuidedTarget(lesson, answer.answeredTargetId) : null;

  return (
    <section className="guided-lesson" aria-label="导学小课堂">
      <div className="guided-lesson-topbar">
        <span className="guided-lesson-title"><BookOpen size={15} />{lesson.title}</span>
        <span className="guided-lesson-count">已走完 {Math.min(finishedSummary.independentCount + finishedSummary.supportedCount, lesson.targets.length)} / {lesson.targets.length} 个目标词</span>
        {onSkip && phase !== 'finished' && !outcomeSettled && <button type="button" className="guided-lesson-skip" onClick={onSkip} aria-label="跳过当前活动"><SkipForward size={15} /><span>跳过</span></button>}
        <button type="button" className="guided-lesson-close" onClick={onRequestClose ?? onClose} aria-label="退出导学小课堂"><X size={17} /></button>
      </div>

      {phase === 'example' ? (
        <div className="guided-lesson-result guided-lesson-example" role="region" aria-label="先看示范">
          <span className="guided-lesson-kicker">上一次还没有全部独立找对</span>
          <h2>先看一遍，再自己找</h2>
          <p>先看一遍目标词示范（开始后再听提示）；之后独立点对才算理解证据，提示后的命中仍只算部分，不代表掌握。</p>
          <ul>
            {lesson.targets.map((item) => (
              <li key={item.id}>
                <span aria-hidden="true">{item.option.emoji}</span>
                <strong>{item.option.english}</strong>
                <small>{item.modelEn} · {item.modelZh}</small>
              </li>
            ))}
          </ul>
          <button type="button" className="guided-lesson-primary" onClick={beginFromExample}>看好了，开始练习</button>
          <p className="guided-lesson-disclaimer">这只是示范，不会增加掌握证据；不催促孩子，可以随时退出。</p>
        </div>
      ) : phase === 'finished' ? (
        <div className="guided-lesson-result" role="status">
          <span className="guided-lesson-medal" aria-hidden="true">🌱</span>
          <h2>All done!</h2>
          <p>本课的三项目标词都听、点、看过了。这次观察到的事实是：</p>
          <ul>
            {lesson.targets.map((item) => (
              <li key={item.id}><span aria-hidden="true">{item.option.emoji}</span><strong>{item.option.english}</strong><small>{state.stats[item.id]?.independentHit ? '自己点对' : '在提示下点对'}</small></li>
            ))}
          </ul>
          <p className="guided-lesson-fact">独立找对 <strong>{finishedSummary.independentCount} / {finishedSummary.targetCount}</strong> 个目标词，共点按 {finishedSummary.totalAttempts} 次。</p>
          <p className="guided-lesson-disclaimer">这只表示本次点选的表现，不代表已经掌握、会说或发音正确。{readyForNextLesson ? '本次全部独立点对，已记入本课活动进度。' : '本次还没全部独立点对，下次会再练这一课。'}</p>
          <div className="guided-lesson-result-actions">
            <button type="button" className="guided-lesson-secondary" onClick={restart}><RotateCcw size={18} />再练一次</button>
            <button type="button" className="guided-lesson-primary" onClick={onClose}><Check size={18} />完成</button>
          </div>
        </div>
      ) : (
        <>
          <div className="guided-lesson-intro">
            <span className="guided-lesson-kicker">听一听 · 找一找 · 说一说</span>
            <p>{target ? target.modelZh : '准备好小耳朵，和芽芽一起找一找。'}</p>
          </div>

          <div className={`guided-lesson-options ${listening ? 'is-listening' : ''}`} aria-label="点出听到的内容">
            {lesson.targets.map((item) => {
              const selected = pickedId === item.id;
              const correct = phase === 'feedback' && answer?.outcome === 'hit' && selected;
              const revealed = phase === 'feedback' && revealId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`guided-option ${selected ? 'is-picked' : ''} ${correct || revealed ? 'is-correct' : ''}`}
                  aria-label={item.option.english}
                  aria-pressed={selected}
                  disabled={phase !== 'awaiting'}
                  onClick={() => handlePick(item.id)}
                >
                  <span aria-hidden="true">{item.option.emoji}</span>
                </button>
              );
            })}
          </div>

          <div className="guided-lesson-feedback" role="status" aria-live="polite">
            {phase === 'prompting' && <p><Volume2 size={17} />听一听，芽芽在说什么…</p>}
            {phase === 'awaiting' && <p><Volume2 size={17} />听完后，点出你听到的图。</p>}
            {phase === 'feedback' && answer && (
              <>
                <p>{answer.feedback}</p>
                <small>
                  {answer.outcome === 'hit'
                    ? answer.supported ? '找到了，等会儿再自己试一次。' : '自己点对了！'
                    : answer.revealed ? `答案是 ${answeredTarget?.option.english}，等会儿再试一次。` : '再看看，听一遍提示。'}
                </small>
              </>
            )}
          </div>

          <div className="guided-lesson-actions">
            <button
              type="button"
              className="guided-lesson-secondary"
              onClick={() => startPrompt(state, true)}
              disabled={phase !== 'awaiting'}
            >
              <RotateCcw size={17} />再听一遍
            </button>
            <details className="guided-lesson-parent-hint">
              <summary>家长可看</summary>
              <span>{target ? guidedPrompt(target) : ''}</span>
            </details>
          </div>
          <p className="guided-lesson-note">请陪孩子一起点选。这里只记录本次听辨与点选，不评价发音或长期掌握。{offline ? ' 当前为设备语音。' : ''}</p>
        </>
      )}
    </section>
  );
}
