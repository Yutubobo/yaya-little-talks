import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronRight, RotateCcw, Users, X } from 'lucide-react';
import { useSpeech } from '../hooks/useSpeech';
import { BOOK_PAGE_PAUSE_MS, BOOK_SESSION_LIMIT_MS, type BookEntry, type BookPage } from '../lib/books';
import type { SpeechSpeed, VoiceId } from '../lib/types';
import type { GuidedReadingScript } from '../lib/guidedReading';
import type { GuidedLessonSummary } from '../lib/guidedLesson';
import { GuidedBookReader, type GuidedBookEvidence } from './GuidedBookReader';

const WRAP_UP_MS = 4000;
const TICK_MS = 250;
const GOODBYE = 'Bye-bye!';

type BookPhase = 'reading' | 'pausing' | 'ready' | 'wrapping';

interface BookReaderProps {
  book: BookEntry;
  pages: readonly BookPage[];
  startIndex?: number;
  voice: VoiceId;
  speed: SpeechSpeed;
  configured: boolean;
  guidedScript?: GuidedReadingScript | null;
  initialMode?: 'free' | 'guided';
  onGuidedEvidence?: (event: GuidedBookEvidence) => void;
  onGuidedComplete?: (summary: GuidedLessonSummary) => void;
  onGuidedStart?: () => boolean | void;
  onGuidedExit?: () => void | boolean;
  onGuidedSkip?: () => void;
  onFreePageExposure?: (targetId: string) => void;
  onClose: () => void;
  onRequestClose?: () => void;
}

