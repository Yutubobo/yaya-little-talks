import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Check, RotateCcw, SkipForward, Volume2, X } from 'lucide-react';
import { useSpeech } from '../hooks/useSpeech';
import { BOOK_SESSION_LIMIT_MS } from '../lib/books';
import type { GuidedLessonSummary } from '../lib/guidedLesson';
import {
  answerGuidedReading,
  createGuidedReadingState,
  type GuidedReadingAnswer,
  type GuidedReadingScript,
  type GuidedReadingState,
  type GuidedReadingTask,
} from '../lib/guidedReading';
import type { SpeechSpeed, VoiceId } from '../lib/types';

const FEEDBACK_PAUSE_MS = 1_500;
const WRAP_UP_MS = 4000;
const GOODBYE = 'Bye-bye!';

type GuidedBookPhase = 'reading' | 'asking' | 'awaiting' | 'feedback' | 'finished' | 'wrapping';

export interface GuidedBookEvidence {
  kind: 'exposure' | 'selection';
  targetId: string;
  outcome?: 'hit' | 'miss';
  independent?: boolean;
  supported?: boolean;
  revealed?: boolean;
}

interface GuidedBookReaderProps {
  script: GuidedReadingScript;
  voice: VoiceId;
  speed: SpeechSpeed;
  configured: boolean;
  onSwitchFree?: () => void;
  onEvidence?: (event: GuidedBookEvidence) => void;
  onComplete?: (summary: GuidedLessonSummary) => void;
  onClose: () => void;
  onRequestClose?: () => void;
  onSkip?: () => void;
}

