import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, CalendarDays, Camera, Check, FlaskConical, Hand, Info, LibraryBig, LoaderCircle, Mic, MicOff, ScanLine, Settings2, SkipForward, Square, Volume2, Wrench, X } from 'lucide-react';
import { Brand } from './components/Brand';
import { BookReader } from './components/BookReader';
import { GuidedLesson } from './components/GuidedLesson';
import { PassphraseGate } from './components/PassphraseGate';
import { ChatPanel } from './components/ChatPanel';
import { LearningStage } from './components/LearningStage';
import { ListenAndPoint } from './components/ListenAndPoint';
import { SettingsSheet } from './components/SettingsSheet';
import { WordCardPanel } from './components/WordCardPanel';
import { useRealtimeTutor } from './hooks/useRealtimeTutor';
import { useSpeech } from './hooks/useSpeech';
import { useAudioSafetyAgent } from './hooks/useAudioSafetyAgent';
import { useTutorV2Shadow } from './hooks/useTutorV2Shadow';
import { applyTutorV2MainlineEvidence } from './lib/tutorEvidenceClosure';
import type { TutorV2TurnResponse } from '../shared/tutorV2.ts';
import { DEMO_OBJECTS, INITIAL_MESSAGE, type DemoObject } from './lib/data';
import {
  calculateAgeMonths,
  createCurriculumState,
  getCurrentUnit,
  loadCurriculumState,
  recordChildUtterance,
  recordSentenceExposure,
  saveCurriculumState,
  syncStageForAge,
  type CurriculumState,
} from './lib/curriculum';
import { apiUrl } from './lib/api';
import { bookPagesForLevel, loadBookManifest, maxBookLevelForAge, type BookEntry } from './lib/books';
import { APP_PASSPHRASE_REJECTED_EVENT, appPassphraseHeaders, clearAppPassphrase, loadAppPassphrase, reportAppPassphraseRejected, saveAppPassphrase } from './lib/access';
import { captureVisibleFrame } from './lib/media';
import { clearPerformanceRecords, httpPerformanceErrorCode, performanceErrorCode, recordPerformance, serverTimingDuration } from './lib/performance';
import { recordRealtimeUsage } from './lib/realtimeUsage';
import { reportRealtimeUsage } from './lib/realtimeUsageReporting';
import { loadTutorSettings, saveTutorSettings } from './lib/persona';
import { loadParentConsent, saveParentConsent } from './lib/privacy';
import { parseWordCard } from './lib/tutor';
import { advanceDialogueScaffold, applyGuideCandidate, createDialogueScaffold, extractObjectLabel, normalizeGuideSelection, reportScaffold } from './lib/rag';
import { clearLearningProfile, loadLearningProfile, recentLearningCards, recordExposure, recordIdentification, recordPointAttempt, saveLearningProfile, startLearningSession } from './lib/learning';
import { POINT_GAME_POOL, type PointGameItem } from './lib/pointGame';
import type { GuidedLesson as GuidedLessonModel, GuidedLessonSummary } from './lib/guidedLesson';
import { createBuiltinCoursePackage } from './lib/builtinCourse';
import {
  getActiveCoursePackage,
  flattenCourseActivities,
  installCoursePackage,
  COURSE_PACKAGE_IMPORT_MAX_BYTES,
  loadCourseLibrary,
  saveCourseLibrary,
  setActiveCourse,
  createCoursePackageTemplate,
  type CourseActivityRef,
  type CourseContext,
  type CoursePackage,
} from './lib/coursePackage';
import {
  applyEvidenceToProgress,
  classroomSummary,
  completeClassroomActivity,
  findActivityRef,
  getClassroomProgress,
  guidedActivityForBook,
  guidedLessonFromActivity,
  loadClassroomStore,
  emptyClassroomStore,
  reopenClassroomActivity,
  saveClassroomStore,
  setClassroomProgress,
  type ClassroomProgress,
  type ClassroomSummary,
} from './lib/classroom';
import {
  appendEvidence,
  classifySpeechAgainstTarget,
  emptyEvidenceLedger,
  evidenceSummary,
  loadEvidenceLedger,
  migrateLegacyExposures,
  saveEvidenceLedger,
  type EvidenceDraft,
  type EvidenceSummary,
} from './lib/evidence';
import { buildGuidedReadingScript, type GuidedReadingScript } from './lib/guidedReading';
import { guidedReadingOutcomeSummary } from './lib/guidedReadingOutcome';
import { buildConceptGraph } from './lib/conceptGraph';
import { deriveKnowledgeStates } from './lib/learningEvidence';
import { runLearningAnalyst } from './lib/analystAgents';
import { loadParentGoalSelection, saveParentGoalSelection } from './lib/learningGoal';
import {
  acknowledgeSafetyEvent,
  appendSafetyEvent,
  classifyProfanity,
  emptySafetyLog,
  loadSafetyLog,
  pendingSafetyEvents,
  saveSafetyLog,
  type SafetyEvent,
  type SafetySignal,
} from './lib/safety';
import {
  appendTeachingDecision,
  conceptsForActivityRef,
  decideNextTeachingAction,
  emptyTeachingDecisionLog,
  loadTeachingDecisionLog,
  proposeTeachingCandidates,
  recordTeachingDecisionOutcome,
  saveTeachingDecisionLog,
  type TeachingDecisionOutcomeStatus,
  type TeachingPlanRef,
  type TeachingDecisionSelection,
} from './lib/teachingOrchestrator';
import { runPlannerTeachingChoice } from './lib/plannerAgent';
import { buildLessonPlan, LESSON_ACTION_LABELS, LESSON_EVIDENCE_LABELS, type LessonPlan } from './lib/lessonPlan';
import {
  appendLessonPlanRecord,
  compareLessonPlans,
  emptyLessonPlanHistory,
  latestStoredPlan,
  lessonPlanRefForActivity,
  loadLessonPlanHistory,
  saveLessonPlanHistory,
  type PlanOutcomeNote,
} from './lib/lessonPlanHistory';
import {
  applyLessonPlanOutcome,
  emptyLessonPlanRunStore,
  latestLessonPlanRuns,
  loadLessonPlanRunStore,
  recoverInterruptedLessonPlanRuns,
  saveLessonPlanRunStore,
  startLessonPlanStep,
} from './lib/lessonPlanRun';
import { evaluateSessionReplan } from './lib/sessionReplan';
import { chooseReplanStrategy } from './lib/replanChoice';
import {
  emptyReplanUsageStore,
  loadReplanUsageStore,
  recentReplanRepeatCounts,
  recordReplanUsage,
  saveReplanUsageStore,
} from './lib/sessionReplanUsage';
import { canRepeatLiveSentence } from './lib/liveRepeat';
import { loadDailyPlan, recentDailyPlanSentences, type DailyPlan } from './lib/dailyPlan';
import { appendSession, loadSessions } from './lib/sessions';
import { BACKUP_IMPORT_MAX_BYTES, exportAll, importAll, isBackupImportTooLarge } from './lib/backup';
import { JSON_MAX_NESTING_DEPTH, jsonDepthWithinLimit } from './lib/jsonDepth';
import { clearAllAppStorage, clearLearningRecordStorage, deleteArchiveOutboxDatabase } from './lib/localData';
import { VisionTaskManager } from './lib/visionTasks';
import type { AppConfig, BoundingBox, ChatMessage, DialogueScaffoldState, Identification, IdentificationToolResult, IdentificationTrigger, LearningProfile, Point, SessionMinutes, SpeechSpeed, TutorSettings, VoiceId, VisionTaskIdentity, WordCard } from './lib/types';
import './styles.css';

function practiceInvitation(english: string) {
  return `再听一遍，${english}。`;
}

function localDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

const PARTICIPATION_WINDOW_MS = 4000;
const BUILTIN_COURSE = createBuiltinCoursePackage();
const CONFIG_REQUEST_TIMEOUT_MS = 4000;
const CONFIG_RETRY_DELAY_MS = 500;
const CONFIG_MAX_ATTEMPTS = 2;

function courseContextFor(pkg: CoursePackage, activityKey: string): CourseContext {
  const isBuiltinCourse = pkg.id === BUILTIN_COURSE.id && pkg.revision === BUILTIN_COURSE.revision;
  return {
    source: isBuiltinCourse ? 'builtin' : 'local',
    packageId: pkg.id,
    revision: pkg.revision,
    activityKey,
    ...(!isBuiltinCourse ? { package: pkg } : {}),
  };
}

interface SessionSignals {
  silences: number;
  talkFailures: number;
  parentPaused: boolean;
  parentSkipped: boolean;
  networkError: boolean;
}

const PARENT_SKIP_SUMMARY = '家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容';

function noSessionSignals(): SessionSignals {
  return { silences: 0, talkFailures: 0, parentPaused: false, parentSkipped: false, networkError: false };
}

