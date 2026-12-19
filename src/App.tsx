import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Baby, CalendarDays, Camera, Check, FlaskConical, Hand, Headphones, Info, LibraryBig, LoaderCircle, Mic, MicOff, ScanLine, Settings2, Square, Volume2, Wrench, X } from 'lucide-react';
import { Brand } from './components/Brand';
import { AudioLessonPanel } from './components/AudioLessonPanel';
import { BookReader } from './components/BookReader';
import { PassphraseGate } from './components/PassphraseGate';
import { ChatPanel } from './components/ChatPanel';
import { LearningStage } from './components/LearningStage';
import { ListenAndPoint } from './components/ListenAndPoint';
import { SettingsSheet } from './components/SettingsSheet';
import { SpritePanel } from './components/SpritePanel';
import { WordCardPanel } from './components/WordCardPanel';
import { useRealtimeTutor } from './hooks/useRealtimeTutor';
import { useSpeech } from './hooks/useSpeech';
import { DEMO_OBJECTS, INITIAL_MESSAGE, type DemoObject } from './lib/data';
import { beginAudioLessonSession, finishAudioLessonSession, type AudioLessonSession } from './lib/audioLesson';
import {
  advanceUnitIfComplete,
  calculateAgeMonths,
  getCurrentUnit,
  loadCurriculumState,
  recordChildUtterance,
  recordSentenceExposure,
  saveCurriculumState,
  selectDailySentences,
  syncStageForAge,
  type CurriculumState,
} from './lib/curriculum';
import { apiUrl } from './lib/api';
import { bookPagesForLevel, loadBookManifest, maxBookLevelForAge, type BookEntry } from './lib/books';
import { APP_PASSPHRASE_REJECTED_EVENT, appPassphraseHeaders, clearAppPassphrase, loadAppPassphrase, reportAppPassphraseRejected, saveAppPassphrase } from './lib/access';
import { captureVisibleFrame } from './lib/media';
import { httpPerformanceErrorCode, performanceErrorCode, recordPerformance, serverTimingDuration } from './lib/performance';
import { loadTutorSettings, saveTutorSettings } from './lib/persona';
import { loadParentConsent, saveParentConsent } from './lib/privacy';
import { loadRecordingConsent, saveRecordingConsent } from './lib/recordingPrivacy';
import { flushRecordingQueue } from './lib/recordingService';
import { loadSpriteConsent, saveSpriteConsent } from './lib/spritePrivacy';
import { parseWordCard } from './lib/tutor';
import { advanceDialogueScaffold, applyGuideCandidate, createDialogueScaffold, extractObjectLabel, normalizeGuideSelection, reportScaffold } from './lib/rag';
import { clearLearningProfile, loadLearningProfile, recentLearningCards, recordExposure, recordIdentification, recordPointAttempt, saveLearningProfile, startLearningSession } from './lib/learning';
import { POINT_GAME_POOL, type PointGameItem } from './lib/pointGame';
import { getOrCreatePlan, loadDailyPlan, recentDailyPlanSentences, type DailyPlan } from './lib/dailyPlan';
import type { TalkerModel } from './lib/modelInfo';
import { appendSession, createMoveCounts, loadSessions, saveSessions, type SessionRecord, type SpeakEvent } from './lib/sessions';
import {
  appendSessionSpeakEvent,
  classifySpeechTranscript,
  localDateKey,
  prepareSessionRecord,
  reviseSessionSpeakEvent,
  targetWordIdsInText,
  wordId,
} from './lib/milestones';
import { exportAll, importAll } from './lib/backup';
import { VisionTaskManager } from './lib/visionTasks';
import type { AppConfig, BoundingBox, ChatMessage, DefaultPlayMode, DialogueScaffoldState, Identification, IdentificationToolResult, IdentificationTrigger, LearningProfile, LessonSentenceCount, Point, SessionMinutes, SpeechSpeed, TutorSettings, VoiceId, VisionTaskIdentity, WordCard } from './lib/types';
import './styles.css';

function practiceInvitation(english: string) {
  return `再听一遍，${english}。`;
}

function localDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