function formatLeft(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function taskTarget(task: GuidedReadingTask): string {
  return `${task.book.slug}:${task.prompt.pageIndex}`;
}

export function GuidedBookReader({ script, voice, speed, configured, onSwitchFree, onEvidence, onComplete, onClose, onRequestClose, onSkip }: GuidedBookReaderProps) {
  const { speak, stop } = useSpeech();
  const [state, setState] = useState<GuidedReadingState>(() => createGuidedReadingState(script));
  const [phase, setPhase] = useState<GuidedBookPhase>('reading');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [revealId, setRevealId] = useState<string | null>(null);
  const [answer, setAnswer] = useState<GuidedReadingAnswer | null>(null);
  const [summary, setSummary] = useState<GuidedLessonSummary | null>(null);
  // 终态 outcome 已产生后（含“再读一次”重新进入任务）不再显示跳过：completed/incomplete 不能降级成 parent_skip。
  const [outcomeSettled, setOutcomeSettled] = useState(false);
  const [offline, setOffline] = useState(!configured);
  const [sessionLeftMs, setSessionLeftMs] = useState(BOOK_SESSION_LIMIT_MS);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const tokenRef = useRef(0);
  const nextTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const doneRef = useRef(false);
  const onEvidenceRef = useRef(onEvidence);
  const onCompleteRef = useRef(onComplete);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onEvidenceRef.current = onEvidence;
    onCompleteRef.current = onComplete;
    onCloseRef.current = onClose;
  }, [onClose, onComplete, onEvidence]);

  useEffect(() => {
    doneRef.current = phase === 'finished' || phase === 'wrapping';
  }, [phase]);

  const clearNextTimer = useCallback(() => {
    if (nextTimerRef.current !== null) window.clearTimeout(nextTimerRef.current);
    nextTimerRef.current = null;
  }, []);

  const handleSpeechFailure = useCallback((token: number, onReady: () => void, error: unknown) => {
    if (token !== tokenRef.current) return;
    setOffline(true);
    // useSpeech 切到设备语音时还会回调 onPlaybackEnd，不能在此提前开始下一步。
    if (error instanceof Error && error.message.includes('已改用设备自带语音')) return;
    onReady();
  }, []);

  const askTask = useCallback((task: GuidedReadingTask, token: number) => {
    if (token !== tokenRef.current) return;
    setPhase('asking');
    const ready = () => {
      if (token === tokenRef.current) setPhase('awaiting');
    };
    void speak({
      text: task.prompt.promptEn,
      voice,
      speed,
      configured,
      onPlaybackEnd: ready,
    }).catch((error: unknown) => handleSpeechFailure(token, ready, error));
  }, [configured, handleSpeechFailure, speak, speed, voice]);

  const startTask = useCallback((readingState: GuidedReadingState) => {
    const task = script.tasks.find((item) => item.index === readingState.currentIndex);
    if (!task) {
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
    setPhase('reading');
    const readDone = () => {
      if (token !== tokenRef.current) return;
      onEvidenceRef.current?.({ kind: 'exposure', targetId: taskTarget(task) });
      askTask(task, token);
    };
    void speak({
      text: task.page.en,
      voice,
      speed,
      configured,
      onPlaybackEnd: readDone,
    }).catch((error: unknown) => handleSpeechFailure(token, readDone, error));
  }, [askTask, clearNextTimer, configured, handleSpeechFailure, script.tasks, speak, speed, stop, voice]);

  const restart = () => {
    const fresh = createGuidedReadingState(script);
    setState(fresh);
    setSummary(null);
    setSessionLeftMs(BOOK_SESSION_LIMIT_MS);
    setSessionEpoch((value) => value + 1);
    startTask(fresh);
  };

  useEffect(() => {
    const initial = createGuidedReadingState(script);
    setState(initial);
    startTask(initial);
    return () => {
      tokenRef.current += 1;
      clearNextTimer();
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      stop();
    };
    // 脚本和会话入口不变时，不因父组件重渲染打断朗读。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [script.activityKey]);

  const wrapUp = useCallback(() => {
    tokenRef.current += 1;
    clearNextTimer();
    stop();
    setPhase('wrapping');
    setPickedId(null);
    setRevealId(null);
    setAnswer(null);
    void speak({ text: GOODBYE, voice, speed, configured }).catch(() => undefined);
    closeTimerRef.current = window.setTimeout(() => onCloseRef.current(), WRAP_UP_MS);
  }, [clearNextTimer, configured, speak, speed, stop, voice]);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const left = BOOK_SESSION_LIMIT_MS - (Date.now() - startedAt);
      setSessionLeftMs(Math.max(0, left));
      if (left <= 0 && !doneRef.current) wrapUp();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sessionEpoch, wrapUp]);

  const finishFeedback = useCallback((token: number, completed: GuidedReadingAnswer) => {
    if (token !== tokenRef.current) return;
    if (completed.state.phase === 'finished') {
      setPhase('finished');
      setOutcomeSettled(true);
      setSummary(completed.summary);
      onCompleteRef.current?.(completed.summary);
      return;
    }
    startTask(completed.state);
  }, [startTask]);

  const handlePick = (choiceId: string) => {
    const task = script.tasks.find((item) => item.index === state.currentIndex);
    if (!task || phase !== 'awaiting' || state.phase !== 'active') return;
    const result = answerGuidedReading(state, choiceId, script);
    if (!result) return;
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    clearNextTimer();
    stop();
    setState(result.state);
    setPickedId(choiceId);
    setRevealId(result.revealed ? task.prompt.correctChoiceId : null);
    setAnswer(result);
    setPhase('feedback');
    onEvidenceRef.current?.({
      kind: 'selection',
      targetId: taskTarget(task),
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

  const task = script.tasks.find((item) => item.index === state.currentIndex) || null;
  const finishedSummary = summary || {
    unitId: script.activityKey,
    targetCount: script.tasks.length,
    independentCount: 0,
    supportedCount: 0,
    totalAttempts: state.totalAttempts,
    finished: state.phase === 'finished',
  };

  return (
    <section className="book-reader guided-book-reader" aria-label="绘本引导共读">
      <div className="book-reader-topbar">
        <span className="book-reader-title"><BookOpen size={15} />{script.title}</span>
        <span className="book-reader-mode-label">引导共读</span>
        {onSwitchFree && <button type="button" className="book-mode-switch" onClick={onSwitchFree}>自由翻读</button>}
        <span className="book-reader-clock" aria-label="剩余时间">{formatLeft(sessionLeftMs)}</span>
        {onSkip && phase !== 'finished' && phase !== 'wrapping' && !outcomeSettled && <button type="button" className="book-reader-skip" onClick={onSkip} aria-label="跳过当前活动"><SkipForward size={15} /><span>跳过</span></button>}
        <button type="button" className="book-reader-close" onClick={onRequestClose ?? onClose} aria-label="退出绘本"><X size={17} /></button>
      </div>

      {phase === 'finished' ? (
        <div className="guided-lesson-result" role="status">
          <span className="guided-lesson-medal" aria-hidden="true">📖</span>
          <h2>All done!</h2>
          <p>这本绘本的共读任务都走完了。这次观察到的事实是：</p>
          <ul>
            {script.tasks.map((item) => {
              const itemStats = state.stats[item.index];
              return (
                <li key={`${item.book.slug}:${item.prompt.pageIndex}`}>
                  <span aria-hidden="true">{item.prompt.choices.find((choice) => choice.id === item.prompt.correctChoiceId)?.emoji || '📄'}</span>
                  <strong>{item.book.title} · 第 {item.prompt.pageIndex + 1} 页</strong>
                  <small>{itemStats?.independentHit ? '自己找到' : '在提示下找到'}</small>
                </li>
              );
            })}
          </ul>
          <p className="guided-lesson-fact">自己找到 <strong>{finishedSummary.independentCount} / {finishedSummary.targetCount}</strong> 个任务，共点按 {finishedSummary.totalAttempts} 次。</p>
          <p className="guided-lesson-disclaimer">这只表示本次共读的点选表现，不代表已经掌握、会说、读懂整本书或发音正确。</p>
          <div className="guided-lesson-result-actions">
            <button type="button" className="guided-lesson-secondary" onClick={restart}><RotateCcw size={18} />再读一次</button>
            {onSwitchFree && <button type="button" className="guided-lesson-secondary" onClick={onSwitchFree}>自由翻读</button>}
            <button type="button" className="guided-lesson-primary" onClick={onClose}><Check size={18} />完成</button>
          </div>
        </div>
      ) : task ? (
        <>
          <figure className="book-reader-page">
            <img src={task.page.image} alt={`${task.book.title} 第 ${task.prompt.pageIndex + 1} 页`} />
            <figcaption>
              <strong>{task.page.en}</strong>
              <span>{task.page.zh}</span>
            </figcaption>
          </figure>

          <div className="reading-prompt">
            <span className="guided-lesson-kicker">听一听 · 想一想 · 点一点</span>
            <p>{phase === 'reading' ? '先听芽芽读这一页…' : phase === 'asking' ? <><Volume2 size={17} />听问题…</> : task.prompt.promptZh}</p>
            {phase === 'feedback' && answer && <small>{answer.feedback}</small>}
          </div>

          <div className="reading-choices" aria-label="共读选项">
            {task.prompt.choices.map((choice) => {
              const selected = pickedId === choice.id;
              const correct = phase === 'feedback' && (answer?.outcome === 'hit' || answer?.revealed) && (answer?.outcome === 'hit' ? selected : revealId === choice.id);
              return (
                <button
                  key={choice.id}
                  type="button"
                  className={`reading-choice ${selected ? 'is-picked' : ''} ${correct ? 'is-correct' : ''}`}
                  aria-label={choice.labelEn}
                  disabled={phase !== 'awaiting'}
                  onClick={() => handlePick(choice.id)}
                >
                  <span aria-hidden="true">{choice.emoji || choice.labelEn.slice(0, 2)}</span>
                  <small>{choice.labelEn}</small>
                </button>
              );
            })}
          </div>

          <div className="reading-guided-actions">
            {onSwitchFree && <button type="button" className="guided-lesson-secondary" onClick={onSwitchFree}>先自由翻读</button>}
            <details className="guided-lesson-parent-hint">
              <summary>家长可看</summary>
              <span>{task.prompt.promptEn}</span>
            </details>
          </div>
          <p className="guided-lesson-note">请陪孩子一起看图、听问题和点选；这里只记录本次共读，不评价发音或阅读能力。{offline ? ' 当前为设备语音。' : ''}</p>
        </>
      ) : (
        <p className="book-reader-empty">这本绘本还没有可用的引导共读脚本。</p>
      )}

      <footer className="book-reader-credit">
        <img className="book-reader-logo" src="/books/book-dash-logo.svg" alt="Book Dash" />
        <p>{task?.book.attribution || script.tasks[0]?.book.attribution}</p>
        <p className="book-reader-links">
          <a href={task?.book.source || script.tasks[0]?.book.source} target="_blank" rel="noreferrer">bookdash.org</a>
          <a href={task?.book.licenseUrl || script.tasks[0]?.book.licenseUrl} target="_blank" rel="noreferrer">{task?.book.license || script.tasks[0]?.book.license}</a>
        </p>
      </footer>
    </section>
  );
}