function formatLeft(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function FreeBookReader({ book, pages, startIndex = 0, voice, speed, configured, onClose, onRequestClose, onSwitchToGuided, onFreePageExposure }: BookReaderProps & { onSwitchToGuided?: () => void }) {
  const { speak, stop } = useSpeech();
  const [pageIndex, setPageIndex] = useState(() => Math.min(Math.max(startIndex, 0), Math.max(pages.length - 1, 0)));
  const [phase, setPhase] = useState<BookPhase>('reading');
  const [pauseLeftMs, setPauseLeftMs] = useState(BOOK_PAGE_PAUSE_MS);
  const [sessionLeftMs, setSessionLeftMs] = useState(BOOK_SESSION_LIMIT_MS);
  const [offline, setOffline] = useState(false);
  const tokenRef = useRef(0);
  const pauseEndsAtRef = useRef(0);
  const pauseTimerRef = useRef<number | null>(null);
  const wrapTimerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  const onFreePageExposureRef = useRef(onFreePageExposure);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    onFreePageExposureRef.current = onFreePageExposure;
  }, [onFreePageExposure]);

  const clearPause = useCallback(() => {
    if (pauseTimerRef.current) window.clearTimeout(pauseTimerRef.current);
    pauseTimerRef.current = null;
  }, []);

  // 读完停 4 秒再允许翻页；翻页始终由家长或孩子点。
  const beginPause = useCallback((token: number) => {
    clearPause();
    pauseEndsAtRef.current = Date.now() + BOOK_PAGE_PAUSE_MS;
    setPauseLeftMs(BOOK_PAGE_PAUSE_MS);
    setPhase('pausing');
    pauseTimerRef.current = window.setTimeout(() => {
      if (token !== tokenRef.current) return;
      pauseTimerRef.current = null;
      setPauseLeftMs(0);
      setPhase('ready');
    }, BOOK_PAGE_PAUSE_MS);
  }, [clearPause]);

  const readPage = useCallback((page: BookPage) => {
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    clearPause();
    stop();
    setPhase('reading');
    void speak({
      text: page.en,
      voice,
      speed,
      configured,
      onPlaybackEnd: () => {
        if (token !== tokenRef.current) return;
        setOffline(!configured);
        onFreePageExposureRef.current?.(page.image);
        beginPause(token);
      },
    }).catch(() => {
      if (token !== tokenRef.current) return;
      setOffline(true);
      beginPause(token);
    });
  }, [beginPause, clearPause, configured, speak, speed, stop, voice]);

  const wrapUp = useCallback(() => {
    tokenRef.current += 1;
    clearPause();
    stop();
    setPhase('wrapping');
    void speak({ text: GOODBYE, voice, speed, configured }).catch(() => undefined);
    wrapTimerRef.current = window.setTimeout(() => onCloseRef.current(), WRAP_UP_MS);
  }, [clearPause, configured, speak, speed, stop, voice]);

  const page = pages[pageIndex];
  // 只按页内容重读，避免父组件每次渲染传入新数组时反复朗读。
  const pageKey = page ? `${page.image}|${page.en}` : '';

  useEffect(() => {
    const target = pages[pageIndex];
    if (!target) return;
    readPage(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageKey, readPage]);

  // 单次绘本模式不超过 5 分钟，到点自动收尾。
  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const left = BOOK_SESSION_LIMIT_MS - (Date.now() - startedAt);
      setSessionLeftMs(Math.max(0, left));
      if (left <= 0) wrapUp();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [wrapUp]);

  useEffect(() => {
    if (phase !== 'pausing') return;
    const timer = window.setInterval(() => {
      setPauseLeftMs(Math.max(0, pauseEndsAtRef.current - Date.now()));
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => () => {
    tokenRef.current += 1;
    clearPause();
    if (wrapTimerRef.current) window.clearTimeout(wrapTimerRef.current);
    stop();
  }, [clearPause, stop]);

  if (!page) {
    return (
      <section className="book-reader" aria-label="绘本模式">
        <p className="book-reader-empty">这本书现在没有适合这个月龄的页，稍后再试一次。</p>
        <button type="button" className="book-reader-close" onClick={onRequestClose ?? onClose} aria-label="退出绘本"><X size={17} /></button>
      </section>
    );
  }

  const isLastPage = pageIndex >= pages.length - 1;
  const canTurn = phase === 'ready';

  return (
    <section className="book-reader" aria-label="绘本模式">
      <div className="book-reader-topbar">
        <span className="book-reader-title"><BookOpen size={15} />{book.title}</span>
        {onSwitchToGuided && <button type="button" className="book-mode-switch" onClick={onSwitchToGuided}>引导共读</button>}
        <span className="book-reader-clock" aria-label="剩余时间">{formatLeft(sessionLeftMs)}</span>
        <button type="button" className="book-reader-close" onClick={onRequestClose ?? onClose} aria-label="退出绘本"><X size={17} /></button>
      </div>

      <figure className="book-reader-page">
        <img src={page.image} alt={`${book.title} 第 ${pageIndex + 1} 页`} />
        <figcaption>
          <strong>{page.en}</strong>
          <span>{page.zh}</span>
        </figcaption>
      </figure>

      <p className="book-reader-parent"><Users size={14} />请家长陪同：指着图慢慢说，等孩子看一看、说一说。</p>

      <div className="book-reader-actions">
        <button type="button" className="book-reader-button" onClick={() => readPage(page)} disabled={phase === 'wrapping'}>
          <RotateCcw size={22} /><span>再读一遍</span>
        </button>
        <button
          type="button"
          className="book-reader-button is-primary"
          onClick={() => {
            if (!canTurn) return;
            if (isLastPage) wrapUp();
            else setPageIndex(pageIndex + 1);
          }}
          disabled={!canTurn}
        >
          {phase === 'pausing' && <span className="book-reader-wait">停 {Math.ceil(pauseLeftMs / 1000)} 秒</span>}
          <span>{isLastPage ? '读完啦' : '下一页'}</span>
          <ChevronRight size={22} />
        </button>
      </div>

      <p className="book-reader-status" role="status">
        {phase === 'reading' ? '芽芽正在读这一页…' : phase === 'pausing' ? '读完啦，先停一停，看一看图。' : phase === 'wrapping' ? '今天就读到这里，Bye-bye!' : `第 ${pageIndex + 1} / ${pages.length} 页`}
        {offline ? '（当前为设备自带语音）' : ''}
      </p>

      <footer className="book-reader-credit">
        <img className="book-reader-logo" src="/books/book-dash-logo.svg" alt="Book Dash" />
        <p>{book.attribution}</p>
        <p className="book-reader-links">
          <a href={book.source} target="_blank" rel="noreferrer">bookdash.org</a>
          <a href={book.licenseUrl} target="_blank" rel="noreferrer">{book.license}</a>
        </p>
      </footer>
    </section>
  );
}

export function BookReader({ guidedScript = null, initialMode = 'free', onGuidedEvidence, onGuidedComplete, onGuidedStart, onGuidedExit, onGuidedSkip, ...props }: BookReaderProps) {
  const [mode, setMode] = useState<'free' | 'guided'>(() => (guidedScript && initialMode === 'guided' ? 'guided' : 'free'));
  useEffect(() => {
    if (!guidedScript && mode === 'guided') setMode('free');
  }, [guidedScript, mode]);
  if (mode === 'guided' && guidedScript) {
    return (
      <GuidedBookReader
        script={guidedScript}
        voice={props.voice}
        speed={props.speed}
        configured={props.configured}
        onSwitchFree={() => { if (onGuidedExit?.() === false) return; setMode('free'); }}
        onEvidence={onGuidedEvidence}
        onComplete={onGuidedComplete}
        onClose={props.onClose}
        onRequestClose={props.onRequestClose}
        onSkip={onGuidedSkip}
      />
    );
  }
  return <FreeBookReader {...props} onSwitchToGuided={guidedScript ? () => {
    if (onGuidedStart?.() === false) return;
    setMode('guided');
  } : undefined} />;
}