const PARTICIPATION_WINDOW_MS = 4000;

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [appPassphrase, setAppPassphrase] = useState(loadAppPassphrase);
  const [appPassphraseError, setAppPassphraseError] = useState('');
  const [mode, setMode] = useState<'live' | 'demo'>('demo');
  const [product, setProduct] = useState<'tutor' | 'sprite'>('tutor');
  const [spriteConsent, setSpriteConsent] = useState(loadSpriteConsent);
  const [settings, setSettings] = useState<TutorSettings>(loadTutorSettings);
  const [parentConsent, setParentConsent] = useState(loadParentConsent);
  const [recordingConsent, setRecordingConsent] = useState(loadRecordingConsent);
  const [learningProfile, setLearningProfile] = useState<LearningProfile>(loadLearningProfile);
  const [curriculum, setCurriculum] = useState<CurriculumState>(loadCurriculumState);
  const curriculumRef = useRef(curriculum);
  const [dailyPlan, setDailyPlan] = useState<DailyPlan | null>(() => loadDailyPlan(localDate()));
  const dailyPlanRef = useRef(dailyPlan);
  dailyPlanRef.current = dailyPlan;
  const [sessions, setSessions] = useState(loadSessions);
  const sessionsRef = useRef(sessions);
  const [sessionCorrectionBackup, setSessionCorrectionBackup] = useState<SessionRecord[] | null>(null);
  const sessionStartedAtRef = useRef<number | null>(null);
  const sessionTurnsRef = useRef(0);
  const sessionChildUtterancesRef = useRef(0);
  const sessionMoveCountsRef = useRef(createMoveCounts());
  const sessionUsedPraiseIdsRef = useRef<string[]>([]);
  const sessionWordIdsRef = useRef<string[]>([]);
  const sessionSpeakEventsRef = useRef<SpeakEvent[]>([]);
  const pendingSpeechEventIdsRef = useRef<string[]>([]);
  const speechEventSequenceRef = useRef(0);
  const lessonWordIdsRef = useRef<string[]>([]);
  const sessionAgeMonthsRef = useRef<number | null>(null);
  const lastObjectLabelRef = useRef('');
  const dialogueScaffoldRef = useRef<DialogueScaffoldState>(createDialogueScaffold());
  const learningProfileRef = useRef(learningProfile);

  function resetDialogueScaffold() {
    dialogueScaffoldRef.current = createDialogueScaffold();
  }
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    const retry = () => { void flushRecordingQueue().catch(() => undefined); };
    retry();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, []);
  const [messages, setMessages] = useState<ChatMessage[]>([{ id: 'welcome', role: 'assistant', text: INITIAL_MESSAGE }]);
  const pendingAssistantMessagesRef = useRef(new Map<string, { text: string; translation?: string; pending: boolean }>());
  const assistantFrameRef = useRef<number | null>(null);
  const [word, setWord] = useState<WordCard | null>(null);
  const [point, setPoint] = useState<Point | null>(null);
  const [bbox, setBbox] = useState<BoundingBox | null>(null);
  const [identifying, setIdentifying] = useState(false);
  const visionTasksRef = useRef(new VisionTaskManager());
  const [celebrating, setCelebrating] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [degradedTurns, setDegradedTurns] = useState(0);
  const [pointGameOpen, setPointGameOpen] = useState(false);
  const [lessonOpen, setLessonOpen] = useState(false);
  const [lessonPreparing, setLessonPreparing] = useState(false);
  const [modePromptOpen, setModePromptOpen] = useState(false);
  const lessonSessionRef = useRef<AudioLessonSession | null>(null);
  const defaultModeAppliedRef = useRef(false);
  const [bookSession, setBookSession] = useState<{ book: BookEntry; pageIndex: number } | null>(null);
  const bookManifest = useMemo(() => loadBookManifest(), []);
  const micBeforeSpeechRef = useRef(false);
  const celebrationTimerRef = useRef<number | null>(null);
  const bboxTimerRef = useRef<number | null>(null);
  const participationRef = useRef<{ sentence: { id: string; en: string; zh: string }; playedAt: number; timer: number } | null>(null);

  const showToast = useCallback((message: string) => setToast(message), []);
  const commitSessions = useCallback((next: SessionRecord[]) => {
    sessionsRef.current = next;
    setSessions(next);
  }, []);
  const rememberPlanWords = useCallback((text: string, destination: string[]) => {
    const targets = dailyPlanRef.current?.coreWords.map((item) => item.en) || [];
    for (const id of targetWordIdsInText(text, targets)) {
      if (!destination.includes(id)) destination.push(id);
    }
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/config'))
      .then(async (response) => {
        if (!response.ok) throw new Error('config unavailable');
        return await response.json() as AppConfig;
      })
      .then((value) => {
        if (cancelled) return;
        setConfig(value);
        if (value.configured) setMode('live');
      })
      .catch(() => {
        if (!cancelled) setConfig({ configured: false, region: 'cn-beijing', realtimeModel: '', visionModel: '', ttsModel: '' });
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    saveTutorSettings(settings);
  }, [settings]);

  const commitLearningProfile = useCallback((next: LearningProfile) => {
    learningProfileRef.current = next;
    setLearningProfile(next);
  }, []);

  useEffect(() => {
    saveLearningProfile(learningProfile);
  }, [learningProfile]);

  const commitCurriculum = useCallback((next: CurriculumState) => {
    curriculumRef.current = next;
    setCurriculum(next);
  }, []);

  useEffect(() => {
    saveCurriculumState(curriculum);
  }, [curriculum]);

  // 评级只记录"完整播放"；开启参与信号后，播放结束 4 秒内孩子有发声才记为 Easy
  function finishSentenceExposure(sentence: { id: string; en: string; zh: string }, playedAt: Date, childResponded: boolean) {
    const recorded = recordSentenceExposure(curriculumRef.current, sentence, playedAt, {
      childResponded,
      participationSignal: settings.participationSignal,
    });
    commitCurriculum(advanceUnitIfComplete(recorded, playedAt));
  }

  function flushParticipationWindow() {
    const pending = participationRef.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    participationRef.current = null;
    finishSentenceExposure(pending.sentence, new Date(pending.playedAt), false);
  }

  // 音频课没有麦克风：只记"完整播放"，不产生参与信号，也就不会进 FSRS 的 Easy。
  const recordAudioLessonExposure = useCallback((sentence: { id: string; en: string; zh: string }) => {
    const playedAt = new Date();
    if (lessonSessionRef.current) lessonSessionRef.current.sentences += 1;
    rememberPlanWords(sentence.en, lessonWordIdsRef.current);
    const recorded = recordSentenceExposure(curriculumRef.current, sentence, playedAt, { childResponded: false, participationSignal: false });
    commitCurriculum(advanceUnitIfComplete(recorded, playedAt));
  }, [commitCurriculum, rememberPlanWords]);

  const prepareCurriculum = useCallback((currentSettings: TutorSettings) => {
    const ageMonths = calculateAgeMonths(currentSettings.birthDate || null, new Date());
    const current = syncStageForAge({
      ...curriculumRef.current,
      birthDate: currentSettings.birthDate || null,
    }, ageMonths);
    commitCurriculum(current);
    return {
      current,
      ageMonths,
      unit: getCurrentUnit(current),
      candidates: selectDailySentences(current, new Date(), null),
    };
  }, [commitCurriculum]);

  useEffect(() => {
    prepareCurriculum(settings);
  }, [prepareCurriculum, settings.birthDate]);

  const celebrateChildRecast = useCallback(() => {
    setCelebrating(true);
    if (celebrationTimerRef.current) window.clearTimeout(celebrationTimerRef.current);
    celebrationTimerRef.current = window.setTimeout(() => setCelebrating(false), 3600);
  }, []);

  const recordCardExposure = useCallback((cardId: string) => {
    commitLearningProfile(recordExposure(learningProfileRef.current, cardId));
  }, [commitLearningProfile]);

  const cancelPendingIdentification = useCallback((sessionId?: string) => {
    if (sessionId) visionTasksRef.current.cancelSession(sessionId);
    else visionTasksRef.current.cancelAll();
    setIdentifying(visionTasksRef.current.hasActive());
  }, []);

  const flushAssistantMessages = useCallback(() => {
    if (assistantFrameRef.current !== null) window.cancelAnimationFrame(assistantFrameRef.current);
    assistantFrameRef.current = null;
    const pending = pendingAssistantMessagesRef.current;
    if (!pending.size) return;
    const updates = [...pending];
    pending.clear();
    setMessages((current) => {
      const next = [...current];
      for (const [responseId, update] of updates) {
        const id = `assistant-${responseId}`;
        const cleanText = parseWordCard(update.text).cleanText;
        const index = next.findIndex((message) => message.id === id);
        if (index < 0) next.push({ id, role: 'assistant', text: cleanText, translation: update.translation, pending: update.pending });
        else next[index] = { ...next[index], text: cleanText, translation: update.translation, pending: update.pending };
      }
      return next;
    });
  }, []);

  const clearPendingAssistantMessages = useCallback(() => {
    if (assistantFrameRef.current !== null) window.cancelAnimationFrame(assistantFrameRef.current);
    assistantFrameRef.current = null;
    pendingAssistantMessagesRef.current.clear();
  }, []);

  const finishSessionRecord = useCallback(() => {
    const startedAt = sessionStartedAtRef.current;
    if (startedAt === null) return;
    sessionStartedAtRef.current = null;
    const record = prepareSessionRecord(sessionsRef.current, {
      startedAt: new Date(startedAt).toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt),
      turns: sessionTurnsRef.current,
      childUtterances: sessionChildUtterancesRef.current,
      moveCounts: { ...sessionMoveCountsRef.current },
      mode: 'realtime',
      usedPraiseIds: [...sessionUsedPraiseIdsRef.current],
      words: [...sessionWordIdsRef.current],
      firstSpoken: [],
      speakEvents: sessionSpeakEventsRef.current.map((event) => ({ ...event, wordIds: [...event.wordIds] })),
    });
    commitSessions(appendSession(record));
    pendingSpeechEventIdsRef.current = [];
    setSessionCorrectionBackup(null);
  }, [commitSessions]);

  // 音频课和实时会话互斥：两边各自留一条会话汇总，先结束的一方先落盘。
  const beginLessonRecord = useCallback(() => {
    lessonWordIdsRef.current = [];
    lessonSessionRef.current = beginAudioLessonSession(Date.now());
  }, []);

  const finishLessonRecord = useCallback(() => {
    const record = finishAudioLessonSession(lessonSessionRef.current, Date.now());
    lessonSessionRef.current = null;
    if (record) {
      commitSessions(appendSession({ ...record, words: [...lessonWordIdsRef.current] }));
      setSessionCorrectionBackup(null);
    }
  }, [commitSessions]);

  const sessionAgeMonths = useCallback(
    () => sessionAgeMonthsRef.current ?? calculateAgeMonths(settings.birthDate || null, new Date()),
    [settings.birthDate],
  );

  const realtime = useRealtimeTutor({
    onChildTranscript: (text) => {
      const classified = classifySpeechTranscript(text, dailyPlanRef.current?.coreWords.map((item) => item.en) || []);
      const pendingId = pendingSpeechEventIdsRef.current.pop();
      const pendingIndex = pendingId
        ? sessionSpeakEventsRef.current.findIndex((event) => event.id === pendingId)
        : -1;
      if (pendingIndex >= 0) {
        sessionSpeakEventsRef.current = sessionSpeakEventsRef.current.map((event, index) => (
          index === pendingIndex ? { ...event, ...classified } : event
        ));
      } else {
        const now = new Date();
        sessionSpeakEventsRef.current.push({
          id: `speech-${now.getTime().toString(36)}-${speechEventSequenceRef.current++}`,
          at: now.toISOString(),
          ...classified,
        });
      }
      sessionChildUtterancesRef.current = sessionSpeakEventsRef.current.length;
      dialogueScaffoldRef.current = advanceDialogueScaffold(dialogueScaffoldRef.current, { type: 'child_output', text });
      setMessages((current) => [...current, { id: `child-${Date.now()}`, role: 'child', text }]);
      commitCurriculum(recordChildUtterance(curriculumRef.current, text, new Date()));
      const pending = participationRef.current;
      if (pending && Date.now() - pending.playedAt <= PARTICIPATION_WINDOW_MS) {
        window.clearTimeout(pending.timer);
        participationRef.current = null;
        finishSentenceExposure(pending.sentence, new Date(pending.playedAt), true);
      }
    },
    onChildNoResponse: () => {
      dialogueScaffoldRef.current = advanceDialogueScaffold(dialogueScaffoldRef.current, { type: 'no_response' });
    },
    onMove: (move) => {
      sessionMoveCountsRef.current[move] += 1;
    },
    onAssistantDelta: (responseId, text) => {
      pendingAssistantMessagesRef.current.set(responseId, { text, pending: true });
      if (assistantFrameRef.current !== null) return;
      assistantFrameRef.current = window.requestAnimationFrame(flushAssistantMessages);
    },
    onAssistantDone: (responseId, text, playback) => {
      pendingAssistantMessagesRef.current.set(responseId, { text, translation: playback.translation || undefined, pending: false });
      flushAssistantMessages();
      // 被打断的朗读只收尾气泡，不算完整播放，不记曝光。
      if (playback.interrupted) return;
      sessionTurnsRef.current += 1;
      if (playback.learningCardId) {
        recordCardExposure(playback.learningCardId);
        const card = learningProfileRef.current.cards.find((item) => item.id === playback.learningCardId);
        const id = card ? wordId(card.english) : '';
        if (id && !sessionWordIdsRef.current.includes(id)) sessionWordIdsRef.current.push(id);
      }
      if (playback.sentenceId) {
        const sentence = dailyPlan?.sentences.find((item) => item.id === playback.sentenceId);
        if (sentence) {
          rememberPlanWords(sentence.en, sessionWordIdsRef.current);
          const now = new Date();
          if (!settings.participationSignal) {
            finishSentenceExposure(sentence, now, false);
          } else {
            flushParticipationWindow();
            participationRef.current = {
              sentence,
              playedAt: now.getTime(),
              timer: window.setTimeout(() => {
                participationRef.current = null;
                finishSentenceExposure(sentence, now, false);
              }, PARTICIPATION_WINDOW_MS),
            };
          }
        }
      }
      if (playback.childTurn) celebrateChildRecast();
    },
    onChildSpeechStart: () => {
      stopSpeech();
      const now = new Date();
      const id = `speech-${now.getTime().toString(36)}-${speechEventSequenceRef.current++}`;
      sessionSpeakEventsRef.current.push({ id, at: now.toISOString(), kind: 'vocalized', wordIds: [] });
      pendingSpeechEventIdsRef.current.push(id);
      sessionChildUtterancesRef.current = sessionSpeakEventsRef.current.length;
    },
    onPraiseUsed: (id) => {
      sessionUsedPraiseIdsRef.current.push(id);
    },
    onIdentifyRequest: (trigger, task) => identifyLiveObject(trigger, task),
    onVisionSessionEnd: (sessionId) => {
      cancelPendingIdentification(sessionId);
      resetDialogueScaffold();
    },
    onDailyPlanChange: setDailyPlan,
    onSessionEnd: () => {
      flushParticipationWindow();
      flushAssistantMessages();
      cancelPendingIdentification();
      showToast('今天的学习结束啦，明天再和芽芽一起说。');
    },
    // 挂起（切后台、锁屏、麦克风被系统静音、连接中断）后的提醒：回到前台只提示，不自动重连。
    onSessionSuspended: (message) => {
      flushParticipationWindow();
      flushAssistantMessages();
      cancelPendingIdentification();
      showToast(message);
    },
    onError: showToast,
    onPlaybackBlocked: () => showToast('请点一下“听一听”开启声音，或检查设备静音开关。'),
    onTalkDegraded: () => setDegradedTurns((count) => count + 1),
  }, () => ({
    objectLabel: lastObjectLabelRef.current,
    ageMonths: sessionAgeMonths(),
    scaffold: reportScaffold(dialogueScaffoldRef.current),
  }), () => settings.talkerModel);
  useEffect(() => {
    if (realtime.active) {
      if (sessionStartedAtRef.current === null) sessionStartedAtRef.current = Date.now();
      return;
    }
    finishSessionRecord();
  }, [finishSessionRecord, realtime.active]);

  useEffect(() => () => {
    finishSessionRecord();
    finishLessonRecord();
  }, [finishLessonRecord, finishSessionRecord]);

  const { speak, stop: stopSpeech, speaking } = useSpeech();

  useEffect(() => {
    const reopenPassphraseGate = () => {
      clearAppPassphrase();
      setAppPassphrase('');
      setAppPassphraseError('口令未通过检查，请重新输入。');
      realtime.stop();
      stopSpeech();
    };
    window.addEventListener(APP_PASSPHRASE_REJECTED_EVENT, reopenPassphraseGate);
    return () => window.removeEventListener(APP_PASSPHRASE_REJECTED_EVENT, reopenPassphraseGate);
  }, [realtime.stop, stopSpeech]);

  const submitAppPassphrase = (value: string) => {
    const passphrase = value.trim();
    if (passphrase.length < 12 || passphrase.length > 256) {
      setAppPassphraseError('访问口令需为 12–256 个字符。');
      return;
    }
    const persisted = saveAppPassphrase(passphrase);
    setAppPassphrase(passphrase);
    setAppPassphraseError('');
    if (!persisted) showToast('当前浏览器无法持久保存口令，刷新后需要重新输入。');
  };

  useEffect(() => () => {
    clearPendingAssistantMessages();
    if (celebrationTimerRef.current) window.clearTimeout(celebrationTimerRef.current);
    if (bboxTimerRef.current) window.clearTimeout(bboxTimerRef.current);
    cancelPendingIdentification();
  }, [cancelPendingIdentification, clearPendingAssistantMessages]);

  const playbackChange = useCallback((playing: boolean) => {
    if (!realtime.active) return;
    if (playing) {
      micBeforeSpeechRef.current = realtime.muted;
      realtime.setMicrophoneMuted(true);
    } else {
      realtime.setMicrophoneMuted(micBeforeSpeechRef.current);
    }
  }, [realtime.active, realtime.muted, realtime.setMicrophoneMuted]);

  const speakText = useCallback(async (text: string, learningCardId?: string) => {
    if (realtime.active) {
      realtime.speakText(text, learningCardId);
      return;
    }
    try {
      await speak({
        text,
        voice: settings.voice,
        speed: settings.listenOnly ? 'slow' : settings.speed,
        configured: Boolean(config?.configured),
        onPlaybackChange: playbackChange,
        onPlaybackEnd: learningCardId ? () => recordCardExposure(learningCardId) : undefined,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '语音暂时没有播放成功，请再试一次。');
    }
  }, [config?.configured, playbackChange, realtime.active, realtime.speakText, recordCardExposure, settings, showToast, speak]);

  const pointCardId = useCallback((item: PointGameItem) => (
    learningProfileRef.current.cards.find((card) => card.english.toLowerCase() === item.english.toLowerCase())?.id
  ), []);

  const openPointGame = () => {
    cancelPendingIdentification();
    stopSpeech();
    clearPendingAssistantMessages();
    realtime.setLoopPaused(true);
    setPointGameOpen(true);
  };

  const closePointGame = () => {
    setPointGameOpen(false);
    realtime.setLoopPaused(false);
  };

  // 绘本模式只显示静态图片，不打开摄像头，也不进入识物流程。
  const openBook = useCallback((book: BookEntry, pageIndex: number) => {
    cancelPendingIdentification();
    stopSpeech();
    clearPendingAssistantMessages();
    realtime.setLoopPaused(true);
    setPointGameOpen(false);
    setSettingsOpen(false);
    setBookSession({ book, pageIndex });
  }, [cancelPendingIdentification, clearPendingAssistantMessages, realtime.setLoopPaused, stopSpeech]);

  const closeBook = useCallback(() => {
    setBookSession(null);
    realtime.setLoopPaused(false);
  }, [realtime.setLoopPaused]);

  const selectDemoObject = useCallback((object: DemoObject) => {
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    setMode('demo');
    setWord(object);
    setBbox(null);
    setPoint(null);
    setCelebrating(false);
    const childMessage: ChatMessage = { id: `demo-child-${Date.now()}`, role: 'child', text: '这是什么？' };
    const answer = `这是${object.chinese}，${object.english}。${object.example} ${object.exampleChinese} ${practiceInvitation(object.english)}`;
    const assistantMessage: ChatMessage = { id: `demo-assistant-${Date.now()}`, role: 'assistant', text: answer };
    setMessages((current) => [...current.slice(-5), childMessage, assistantMessage]);
    void speakText(answer);
  }, [cancelPendingIdentification, clearPendingAssistantMessages, realtime.stop, speakText]);

  const startLive = async () => {
    if (!parentConsent) {
      setSettingsOpen(true);
      showToast('请家长先阅读隐私说明并勾选授权，再开始实时学习。');
      return;
    }
    cancelPendingIdentification();
    stopSpeech();
    clearPendingAssistantMessages();
    const prepared = prepareCurriculum(settings);
    if (prepared.ageMonths < 23 || prepared.ageMonths > 36) {
      showToast('当前课程支持 23–36 个月；清空出生日期可按 23 个月体验。');
      return;
    }
    setBbox(null);
    setPoint(null);
    setMessages([{ id: `welcome-${Date.now()}`, role: 'assistant', text: settings.persona.opening }]);
    setWord(null);
    setDegradedTurns(0);
    sessionTurnsRef.current = 0;
    sessionChildUtterancesRef.current = 0;
    sessionMoveCountsRef.current = createMoveCounts();
    sessionUsedPraiseIdsRef.current = [];
    sessionWordIdsRef.current = [];
    sessionSpeakEventsRef.current = [];
    pendingSpeechEventIdsRef.current = [];
    speechEventSequenceRef.current = 0;
    sessionAgeMonthsRef.current = prepared.ageMonths;
    lastObjectLabelRef.current = '';
    resetDialogueScaffold();
    try {
      const nextProfile = startLearningSession(learningProfileRef.current);
      commitLearningProfile(nextProfile);
      const date = localDate();
      await realtime.start(settings, {
        date,
        recentSentences: recentDailyPlanSentences(date),
        ageMonths: prepared.ageMonths,
        themes: settings.weeklyThemes.length ? settings.weeklyThemes : [prepared.unit.theme],
        sentenceCandidates: prepared.candidates.map((sentence) => ({
          id: sentence.sentenceId,
          en: sentence.en,
          zh: sentence.zh,
          isNew: sentence.isNew,
        })),
      }, recordingConsent && config && config.deploymentMode !== 'netlify' && config.passphraseRequired === true ? recordingConsent : undefined);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动失败，请再试一次。');
    }
  };

  const repeatWord = () => {
    if (!word) return;
    const profile = learningProfileRef.current;
    const card = profile.cards.find((item) => item.id === profile.currentCardId && item.english === word.english);
    void speakText(`这是${word.chinese}，${word.english}。${word.example}。${word.exampleChinese}。${practiceInvitation(word.english)}`, card?.id);
  };

  async function identifyLiveObject(trigger: IdentificationTrigger, identity: VisionTaskIdentity): Promise<IdentificationToolResult> {
    const requestId = identity.taskId;
    const startedAt = performance.now();
    let serverMs: number | undefined;
    let failureCode: string | undefined;
    let identifyRecorded = false;
    const recordVision = (status: 'ok' | 'error', error?: unknown) => {
      if (identifyRecorded) return;
      identifyRecorded = true;
      recordPerformance({
        metric: 'vision.identify',
        durationMs: performance.now() - startedAt,
        status,
        ...(status === 'error' ? { errorCode: failureCode || performanceErrorCode(error) } : {}),
        requestId,
        sessionId: identity.sessionId,
        ...(serverMs === undefined ? {} : { serverMs }),
      });
    };
    const video = realtime.videoRef.current;
    if (!video || !realtime.active) {
      failureCode = 'invalid_state';
      recordVision('error');
      return { status: 'error', taskStatus: 'failed', ...identity, requestId, message: '请先开始实时对话并开启摄像头。' };
    }
    const manager = visionTasksRef.current;
    const task = manager.begin(identity);
    const cancelled = (): IdentificationToolResult => ({
      status: 'error',
      taskStatus: manager.getStatus(task.taskId) || 'cancelled',
      ...identity,
      requestId,
      cancelled: true,
    });
    if (!manager.markProcessing(task)) return cancelled();
    task.timeoutId = window.setTimeout(() => {
      task.controller.abort(new DOMException('芽芽看得有点久，这次超时了，请再试一次。', 'TimeoutError'));
    }, 50_000);
    setIdentifying(true);
    if (bboxTimerRef.current) window.clearTimeout(bboxTimerRef.current);
    bboxTimerRef.current = null;
    setBbox(null);
    const profile = learningProfileRef.current;
    const excludeEnglish = trigger === 'automatic_timeout'
      ? recentLearningCards(profile).map((card) => card.english).slice(0, 8)
      : [];
    try {
      const captureStartedAt = performance.now();
      let image: string;
      try {
        image = captureVisibleFrame(video);
        recordPerformance({ metric: 'vision.capture', durationMs: performance.now() - captureStartedAt, status: 'ok', requestId, sessionId: identity.sessionId });
      } catch (error) {
        recordPerformance({ metric: 'vision.capture', durationMs: performance.now() - captureStartedAt, status: 'error', errorCode: performanceErrorCode(error), requestId, sessionId: identity.sessionId });
        throw error;
      }
      const response = await fetch(apiUrl('/identify'), {
        method: 'POST',
        headers: appPassphraseHeaders({ 'Content-Type': 'application/json', 'X-Request-Id': requestId }),
        body: JSON.stringify({
          image,
          point: trigger === 'manual' ? point : null,
          excludeEnglish,
          ...identity,
          ageMonths: sessionAgeMonths(),
          scaffold: reportScaffold(dialogueScaffoldRef.current),
          ...(settings.listenOnly ? { listenOnly: true } : {}),
        }),
        signal: task.controller.signal,
      });
      reportAppPassphraseRejected(response);
      serverMs = serverTimingDuration(response);
      // 网关或托管平台返回 HTML 时 Safari 会抛 DOMException，这里统一转成家长看得懂的提示。
      const result = await response.json().catch(() => null) as (Identification & Partial<VisionTaskIdentity> & { error?: string; guide?: unknown }) | null;
      if (!manager.isCurrent(task)) return cancelled();
      if (!response.ok) {
        failureCode = httpPerformanceErrorCode(response.status);
        throw new Error(result?.error || '这次没有看清楚，请再试一次。');
      }
      if (!result) throw new Error('这次没有看清楚，请再试一次。');
      if (result.taskId !== identity.taskId || result.sessionId !== identity.sessionId || result.captureSeq !== identity.captureSeq) {
        failureCode = 'identity_mismatch';
        throw new Error('识物结果与当前画面不匹配，请再试一次。');
      }
      recordVision('ok');
      if (result.status !== 'ok') {
        if (!manager.finish(task, 'completed')) return cancelled();
        return { status: 'unclear', taskStatus: 'completed', ...identity, requestId, message: result.message || '我还看不清，请让小手稳一稳，再靠近一点。' };
      }
      if (excludeEnglish.some((english) => english.toLowerCase() === result.english.toLowerCase())) {
        if (!manager.finish(task, 'completed')) return cancelled();
        return { status: 'unclear', taskStatus: 'completed', ...identity, requestId, message: '我还是只看到刚才的物品，请换一个物品再让我看看。' };
      }
      const recorded = recordIdentification(learningProfileRef.current, result);
      if (!recorded.card) {
        if (!manager.finish(task, 'completed')) return cancelled();
        return { status: 'unclear', taskStatus: 'completed', ...identity, requestId, message: '这次还没有看清楚，请再试一次。' };
      }
      if (!manager.finish(task, 'completed')) return cancelled();
      commitLearningProfile(recorded.profile);
      setWord(recorded.card);
      setBbox(result.bbox || null);
      setPoint(null);
      if (bboxTimerRef.current) window.clearTimeout(bboxTimerRef.current);
      bboxTimerRef.current = window.setTimeout(() => setBbox(null), 6000);
      const guide = normalizeGuideSelection(result.guide);
      lastObjectLabelRef.current = extractObjectLabel(result);
      // 口播只留“一句中文确认 + 英文词 + 服务端给的引导短语”，例句和释义只显示在卡片上。
      const answer = applyGuideCandidate(`这是${result.chinese}，${result.english}。`, guide ? [guide] : []);
      return { status: 'ok', taskStatus: 'completed', ...identity, requestId, card: recorded.card, answer };
    } catch (error) {
      const taskStatus = manager.getStatus(task.taskId);
      if (taskStatus === 'expired') {
        failureCode = 'timeout';
        recordVision('error', error);
        return cancelled();
      }
      if (taskStatus === 'cancelled' || !manager.isCurrent(task)) return cancelled();
      recordVision('error', error);
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      const message = timedOut
        ? '芽芽看得有点久，这次超时了，请再试一次。'
        : error instanceof Error ? error.message : '识物失败，请再试一次。';
      manager.finish(task, 'failed');
      if (trigger === 'manual') showToast(message);
      return { status: 'error', taskStatus: 'failed', ...identity, requestId, message };
    } finally {
      setIdentifying(manager.hasActive());
    }
  }

  const identify = () => {
    if (mode === 'live') {
      realtime.requestIdentification('manual');
      return;
    }
    const demo = DEMO_OBJECTS.find((object) => object.english === word?.english) || DEMO_OBJECTS[0];
    selectDemoObject(demo);
  };

  const identifyStablePoint = useCallback(() => {
    realtime.requestIdentification('manual');
  }, [realtime.requestIdentification]);

  const toggleCamera = useCallback(() => {
    setPoint(null);
    setBbox(null);
    realtime.toggleCamera();
  }, [realtime.toggleCamera]);

  const openAudioLesson = async () => {
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    // 进入音频课前先结束实时会话并保存它的记录；上一次没播完的音频课也先落盘。
    finishSessionRecord();
    finishLessonRecord();
    setPointGameOpen(false);
    setBookSession(null);
    setWord(null);
    setPoint(null);
    setBbox(null);
    setLessonOpen(true);
    if (dailyPlan) return;
    setLessonPreparing(true);
    try {
      const prepared = prepareCurriculum(settings);
      if (prepared.ageMonths < 23 || prepared.ageMonths > 36) {
        showToast('当前课程支持 23–36 个月；清空出生日期可按 23 个月体验。');
        setLessonOpen(false);
        return;
      }
      const date = localDate();
      const plan = await getOrCreatePlan(date, {
        recentSentences: recentDailyPlanSentences(date),
        ageMonths: prepared.ageMonths,
        themes: settings.weeklyThemes.length ? settings.weeklyThemes : [prepared.unit.theme],
        sentenceCandidates: prepared.candidates.map((sentence) => ({
          id: sentence.sentenceId,
          en: sentence.en,
          zh: sentence.zh,
          isNew: sentence.isNew,
        })),
      });
      setDailyPlan(plan);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '今日句卡暂时没有准备好，请再试一次。');
      setLessonOpen(false);
    } finally {
      setLessonPreparing(false);
    }
  };

  // 提前结束和退出都走这里：面板卸载会停掉播放，这里负责把记录留下。
  const closeAudioLesson = () => {
    finishLessonRecord();
    setLessonOpen(false);
  };

  const changeMode = (next: 'live' | 'demo') => {
    if (next === mode && !lessonOpen) return;
    finishLessonRecord();
    setLessonOpen(false);
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    setMode(next);
    setWord(null);
    setPoint(null);
    setBbox(null);
    setMessages([{ id: `mode-${Date.now()}`, role: 'assistant', text: next === 'live' ? '准备好你发现的物品，开始后指给芽芽看吧！' : INITIAL_MESSAGE }]);
  };

  // 默认播放模式只在打开时决定一次，之后家长随时可以手动切换。
  useEffect(() => {
    if (defaultModeAppliedRef.current) return;
    if (!config?.configured || (config.passphraseRequired && !appPassphrase)) return;
    defaultModeAppliedRef.current = true;
    if (settings.defaultMode === 'ask') setModePromptOpen(true);
    if (settings.defaultMode === 'audio-lesson') void openAudioLesson();
  });

  const primaryAction = () => {
    if (mode === 'demo') {
      if (word) repeatWord();
      else selectDemoObject(DEMO_OBJECTS[0]);
    } else if (realtime.active) {
      realtime.setMicrophoneMuted(!realtime.muted);
    } else {
      void startLive();
    }
  };

  const updateVoice = (voice: VoiceId) => {
    setSettings((current) => ({ ...current, voice }));
    if (realtime.active) showToast('实时音色需要重新建立连接：当前对话和实时点读都会在结束并重新开始后更换。');
  };
  const updateSpeed = (speed: SpeechSpeed) => {
    setSettings((current) => ({ ...current, speed }));
    if (realtime.active) showToast('新语速已保存，当前实时会话会在结束并重新开始后更新教学节奏。');
  };
  const updateSessionMinutes = (sessionMinutes: SessionMinutes) => {
    setSettings((current) => ({ ...current, sessionMinutes }));
    if (realtime.active) showToast('新时长已保存，将在下一次实时学习时生效。');
  };
  const updateBirthDate = (birthDate: string) => {
    setSettings((current) => ({ ...current, birthDate }));
    if (realtime.active) showToast('出生日期已保存，请结束并重新开始实时学习后生效。');
  };
  const updateWeeklyThemes = (weeklyThemes: string[]) => {
    setSettings((current) => ({ ...current, weeklyThemes }));
  };
  const updateParticipationSignal = (participationSignal: boolean) => {
    setSettings((current) => ({ ...current, participationSignal }));
  };
  const updateListenOnly = (listenOnly: boolean) => {
    setSettings((current) => ({ ...current, listenOnly }));
    if (realtime.active) showToast('只听模式已保存，结束并重新开始实时学习后生效。');
  };
  const updateDefaultMode = (defaultMode: DefaultPlayMode) => {
    setSettings((current) => ({ ...current, defaultMode }));
  };
  const updateLessonSentenceCount = (lessonSentenceCount: LessonSentenceCount) => {
    setSettings((current) => ({ ...current, lessonSentenceCount }));
    if (lessonOpen) showToast('新的句数已保存，退出并重新进入音频课后生效。');
  };
  // 下一次 /api/talk 请求就会带上新的模型名，不需要重新建立实时连接。
  const updateTalkerModel = (talkerModel: TalkerModel) => {
    setSettings((current) => ({ ...current, talkerModel }));
  };
  const updateParentConsent = (accepted: boolean) => {
    setParentConsent(accepted);
    saveParentConsent(accepted);
    if (accepted) return;
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    setMode('demo');
    showToast('已撤销实时学习授权，摄像头和麦克风已停止。');
  };

  const updateRecordingConsent = (accepted: boolean) => {
    const consent = saveRecordingConsent(accepted);
    setRecordingConsent(consent);
    if (accepted) return Boolean(consent);
    realtime.stop();
    return true;
  };

  const openSprite = () => {
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    finishSessionRecord();
    finishLessonRecord();
    setLessonOpen(false);
    setPointGameOpen(false);
    setBookSession(null);
    setModePromptOpen(false);
    setSettingsOpen(false);
    setProduct('sprite');
  };

  const updateSpriteConsent = (accepted: boolean) => {
    const next = saveSpriteConsent(accepted);
    setSpriteConsent(next);
    return next;
  };

  const exportBackup = () => {
    try {
      exportAll();
      showToast('备份已导出，请妥善保存文件。');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '备份导出失败，请再试一次。');
    }
  };

  const importBackup = async (file: File) => {
    if (!window.confirm('导入会替换这台设备上的设置、句卡和学习记录。确认继续吗？')) return;
    try {
      const json = await file.text();
      importAll(json, window.localStorage);
      clearPendingAssistantMessages();
      cancelPendingIdentification();
      realtime.stop();
      stopSpeech();
      setSettings(loadTutorSettings());
      commitLearningProfile(loadLearningProfile());
      commitCurriculum(loadCurriculumState());
      setDailyPlan(loadDailyPlan(localDate()));
      commitSessions(loadSessions());
      setSessionCorrectionBackup(null);
      setWord(null);
      setPoint(null);
      setBbox(null);
      showToast('备份已完整恢复。');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '备份文件不正确，未修改现有数据。');
    }
  };

  const saveSpeechCorrection = (next: SessionRecord[]) => {
    const previous = sessionsRef.current;
    if (next === previous) return;
    if (!saveSessions(next)) {
      showToast('这次修正没有保存成功，请检查浏览器存储空间。');
      return;
    }
    setSessionCorrectionBackup(previous);
    commitSessions(next);
    showToast('开口记录已修正，可以撤销上次修正。');
  };

  const reviseSpeech = (startedAt: string, eventId: string, action: 'remove' | 'vocalized') => {
    saveSpeechCorrection(reviseSessionSpeakEvent(sessionsRef.current, startedAt, eventId, action));
  };

  const addParentSpeech = () => {
    const today = localDate();
    const target = [...sessionsRef.current].reverse().find((session) => (
      session.speakEvents && localDateKey(session.startedAt) === today
    ));
    if (!target) {
      showToast('今天还没有可补记的实时会话记录。');
      return;
    }
    const now = new Date();
    saveSpeechCorrection(appendSessionSpeakEvent(sessionsRef.current, target.startedAt, {
      id: `parent-${now.getTime().toString(36)}-${speechEventSequenceRef.current++}`,
      at: now.toISOString(),
      kind: 'vocalized',
      wordIds: [],
    }));
  };

  const undoSpeechCorrection = () => {
    if (!sessionCorrectionBackup || !saveSessions(sessionCorrectionBackup)) {
      if (sessionCorrectionBackup) showToast('撤销没有保存成功，请检查浏览器存储空间。');
      return;
    }
    commitSessions(sessionCorrectionBackup);
    setSessionCorrectionBackup(null);
    showToast('已撤销上次开口记录修正。');
  };

  const clearLearning = () => {
    if (!window.confirm('确定清空这台设备上的物品卡、播放次数和最近学习状态吗？此操作无法撤销。')) return;
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    commitLearningProfile(clearLearningProfile());
    setMode('demo');
    setWord(null);
    setPoint(null);
    setBbox(null);
    setMessages([{ id: `cleared-${Date.now()}`, role: 'assistant', text: INITIAL_MESSAGE }]);
    showToast('这台设备上的学习记忆已清空。');
  };

  const libraryCards = recentLearningCards(learningProfile);
  const pointGamePreferred = word
    ? POINT_GAME_POOL.find((item) => item.english.toLowerCase() === word.english.toLowerCase()) || null
    : null;
  const ageMonths = calculateAgeMonths(settings.birthDate || null, new Date());
  const bookLevel = maxBookLevelForAge(ageMonths);
  const bookOptions = useMemo(() => bookManifest.books
    .map((book) => ({ book, pages: bookPagesForLevel(book, bookLevel) }))
    .filter((option) => option.pages.length > 0), [bookManifest, bookLevel]);
  const starting = realtime.phase === 'requesting' || realtime.phase === 'connecting';
  const liveVisible = mode === 'live' && realtime.phase !== 'idle';
  const primaryLabel = starting
    ? '正在连接…'
    : mode === 'demo'
      ? word ? '跟芽芽读一遍' : '点一个物品开始吧'
      : realtime.active
        ? realtime.muted ? '点一下继续说话' : '我在听，直接说'
        : '开始和芽芽对话';

  return (
    <div className="app-shell">
      <header className="app-header">
        <Brand />
        <div className="header-actions">
          {product === 'tutor' && config?.configured && (
            <div className="mode-switch" aria-label="学习模式">
              <button type="button" className={mode === 'demo' && !lessonOpen ? 'selected' : ''} onClick={() => changeMode('demo')}><FlaskConical size={15} />演示</button>
              <button type="button" className={mode === 'live' && !lessonOpen ? 'selected' : ''} onClick={() => changeMode('live')}><Camera size={15} />实时</button>
              <button type="button" className={lessonOpen ? 'selected' : ''} onClick={() => void openAudioLesson()}><Headphones size={15} />音频课</button>
            </div>
          )}
          <span className={`connection-pill ${realtime.active && product === 'tutor' ? 'is-connected' : ''}`}>
            {product === 'sprite' ? <Baby size={14} /> : mode === 'demo' ? <FlaskConical size={14} /> : <i />}
            {product === 'sprite' ? '萌宝精灵 · 独立模式' : mode === 'demo' ? '体验演示' : realtime.active ? '实时对话中' : config ? '百炼已就绪' : '检查配置中'}
          </span>
          {product === 'tutor' && <button type="button" className="parent-settings-button sprite-entry" onClick={openSprite} aria-label="打开萌宝精灵"><Baby size={19} /><span>萌宝精灵</span></button>}
          {product === 'tutor' && <a href="/admin" className="parent-settings-button" aria-label="打开调试后台" title="打开调试后台"><Wrench size={19} /><span>调试后台</span></a>}
          {product === 'tutor' && <button type="button" className="parent-settings-button" onClick={() => setSettingsOpen(true)} aria-label="家长设置"><Settings2 size={19} /><span>家长设置</span></button>}
        </div>
      </header>

      {product === 'sprite' ? (
        <SpritePanel config={config} consent={spriteConsent} onConsent={updateSpriteConsent} onExit={() => setProduct('tutor')} />
      ) : (
      <main className="app-main">
        <section className="discovery-column">
          <div className="section-heading">
            <div><span className="eyebrow">LOOK · POINT · SAY</span><h1>小小世界，<em>一起说</em></h1></div>
            <span className="age-badge">{ageMonths} 个月 双语启蒙</span>
          </div>
          {lessonOpen ? (
            <AudioLessonPanel
              plan={dailyPlan}
              preparing={lessonPreparing}
              voice={settings.voice}
              speed={settings.listenOnly ? 'slow' : settings.speed}
              sentenceCount={settings.lessonSentenceCount}
              onExposure={recordAudioLessonExposure}
              onStart={beginLessonRecord}
              onFinish={finishLessonRecord}
              onEnd={closeAudioLesson}
              onError={showToast}
            />
          ) : bookSession ? (
            <BookReader
              book={bookSession.book}
              pages={bookPagesForLevel(bookSession.book, bookLevel)}
              startIndex={bookSession.pageIndex}
              voice={settings.voice}
              speed={settings.speed}
              configured={Boolean(config?.configured)}
              onClose={closeBook}
            />
          ) : pointGameOpen ? (
            <ListenAndPoint
              pool={POINT_GAME_POOL}
              preferredTarget={pointGamePreferred}
              realtimeActive={realtime.active}
              configured={Boolean(config?.configured)}
              voice={settings.voice}
              speed={settings.speed}
              onRealtimeSpeak={(text, item) => realtime.speakText(text, item ? pointCardId(item) : undefined)}
              onExposure={(item) => {
                const cardId = pointCardId(item);
                if (cardId) recordCardExposure(cardId);
              }}
              onAttempt={(item) => {
                const cardId = pointCardId(item);
                if (cardId) commitLearningProfile(recordPointAttempt(learningProfileRef.current, cardId));
              }}
              onClose={closePointGame}
            />
          ) : (
            <>
              <LearningStage
                videoRef={realtime.videoRef}
                liveActive={liveVisible}
                cameraEnabled={realtime.cameraEnabled}
                identifying={identifying}
                point={point}
                bbox={bbox}
                recognizedLabel={word ? `${word.chinese} · ${word.english}` : ''}
                onToggleCamera={toggleCamera}
                onPoint={setPoint}
                onStablePoint={identifyStablePoint}
                onDemoSelect={selectDemoObject}
              />
              <div className="learning-controls">
                <button type="button" className={`primary-learning-button ${realtime.active && !realtime.muted ? 'is-listening' : ''}`} onClick={primaryAction} disabled={starting || (mode === 'live' && !realtime.active && !config?.configured)}>
                  {starting ? <LoaderCircle className="spin" size={24} /> : mode === 'demo' ? <Volume2 size={24} /> : realtime.active && realtime.muted ? <MicOff size={24} /> : <Mic size={24} />}
                  <span>{primaryLabel}</span>
                  {realtime.active && !realtime.muted && <span className="listening-waves"><i /><i /><i /></span>}
                </button>
                <button type="button" className="identify-button" onClick={identify} disabled={mode === 'live' && !realtime.active}>
                  {identifying ? <LoaderCircle className="spin" size={22} /> : <ScanLine size={22} />}
                  <span>{identifying ? '重新识物' : mode === 'live' ? '点选识物' : '这是什么？'}</span>
                </button>
                <button type="button" className="point-game-button" onClick={openPointGame}>
                  <Hand size={20} /><span>听词点图</span>
                </button>
                {(starting || realtime.active) && (
                  <button type="button" className="stop-button" onClick={() => { flushAssistantMessages(); cancelPendingIdentification(); realtime.stop(); stopSpeech(); }} aria-label="结束学习"><Square size={18} fill="currentColor" /><span>结束</span></button>
                )}
              </div>
              <p className="control-caption"><Info size={14} />{mode === 'demo' ? '演示使用内置示例，不会打开摄像头或调用识别模型。' : '点选后只在本机检查取景框是否稳定，触发时才发送一张图片识别；也可直接按“点选识物”。'}</p>
            </>
          )}
        </section>

        <aside className="learning-sidebar">
          <WordCardPanel word={word} speaking={speaking} celebrating={celebrating} onSpeak={repeatWord} />
          <section className="object-library-summary daily-plan-summary" aria-label="今日句卡">
            <div><CalendarDays size={16} /><strong>今日句卡</strong><span>{dailyPlan?.scenario || '尚未生成'}</span></div>
            {dailyPlan?.themes?.length ? <p className="weekly-theme-summary">本周主题：{dailyPlan.themes.join('、')}</p> : null}
            {dailyPlan ? (
              <>
                <ul className="daily-plan-sentences">
                  {dailyPlan.sentences.map((sentence) => (
                    <li key={sentence.id}>
                      <div><strong>{sentence.en}</strong><p>{sentence.zh}</p></div>
                      {sentence.isNew && <em>新句</em>}
                      <small>说过 {sentence.usedCount} 次</small>
                    </li>
                  ))}
                </ul>
                <p>句卡只给家长看，芽芽照读不依赖屏幕。</p>
                {degradedTurns > 0 && <p>模型刚刚没有给出决定，芽芽改读了本地句卡（本次 {degradedTurns} 次）。</p>}
              </>
            ) : <p>开始实时学习后生成，当天刷新也会保留。</p>}
          </section>
          <section className="object-library-summary" aria-label="本机物品库">
            <div><LibraryBig size={16} /><strong>本机物品库</strong><span>{learningProfile.cards.length} 张</span></div>
            {libraryCards.length > 0 ? (
              <ul>{libraryCards.slice(0, 3).map((card) => <li key={card.id}><span>{card.chinese} · {card.english}</span><small>听过 {card.exposureCount} 次</small></li>)}</ul>
            ) : <p>识别成功后自动生成卡片，只保存在这台设备。</p>}
          </section>
          <ChatPanel messages={messages} phase={mode === 'demo' ? 'idle' : realtime.phase} liveActive={realtime.active} />
          <div className="kind-note"><Check size={14} /><span>每一次尝试，都值得鼓励</span></div>
        </aside>
      </main>
      )}

      <footer className="app-footer">{product === 'sprite' ? <><span>萌宝精灵 · 仅前台常亮时进行本机粗判</span><span>不是安全保证，不能替代看护</span></> : <><span>芽芽 · 让好奇心开出语言的小芽</span><span>AI 也会看错，请陪孩子一起确认</span></>}</footer>
      <audio ref={realtime.audioRef} autoPlay playsInline aria-hidden="true" />

      <PassphraseGate
        open={config?.passphraseRequired === true && !appPassphrase}
        error={appPassphraseError}
        onSubmit={submitAppPassphrase}
      />

      {modePromptOpen && (
        <div className="mode-prompt" role="dialog" aria-modal="true" aria-label="选择今天的学习方式">
          <div className="mode-prompt-card">
            <p>今天想用哪种方式？</p>
            <button type="button" onClick={() => { setModePromptOpen(false); changeMode('live'); }}><Camera size={17} />实时对话</button>
            <button type="button" onClick={() => { setModePromptOpen(false); void openAudioLesson(); }}><Headphones size={17} />音频课</button>
          </div>
        </div>
      )}

      <SettingsSheet
        open={settingsOpen}
        settings={settings}
        config={config}
        secure={window.isSecureContext}
        speaking={speaking}
        learningCardCount={learningProfile.cards.length}
        parentConsent={parentConsent}
        onParentConsent={updateParentConsent}
        recordingConsent={recordingConsent}
        onRecordingConsent={updateRecordingConsent}
        onClearLearning={clearLearning}
        onClose={() => setSettingsOpen(false)}
        onVoice={updateVoice}
        onSpeed={updateSpeed}
        onSessionMinutes={updateSessionMinutes}
        onBirthDate={updateBirthDate}
        onWeeklyThemes={updateWeeklyThemes}
        onParticipationSignal={updateParticipationSignal}
        onListenOnly={updateListenOnly}
        onDefaultMode={updateDefaultMode}
        onLessonSentenceCount={updateLessonSentenceCount}
        onTalkerModel={updateTalkerModel}
        bookOptions={bookOptions}
        onOpenBook={openBook}
        books={bookManifest.books}
        curriculum={curriculum}
        dailyPlan={dailyPlan}
        sessions={sessions}
        onReviseSpeech={reviseSpeech}
        onAddParentSpeech={addParentSpeech}
        onUndoSpeechCorrection={undoSpeechCorrection}
        canUndoSpeechCorrection={Boolean(sessionCorrectionBackup)}
        ageMonths={ageMonths}
        onExportBackup={exportBackup}
        onImportBackup={(file) => void importBackup(file)}
        onPreview={() => void speakText('Hello！我是芽芽。我们一起，慢慢说英语。')}
      />

      {toast && <div className="toast" role="status"><Info size={19} /><span>{toast}</span><button type="button" onClick={() => setToast(null)} aria-label="关闭提示"><X size={17} /></button></div>}
    </div>
  );
}