function safetyAlertText(kind: SafetyEvent['kind']): string {
  if (kind === 'possible_cry_like') {
    return '本机检测到持续的高能人声样模式，可能是哭闹，也可能是笑声、玩具或电视声。课堂已暂停，请家长先看看孩子；这不是对情绪或行为的确认。';
  }
  if (kind === 'loud_sound') {
    return '本机检测到持续较大声，请家长留意环境。课堂没有自动暂停；这只表示音量较大，不是对任何人的行为判断。';
  }
  return '实时转写里出现了成人不当用语。该条内容已从儿童聊天与教学中拦截并暂停课堂，原始转写不会保存；请家长确认后再继续。';
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [configStatus, setConfigStatus] = useState<'loading' | 'ready' | 'unconfigured' | 'unreachable'>('loading');
  const [configFailureReason, setConfigFailureReason] = useState<'timeout' | 'unreachable' | null>(null);
  const configRequestSeqRef = useRef(0);
  const configAbortRef = useRef<AbortController | null>(null);
  const [liveStartPending, setLiveStartPending] = useState(false);
  const liveStartInFlightRef = useRef(false);
  const liveStartSeqRef = useRef(0);
  const suppressBeforeUnloadRef = useRef(false);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [sessionSignals, setSessionSignals] = useState<SessionSignals>(noSessionSignals);
  const [appPassphrase, setAppPassphrase] = useState(loadAppPassphrase);
  const [appPassphraseError, setAppPassphraseError] = useState('');
  const [mode, setMode] = useState<'live' | 'demo'>('demo');
  const [settings, setSettings] = useState<TutorSettings>(loadTutorSettings);
  const ageMonths = calculateAgeMonths(settings.birthDate || null, new Date());
  const ageMonthsRef = useRef(ageMonths);
  ageMonthsRef.current = ageMonths;
  const [parentConsent, setParentConsent] = useState(loadParentConsent);
  const [learningProfile, setLearningProfile] = useState<LearningProfile>(loadLearningProfile);
  const [parentGoalSelection, setParentGoalSelection] = useState(() => loadParentGoalSelection());
  const [curriculum, setCurriculum] = useState<CurriculumState>(loadCurriculumState);
  const curriculumRef = useRef(curriculum);
  const [dailyPlan, setDailyPlan] = useState<DailyPlan | null>(() => loadDailyPlan(localDate()));
  const [sessions, setSessions] = useState(loadSessions);
  const sessionStartedAtRef = useRef<number | null>(null);
  const sessionTurnsRef = useRef(0);
  const sessionChildUtterancesRef = useRef(0);
  const sessionAgeMonthsRef = useRef<number | null>(null);
  const lastObjectLabelRef = useRef('');
  const dialogueScaffoldRef = useRef<DialogueScaffoldState>(createDialogueScaffold());
  const learningProfileRef = useRef(learningProfile);

  function resetDialogueScaffold() {
    dialogueScaffoldRef.current = createDialogueScaffold();
  }
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const reportStorageFailure = useCallback((area: string) => {
    setStorageWarning((current) => current ?? `本机存储写入失败（${area}）。浏览器存储可能已满或被禁用，刚才的更改可能没有保存。请尽快导出备份（如可用）并清理浏览器空间。`);
  }, []);
  const revealSettingsNotice = useCallback(() => {
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('.settings-sheet')?.scrollTo({ top: 0 });
    });
  }, []);
  const [pointGameOpen, setPointGameOpen] = useState(false);
  const [guidedLesson, setGuidedLesson] = useState<GuidedLessonModel | null>(null);
  const [courseLibrary, setCourseLibrary] = useState(loadCourseLibrary);
  const activeCourse = useMemo(() => getActiveCoursePackage(courseLibrary, BUILTIN_COURSE), [courseLibrary]);
  const conceptGraph = useMemo(() => buildConceptGraph(activeCourse), [activeCourse]);
  const parentGoal = useMemo(
    () => (parentGoalSelection ? conceptGraph.goals.find((goal) => goal.goalId === parentGoalSelection.goalId) ?? null : null),
    [conceptGraph, parentGoalSelection],
  );
  const goalPreference = useMemo(
    () => (parentGoal ? { preferredGoalId: parentGoal.goalId, preferredGoalConceptIds: parentGoal.conceptIds } : {}),
    [parentGoal],
  );
  useEffect(() => {
    // 换课程/导入后旧目标不存在：清除，避免静默带走无效偏好。
    if (parentGoalSelection && !parentGoal) {
      saveParentGoalSelection(null);
      setParentGoalSelection(null);
    }
  }, [parentGoalSelection, parentGoal]);
  const activeCourseRef = useRef(activeCourse);
  activeCourseRef.current = activeCourse;
  const [classroomStore, setClassroomStore] = useState(loadClassroomStore);
  const classroomStoreRef = useRef(classroomStore);
  const classroom = useMemo(() => getClassroomProgress(classroomStore, activeCourse, ageMonths), [activeCourse, ageMonths, classroomStore]);
  // 目标是否真的能影响自然顺序：按 decideNextTeachingAction 的真实规则（适龄活动 + 概念交集 + 未完成）计算，
  // 不能用 goal.ageMonths（跨单元共享概念时，月龄外的目标仍可能优先到适龄活动）。
  const goalApplicability = useMemo(() => {
    const eligible = flattenCourseActivities(activeCourse).filter((ref) => ageMonths >= ref.minMonths && ageMonths <= ref.maxMonths);
    const eligibleConcepts = new Set(eligible.flatMap(conceptsForActivityRef));
    const actionableConcepts = new Set(eligible
      .filter((ref) => classroom.activities[ref.key]?.status !== 'completed')
      .flatMap(conceptsForActivityRef));
    return {
      applicableGoalIds: conceptGraph.goals.filter((goal) => goal.conceptIds.some((id) => eligibleConcepts.has(id))).map((goal) => goal.goalId),
      actionableGoalIds: conceptGraph.goals.filter((goal) => goal.conceptIds.some((id) => actionableConcepts.has(id))).map((goal) => goal.goalId),
    };
  }, [activeCourse, ageMonths, classroom, conceptGraph]);
  const classroomRef = useRef(classroom);
  classroomRef.current = classroom;
  const [evidenceLedger, setEvidenceLedger] = useState(loadEvidenceLedger);
  const evidenceLedgerRef = useRef(evidenceLedger);
  const [tutorEvidenceClosure, setTutorEvidenceClosure] = useState<{ turnId: string; applied: boolean; reason: string } | null>(null);
  const knowledgeStates = useMemo(() => deriveKnowledgeStates(evidenceLedger), [evidenceLedger]);
  const [safetyLog, setSafetyLog] = useState(loadSafetyLog);
  const safetyLogRef = useRef(safetyLog);
  const [decisionLog, setDecisionLog] = useState(loadTeachingDecisionLog);
  const decisionLogRef = useRef(decisionLog);
  const [lessonPlanHistory, setLessonPlanHistory] = useState(loadLessonPlanHistory);
  const lessonPlanHistoryRef = useRef(lessonPlanHistory);
  const [lessonPlanRunStore, setLessonPlanRunStore] = useState(() => recoverInterruptedLessonPlanRuns(loadLessonPlanRunStore()).store);
  const lessonPlanRunStoreRef = useRef(lessonPlanRunStore);
  const [replanUsageStore, setReplanUsageStore] = useState(loadReplanUsageStore);
  const replanUsageStoreRef = useRef(replanUsageStore);
  const [guidedReplanStrategy, setGuidedReplanStrategy] = useState<string | null>(null);
  const [guidedOpening, setGuidedOpening] = useState(false);
  const guidedOpeningRef = useRef(false);
  const activeDecisionRef = useRef<{
    id: string;
    kind: 'guided_words' | 'live_dialogue' | 'guided_reading';
    activityKey: string | null;
    evidenceIdsAtStart: string[];
    activityCompletedAtStart: boolean;
  } | null>(null);
  // 仅真实 live 结束 effect 读取（不走 state 依赖，避免新 live 在 starting 时因信号清零被误结算为 interrupted）。
  const parentSkipRef = useRef(false);
  const nextLessonPlanRef = useRef<LessonPlan | null>(null);
  const replanAdviceRef = useRef<ReturnType<typeof evaluateSessionReplan> | null>(null);
  const pauseForSafetyRef = useRef<() => void>(() => undefined);
  const stopSpeechForSafetyRef = useRef<() => void>(() => undefined);
  const liveActivityRefRef = useRef<CourseActivityRef | null>(null);
  const activeCourseContextRef = useRef<CourseContext | null>(null);
  const lastPlayedSentenceRef = useRef<{ id: string; en: string; zh: string } | null>(null);
  const [lastPlayedSentence, setLastPlayedSentence] = useState<{ id: string; en: string; zh: string } | null>(null);
  const tutorV2 = useTutorV2Shadow({
    enabled: config?.v2Features?.tutor === true,
    sessionBindingEnabled: config?.v2Features?.tutorSessionBinding === true,
    sessionRecoveryEnabled: config?.v2Features?.tutor === true
      && (config?.v2Features?.tutorSession === true || config?.v2Features?.tutorSessionBinding === true),
    conceptGraph,
    knowledgeStates,
    ageMonths,
    activeConceptId: lastPlayedSentence ? `sentence:${lastPlayedSentence.id}` : null,
  });
  const realtimePlaybackBlockedRef = useRef(false);
  const [liveRepeatDecisionId, setLiveRepeatDecisionId] = useState<string | null>(null);
  const liveRepeatGuardRef = useRef<string | null>(null);
  const [bookSession, setBookSession] = useState<{ book: BookEntry; pageIndex: number; mode: 'free' | 'guided'; guidedScript: GuidedReadingScript | null } | null>(null);
  const bookManifest = useMemo(() => loadBookManifest(), []);
  const micBeforeSpeechRef = useRef(false);
  const celebrationTimerRef = useRef<number | null>(null);
  const bboxTimerRef = useRef<number | null>(null);
  const participationRef = useRef<{ sentence: { id: string; en: string; zh: string }; playedAt: number; timer: number } | null>(null);

  const showToast = useCallback((message: string) => setToast(message), []);
  // 取消尚未完成的实时启动：立即释放防双击锁/加载态（允许用户马上重新开始），并递增 seq 让旧启动的续体静默退出。
  const cancelPendingLiveStart = useCallback(() => {
    liveStartSeqRef.current += 1;
    if (liveStartInFlightRef.current) {
      liveStartInFlightRef.current = false;
      setLiveStartPending(false);
    }
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const refreshConfig = useCallback(async () => {
    const requestSeq = configRequestSeqRef.current + 1;
    configRequestSeqRef.current = requestSeq;
    configAbortRef.current?.abort();
    setConfigStatus('loading');
    setConfigFailureReason(null);
    let lastFailure: 'timeout' | 'unreachable' = 'unreachable';
    for (let attempt = 1; attempt <= CONFIG_MAX_ATTEMPTS; attempt += 1) {
      const controller = new AbortController();
      configAbortRef.current = controller;
      let timedOut = false;
      const timeoutTimer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, CONFIG_REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(apiUrl('/config'), { signal: controller.signal });
        if (!response.ok) throw new Error('config unavailable');
        const value = await response.json() as AppConfig;
        if (configRequestSeqRef.current !== requestSeq) return;
        setConfig(value);
        setConfigStatus(value.configured ? 'ready' : 'unconfigured');
        setConfigFailureReason(null);
        setMode(value.configured ? 'live' : 'demo');
        return;
      } catch {
        if (configRequestSeqRef.current !== requestSeq) return;
        lastFailure = timedOut ? 'timeout' : 'unreachable';
      } finally {
        window.clearTimeout(timeoutTimer);
      }
      if (attempt < CONFIG_MAX_ATTEMPTS) {
        await new Promise((resolve) => window.setTimeout(resolve, CONFIG_RETRY_DELAY_MS));
        if (configRequestSeqRef.current !== requestSeq) return;
      }
    }
    if (configRequestSeqRef.current !== requestSeq) return;
    setConfig(null);
    setConfigFailureReason(lastFailure);
    setConfigStatus('unreachable');
  }, []);
  useEffect(() => {
    void refreshConfig();
    return () => {
      configRequestSeqRef.current += 1;
      configAbortRef.current?.abort();
    };
  }, [refreshConfig]);

  useEffect(() => {
    if (!saveTutorSettings(settings)) reportStorageFailure('设置');
  }, [settings, reportStorageFailure]);

  const commitLearningProfile = useCallback((next: LearningProfile) => {
    learningProfileRef.current = next;
    setLearningProfile(next);
  }, []);

  useEffect(() => {
    if (!saveLearningProfile(learningProfile)) reportStorageFailure('物品卡与学习档案');
  }, [learningProfile, reportStorageFailure]);

  const commitCurriculum = useCallback((next: CurriculumState) => {
    curriculumRef.current = next;
    setCurriculum(next);
  }, []);

  useEffect(() => {
    if (!saveCurriculumState(curriculum)) reportStorageFailure('每日句卡与课程进度');
  }, [curriculum, reportStorageFailure]);

  useEffect(() => {
    const migrated = migrateLegacyExposures(evidenceLedgerRef.current, curriculumRef.current.records, new Date());
    if (migrated.added > 0) {
      evidenceLedgerRef.current = migrated.ledger;
      setEvidenceLedger(migrated.ledger);
    }
  }, []);

  useEffect(() => {
    if (!saveCourseLibrary(courseLibrary)) reportStorageFailure('课程库');
  }, [courseLibrary, reportStorageFailure]);

  useEffect(() => {
    if (!saveClassroomStore(classroomStore)) reportStorageFailure('课堂进度');
  }, [classroomStore, reportStorageFailure]);

  useEffect(() => {
    if (!saveEvidenceLedger(evidenceLedger)) reportStorageFailure('学习证据');
  }, [evidenceLedger, reportStorageFailure]);

  const commitClassroom = useCallback((next: ClassroomProgress) => {
    const store = setClassroomProgress(classroomStoreRef.current, next);
    classroomStoreRef.current = store;
    setClassroomStore(store);
  }, []);

  const commitEvidence = useCallback((draft: EvidenceDraft) => {
    const appended = appendEvidence(evidenceLedgerRef.current, draft, new Date());
    if (!appended) return null;
    evidenceLedgerRef.current = appended.ledger;
    setEvidenceLedger(appended.ledger);
    const pkg = activeCourseRef.current;
    const progress = getClassroomProgress(classroomStoreRef.current, pkg, ageMonthsRef.current);
    const next = applyEvidenceToProgress(progress, pkg, appended.event);
    if (next !== progress) commitClassroom(next);
    return appended.event;
  }, [commitClassroom]);

  const recordActivityEvidence = useCallback((activityKey: string, draft: EvidenceDraft) => {
    return commitEvidence({ ...draft, activityKey });
  }, [commitEvidence]);

  // Phase 1D (default off): only a successful V2 realtime-mainline reply reaches
  // this callback. The rule proposal is applied once to the existing local
  // Evidence ledger; Mastery/FSRS are re-derived from that ledger by existing rules.
  const handleTutorV2MainlineTurn = useCallback((turn: TutorV2TurnResponse) => {
    tutorV2.adoptTurn(turn);
    const closureEnabled = config?.v2Features?.tutor === true
      && config?.v2Features?.tutorMainline === true
      && config?.v2Features?.tutorEvidence === true;
    if (!closureEnabled) return;
    const snapshot = tutorV2.getSnapshot();
    const outcome = applyTutorV2MainlineEvidence({
      enabled: true,
      ledger: evidenceLedgerRef.current,
      turn,
      sessionId: snapshot.sessionId,
      learnerId: snapshot.learnerId,
    });
    if (outcome.applied && outcome.event) {
      evidenceLedgerRef.current = outcome.ledger;
      setEvidenceLedger(outcome.ledger);
    }
    setTutorEvidenceClosure({ turnId: turn.turnId, applied: outcome.applied, reason: outcome.reason });
  }, [config, tutorV2]);

  useEffect(() => {
    if (!saveSafetyLog(safetyLog)) reportStorageFailure('安全提醒');
  }, [safetyLog, reportStorageFailure]);

  useEffect(() => {
    if (!saveTeachingDecisionLog(decisionLog)) reportStorageFailure('教学决策');
  }, [decisionLog, reportStorageFailure]);

  useEffect(() => {
    if (!saveLessonPlanHistory(lessonPlanHistory)) reportStorageFailure('计划历史');
  }, [lessonPlanHistory, reportStorageFailure]);

  useEffect(() => {
    if (!saveLessonPlanRunStore(lessonPlanRunStore)) reportStorageFailure('计划执行记录');
  }, [lessonPlanRunStore, reportStorageFailure]);

  useEffect(() => {
    if (!saveReplanUsageStore(replanUsageStore)) reportStorageFailure('策略使用记录');
  }, [replanUsageStore, reportStorageFailure]);

  useEffect(() => {
    const refresh = () => setClockNow(Date.now());
    // 只在确实临近下一次到期复习时安排一次性定时器，避免无关的周期 tick 干扰实时课堂/测试时钟。
    const now = Date.now();
    const nextDue = knowledgeStates
      .filter((state) => state.status !== 'needs_review' && state.nextReviewAt)
      .map((state) => Date.parse(state.nextReviewAt || ''))
      .filter((time) => Number.isFinite(time) && time > now)
      .sort((a, b) => a - b)[0];
    const timer = typeof nextDue === 'number'
      ? window.setTimeout(refresh, Math.min(60 * 60 * 1000, Math.max(1000, nextDue - now + 250)))
      : null;
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [clockNow, knowledgeStates]);

  const settleActiveDecision = useCallback((status: TeachingDecisionOutcomeStatus, resultSummary: string) => {
    const active = activeDecisionRef.current;
    if (!active) return;
    const seenAtStart = new Set(active.evidenceIdsAtStart);
    const newEvidenceIds = evidenceLedgerRef.current.events
      .filter((event) => !seenAtStart.has(event.id))
      .map((event) => event.id);
    const updated = recordTeachingDecisionOutcome(decisionLogRef.current, active.id, {
      status,
      activityKey: active.activityKey,
      resultSummary,
      evidenceIds: newEvidenceIds,
    }, new Date(), { allowIncompleteToCompleted: true });
    if (!updated) {
      activeDecisionRef.current = null;
      return;
    }
    if (updated.changed) {
      decisionLogRef.current = updated.log;
      setDecisionLog(updated.log);
    }
    const outcome = updated.entry.outcome;
    if (outcome) {
      const applied = applyLessonPlanOutcome(lessonPlanRunStoreRef.current, active.id, outcome, new Date());
      if (applied?.changed) {
        lessonPlanRunStoreRef.current = applied.store;
        setLessonPlanRunStore(applied.store);
      }
    }
    // incomplete 后孩子可能点“再练一次”并最终全部达标；保留尝试引用以便单向升级，其余终态立即清理。
    const retryable = status === 'incomplete' && updated.entry.outcome?.status === 'incomplete';
    if (!retryable) activeDecisionRef.current = null;
  }, []);

  const rememberLessonPlan = useCallback((plan: LessonPlan, decisionId?: string) => {
    const appended = appendLessonPlanRecord(lessonPlanHistoryRef.current, plan, new Date(), decisionId ? { decisionId } : undefined);
    if (!appended.stored) return;
    lessonPlanHistoryRef.current = appended.history;
    setLessonPlanHistory(appended.history);
  }, []);

  const beginLessonPlanRunStep = useCallback((plan: LessonPlan | null, planRef: TeachingPlanRef | undefined, decisionId: string | null) => {
    if (!plan || !planRef || !decisionId) return;
    const started = startLessonPlanStep(lessonPlanRunStoreRef.current, plan, planRef.stepId, new Date(), { decisionId });
    if (!started) return;
    lessonPlanRunStoreRef.current = started.store;
    setLessonPlanRunStore(started.store);
  }, []);

  const recordTeachingDecision = useCallback((
    decision: ReturnType<typeof decideNextTeachingAction>,
    selection: TeachingDecisionSelection | undefined,
    planRef: TeachingPlanRef | undefined,
    kind: 'guided_words' | 'live_dialogue' | 'guided_reading',
  ) => {
    // 新决策开始意味着上一活动被替代；先为上一尝试留下 interrupted，避免结果永远悬空。
    if (activeDecisionRef.current) settleActiveDecision('interrupted', '被新的教学活动替代，未完成原活动');
    const appended = appendTeachingDecision(decisionLogRef.current, decision, new Date(), selection, planRef);
    if (!appended) return null;
    decisionLogRef.current = appended.log;
    setDecisionLog(appended.log);
    const priorClassroom = getClassroomProgress(classroomStoreRef.current, activeCourseRef.current, ageMonthsRef.current);
    activeDecisionRef.current = {
      id: appended.entry.id,
      kind,
      activityKey: decision.activityKey,
      evidenceIdsAtStart: evidenceLedgerRef.current.events.map((event) => event.id),
      activityCompletedAtStart: Boolean(decision.activityKey && priorClassroom.activities[decision.activityKey]?.status === 'completed'),
    };
    // 新决策/新活动开始：上一活动的跳过原因不能泄漏到新实时课。
    parentSkipRef.current = false;
    setLiveRepeatDecisionId(null);
    liveRepeatGuardRef.current = null;
    // 新决策/新活动从零开始计连续沉默与 talk 失败，不能把上一活动的信号错归因到新活动。
    setSessionSignals(noSessionSignals());
    return appended.entry.id;
  }, [settleActiveDecision]);

  useEffect(() => {
    const handlePageLeave = () => {
      const active = activeDecisionRef.current;
      if (!active) return;
      const seenAtStart = new Set(active.evidenceIdsAtStart);
      const newEvidenceIds = evidenceLedgerRef.current.events
        .filter((event) => !seenAtStart.has(event.id))
        .map((event) => event.id);
      const updated = recordTeachingDecisionOutcome(decisionLogRef.current, active.id, {
        status: 'interrupted',
        activityKey: active.activityKey,
        resultSummary: '页面刷新或关闭，未记录到活动完成结果',
        evidenceIds: newEvidenceIds,
      }, new Date());
      if (updated?.changed) {
        decisionLogRef.current = updated.log;
        try {
          saveTeachingDecisionLog(updated.log);
        } catch {
          // 页面离开时写存储失败不阻塞卸载；内存状态仍保持未完成，不伪造结果。
        }
        const outcome = updated.entry.outcome;
        if (outcome) {
          const applied = applyLessonPlanOutcome(lessonPlanRunStoreRef.current, active.id, outcome, new Date());
          if (applied?.changed) {
            lessonPlanRunStoreRef.current = applied.store;
            try {
              saveLessonPlanRunStore(applied.store);
            } catch {
              // 同上：离开页面时写失败不阻塞卸载。
            }
          }
        }
      }
      activeDecisionRef.current = null;
    };
    window.addEventListener('beforeunload', handlePageLeave);
    window.addEventListener('pagehide', handlePageLeave);
    return () => {
      window.removeEventListener('beforeunload', handlePageLeave);
      window.removeEventListener('pagehide', handlePageLeave);
    };
  }, []);

  const chooseDecisionFor = useCallback(async (input: Parameters<typeof proposeTeachingCandidates>[0]) => {
    const candidates = proposeTeachingCandidates(input);
    if (candidates.length <= 1) {
      return {
        decision: candidates[0].decision,
        selection: { mode: 'rule-only' as const, candidateIds: candidates.map((candidate) => candidate.candidateId), chosenCandidateId: candidates[0].candidateId },
      };
    }
    if (!config?.configured) {
      return {
        decision: candidates[0].decision,
        selection: {
          mode: 'fallback' as const,
          candidateIds: candidates.map((candidate) => candidate.candidateId),
          chosenCandidateId: 'c1',
          fallbackReason: 'not_configured',
        },
      };
    }
    const primaryRef = findActivityRef(input.course, candidates[0].decision.activityKey);
    return (await runPlannerTeachingChoice({
      candidates,
      courseContext: primaryRef ? courseContextFor(input.course, primaryRef.key) : null,
      ageMonths: input.ageMonths,
      remainingMs: input.remainingMs,
    })).outcome;
  }, [config?.configured]);

  const recordSafetySignal = useCallback((signal: SafetySignal) => {
    const appended = appendSafetyEvent(safetyLogRef.current, signal, new Date());
    if (!appended) return null;
    safetyLogRef.current = appended.log;
    setSafetyLog(appended.log);
    if (appended.event.severity === 'pause') {
      pauseForSafetyRef.current();
      stopSpeechForSafetyRef.current();
    }
    showToast(appended.event.severity === 'pause'
      ? '声音守护已暂停课堂，请家长先查看安全提醒。'
      : '声音守护：检测到持续较大声，请家长留意环境。');
    return appended.event;
  }, [showToast]);

  // FSRS 只负责复习节奏；课程进度由课堂活动与证据账本分别记录，不再用曝光次数宣布单元完成。
  function finishSentenceExposure(sentence: { id: string; en: string; zh: string }, playedAt: Date, childResponded: boolean) {
    const recorded = recordSentenceExposure(curriculumRef.current, sentence, playedAt, {
      childResponded,
      participationSignal: settings.participationSignal,
    });
    commitCurriculum(recorded);
    commitEvidence({
      kind: 'exposure',
      context: 'live',
      activityKey: liveActivityRefRef.current?.key || null,
      targetId: sentence.id,
    });
  }

  function flushParticipationWindow() {
    const pending = participationRef.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    participationRef.current = null;
    finishSentenceExposure(pending.sentence, new Date(pending.playedAt), false);
  }

  function discardParticipationWindow() {
    const pending = participationRef.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    participationRef.current = null;
  }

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
    setSessions(appendSession({
      startedAt: new Date(startedAt).toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt),
      turns: sessionTurnsRef.current,
      childUtterances: sessionChildUtterancesRef.current,
    }));
  }, []);

  const sessionAgeMonths = useCallback(
    () => sessionAgeMonthsRef.current ?? calculateAgeMonths(settings.birthDate || null, new Date()),
    [settings.birthDate],
  );

  const realtime = useRealtimeTutor({
    onChildTranscript: (text) => {
      if (settings.soundSafetyEnabled) {
        const profanity = classifyProfanity(text);
        if (profanity.matched) {
          recordSafetySignal({
            kind: 'profanity_text',
            severity: 'pause',
            source: 'transcript',
            categories: profanity.categories,
          });
          // 不当用语不进入儿童聊天、学习证据、FSRS 或 TALKER；随后到达的 childTranscript 会因麦克风静音被拦截。
          return;
        }
      }
      sessionChildUtterancesRef.current += 1;
      const target = lastPlayedSentenceRef.current;
      const speechMatch = target ? classifySpeechAgainstTarget(text, target) : undefined;
      dialogueScaffoldRef.current = advanceDialogueScaffold(dialogueScaffoldRef.current, {
        type: 'child_output',
        text,
        ...(speechMatch ? { targetMatch: speechMatch, confidence: speechMatch === 'target_phrase_heard' ? 0.75 : 0.3 } : {}),
      });
      setMessages((current) => [...current, { id: `child-${Date.now()}`, role: 'child', text }]);
      const now = new Date();
      commitCurriculum(recordChildUtterance(curriculumRef.current, text, now, target?.id));
      if (target) {
        commitEvidence({
          kind: 'speech_target',
          context: 'live',
          activityKey: liveActivityRefRef.current?.key || null,
          targetId: target.id,
          match: speechMatch || 'other_speech',
        });
      }
      const pending = participationRef.current;
      if (pending && Date.now() - pending.playedAt <= PARTICIPATION_WINDOW_MS) {
        window.clearTimeout(pending.timer);
        participationRef.current = null;
        finishSentenceExposure(pending.sentence, new Date(pending.playedAt), true);
      }
      if (config?.v2Features?.tutor && !config?.v2Features?.tutorMainline) {
        // Phase 3 shadow only: observe the same voice transcript without blocking V1 /api/talk or speech.
        void tutorV2.sendTurn({ type: 'voice_transcript', text });
      }
    },
    onChildNoResponse: () => {
      dialogueScaffoldRef.current = advanceDialogueScaffold(dialogueScaffoldRef.current, { type: 'no_response' });
      setSessionSignals((prev) => ({ ...prev, silences: Math.min(9, prev.silences + 1) }));
    },
    onRealtimeUsage: (responseId, usage) => {
      if (!config?.v2Features?.realtimeUsage) return;
      const recorded = recordRealtimeUsage(responseId, usage);
      if (recorded && config.v2Features.realtimeUsageReporting) void reportRealtimeUsage(usage);
    },
    onAssistantDelta: (responseId, text) => {
      pendingAssistantMessagesRef.current.set(responseId, { text, pending: true });
      if (assistantFrameRef.current !== null) return;
      assistantFrameRef.current = window.requestAnimationFrame(flushAssistantMessages);
    },
    onAssistantDone: (responseId, text, playback) => {
      sessionTurnsRef.current += 1;
      pendingAssistantMessagesRef.current.set(responseId, { text, translation: playback.translation || undefined, pending: false });
      flushAssistantMessages();
      // 音频未真正播放（自动播放被浏览器拦截等）时，不把 response.done 当作“已听”：
      // 不记卡片/句卡 exposure，避免未听到就完成课堂/推进 FSRS。
      const playbackBlocked = realtimePlaybackBlockedRef.current;
      if (!playbackBlocked && playback.learningCardId) recordCardExposure(playback.learningCardId);
      if (!playbackBlocked && playback.sentenceId) {
        const sentence = dailyPlan?.sentences.find((item) => item.id === playback.sentenceId);
        if (sentence) {
          lastPlayedSentenceRef.current = sentence;
          setLastPlayedSentence({ id: sentence.id, en: sentence.en, zh: sentence.zh });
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
      setSessionSignals((prev) => ({ ...prev, silences: 0, talkFailures: 0 }));
      commitEvidence({
        kind: 'vocalization',
        context: 'live',
        activityKey: liveActivityRefRef.current?.key || null,
      });
    },
    onTalkFailure: (count) => {
      setSessionSignals((prev) => ({ ...prev, talkFailures: Math.max(prev.talkFailures, Math.min(9, count || 0)) }));
    },
    onTalkSuccess: () => {
    setSessionSignals((prev) => (prev.talkFailures ? { ...prev, talkFailures: 0 } : prev));
    },
    onTutorV2Turn: handleTutorV2MainlineTurn,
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
    onNetworkError: () => setSessionSignals((prev) => ({ ...prev, networkError: true })),
    onNetworkRecovered: () => setSessionSignals((prev) => (prev.networkError ? { ...prev, networkError: false } : prev)),
        onError: showToast,
        onMediaFallback: () => showToast('摄像头不可用，已自动改用纯语音继续本次实时对话（不启用摄像头）；可在家长设置固定开启纯语音模式。'),
  onPlaybackBlocked: () => {
    realtimePlaybackBlockedRef.current = true;
    showToast('声音未播放，本次不会记为已听。请点“没声音？点此重播”或检查设备静音开关。');
  },
    onPlaybackStarted: () => {
      realtimePlaybackBlockedRef.current = false;
    },
  }, () => {
    const mainlineEnabled = config?.v2Features?.tutor === true && config?.v2Features?.tutorMainline === true;
    const tutorV2Snapshot = mainlineEnabled ? tutorV2.getSnapshot() : null;
    return {
      objectLabel: lastObjectLabelRef.current,
      ageMonths: sessionAgeMonths(),
      scaffold: reportScaffold(dialogueScaffoldRef.current),
      courseContext: activeCourseContextRef.current,
      ...(tutorV2Snapshot ? { tutorV2: tutorV2Snapshot } : {}),
    };
  });
  useEffect(() => {
    if (realtime.active) {
      if (sessionStartedAtRef.current === null) sessionStartedAtRef.current = Date.now();
      return;
    }
    realtimePlaybackBlockedRef.current = false;
    finishSessionRecord();
    setSessionSignals((prev) => (prev.silences || prev.talkFailures ? { ...prev, silences: 0, talkFailures: 0 } : prev));
    const active = activeDecisionRef.current;
    if (active?.kind === 'live_dialogue') {
      const pkg = activeCourseRef.current;
      const ref = active.activityKey ? findActivityRef(pkg, active.activityKey) : null;
      const sentenceIds = ref?.activity.type === 'live_dialogue' ? ref.activity.sentences.map((sentence) => sentence.id) : [];
      // 用“本次新增的 live exposure 证据”判断本次播放，不能拿历史上已完成的 classroom 状态冒充本次完成。
      const seenAtStart = new Set(active.evidenceIdsAtStart);
      const playedThisAttempt = new Set(evidenceLedgerRef.current.events
        .filter((event) => event.kind === 'exposure' && event.context === 'live'
          && event.activityKey === active.activityKey && !seenAtStart.has(event.id))
        .map((event) => event.targetId)
        .filter((targetId): targetId is string => typeof targetId === 'string'));
      const playedCount = sentenceIds.filter((sentenceId) => playedThisAttempt.has(sentenceId)).length;
      const parentSkipped = parentSkipRef.current;
      const completed = !parentSkipped && sentenceIds.length > 0 && playedCount === sentenceIds.length;
      settleActiveDecision(
        completed ? 'completed' : 'interrupted',
        parentSkipped
          ? PARENT_SKIP_SUMMARY
          : completed
          ? `本次实时句卡 ${playedCount}/${sentenceIds.length} 已完整播放`
          : `实时课堂结束，本次仅完整播放 ${playedCount}/${sentenceIds.length} 句`,
      );
      parentSkipRef.current = false;
    }
  }, [finishSessionRecord, realtime.active, settleActiveDecision]);

  useEffect(() => () => finishSessionRecord(), [finishSessionRecord]);

  // 只在剩余 1 分钟阈值处触发一次刷新，避免周期 tick 干扰实时课堂/假时钟测试。
  useEffect(() => {
    if (!realtime.active) return;
    const startedAt = sessionStartedAtRef.current;
    if (startedAt === null) return;
    const totalMs = settings.sessionMinutes * 60_000;
    const triggerIn = Math.max(0, totalMs - 60_000 - (Date.now() - startedAt));
    const timer = window.setTimeout(() => setClockNow(Date.now()), Math.min(triggerIn + 250, 24 * 60 * 60 * 1000));
    return () => window.clearTimeout(timer);
  }, [realtime.active, settings.sessionMinutes]);

  const { speak, stop: stopSpeech, speaking } = useSpeech();
  stopSpeechForSafetyRef.current = stopSpeech;
  pauseForSafetyRef.current = () => {
    if (realtime.active) realtime.setMicrophoneMuted(true);
  };
  const audioSafetyAgent = useAudioSafetyAgent({
    enabled: settings.soundSafetyEnabled && parentConsent && realtime.active,
    stream: realtime.localAudioStream,
    onSignal: recordSafetySignal,
  });
  useEffect(() => {
    if (audioSafetyAgent.error) showToast(audioSafetyAgent.error);
  }, [audioSafetyAgent.error, showToast]);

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
        speed: settings.speed,
        configured: Boolean(config?.configured),
        onPlaybackChange: playbackChange,
        onPlaybackEnd: learningCardId ? () => recordCardExposure(learningCardId) : undefined,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '语音暂时没有播放成功，请再试一次。');
    }
  }, [config?.configured, playbackChange, realtime.active, realtime.speakText, recordCardExposure, settings, showToast, speak]);

  // 家长知识脚本试听只走本地 TTS/设备语音，绝不走实时模型（不能把脚本当 user 消息发给课堂）。
  const speakKnowledgePreview = useCallback(async (text: string) => {
    try {
      await speak({
        text,
        voice: settings.voice,
        speed: settings.speed,
        configured: Boolean(config?.configured),
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '语音暂时没有播放成功，请再试一次。');
    }
  }, [config?.configured, settings, showToast, speak]);

  const pointCardId = useCallback((item: PointGameItem) => (
    learningProfileRef.current.cards.find((card) => card.english.toLowerCase() === item.english.toLowerCase())?.id
  ), []);

  // 从进行中的活动直接切到另一个活动/模式时先确认；取消不产生任何副作用。
  // 消息以“确认结束”开头，既有测试夹具会自动接受；新用例在 native 模式逐项验证。
  const confirmLeaveActiveActivity = useCallback((nextLabel: string) => {
    if (!activeDecisionRef.current) return true;
    return window.confirm(`确认结束当前活动并切换到${nextLabel}？当前活动将记为未完成；已产生的学习记录保留。`);
  }, []);

  const openPointGame = () => {
    if (!confirmLeaveActiveActivity('听词点图')) return;
    cancelPendingLiveStart();
    setSessionSignals(noSessionSignals());
    setGuidedReplanStrategy(null);
    settleActiveDecision('interrupted', '切换到听词点图，未完成当前活动');
    cancelPendingIdentification();
    stopSpeech();
    clearPendingAssistantMessages();
    realtime.setLoopPaused(true);
    setGuidedLesson(null);
    setBookSession(null);
    setPointGameOpen(true);
  };

  const closePointGame = () => {
    setPointGameOpen(false);
    realtime.setLoopPaused(false);
  };
  const requestClosePointGame = () => {
    if (!window.confirm('确认退出听词点图？本局点按记录会保留，不会因此记为完成或新掌握。')) return;
    closePointGame();
  };

  const guidedLessonOpen = guidedLesson !== null;
  const openGuidedLesson = useCallback((preferredActivityKey?: string) => {
    if (guidedOpeningRef.current) return;
    if (!confirmLeaveActiveActivity('导学小课堂')) return;
    cancelPendingLiveStart();
    guidedOpeningRef.current = true;
    setGuidedOpening(true);
    const planAtStart = nextLessonPlanRef.current;
    const adviceAtStart = replanAdviceRef.current;
    const input = {
      course: activeCourse,
      progress: classroom,
      knowledgeStates,
      ageMonths,
      nowMs: Date.now(),
      requestedMode: 'guided_words',
      remainingMs: settings.sessionMinutes * 60_000,
      ...(preferredActivityKey ? { preferredActivityKey } : {}),
      ...goalPreference,
    } as const;
    void (async () => {
      try {
      const outcome = await chooseDecisionFor(input);
      const decision = outcome.decision;
      const ref = findActivityRef(activeCourse, decision.activityKey);
      const lesson = ref ? guidedLessonFromActivity(ref) : null;
      if (!lesson) {
        showToast(decision.rationale || '当前课程包里没有可用的听词点图活动。');
        return;
      }
      let appliedStrategy: string | null = null;
      let replanSelection: TeachingDecisionSelection | undefined;
      if (adviceAtStart?.action === 'change_strategy'
        && adviceAtStart.activityKey === decision.activityKey
        && ref
        && decision.safetyFlags.length === 0) {
        const choice = await chooseReplanStrategy({
          advice: adviceAtStart,
          baseDecision: decision,
          activityRef: ref,
          courseContext: courseContextFor(activeCourse, ref.key),
          ageMonths,
          remainingMs: settings.sessionMinutes * 60_000,
          configured: Boolean(config?.configured),
        });
        if (choice) {
          appliedStrategy = choice.strategyId;
          replanSelection = choice.selection;
        }
      }
      const planRef = lessonPlanRefForActivity(planAtStart, decision.activityKey) || undefined;
      const decisionId = recordTeachingDecision(decision, outcome.selection, planRef, 'guided_words');
      if (planAtStart) rememberLessonPlan(planAtStart, decisionId || undefined);
      beginLessonPlanRunStep(planAtStart, planRef, decisionId);
      if (appliedStrategy && decisionId && decision.activityKey) {
        const usage = recordReplanUsage(replanUsageStoreRef.current, {
          strategyId: appliedStrategy,
          activityKey: decision.activityKey,
          decisionId,
          selection: replanSelection,
        }, new Date());
        if (usage?.changed) {
          replanUsageStoreRef.current = usage.store;
          setReplanUsageStore(usage.store);
        }
      }
      setGuidedReplanStrategy(appliedStrategy);
      cancelPendingIdentification();
      stopSpeech();
      clearPendingAssistantMessages();
      realtime.setLoopPaused(true);
      setPointGameOpen(false);
      setBookSession(null);
      setSettingsOpen(false);
      setGuidedLesson(lesson);
      } catch (error) {
        showToast(error instanceof Error ? error.message : '导学暂时没有准备好，请再试一次。');
      } finally {
        guidedOpeningRef.current = false;
        setGuidedOpening(false);
      }
    })();
  }, [activeCourse, ageMonths, beginLessonPlanRunStep, cancelPendingIdentification, cancelPendingLiveStart, chooseDecisionFor, classroom, clearPendingAssistantMessages, config?.configured, goalPreference, knowledgeStates, realtime.setLoopPaused, recordTeachingDecision, rememberLessonPlan, settings.sessionMinutes, showToast, stopSpeech]);

  const closeGuidedLesson = useCallback(() => {
    settleActiveDecision('interrupted', '在完成全部目标前退出导学小课堂');
    setGuidedLesson(null);
    setGuidedReplanStrategy(null);
    realtime.setLoopPaused(false);
  }, [realtime.setLoopPaused, settleActiveDecision]);

  const skipGuidedLesson = useCallback(() => {
    // 家长跳过导学当前活动：不把跳过当证据，不自动推进；保留 outcome/plan 绑定并给出 parent_skip 建议。
    parentSkipRef.current = false;
    setSessionSignals((prev) => ({ ...prev, parentPaused: false, parentSkipped: true }));
    cancelPendingIdentification();
    stopSpeech();
    settleActiveDecision('interrupted', PARENT_SKIP_SUMMARY);
    setGuidedLesson(null);
    setGuidedReplanStrategy(null);
    realtime.setLoopPaused(false);
  }, [cancelPendingIdentification, realtime.setLoopPaused, settleActiveDecision, stopSpeech]);

  const requestCloseGuidedLesson = () => {
    if (!window.confirm('确认退出导学小课堂？已完成的记录保留；未完成的目标会按提前结束如实记录。')) return;
    closeGuidedLesson();
  };

  const requestSkipGuidedLesson = () => {
    if (!window.confirm('确认跳过当前导学活动？跳过本身不记为学习证据，也不会自动推进。')) return;
    skipGuidedLesson();
  };

  const completeGuidedLesson = useCallback((summary: GuidedLessonSummary) => {
    if (!summary.finished) return;
    const pkg = activeCourseRef.current;
    const current = getClassroomProgress(classroomStoreRef.current, pkg, ageMonths);
    const completed = summary.independentCount === summary.targetCount && Boolean(findActivityRef(pkg, summary.unitId));
    settleActiveDecision(
      completed ? 'completed' : 'incomplete',
      `独立找对 ${summary.independentCount} / ${summary.targetCount} 个目标词；提示/揭示后 ${summary.supportedCount} 个；总点按 ${summary.totalAttempts} 次`,
    );
    if (!completed) return;
    commitClassroom(completeClassroomActivity(current, pkg, summary.unitId, new Date(), ageMonths));
  }, [ageMonths, commitClassroom, settleActiveDecision]);

  // 家长选定的绘本引导共读也进入 decision → plan → run → outcome → evidence 链；
  // preferredActivityKey 只在 guided_reading 池内生效，不绕过模式、年龄或活动合法性。
  const beginGuidedReading = useCallback((activityKey: string) => {
    const ref = findActivityRef(activeCourse, activityKey);
    if (!ref || ref.activity.type !== 'guided_reading') return null;
    const input = {
      course: activeCourse,
      progress: classroom,
      knowledgeStates,
      ageMonths,
      nowMs: Date.now(),
      remainingMs: settings.sessionMinutes * 60_000,
      sessionMinutes: settings.sessionMinutes,
      requestedMode: 'guided_reading' as const,
      preferredActivityKey: activityKey,
    };
    const decision = decideNextTeachingAction(input);
    if (decision.activityKey !== activityKey || decision.action === 'finish' || decision.action === 'pause') return null;
    const plan = buildLessonPlan(input);
    const planRef = lessonPlanRefForActivity(plan, activityKey) || undefined;
    const decisionId = recordTeachingDecision(decision, {
      mode: 'rule-only' as const, candidateIds: ['c1'], chosenCandidateId: 'c1',
    }, planRef, 'guided_reading');
    if (plan.steps.length) rememberLessonPlan(plan, decisionId || undefined);
    beginLessonPlanRunStep(plan, planRef, decisionId);
    return decisionId;
  }, [activeCourse, ageMonths, beginLessonPlanRunStep, classroom, knowledgeStates, recordTeachingDecision, rememberLessonPlan, settings.sessionMinutes]);

  const endGuidedReading = useCallback(() => {
    settleActiveDecision('interrupted', '切换到自由翻读，未完成本次共读任务');
  }, [settleActiveDecision]);

  const requestEndGuidedReading = useCallback(() => {
    if (!confirmLeaveActiveActivity('绘本自由翻读')) return false;
    endGuidedReading();
    return true;
  }, [confirmLeaveActiveActivity, endGuidedReading]);

  // 绘本模式只显示静态图片，不打开摄像头，也不进入识物流程。
  const openBook = useCallback((book: BookEntry, pageIndex: number, mode: 'free' | 'guided' = 'free') => {
    if (!confirmLeaveActiveActivity(mode === 'guided' ? '绘本引导共读' : '绘本自由翻读')) return;
    cancelPendingLiveStart();
    setSessionSignals(noSessionSignals());
    setGuidedReplanStrategy(null);
    settleActiveDecision('interrupted', '切换到绘本共读，未完成当前活动');
    cancelPendingIdentification();
    stopSpeech();
    clearPendingAssistantMessages();
    realtime.setLoopPaused(true);
    setPointGameOpen(false);
    setGuidedLesson(null);
    setSettingsOpen(false);
    const readingRef = guidedActivityForBook(activeCourse, classroom, book.slug);
    const ageEligible = Boolean(readingRef && readingRef.minMonths <= ageMonths && ageMonths <= readingRef.maxMonths);
    const guidedScript = readingRef && ageEligible ? buildGuidedReadingScript(readingRef, bookManifest.books) : null;
    let startedGuided = false;
    if (mode === 'guided' && guidedScript && readingRef) {
      startedGuided = beginGuidedReading(readingRef.key) !== null;
    }
    if (mode === 'guided' && !startedGuided) {
      showToast(readingRef && !ageEligible
        ? '这本绘本的引导共读不适合当前月龄，已打开自由翻读。'
        : '当前无法开始引导共读（年龄/时间/课程限制），已改为自由翻读。');
    }
    setBookSession({ book, pageIndex, mode: startedGuided ? 'guided' : 'free', guidedScript });
  }, [activeCourse, ageMonths, beginGuidedReading, bookManifest.books, cancelPendingIdentification, cancelPendingLiveStart, classroom, clearPendingAssistantMessages, realtime.setLoopPaused, settleActiveDecision, showToast, stopSpeech]);

  const closeBook = useCallback(() => {
    settleActiveDecision('interrupted', '退出绘本共读，未完成本次共读任务');
    setBookSession(null);
    realtime.setLoopPaused(false);
  }, [realtime.setLoopPaused, settleActiveDecision]);

  const skipBookReading = useCallback(() => {
    // 仅引导共读有跳过的 outcome；BookReader 只在 GuidedBookReader 中透传 onGuidedSkip，
    // 因此这里不能依赖 App 侧 bookSession.mode（自由翻读→引导共读是 BookReader 内部切换，App 的 mode 可能是旧值）。
    parentSkipRef.current = false;
    setSessionSignals((prev) => ({ ...prev, parentPaused: false, parentSkipped: true }));
    stopSpeech();
    settleActiveDecision('interrupted', PARENT_SKIP_SUMMARY);
    setBookSession(null);
    realtime.setLoopPaused(false);
  }, [realtime.setLoopPaused, settleActiveDecision, stopSpeech]);

  const requestCloseBook = () => {
    if (!window.confirm('确认退出绘本共读？本次阅读会关闭；已读记录保留，不会因此记为完成或新掌握。')) return;
    closeBook();
  };

  const requestSkipBookReading = () => {
    if (!window.confirm('确认跳过当前绘本共读？跳过本身不记为学习证据，也不会自动推进。')) return;
    skipBookReading();
  };

  const completeBookReading = useCallback((summary: GuidedLessonSummary) => {
    const pkg = activeCourseRef.current;
    const current = getClassroomProgress(classroomStoreRef.current, pkg, ageMonths);
    const ref = findActivityRef(pkg, summary.unitId);
    if (!summary.finished || !ref || ref.activity.type !== 'guided_reading') return;
    // 自然共读沿用既有课堂语义：走完共读任务即活动完成；若是 needs_review/due 复习步骤，则至少需 1 次独立理解证据，否则如实 incomplete。
    const active = activeDecisionRef.current;
    const activeEntry = active ? decisionLogRef.current.entries.find((entry) => entry.id === active.id) : null;
    const { completed, resultSummary } = guidedReadingOutcomeSummary(summary, activeEntry?.decision.strategyId);
    settleActiveDecision(completed ? 'completed' : 'incomplete', resultSummary);
    if (!completed) return;
    commitClassroom(completeClassroomActivity(current, pkg, summary.unitId, new Date(), ageMonths));
  }, [ageMonths, commitClassroom, settleActiveDecision]);

  const selectDemoObject = useCallback((object: DemoObject) => {
    if (!confirmLeaveActiveActivity('演示物品')) return;
    cancelPendingLiveStart();
    setSessionSignals(noSessionSignals());
    settleActiveDecision('interrupted', '切换到演示物品，未完成当前活动');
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
  }, [cancelPendingIdentification, cancelPendingLiveStart, clearPendingAssistantMessages, realtime.stop, settleActiveDecision, speakText]);

  const startLiveImpl = async (startSeq: number) => {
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
    const pkg = activeCourseRef.current;
    const progress = getClassroomProgress(classroomStoreRef.current, pkg, prepared.ageMonths);
    const planAtStart = nextLessonPlanRef.current;
    const outcome = await chooseDecisionFor({
      course: pkg,
      progress,
      knowledgeStates,
      ageMonths: prepared.ageMonths,
      nowMs: Date.now(),
      requestedMode: 'live_dialogue',
      remainingMs: settings.sessionMinutes * 60_000,
      ...goalPreference,
    });
    if (liveStartSeqRef.current !== startSeq) return;
    const decision = outcome.decision;
    const liveRef = findActivityRef(pkg, decision.activityKey);
    const liveActivity = liveRef?.activity.type === 'live_dialogue' ? liveRef.activity : null;
    if (!liveRef || !liveActivity) {
      liveActivityRefRef.current = null;
      showToast(decision.rationale || '当前课程包没有实时对话活动，请使用听词点图或绘本共读。');
      return;
    }
    const planRef = lessonPlanRefForActivity(planAtStart, decision.activityKey) || undefined;
    const decisionId = recordTeachingDecision(decision, outcome.selection, planRef, 'live_dialogue');
    if (planAtStart) rememberLessonPlan(planAtStart, decisionId || undefined);
    beginLessonPlanRunStep(planAtStart, planRef, decisionId);
    liveActivityRefRef.current = liveRef;
    const courseContext = courseContextFor(pkg, liveRef.key);
    activeCourseContextRef.current = courseContext;
    lastPlayedSentenceRef.current = null;
    setLastPlayedSentence(null);
    const heardIds = new Set(curriculumRef.current.records.filter((record) => record.exposureCount > 0).map((record) => record.sentenceId));
    const heard = liveActivity.sentences.filter((sentence) => heardIds.has(sentence.id));
    const unseen = liveActivity.sentences.filter((sentence) => !heardIds.has(sentence.id)).slice(0, 5);
    const liveCandidates = [...heard, ...unseen].map((sentence) => ({
      sentenceId: sentence.id,
      en: sentence.en,
      zh: sentence.zh,
      isNew: !heardIds.has(sentence.id),
    }));
    const liveTheme = liveRef.unitTitle || prepared.unit.theme;
    setBbox(null);
    setPoint(null);
    setMessages([{ id: `welcome-${Date.now()}`, role: 'assistant', text: settings.persona.opening }]);
    setWord(null);
    sessionTurnsRef.current = 0;
    sessionChildUtterancesRef.current = 0;
    setSessionSignals(noSessionSignals());
    sessionAgeMonthsRef.current = prepared.ageMonths;
    lastObjectLabelRef.current = '';
    resetDialogueScaffold();
    try {
      const nextProfile = startLearningSession(learningProfileRef.current);
      commitLearningProfile(nextProfile);
      const date = localDate();
    // 新会话从干净门控开始：上一次 play() 被拒的 blocked 状态不能带入新 live。
    realtimePlaybackBlockedRef.current = false;
    if (config?.v2Features?.tutor) tutorV2.startNewSession();
    await realtime.start(settings, {
        date,
        recentSentences: recentDailyPlanSentences(date),
        ageMonths: prepared.ageMonths,
        unitId: liveRef.key,
        courseContext,
        themes: settings.weeklyThemes.length ? settings.weeklyThemes : [liveTheme],
        sentenceCandidates: liveCandidates.map((sentence) => ({
          id: sentence.sentenceId,
          en: sentence.en,
          zh: sentence.zh,
          isNew: sentence.isNew,
        })),
      }, { conversationMode: config?.liveMode === 'chat' });
    } catch (error) {
      if (liveStartSeqRef.current !== startSeq) return;
      settleActiveDecision('interrupted', '实时课堂未能成功启动');
      showToast(error instanceof Error ? error.message : '启动失败，请再试一次。');
    }
  };

  // 防双击/防重复启动：从 chooseDecisionFor 到 realtime.start 完成期间只允许一个启动流程。
  // 打开导学/点图/绘本、切换模式、结束/跳过/清空/导入或卸载会把 seq 递增，取消尚未完成的启动。
  const startLive = async (options?: { switchConfirmed?: boolean }) => {
    if (!options?.switchConfirmed && !confirmLeaveActiveActivity('实时对话')) return;
    if (liveStartInFlightRef.current) return;
    liveStartInFlightRef.current = true;
    setLiveStartPending(true);
    const startSeq = liveStartSeqRef.current + 1;
    liveStartSeqRef.current = startSeq;
    try {
      await startLiveImpl(startSeq);
    } finally {
      // 只有仍是当前启动才清锁/加载态；若已被取消并重新开始，旧启动的 finally 不能清掉新启动。
      if (liveStartSeqRef.current === startSeq) {
        liveStartInFlightRef.current = false;
        setLiveStartPending(false);
      }
    }
  };

  const repeatWord = () => {
    if (!word) return;
    const profile = learningProfileRef.current;
    const card = profile.cards.find((item) => item.id === profile.currentCardId && item.english === word.english);
    void speakText(`这是${word.chinese}，${word.english}。${word.example}。${word.exampleChinese}。${practiceInvitation(word.english)}`, card?.id);
  };

  const pauseLiveLesson = useCallback(() => {
    // 家长主动点“结束”是暂停信号：保留证据与 run 的 interrupted 收束，但下一步建议明确读作家长暂停。
    // 网络失败后按提示点“结束”不覆盖网络归因；连接中点结束也要兜底回写 interrupted。
    parentSkipRef.current = false;
    cancelPendingLiveStart();
    setSessionSignals((prev) => ({ ...prev, parentPaused: prev.networkError ? prev.parentPaused : true, parentSkipped: false }));
    const wasActive = realtime.active;
    // 结束课堂保留已听事实：把仍在 4 秒参与窗口里的最后一句结算掉，再结算 outcome/课堂状态。
    flushParticipationWindow();
    flushAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    if (!wasActive) settleActiveDecision('interrupted', '实时课堂在连接完成前结束，未完成本次对话');
    if (liveStartPending) showToast('已取消启动。');
  }, [cancelPendingIdentification, cancelPendingLiveStart, flushAssistantMessages, liveStartPending, realtime.active, realtime.stop, settleActiveDecision, showToast, stopSpeech]);

  const skipLiveLesson = useCallback(() => {
    // 家长明确“跳过当前活动”：立即结束本次实时课堂，回写 interrupted，并让会话内重规划读作 parent_skip；
    // 跳过不产生学习证据，也不自动推进/补位新活动；仅结束当前活动，等待家长决定。
    parentSkipRef.current = true;
    cancelPendingLiveStart();
    setSessionSignals((prev) => ({ ...prev, parentPaused: false, parentSkipped: true }));
    const wasActive = realtime.active;
    // 跳过不把待结算曝光当证据：取消 4 秒参与定时器，避免跳过 4 秒后 exposure 回写把活动自动完成/推进。
    discardParticipationWindow();
    // 跳过不推进：若本次尝试的 exposure 已把 live 活动自动标 completed（最后一句刚播完），
    // 但该 activity 在本次开始时并未完成，则撤回本次自动完成，保持 outcome=interrupted 与课堂状态一致。
    const active = activeDecisionRef.current;
    if (active?.kind === 'live_dialogue' && active.activityKey && !active.activityCompletedAtStart) {
      const pkg = activeCourseRef.current;
      const progress = getClassroomProgress(classroomStoreRef.current, pkg, ageMonthsRef.current);
      if (progress.activities[active.activityKey]?.status === 'completed') {
        const reopened = reopenClassroomActivity(progress, pkg, active.activityKey);
        if (reopened !== progress) commitClassroom(reopened);
      }
    }
    flushAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    if (!wasActive) settleActiveDecision('interrupted', PARENT_SKIP_SUMMARY);
    if (liveStartPending) showToast('已取消启动。');
  }, [cancelPendingIdentification, cancelPendingLiveStart, commitClassroom, discardParticipationWindow, flushAssistantMessages, liveStartPending, realtime.active, realtime.stop, settleActiveDecision, showToast, stopSpeech]);

  const requestPauseLiveLesson = () => {
    if (!window.confirm('确认结束当前实时学习？已听过的句子会保留；本次课堂会记为提前结束。')) return;
    pauseLiveLesson();
  };

  const requestSkipLiveLesson = () => {
    if (!window.confirm('确认跳过当前实时活动？跳过本身不记为学习证据，也不会自动推进新内容。')) return;
    skipLiveLesson();
  };

  const repeatSuggestedSentence = useCallback(() => {
    const sentence = lastPlayedSentenceRef.current;
    const advice = replanAdviceRef.current;
    const active = activeDecisionRef.current;
    const liveKey = liveActivityRefRef.current?.key;
    // 必须仍是当前 live 活动：进入导学/绘本时 realtime 只 paused 仍 active，但 active decision 已变成导学，
    // 不能拿旧 live 的 lastPlayedSentence 去执行 guided 的 repeat_same_prompt 建议（verifier28 阻断）。
    if (!active || !sentence || !canRepeatLiveSentence({
      activeKind: active.kind,
      activeDecisionId: active.id,
      activeActivityKey: active.activityKey,
      liveActivityKey: liveKey,
      adviceStrategyId: advice?.strategyId,
      adviceActivityKey: advice?.activityKey,
      realtimeActive: realtime.active,
      hasLastSentence: true,
      usedDecisionId: liveRepeatDecisionId,
    })) return;
    if (!liveKey) return;
    if (liveRepeatGuardRef.current === active.id) return;
    const activityKey = liveKey;
    liveRepeatGuardRef.current = active.id;
    const started = realtime.speakText(sentence.en, { sentenceId: sentence.id, translation: sentence.zh });
    if (!started) {
      liveRepeatGuardRef.current = null;
      showToast('当前不能重说，请稍后再试。');
      return;
    }
    const usage = recordReplanUsage(replanUsageStoreRef.current, {
      strategyId: 'repeat_same_prompt',
      activityKey,
      decisionId: active.id,
      selection: { mode: 'rule-only', candidateIds: ['c1'], chosenCandidateId: 'c1' },
    }, new Date());
    setLiveRepeatDecisionId(active.id);
    if (usage?.changed) {
      replanUsageStoreRef.current = usage.store;
      setReplanUsageStore(usage.store);
    }
  }, [liveRepeatDecisionId, realtime.active, realtime.speakText, showToast]);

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
        }),
        signal: task.controller.signal,
      });
      reportAppPassphraseRejected(response);
      serverMs = serverTimingDuration(response);
      const result = await response.json() as Identification & Partial<VisionTaskIdentity> & { error?: string; guide?: unknown };
      if (!manager.isCurrent(task)) return cancelled();
      if (!response.ok) {
        failureCode = httpPerformanceErrorCode(response.status);
        throw new Error(result.error || '这次没有看清楚，请再试一次。');
      }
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

  const changeMode = (next: 'live' | 'demo') => {
    if (next === mode) return;
    if (!confirmLeaveActiveActivity(next === 'live' ? '实时对话' : '演示模式')) return;
    cancelPendingLiveStart();
    setSessionSignals(noSessionSignals());
    settleActiveDecision('interrupted', '切换学习模式，未完成当前活动');
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    setMode(next);
    setWord(null);
    setPoint(null);
    setBbox(null);
    setGuidedLesson(null);
    setBookSession(null);
    setPointGameOpen(false);
    realtime.setLoopPaused(false);
    setMessages([{ id: `mode-${Date.now()}`, role: 'assistant', text: next === 'live' ? '准备好你发现的物品，开始后指给芽芽看吧！' : INITIAL_MESSAGE }]);
  };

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
  const updateSoundSafety = (soundSafetyEnabled: boolean) => {
    setSettings((current) => ({ ...current, soundSafetyEnabled }));
    if (soundSafetyEnabled && realtime.active) showToast('声音守护已开启，正在本机分析当前麦克风。');
    if (!soundSafetyEnabled) showToast('声音守护已关闭；已有的本机安全记录仍保留。');
  };
  const updateVoiceOnlyMode = (voiceOnlyMode: boolean) => {
    setSettings((current) => ({ ...current, voiceOnlyMode }));
    if (realtime.active || starting) {
      showToast(voiceOnlyMode
        ? '纯语音模式已保存；将在下一次实时学习生效（当前会话不变）。'
        : '摄像头+麦克风模式已保存；将在下一次实时学习生效（当前会话不变）。');
      return;
    }
    showToast(voiceOnlyMode
      ? '已开启纯语音模式：下次开始实时对话只请求麦克风，不启用摄像头。'
      : '已关闭纯语音模式：下次开始实时对话会请求摄像头和麦克风。');
  };
  const updateParentConsent = (accepted: boolean) => {
    setParentConsent(accepted);
    saveParentConsent(accepted);
    if (accepted) return;
    settleActiveDecision('interrupted', '撤销授权，结束当前活动');
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    setMode('demo');
    showToast('已撤销实时学习授权，摄像头和麦克风已停止。');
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
    if (isBackupImportTooLarge(file.size)) {
      showToast(`导入失败：备份文件过大，最多 ${Math.round(BACKUP_IMPORT_MAX_BYTES / 1024 / 1024)} MB。`);
      return;
    }
    if (!window.confirm('导入会替换这台设备上的学习记录与设置（备份中未包含的本机学习记录/可选数据会被清除），并结束当前活动；访问口令与家长授权保留。确认继续吗？')) return;
    cancelPendingLiveStart();
    try {
      const json = await file.text();
      discardParticipationWindow();
      sessionStartedAtRef.current = null;
      sessionTurnsRef.current = 0;
      sessionChildUtterancesRef.current = 0;
      sessionAgeMonthsRef.current = null;
      settleActiveDecision('interrupted', '导入备份前结束当前活动');
      clearPendingAssistantMessages();
      cancelPendingIdentification();
      realtime.stop();
      stopSpeech();
      setGuidedLesson(null);
      setBookSession(null);
      setPointGameOpen(false);
      setGuidedReplanStrategy(null);
      setLastPlayedSentence(null);
      lastPlayedSentenceRef.current = null;
      setLiveRepeatDecisionId(null);
      liveRepeatGuardRef.current = null;
      importAll(json, window.localStorage);
      setSettings(loadTutorSettings());
      setParentGoalSelection(loadParentGoalSelection());
      commitLearningProfile(loadLearningProfile());
      commitCurriculum(loadCurriculumState());
      setDailyPlan(loadDailyPlan(localDate()));
      setSessions(loadSessions());
      setCourseLibrary(loadCourseLibrary());
      const restoredClassroom = loadClassroomStore();
      classroomStoreRef.current = restoredClassroom;
      setClassroomStore(restoredClassroom);
      const restoredEvidence = loadEvidenceLedger();
      evidenceLedgerRef.current = restoredEvidence;
      setEvidenceLedger(restoredEvidence);
      const restoredSafety = loadSafetyLog();
      safetyLogRef.current = restoredSafety;
      setSafetyLog(restoredSafety);
      const restoredDecisions = loadTeachingDecisionLog();
      decisionLogRef.current = restoredDecisions;
      setDecisionLog(restoredDecisions);
      const restoredPlanHistory = loadLessonPlanHistory();
      lessonPlanHistoryRef.current = restoredPlanHistory;
      setLessonPlanHistory(restoredPlanHistory);
      const restoredPlanRuns = recoverInterruptedLessonPlanRuns(loadLessonPlanRunStore(), new Date()).store;
      lessonPlanRunStoreRef.current = restoredPlanRuns;
      setLessonPlanRunStore(restoredPlanRuns);
      const restoredReplanUsage = loadReplanUsageStore();
      replanUsageStoreRef.current = restoredReplanUsage;
      setReplanUsageStore(restoredReplanUsage);
      setWord(null);
      setPoint(null);
      setBbox(null);
      setMessages([{ id: `restored-${Date.now()}`, role: 'assistant', text: INITIAL_MESSAGE }]);
      setSessionSignals(noSessionSignals());
      parentSkipRef.current = false;
      showToast('备份已恢复：设置、课程与学习记录按备份替换；备份中未包含的可选记录已清除，口令与家长授权保留。');
      revealSettingsNotice();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '备份文件不正确，未修改现有数据。');
    }
  };

  const clearLearning = () => {
    if (!window.confirm('确定清空这台设备上的全部学习记录吗？将清除物品卡、证据、课堂进度、决策/计划、会话、安全提醒与今日句卡；设置、课程包、授权与口令保留。此操作无法撤销。')) return;
    cancelPendingLiveStart();
    // 先丢弃待结算的参与窗口并抑制 stop() 后的 finishSessionRecord 回写；否则清空后会被本次会话写回。
    discardParticipationWindow();
    sessionStartedAtRef.current = null;
    sessionTurnsRef.current = 0;
    sessionChildUtterancesRef.current = 0;
    sessionAgeMonthsRef.current = null;
    settleActiveDecision('interrupted', '清空学习记录前结束当前活动');
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    clearLearningRecordStorage(window.localStorage);
    commitLearningProfile(clearLearningProfile());
    commitCurriculum(createCurriculumState(settings.birthDate || null, new Date()));
    const clearedClassroom = emptyClassroomStore();
    classroomStoreRef.current = clearedClassroom;
    setClassroomStore(clearedClassroom);
    const clearedEvidence = emptyEvidenceLedger();
    evidenceLedgerRef.current = clearedEvidence;
    setEvidenceLedger(clearedEvidence);
    const clearedSafety = emptySafetyLog();
    safetyLogRef.current = clearedSafety;
    setSafetyLog(clearedSafety);
    const clearedDecisions = emptyTeachingDecisionLog();
    decisionLogRef.current = clearedDecisions;
    setDecisionLog(clearedDecisions);
    const clearedPlanHistory = emptyLessonPlanHistory();
    lessonPlanHistoryRef.current = clearedPlanHistory;
    setLessonPlanHistory(clearedPlanHistory);
    const clearedPlanRuns = emptyLessonPlanRunStore();
    lessonPlanRunStoreRef.current = clearedPlanRuns;
    setLessonPlanRunStore(clearedPlanRuns);
    const clearedReplanUsage = emptyReplanUsageStore();
    replanUsageStoreRef.current = clearedReplanUsage;
    setReplanUsageStore(clearedReplanUsage);
    setDailyPlan(null);
    setSessions([]);
    setGuidedLesson(null);
    setBookSession(null);
    setPointGameOpen(false);
    setGuidedReplanStrategy(null);
    setLastPlayedSentence(null);
    lastPlayedSentenceRef.current = null;
    setLiveRepeatDecisionId(null);
    liveRepeatGuardRef.current = null;
    setMode('demo');
    setWord(null);
    setPoint(null);
    setBbox(null);
    setMessages([{ id: `cleared-${Date.now()}`, role: 'assistant', text: INITIAL_MESSAGE }]);
    // 旧 pause/skip/network 信号属于已清空的活动；不清会让“下一步策略建议”继续显示旧家长已跳过/暂停文案。
    setSessionSignals(noSessionSignals());
    parentSkipRef.current = false;
    showToast('这台设备上的学习记录已清空；设置、课程包、授权与口令保留。');
    revealSettingsNotice();
  };

  const selectParentGoal = (goalId: string | null) => {
    if (!goalId) {
      if (!saveParentGoalSelection(null)) {
        reportStorageFailure('学习目标');
        return;
      }
      setParentGoalSelection(null);
      showToast('已恢复自动学习目标（规则优先）。');
      return;
    }
    const goal = conceptGraph.goals.find((item) => item.goalId === goalId);
    if (!goal) {
      showToast('这个学习目标不在当前课程中，未修改。');
      return;
    }
    if (!saveParentGoalSelection(goal.goalId)) {
      reportStorageFailure('学习目标');
      return;
    }
    setParentGoalSelection({ version: 1, goalId: goal.goalId, selectedAt: new Date().toISOString() });
    showToast(`本阶段学习目标：${goal.title}（只调整自然顺序；复习仍优先）`);
  };

  const clearAllData = async () => {
    if (!window.confirm('确定清除这台设备上的全部本机数据吗？将删除设置、课程包与导入来源、物品卡、全部学习记录、家长授权与访问口令，并删除云档案 outbox（若存在）；此操作无法撤销，建议先导出备份。')) return;
    cancelPendingLiveStart();
    // 这是应用自己的全清 reload：绝不能再弹 beforeunload（否则用户选“留下”时旧内存会把已清数据写回）。
    suppressBeforeUnloadRef.current = true;
    setGuidedLesson(null);
    setBookSession(null);
    setPointGameOpen(false);
    setGuidedReplanStrategy(null);
    setLastPlayedSentence(null);
    lastPlayedSentenceRef.current = null;
    discardParticipationWindow();
    sessionStartedAtRef.current = null;
    sessionTurnsRef.current = 0;
    sessionChildUtterancesRef.current = 0;
    sessionAgeMonthsRef.current = null;
    settleActiveDecision('interrupted', '清除全部本机数据前结束当前活动');
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    clearPerformanceRecords();
    clearAllAppStorage(window.localStorage);
    await deleteArchiveOutboxDatabase();
    // stop()/active=false 的 effect 可能刚回写 interrupted；reload 前再清一次，确保全量删除。
    clearPerformanceRecords();
    clearAllAppStorage(window.localStorage);
    window.location.reload();
  };

  const activateCoursePackage = useCallback((id: string) => {
    const next = setActiveCourse(courseLibrary, id);
    if (next === courseLibrary) return;
    settleActiveDecision('interrupted', '切换课程包，未完成当前活动');
    setCourseLibrary(next);
    setGuidedLesson(null);
    setBookSession(null);
    const selected = getActiveCoursePackage(next, BUILTIN_COURSE);
    showToast(`已切换到《${selected.title}》r${selected.revision}。`);
  }, [courseLibrary, settleActiveDecision, showToast]);

  const importCourseFile = async (file: File) => {
    try {
      if (file.size > COURSE_PACKAGE_IMPORT_MAX_BYTES) {
        showToast(`导入失败：课程包文件过大，最多 ${Math.round(COURSE_PACKAGE_IMPORT_MAX_BYTES / 1024 / 1024)} MB。`);
        return;
      }
      const json = await file.text();
      if (!jsonDepthWithinLimit(json, JSON_MAX_NESTING_DEPTH)) {
        showToast(`导入失败：课程包 JSON 嵌套过深（最多 ${JSON_MAX_NESTING_DEPTH} 层）。`);
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(json) as unknown;
      } catch {
        showToast('导入失败：文件不是有效的 JSON。');
        return;
      }
      const result = installCoursePackage(courseLibrary, raw, bookManifest.books);
      if (!result.package) {
        showToast(`导入失败：${result.errors.slice(0, 2).join('；')}`);
        return;
      }
      settleActiveDecision('interrupted', '导入课程包，未完成当前活动');
      setCourseLibrary(result.library);
      setGuidedLesson(null);
      setBookSession(null);
      showToast(`已校验并导入《${result.package.title}》r${result.package.revision}，现在已切换为当前课程。`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '课程包读取失败，请再试一次。');
    }
  };

  const importTextbookPackage = (packageValue: CoursePackage) => {
    const result = installCoursePackage(courseLibrary, packageValue, bookManifest.books);
    if (!result.package) {
      showToast(`导入失败：${result.errors.slice(0, 2).join('；')}`);
      return false;
    }
    settleActiveDecision('interrupted', '导入教材，未完成当前活动');
    setCourseLibrary(result.library);
    setGuidedLesson(null);
    setBookSession(null);
    showToast(`已校验并导入《${result.package.title}》r${result.package.revision}，现在已切换为当前课程。`);
    return true;
  };

  const exportCourseTemplate = () => {
    const json = JSON.stringify(createCoursePackageTemplate(), null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = 'yaya-course-package-template.json';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
    showToast('已下载示例课程包，可修改后从“导入课程包”载入。');
  };

  const libraryCards = recentLearningCards(learningProfile);
  const pointGamePreferred = word
    ? POINT_GAME_POOL.find((item) => item.english.toLowerCase() === word.english.toLowerCase()) || null
    : null;
  const bookLevel = maxBookLevelForAge(ageMonths);
  const bookOptions = useMemo(() => bookManifest.books
    .map((book) => ({ book, pages: bookPagesForLevel(book, bookLevel) }))
    .filter((option) => option.pages.length > 0), [bookManifest, bookLevel]);
  const classroomStatus = useMemo<ClassroomSummary>(() => classroomSummary(activeCourse, classroom, ageMonths), [activeCourse, ageMonths, classroom]);
  const evidenceStats = useMemo<EvidenceSummary>(() => evidenceSummary(evidenceLedger), [evidenceLedger]);
  const nextTeachingDecision = useMemo(() => decideNextTeachingAction({
    course: activeCourse,
    progress: classroom,
    knowledgeStates,
    ageMonths,
    nowMs: clockNow,
    remainingMs: settings.sessionMinutes * 60_000,
    ...goalPreference,
  }), [activeCourse, ageMonths, classroom, clockNow, goalPreference, knowledgeStates, settings.sessionMinutes]);
  const nextLessonPlan = useMemo(() => buildLessonPlan({
    course: activeCourse,
    progress: classroom,
    knowledgeStates,
    ageMonths,
    nowMs: clockNow,
    sessionMinutes: settings.sessionMinutes,
    ...goalPreference,
  }), [activeCourse, ageMonths, classroom, clockNow, goalPreference, knowledgeStates, settings.sessionMinutes]);
  nextLessonPlanRef.current = nextLessonPlan;
  const conceptLabels = useMemo(
    () => Object.fromEntries(conceptGraph.concepts.map((concept) => [concept.conceptId, concept.labels.zh || concept.title || concept.conceptId])),
    [conceptGraph],
  );
  const learningReport = useMemo(() => runLearningAnalyst({
    ledger: evidenceLedger,
    sessions,
    nextLessonPlan,
    goal: parentGoal ? { goalId: parentGoal.goalId, title: parentGoal.title, conceptIds: parentGoal.conceptIds } : null,
    conceptLabels,
    // 不能用挂载时的 clockNow 当“现在”：否则刚产生的证据时间晚于它，会被 7 天窗口排除。
    now: new Date(),
    windowDays: 7,
  }).report, [evidenceLedger, sessions, nextLessonPlan, parentGoal, conceptLabels, clockNow]);
  const startReadyPlanStep = (step: LessonPlan['steps'][number]) => {
    const ref = findActivityRef(activeCourse, step.activityKey);
    if (!ref) {
      showToast('这一步的活动已不在当前课程中，请重新生成下一课计划。');
      return;
    }
    if (ref.activity.type === 'live_dialogue') {
      if (configStatus !== 'ready' || !config?.configured) {
        showToast(configStatus === 'loading'
          ? '正在检查本机配置，请稍后再开始实时对话。'
          : configStatus === 'unreachable'
            ? '无法连接本机服务；请先确认服务已启动，或改用听词点图/绘本共读。'
            : '实时对话尚未配置；请先完成本机百炼配置，或改用听词点图/绘本共读。');
        return;
      }
      if (mode !== 'live') {
        if (!confirmLeaveActiveActivity('实时对话')) return;
        setMode('live');
        void startLive({ switchConfirmed: true });
      } else {
        void startLive();
      }
      return;
    }
    if (ref.activity.type === 'guided_words') {
      openGuidedLesson(ref.key);
      return;
    }
    const prompt = ref.activity.type === 'guided_reading' ? ref.activity.prompts[0] : null;
    const option = prompt ? bookOptions.find((item) => item.book.slug === prompt.bookSlug) : null;
    if (!prompt || !option) {
      showToast('这一步的绘本不在当前课程中，请重新生成下一课计划。');
      return;
    }
    openBook(option.book, Math.min(prompt.pageIndex, option.pages.length - 1), 'guided');
  };
  const planOutcomeNotes = useMemo<PlanOutcomeNote[]>(() => decisionLog.entries.flatMap((entry) => (
    entry.planRef && entry.outcome
      ? [{
        planId: entry.planRef.planId,
        status: entry.outcome.status,
        resultSummary: entry.outcome.resultSummary,
        recordedAt: entry.outcome.recordedAt,
      }]
      : []
  )), [decisionLog]);
  const lessonPlanComparison = useMemo(() => compareLessonPlans(
    latestStoredPlan(lessonPlanHistory),
    nextLessonPlan,
    planOutcomeNotes,
  ), [lessonPlanHistory, nextLessonPlan, planOutcomeNotes]);
  const recentLessonPlanRuns = useMemo(() => latestLessonPlanRuns(lessonPlanRunStore, 3), [lessonPlanRunStore]);
  const latestOutcomeEntry = useMemo(
    () => [...decisionLog.entries].reverse().find((entry) => Boolean(entry.outcome)) || null,
    [decisionLog],
  );
  const replanAdvice = useMemo(() => {
    const outcome = latestOutcomeEntry?.outcome || null;
    const runningStep = recentLessonPlanRuns.flatMap((run) => run.steps).find((step) => step.status === 'running') || null;
    // 新一次尝试正在进行时，旧 outcome 不能继续驱动“下一步”建议；只保留当前会话信号。
    const effectiveOutcome = outcome && (!runningStep || runningStep.decisionId === latestOutcomeEntry?.id) ? outcome : null;
    const effectiveStatus = effectiveOutcome?.status ?? null;
    const activityKey = effectiveOutcome?.activityKey ?? runningStep?.activityKey ?? null;
    const activityRef = activityKey ? findActivityRef(activeCourse, activityKey) : null;
    const elapsedMs = realtime.active && sessionStartedAtRef.current !== null
      ? Math.max(0, Date.now() - sessionStartedAtRef.current)
      : 0;
    return evaluateSessionReplan({
      remainingMs: realtime.active ? Math.max(0, settings.sessionMinutes * 60_000 - elapsedMs) : settings.sessionMinutes * 60_000,
      lastOutcome: effectiveOutcome
        ? { status: effectiveOutcome.status, activityKey: effectiveOutcome.activityKey, resultSummary: effectiveOutcome.resultSummary }
        : null,
      activityKey,
      activityType: activityRef?.activity.type ?? null,
      activityTitle: activityRef?.activity.title ?? null,
      consecutiveMisses: effectiveStatus === 'incomplete' ? 1 : 0,
      consecutiveHits: effectiveStatus === 'completed' ? 1 : 0,
      consecutiveSilences: sessionSignals.silences,
      talkFailures: sessionSignals.talkFailures,
      parentPaused: sessionSignals.parentPaused === true && effectiveStatus !== 'completed',
      parentSkipped: sessionSignals.parentSkipped === true && effectiveStatus !== 'completed',
      networkError: sessionSignals.networkError === true && effectiveStatus !== 'completed',
      repeatCounts: recentReplanRepeatCounts(replanUsageStore, new Date()),
    });
  }, [activeCourse, clockNow, decisionLog, latestOutcomeEntry, realtime.active, recentLessonPlanRuns, replanUsageStore, sessionSignals.networkError, sessionSignals.parentPaused, sessionSignals.parentSkipped, sessionSignals.silences, sessionSignals.talkFailures, settings.sessionMinutes]);
  replanAdviceRef.current = replanAdvice;
  const pendingSafety = pendingSafetyEvents(safetyLog);
  const latestSafety = pendingSafety.at(-1) || null;
  const allCoursePackages = useMemo<CoursePackage[]>(() => [BUILTIN_COURSE, ...courseLibrary.imported], [courseLibrary.imported]);
  const starting = realtime.phase === 'requesting' || realtime.phase === 'connecting' || liveStartPending;
  // 进行中的课堂/导学/绘本/点图/启动：关闭或刷新页面前让浏览器弹确认，避免误触丢失本次会话。
  const hasActiveLearningView = starting || realtime.active || guidedLesson !== null || bookSession !== null || pointGameOpen;
  useEffect(() => {
    if (!hasActiveLearningView) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (suppressBeforeUnloadRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasActiveLearningView]);
  const liveVisible = mode === 'live' && realtime.phase !== 'idle';
  const liveRepeatReady = canRepeatLiveSentence({
    activeKind: activeDecisionRef.current?.kind,
    activeDecisionId: activeDecisionRef.current?.id,
    activeActivityKey: activeDecisionRef.current?.activityKey,
    liveActivityKey: liveActivityRefRef.current?.key,
    adviceStrategyId: replanAdvice.strategyId,
    adviceActivityKey: replanAdvice.activityKey,
    realtimeActive: realtime.active,
    hasLastSentence: lastPlayedSentence !== null,
    usedDecisionId: liveRepeatDecisionId,
  }) && lastPlayedSentence !== null;
  const primaryLabel = starting
    ? '正在连接…'
    : mode === 'demo'
      ? word ? '跟芽芽读一遍' : '点一个物品开始吧'
      : realtime.active
        ? realtime.muted ? '点一下继续说话' : '我在听，直接说'
        : '开始和芽芽对话';
  let hasLegacyGuidedData = false;
  try { hasLegacyGuidedData = Boolean(window.localStorage.getItem('yaya-guided-lessons-v1')); } catch { hasLegacyGuidedData = false; }
  const hasLearningData = learningProfile.cards.length > 0 || evidenceLedger.events.length > 0 || classroomStore.progresses.length > 0 || curriculum.records.length > 0 || sessions.length > 0 || decisionLog.entries.length > 0 || lessonPlanHistory.plans.length > 0 || lessonPlanRunStore.runs.length > 0 || replanUsageStore.entries.length > 0 || safetyLog.events.length > 0 || dailyPlan !== null || hasLegacyGuidedData;

  return (
    <div className="app-shell">
      <header className="app-header">
        <Brand />
        <div className="header-actions">
          {config?.configured && (
            <div className="mode-switch" aria-label="学习模式">
              <button type="button" className={mode === 'demo' ? 'selected' : ''} onClick={() => changeMode('demo')}><FlaskConical size={15} />演示</button>
              <button type="button" className={mode === 'live' ? 'selected' : ''} onClick={() => changeMode('live')}><Camera size={15} />实时</button>
            </div>
          )}
          <span className={`connection-pill ${realtime.active ? 'is-connected' : ''}`}>
            {mode === 'demo' ? <FlaskConical size={14} /> : <i />}
            {mode === 'demo' ? '体验演示' : realtime.active ? '实时对话中' : configStatus === 'loading' ? '检查配置中' : config?.configured ? '百炼已就绪' : configStatus === 'unreachable' ? '服务未连接' : '实时未配置'}
          </span>
          <a href="/admin" className="parent-settings-button" aria-label="打开调试后台" title="打开调试后台"><Wrench size={19} /><span>调试后台</span></a>
          <button type="button" className="parent-settings-button" onClick={() => setSettingsOpen(true)} aria-label="家长设置"><Settings2 size={19} /><span>家长设置</span></button>
        </div>
      </header>

      {latestSafety && (
        <section className="safety-alert-banner" role="alert" aria-label="家长安全提醒">
          <Info size={20} />
          <div>
            <strong>家长安全提醒{pendingSafety.length > 1 ? `（另有 ${pendingSafety.length - 1} 条待查看）` : ''}</strong>
            <p>{safetyAlertText(latestSafety.kind)}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              const next = acknowledgeSafetyEvent(safetyLogRef.current, latestSafety.id);
              safetyLogRef.current = next;
              setSafetyLog(next);
              if (latestSafety.severity === 'pause' && realtime.active && realtime.muted) realtime.setMicrophoneMuted(false);
              showToast(latestSafety.severity === 'pause' ? '已由家长确认，课堂可以继续。' : '已确认安全提醒。');
            }}
          >
            {latestSafety.severity === 'pause' ? '家长确认，继续课堂' : '知道了'}
          </button>
        </section>
      )}

      {(configStatus === 'unconfigured' || configStatus === 'unreachable') && (
        <section
          className="startup-check-banner"
          role={configStatus === 'unreachable' ? 'alert' : 'status'}
          aria-label="启动与配置检查"
        >
          <Info size={20} />
          <div>
            <strong>{configStatus === 'unreachable' ? (configFailureReason === 'timeout' ? '配置检查超时' : '无法连接本机服务') : '实时能力尚未配置'}</strong>
            <p>{configStatus === 'unreachable'
              ? (configFailureReason === 'timeout'
                ? `配置检查超时：/api/config 在 4 秒内没有响应（已自动重试一次）。请确认本机服务已启动（当前页面地址 ${window.location.origin}；默认端口 5173，可用 PORT 配置）后点“重新检查”。当前仍可用演示与内置课程；实时对话、识物与语音不可用。`
                : `配置检查未通过：没有收到 /api/config 响应（已自动重试一次）。请确认本机服务已启动（当前页面地址 ${window.location.origin}；默认端口 5173，可用 PORT 配置）后点“重新检查”。当前仍可用演示与内置课程；实时对话、识物与语音不可用。`)
              : '配置检查：演示与内置课程可用；百炼实时对话、识图与语音尚未配置。请在本机 .env 填写百炼 Key 并重启服务（步骤见 README“安装与启动”），再点“重新检查”。'}</p>
          </div>
          <button type="button" onClick={() => void refreshConfig()}>重新检查</button>
        </section>
      )}

      {storageWarning && (
        <section className="safety-alert-banner storage-warning-banner" role="alert" aria-label="本机存储提醒">
          <Info size={20} />
          <div>
            <strong>本机存储写入失败</strong>
            <p>{storageWarning}</p>
          </div>
          <button type="button" onClick={() => setStorageWarning(null)}>知道了</button>
        </section>
      )}

      <main className="app-main">
        <section className="discovery-column">
          <div className="section-heading">
            <div><span className="eyebrow">LOOK · POINT · SAY</span><h1>小小世界，<em>一起说</em></h1></div>
            <span className="age-badge">{ageMonths} 个月 双语启蒙</span>
          </div>
          {bookSession ? (
            <BookReader
              key={`${bookSession.book.slug}:${bookSession.mode}:${bookSession.guidedScript?.activityKey || 'free'}`}
              book={bookSession.book}
              pages={bookPagesForLevel(bookSession.book, bookLevel)}
              startIndex={bookSession.pageIndex}
              voice={settings.voice}
              speed={settings.speed}
              configured={Boolean(config?.configured)}
              guidedScript={bookSession.guidedScript}
              initialMode={bookSession.mode}
              onGuidedEvidence={(event) => {
                const activityKey = bookSession.guidedScript?.activityKey;
                if (!activityKey) return;
                if (event.kind === 'exposure') {
                  recordActivityEvidence(activityKey, { kind: 'exposure', context: 'guided_reading', targetId: event.targetId });
                } else {
                  recordActivityEvidence(activityKey, {
                    kind: 'selection',
                    context: 'guided_reading',
                    targetId: event.targetId,
                    outcome: event.outcome || 'miss',
                    independent: event.independent === true,
                    supported: event.supported === true,
                    revealed: event.revealed === true,
                  });
                }
              }}
              onGuidedComplete={completeBookReading}
              onGuidedStart={() => {
                const activityKey = bookSession.guidedScript?.activityKey;
                if (!activityKey) return false;
                const started = beginGuidedReading(activityKey) !== null;
                if (!started) showToast('当前无法开始引导共读，请稍后再试。');
                return started;
              }}
              onGuidedExit={requestEndGuidedReading}
              onGuidedSkip={requestSkipBookReading}
              onFreePageExposure={(targetId) => {
                commitEvidence({ kind: 'exposure', context: 'free_reading', activityKey: null, targetId });
              }}
              onClose={closeBook}
              onRequestClose={requestCloseBook}
            />
          ) : guidedLessonOpen && guidedLesson ? (
            <GuidedLesson
              key={guidedLesson.unitId}
              lesson={guidedLesson}
              voice={settings.voice}
              speed={settings.speed}
              configured={Boolean(config?.configured)}
              replanStrategyId={guidedReplanStrategy}
              onEvidence={(event) => {
                if (event.kind === 'exposure') {
                  recordActivityEvidence(guidedLesson.unitId, { kind: 'exposure', context: 'guided_words', targetId: event.targetId });
                } else {
                  recordActivityEvidence(guidedLesson.unitId, {
                    kind: 'selection',
                    context: 'guided_words',
                    targetId: event.targetId,
                    outcome: event.outcome,
                    independent: event.independent,
                    supported: event.supported,
                    revealed: event.revealed,
                  });
                }
              }}
              onComplete={completeGuidedLesson}
              onClose={closeGuidedLesson}
              onRequestClose={requestCloseGuidedLesson}
              onSkip={requestSkipGuidedLesson}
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
              onRequestClose={requestClosePointGame}
            />
          ) : (
            <>
              <LearningStage
                videoRef={realtime.videoRef}
                liveActive={liveVisible}
                cameraEnabled={realtime.cameraEnabled}
                voiceOnly={realtime.voiceOnlyActive}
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
                <button type="button" className="identify-button" onClick={identify} disabled={mode === 'live' && (!realtime.active || realtime.voiceOnlyActive)} title={mode === 'live' && realtime.voiceOnlyActive ? '纯语音模式未启用摄像头，不能识物' : undefined}>
                  {identifying ? <LoaderCircle className="spin" size={22} /> : <ScanLine size={22} />}
                  <span>{identifying ? '重新识物' : mode === 'live' ? '点选识物' : '这是什么？'}</span>
                </button>
                <button type="button" className="point-game-button" onClick={openPointGame} disabled={starting}>
                  <Hand size={20} /><span>听词点图</span>
                </button>
                <button type="button" className="guided-lesson-button" onClick={() => openGuidedLesson()} disabled={guidedOpening || starting}>
                  <BookOpen size={20} /><span>跟芽芽上课</span>
                </button>
                {(starting || realtime.active) && (
                  <>
                    <button type="button" className="stop-button skip-button" onClick={requestSkipLiveLesson} aria-label="跳过当前活动"><SkipForward size={18} /><span>跳过</span></button>
                    <button type="button" className="stop-button" onClick={requestPauseLiveLesson} aria-label="结束学习"><Square size={18} fill="currentColor" /><span>结束</span></button>
                    {realtime.active && (
                      <button type="button" className="stop-button replay-audio-button" onClick={() => realtime.replayAudio()} aria-label="重播声音"><Volume2 size={18} /><span>没声音？点此重播</span></button>
                    )}
                  </>
                )}
              </div>
              <p className="control-caption"><Info size={14} />{mode === 'demo' ? '演示使用内置示例，不会打开摄像头或调用识别模型。' : realtime.voiceOnlyActive ? '纯语音模式：本次实时对话只用麦克风，不请求/不显示摄像头；自动抓拍与点选识物不可用。可在家长设置关闭纯语音模式后重新开始。' : '点选后只在本机检查取景框是否稳定（约半秒、容忍一次轻微闪动），触发时才发送一张图片识别；也可直接按“点选识物”。'}</p>
            </>
          )}
        </section>

        <aside className="learning-sidebar">
          <WordCardPanel word={word} speaking={speaking} celebrating={celebrating} onSpeak={repeatWord} />
          <section className="object-library-summary course-progress-summary" aria-label="教材进度">
            <div><BookOpen size={16} /><strong>{activeCourse.title}</strong><span>{classroomStatus.completedActivities} / {classroomStatus.totalActivities} 活动</span></div>
            {classroomStatus.activeRef ? (
              <p className="course-progress-current"><span>当前</span>{classroomStatus.activeRef.unitTitle} · {classroomStatus.activeRef.activity.title}</p>
            ) : <p className="course-progress-current">全部活动都体验过了，可以任选模式复习。</p>}
            <section className="lesson-plan-preview" aria-label="下一课计划" data-status={nextLessonPlan.status}>
              <div className="lesson-plan-heading">
                <strong>下一课计划</strong>
                <small>{nextLessonPlan.status === 'planned'
                  ? `${Math.max(1, Math.round(nextLessonPlan.timeBudgetMs / 60_000))} 分钟 · ${nextLessonPlan.steps.length} 步`
                  : nextLessonPlan.status === 'wrap_up' ? '时间不足，温和收尾' : '当前没有可用活动'}</small>
              </div>
              {nextLessonPlan.status === 'planned' ? (
                <ol>
                  {nextLessonPlan.steps.map((step) => (
                    <li key={step.stepId} data-readiness={step.readiness}>
                      <strong>{step.order}. {step.activityTitle}</strong>
                      <small>{LESSON_ACTION_LABELS[step.action]} · 期望证据：{step.expectedEvidence.map((evidence) => LESSON_EVIDENCE_LABELS[evidence]).join('、')}</small>
                      {step.readiness === 'start_now' && (
                        <button
                          type="button"
                          className="plan-next-step-button"
                          onClick={() => startReadyPlanStep(step)}
                          disabled={starting || guidedOpening || liveStartPending || realtime.active || guidedLesson !== null || bookSession !== null || pointGameOpen}
                        >开始下一步：{step.activityTitle}</button>
                      )}
                    </li>
                  ))}
                </ol>
              ) : <p>{nextLessonPlan.completionCriteria[0]}</p>}
              {nextLessonPlan.pendingReviewConceptIds.length > 0 && (
                <p className="lesson-plan-pending">有 {nextLessonPlan.pendingReviewConceptIds.length} 个“需要再复习”概念未纳入本计划，不视为已复习。</p>
              )}
              {nextLessonPlan.pendingDueConceptIds.length > 0 && (
                <p className="lesson-plan-pending">有 {nextLessonPlan.pendingDueConceptIds.length} 个已到期复习概念未纳入本计划，不视为已复习。</p>
              )}
              <section className="lesson-plan-comparison" aria-label="计划调整说明" data-relation={lessonPlanComparison.relation}>
                <div><strong>调整说明</strong><p>{lessonPlanComparison.headline}</p></div>
                {lessonPlanComparison.changes.length > 0 && (
                  <details>
                    <summary>查看计划变化（{lessonPlanComparison.changes.length}）</summary>
                    <ul>{lessonPlanComparison.changes.map((change, index) => <li key={`${index}-${change}`}>{change}</li>)}</ul>
                  </details>
                )}
              </section>
              {replanAdvice.reasonCodes[0] !== 'no_signal' && (
                <section className="replan-advice" aria-label="下一步策略建议" data-action={replanAdvice.action} data-strategy={replanAdvice.strategyId || ''}>
                  <div><strong>下一步策略</strong><small>{replanAdvice.strategyLabel || '按当前规则计划继续'}</small></div>
                  <p>{replanAdvice.rationale}</p>
                  {liveRepeatReady && lastPlayedSentence && (
                    <>
                      <button type="button" className="replan-apply-button" onClick={repeatSuggestedSentence}>按建议重说上一次句卡</button>
                      <small>只重听「{lastPlayedSentence.en}」这一句：走同一实时朗读通道、记录听取 exposure 与策略 usage；不算独立掌握，同一活动仅按建议重说一次，不绕过重说预算。</small>
                    </>
                  )}
                  {replanAdvice.candidates.length > 1 && (
                    <small>规则给出 {replanAdvice.candidates.length} 个合法策略候选：{replanAdvice.candidates.map((candidate) => candidate.label).join(' / ')}；后续只允许模型在候选内选择，仍须服务端重验。</small>
                  )}
                  <small>导学再次进入时会按建议应用已支持策略；实时课仅 repeat_same_prompt 可由按钮执行（每活动一次），其它/暂停仍只作建议；不新增掌握、不宣布掌握。</small>
                </section>
              )}
              <details>
                <summary>完成标准</summary>
                <ul>{nextLessonPlan.completionCriteria.slice(0, 4).map((criterion) => <li key={criterion}>{criterion}</li>)}</ul>
              </details>
            </section>
            <p className="course-progress-next"><span>建议</span>{nextTeachingDecision.rationale}</p>
            <div className="evidence-mini" aria-label="证据摘要">
              <span>听过 <strong>{evidenceStats.exposures}</strong></span>
              <span>发声 <strong>{evidenceStats.vocalizations}</strong></span>
              <span>点选 <strong>{evidenceStats.selections}</strong></span>
              <span>转写含目标 <strong>{evidenceStats.targetSpeechHits}/{evidenceStats.speechSamples}</strong></span>
            </div>
            <p className="course-progress-note">四类证据分开记录；已体验活动不等于掌握。</p>
          </section>
          <section className="object-library-summary daily-plan-summary" aria-label="今日句卡">
            <div><CalendarDays size={16} /><strong>今日句卡</strong><span>{dailyPlan?.scenario || '尚未生成'}</span></div>
            {dailyPlan?.themes?.length ? <p className="weekly-theme-summary">本周主题：{dailyPlan.themes.join('、')}</p> : null}
            {dailyPlan ? (
              <ul className="daily-plan-sentences">
                {dailyPlan.sentences.map((sentence) => (
                  <li key={sentence.id}>
                    <div><strong>{sentence.en}</strong><p>{sentence.zh}</p></div>
                    {sentence.isNew && <em>新句</em>}
                    <small>说过 {sentence.usedCount} 次</small>
                  </li>
                ))}
              </ul>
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

      <footer className="app-footer"><span>芽芽 · 让好奇心开出语言的小芽</span><span>AI 也会看错，请陪孩子一起确认</span></footer>
      <audio ref={realtime.audioRef} autoPlay playsInline aria-hidden="true" />

      <PassphraseGate
        open={config?.passphraseRequired === true && !appPassphrase}
        error={appPassphraseError}
        onSubmit={submitAppPassphrase}
      />

      <SettingsSheet
        open={settingsOpen}
        settings={settings}
        config={config}
        secure={window.isSecureContext}
        speaking={speaking}
        learningCardCount={learningProfile.cards.length}
        hasLearningData={hasLearningData}
        learningReport={learningReport}
        goals={conceptGraph.goals}
        selectedGoalId={parentGoal?.goalId ?? null}
        applicableGoalIds={goalApplicability.applicableGoalIds}
        actionableGoalIds={goalApplicability.actionableGoalIds}
        onSelectGoal={selectParentGoal}
        notice={toast}
        storageWarning={storageWarning}
        onDismissStorageWarning={() => setStorageWarning(null)}
        parentConsent={parentConsent}
        onParentConsent={updateParentConsent}
        onClearLearning={clearLearning}
        onClearAllData={() => void clearAllData()}
        onClose={() => { stopSpeech(); setSettingsOpen(false); }}
        onVoice={updateVoice}
        onSpeed={updateSpeed}
        onSessionMinutes={updateSessionMinutes}
        onBirthDate={updateBirthDate}
        onWeeklyThemes={updateWeeklyThemes}
        onParticipationSignal={updateParticipationSignal}
        bookOptions={bookOptions}
        onOpenBook={openBook}
        books={bookManifest.books}
        coursePackage={activeCourse}
        coursePackages={allCoursePackages}
        classroom={classroomStatus}
        evidence={evidenceStats}
        knowledgeStates={knowledgeStates}
        conceptGraph={conceptGraph}
        onSpeakText={(text) => void speakKnowledgePreview(text)}
        onStopSpeech={stopSpeech}
        knowledgePreviewDisabled={realtime.active || starting}
        lessonPlanRuns={recentLessonPlanRuns}
        soundSafetyMonitoring={audioSafetyAgent.monitoring}
        safetyEvents={safetyLog.events}
        onSoundSafety={updateSoundSafety}
        onVoiceOnlyMode={updateVoiceOnlyMode}
        onActivateCourse={activateCoursePackage}
        onImportCourse={(file) => void importCourseFile(file)}
        onImportTextbook={importTextbookPackage}
        onExportCourseTemplate={exportCourseTemplate}
        curriculum={curriculum}
        dailyPlan={dailyPlan}
        sessions={sessions}
        ageMonths={ageMonths}
        onExportBackup={exportBackup}
        onImportBackup={(file) => void importBackup(file)}
        onPreview={() => void speakText('Hello！我是芽芽。我们一起，慢慢说英语。')}
        tutorV2={config?.v2Features?.tutor ? {
          sessionId: tutorV2.sessionId,
          turn: tutorV2.lastTurn,
          busy: tutorV2.busy,
          error: tutorV2.error,
          onSendText: (text) => { void tutorV2.sendTurn({ type: 'text', text }); },
          onSendActivityChoice: (text) => { void tutorV2.sendTurn({ type: 'activity_choice', text }); },
          onSendNarrativeChoice: (choiceId) => { void tutorV2.sendTurn({ type: 'narrative_choice', text: choiceId }); },
          onNewSession: tutorV2.startNewSession,
          evidenceClosureEnabled: config?.v2Features?.tutorMainline === true && config?.v2Features?.tutorEvidence === true,
          evidenceClosure: tutorEvidenceClosure,
          bindingNotice: tutorV2.bindingNotice,
          ...(config?.v2Features?.tutorSessionBinding === true ? {
            onRotateBinding: () => { void tutorV2.rotateBinding(); },
            onRevokeBinding: () => { void tutorV2.revokeBinding(); },
          } : {}),
        } : null}
      />

      {toast && <div className="toast" role="status"><Info size={19} /><span>{toast}</span><button type="button" onClick={() => setToast(null)} aria-label="关闭提示"><X size={17} /></button></div>}
    </div>
  );
}
