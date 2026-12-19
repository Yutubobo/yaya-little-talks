import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl } from '../lib/api';
import { getOrCreatePlan, markSentenceUsed, selectNextSentence, type DailyPlan } from '../lib/dailyPlan';
import { LISTEN_ONLY_PAUSE_BONUS_MS, requiresVision } from '../lib/listenOnly';
import { AUTO_IDENTIFY_AFTER_MS, AUTO_IDENTIFY_TALK_FAILURES, shouldAutoIdentifyAfterLoopFailures } from '../lib/teaching';
import { canRequestTalk, createLifecycleState, resolveLifecycleSignal, type LifecycleSignal, type LifecycleState } from '../lib/lifecycle';
import { buildQuickReply } from '../lib/quickReply';
import { pickSpeechPraise } from '../lib/praise';
import { retryAfterSeconds, waitForRetry } from '../lib/retry';
import { appPassphraseHeaders, reportAppPassphraseRejected } from '../lib/access';
import {
  createSessionLoopState,
  SESSION_END_TEXT,
  SESSION_END_TRANSLATION,
  SESSION_MAX_MS,
  transitionSessionLoop,
  type SessionLoopEvent,
  type SessionLoopState,
} from '../lib/sessionLoop';
import { assertSecureMediaContext, cameraErrorMessage } from '../lib/media';
import { createPerformanceRequestId, httpPerformanceErrorCode, performanceErrorCode, recordPerformance, serverTimingDuration } from '../lib/performance';
import type { GuideScaffoldReport } from '../lib/rag';
import type { SessionMove } from '../lib/sessions';
import { isTalkResult, resolveTalkMove, talkOutcome } from '../lib/talkMove';
import type { DailyPlanRequest, IdentificationToolResult, IdentificationTrigger, SessionPhase, TalkHistoryItem, TalkResult, TalkState, TutorSettings, VisionTaskIdentity } from '../lib/types';
import { ChildClipRecorder } from '../lib/childClipRecorder';
import { enqueueRecording } from '../lib/recordingService';
import type { RecordingConsent } from '../lib/recordingPrivacy';

export interface TalkContext {
  objectLabel: string;
  ageMonths: number;
  scaffold: GuideScaffoldReport;
}

interface AssistantPlayback {
  childTurn: boolean;
  learningCardId: string | null;
  sentenceId: string | null;
  translation: string | null;
  interrupted: boolean;
}

interface SpeechPlaybackOptions {
  childTurn?: boolean;
  learningCardId?: string;
  sentenceId?: string;
  translation?: string;
}

interface RealtimeCallbacks {
  onChildTranscript: (text: string) => void;
  onChildNoResponse: () => void;
  onChildSpeechStart: () => void;
  onPraiseUsed: (id: string) => void;
  onMove: (move: SessionMove) => void;
  onAssistantDelta: (responseId: string, text: string) => void;
  onAssistantDone: (responseId: string, text: string, playback: AssistantPlayback) => void;
  onIdentifyRequest: (trigger: IdentificationTrigger, task: VisionTaskIdentity) => Promise<IdentificationToolResult>;
  onVisionSessionEnd: (sessionId: string) => void;
  onDailyPlanChange: (plan: DailyPlan) => void;
  onSessionEnd: () => void;
  onSessionSuspended: (message: string) => void;
  onError: (message: string) => void;
  onPlaybackBlocked: () => void;
  onTalkDegraded?: () => void;
}

interface ResponseDraft {
  audio: string;
  text: string;
}

interface PendingTeaching {
  task: VisionTaskIdentity;
  trigger: IdentificationTrigger;
  result: IdentificationToolResult;
  generation: number;
  resultReadyAt: number;
}

interface RealtimeRuntime {
  requestIdentification: (trigger: IdentificationTrigger) => void;
  speakText: (text: string, options?: SpeechPlaybackOptions) => boolean;
  setLoopMuted: (muted: boolean) => void;
  setLoopPaused: (paused: boolean) => void;
  suspendSession: () => void;
  rescheduleAutoIdentify: () => void;
}

function waitForIceGathering(pc: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException('实时会话已结束。', 'AbortError'));
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      window.clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const timer = window.setTimeout(() => finish(new Error('实时连接等待超时，请检查网络后重试。')), 15_000);
    const check = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const abort = () => finish(new DOMException('实时会话已结束。', 'AbortError'));
    pc.addEventListener('icegatheringstatechange', check);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function normalizeAnswerSdp(sdp: string): string {
  return `${sdp.trim().replace(/\r?\n/g, '\r\n')}\r\n`;
}

const REALTIME_SPEECH_INSTRUCTIONS = '你只负责语音识别和朗读。收到用户文本消息时，只逐字朗读消息里的英文原文；不要回答、不要改写、不要翻译、不要追加内容、不要主动提问，也不要调用工具。没有英文原文时不要发声。';

function nextPlanSentence(plan: DailyPlan, previousSentenceId: string | null, listenOnly = false) {
  const safe = listenOnly ? plan.sentences.filter((sentence) => !requiresVision(sentence.en)) : plan.sentences;
  const sentence = selectNextSentence({ ...plan, sentences: safe.length ? safe : plan.sentences }, previousSentenceId);
  if (!sentence) throw new Error('今日句卡没有可用句子。');
  return { move: 'next' as const, en: sentence.en, zh: sentence.zh, state: 'next' as const, sentenceId: sentence.id };
}

function normalizedEnglish(text: string) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function englishWords(text: string) {
  return text.toLowerCase().match(/[a-z]+(?:['’][a-z]+)?/g) || [];
}

// 只有这些词算承接词；孩子说的词不算，否则会挡住“顺着孩子的词回应”。
const ACK_WORDS = new Set(['yes', 'good', 'nice', 'wow', 'ok', 'okay', 'yay', 'right', 'great']);

// 最近三次孩子说的话里的英文词，去重后最多三个，最近的排最前。
function recentChildWords(history: TalkHistoryItem[], childUtterance: string) {
  const utterances = [...history.filter((item) => item.role === 'child').map((item) => item.text), childUtterance]
    .filter((text) => text.trim())
    .slice(-3)
    .reverse();
  const words: string[] = [];
  for (const utterance of utterances) {
    for (const word of englishWords(utterance)) {
      if (!words.includes(word)) words.push(word);
      if (words.length === 3) return words;
    }
  }
  return words;
}

// 上一轮接住孩子时用过的承接词；上一轮不是接住孩子的轮次时为空。
// 快路径的模板和随后那句模型句子同属一轮孩子回合，所以要连着往前找。
function lastAckWord(history: TalkHistoryItem[]) {
  let ackWord = '';
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const item = history[index];
    if (item.role === 'child') return ackWord;
    const previous = history[index - 1];
    if (previous?.role !== 'child' && previous?.quick !== true) return '';
    const [first] = englishWords(item.text);
    if (!ackWord && first && ACK_WORDS.has(first)) ackWord = first;
  }
  return ackWord;
}

export function useRealtimeTutor(callbacks: RealtimeCallbacks, getTalkContext?: () => TalkContext, getTalkerModel?: () => string) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const channelsRef = useRef(new Set<RTCDataChannel>());
  const audioSenderRef = useRef<RTCRtpSender | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const clipRecorderRef = useRef<ChildClipRecorder | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const sessionTimerRef = useRef<number | null>(null);
  const sessionCreatedRef = useRef(false);
  const updateSentRef = useRef(false);
  const mediaStartedRef = useRef(false);
  const activeRef = useRef(false);
  const identifyingRef = useRef(false);
  const activeIdentificationRef = useRef<{ task: VisionTaskIdentity; generation: number } | null>(null);
  const identificationSequenceRef = useRef(0);
  const sessionIdRef = useRef<string | null>(null);
  const talkAbortRef = useRef<AbortController | null>(null);
  const talkSequenceRef = useRef(0);
  const pendingTeachingRef = useRef<PendingTeaching | null>(null);
  const childSpeakingRef = useRef(false);
  const activeResponseRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const sessionAbortRef = useRef<AbortController | null>(null);
  const phaseRef = useRef<SessionPhase>('idle');
  const autoIdentifyTimerRef = useRef<number | null>(null);
  const loopWaitTimerRef = useRef<number | null>(null);
  const sessionLimitTimerRef = useRef<number | null>(null);
  const sessionLoopRef = useRef<SessionLoopState | null>(null);
  const lifecycleRef = useRef<LifecycleState>(createLifecycleState());
  const endingSessionRef = useRef(false);
  const callbacksRef = useRef(callbacks);
  const talkContextRef = useRef(getTalkContext);
  const talkerModelRef = useRef(getTalkerModel);
  const draftsRef = useRef(new Map<string, ResponseDraft>());
  const runtimeRef = useRef<RealtimeRuntime | null>(null);
  const mutedRef = useRef(false);
  const loopPausedRef = useRef(false);
  const cameraEnabledRef = useRef(true);
  const [phase, setPhase] = useState<SessionPhase>('idle');
  const [active, setActive] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);

  useEffect(() => {
    callbacksRef.current = callbacks;
  }, [callbacks]);

  useEffect(() => {
    talkContextRef.current = getTalkContext;
  }, [getTalkContext]);

  useEffect(() => {
    talkerModelRef.current = getTalkerModel;
  }, [getTalkerModel]);

  const updatePhase = useCallback((next: SessionPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const stop = useCallback(() => {
    const sessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sessionId) callbacksRef.current.onVisionSessionEnd(sessionId);
    generationRef.current += 1;
    sessionAbortRef.current?.abort();
    sessionAbortRef.current = null;
    activeRef.current = false;
    identifyingRef.current = false;
    activeIdentificationRef.current = null;
    talkSequenceRef.current += 1;
    talkAbortRef.current?.abort();
    talkAbortRef.current = null;
    pendingTeachingRef.current = null;
    childSpeakingRef.current = false;
    activeResponseRef.current = null;
    runtimeRef.current = null;
    if (sessionTimerRef.current) window.clearTimeout(sessionTimerRef.current);
    if (autoIdentifyTimerRef.current) window.clearTimeout(autoIdentifyTimerRef.current);
    if (loopWaitTimerRef.current) window.clearTimeout(loopWaitTimerRef.current);
    if (sessionLimitTimerRef.current) window.clearTimeout(sessionLimitTimerRef.current);
    sessionTimerRef.current = null;
    autoIdentifyTimerRef.current = null;
    loopWaitTimerRef.current = null;
    sessionLimitTimerRef.current = null;
    sessionLoopRef.current = null;
    // 挂起提醒要留到回到前台再给家长看，这里只清会话标记。
    lifecycleRef.current = { ...lifecycleRef.current, sessionActive: false };
    endingSessionRef.current = false;
    channelsRef.current.forEach((channel) => channel.close());
    channelsRef.current.clear();
    channelRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    audioSenderRef.current = null;
    clipRecorderRef.current?.dispose();
    clipRecorderRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    remoteStreamRef.current?.getTracks().forEach((track) => track.stop());
    remoteStreamRef.current = null;
    sessionCreatedRef.current = false;
    updateSentRef.current = false;
    mediaStartedRef.current = false;
    draftsRef.current.clear();
    if (videoRef.current) videoRef.current.srcObject = null;
    if (audioRef.current) {
      audioRef.current.onplaying = null;
      audioRef.current.srcObject = null;
    }
    mutedRef.current = false;
    loopPausedRef.current = false;
    cameraEnabledRef.current = true;
    setMuted(false);
    setCameraEnabled(true);
    setActive(false);
    updatePhase('idle');
  }, [updatePhase]);

  useEffect(() => stop, [stop]);

  // 挂起时先把会话里的待办清干净（pending talk、response.cancel、会话循环），再整体停掉音视频轨道。
  const endSessionForLifecycle = useCallback(() => {
    runtimeRef.current?.suspendSession();
    stop();
  }, [stop]);

  const applyLifecycleSignal = useCallback((signal: LifecycleSignal) => {
    const transition = resolveLifecycleSignal(signal, lifecycleRef.current);
    lifecycleRef.current = transition.state;
    const action = transition.action;
    if (!action) return;
    if (action.type === 'end-session') {
      endSessionForLifecycle();
      if (action.notify) callbacksRef.current.onSessionSuspended(action.message);
      return;
    }
    callbacksRef.current.onSessionSuspended(action.message);
  }, [endSessionForLifecycle]);

  useEffect(() => {
    const onVisibilityChange = () => applyLifecycleSignal({ type: 'visibility', hidden: document.visibilityState === 'hidden' });
    const onPageHide = () => applyLifecycleSignal({ type: 'pagehide' });
    const onFreeze = () => applyLifecycleSignal({ type: 'freeze' });
    const onResume = () => applyLifecycleSignal({ type: 'resume' });
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('freeze', onFreeze);
    document.addEventListener('resume', onResume);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('freeze', onFreeze);
      document.removeEventListener('resume', onResume);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [applyLifecycleSignal]);

  const setMicrophoneMuted = useCallback((next: boolean) => {
    mutedRef.current = next;
    clipRecorderRef.current?.reset();
    runtimeRef.current?.setLoopMuted(next);
    setMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !next;
    });
  }, []);

  const toggleCamera = useCallback(() => {
    const next = !cameraEnabledRef.current;
    cameraEnabledRef.current = next;
    setCameraEnabled(next);
    localStreamRef.current?.getVideoTracks().forEach((track) => {
      track.enabled = next;
    });
    pcRef.current?.getSenders().forEach((sender) => {
      if (sender.track?.kind === 'video') sender.track.enabled = next;
    });
    runtimeRef.current?.rescheduleAutoIdentify();
  }, []);

  const requestIdentification = useCallback((trigger: IdentificationTrigger) => {
    if (!activeRef.current) return;
    runtimeRef.current?.requestIdentification(trigger);
  }, []);

  const speakText = useCallback((text: string, learningCardId?: string) => {
    if (!activeRef.current || !runtimeRef.current || !text.trim()) return false;
    return runtimeRef.current.speakText(text.trim(), { learningCardId });
  }, []);

  // 只暂停主动会话循环，麦克风和实时朗读保持可用，点图游戏用同一通道朗读。
  const setLoopPaused = useCallback((paused: boolean) => {
    loopPausedRef.current = paused;
    runtimeRef.current?.setLoopPaused(paused);
  }, []);

  const start = useCallback(async (settings: TutorSettings, planRequest: DailyPlanRequest, recordingConsent?: RecordingConsent) => {
    stop();
    const generation = generationRef.current;
    const sessionId = `session_${generation}_${Date.now().toString(36)}`;
    const requestId = createPerformanceRequestId();
    const permissionStartedAt = performance.now();
    let pcStartedAt: number | null = null;
    let pcSetupRecorded = false;
    let sessionUpdatedStartedAt: number | null = null;
    let sessionUpdatedRecorded = false;
    sessionIdRef.current = sessionId;
    identificationSequenceRef.current = 0;
    const controller = new AbortController();
    sessionAbortRef.current = controller;
    // 建连阶段被挂起也要收尾，所以从这一刻起就算会话进行中。
    lifecycleRef.current = { ...lifecycleRef.current, sessionActive: true };
    const isCurrentSession = () => generation === generationRef.current && sessionAbortRef.current === controller && !controller.signal.aborted;
    const assertCurrentSession = () => {
      if (!isCurrentSession()) throw new DOMException('实时会话已结束。', 'AbortError');
    };
    // 只听模式固定用 slow 语速：孩子看不到屏幕时，句子必须靠听清。
    const listenOnly = settings.listenOnly === true;
    const speechSpeed = listenOnly ? 'slow' : settings.speed;
    const speechInstructions = `${REALTIME_SPEECH_INSTRUCTIONS}\n英文朗读速度：${speechSpeed === 'very-slow' ? '很慢' : speechSpeed === 'slow' ? '慢速' : '自然'}。`;
    updatePhase('requesting');
    try {
      try {
        assertSecureMediaContext();
      } catch (error) {
        recordPerformance({ metric: 'media.permission', durationMs: performance.now() - permissionStartedAt, status: 'error', errorCode: 'insecure_context', requestId, sessionId });
        throw error;
      }
      const mediaStartedAt = performance.now();
      let localStream: MediaStream;
      try {
        localStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        recordPerformance({ metric: 'media.get_user_media', durationMs: performance.now() - mediaStartedAt, status: 'ok', requestId, sessionId });
        recordPerformance({ metric: 'media.permission', durationMs: performance.now() - permissionStartedAt, status: 'ok', requestId, sessionId });
      } catch (error) {
        recordPerformance({ metric: 'media.get_user_media', durationMs: performance.now() - mediaStartedAt, status: 'error', errorCode: performanceErrorCode(error), requestId, sessionId });
        recordPerformance({ metric: 'media.permission', durationMs: performance.now() - permissionStartedAt, status: 'error', errorCode: performanceErrorCode(error), requestId, sessionId });
        throw error;
      }
      if (!isCurrentSession()) {
        localStream.getTracks().forEach((track) => track.stop());
        return;
      }
      localStreamRef.current = localStream;
      // 浏览器或系统层静音会发 mute 事件；家长自己点静音只改 track.enabled，不会触发这里。
      const onTrackSignal = (event: Event) => {
        if (!isCurrentSession()) return;
        applyLifecycleSignal({ type: 'track', event: event.type as 'mute' | 'unmute' | 'ended' });
      };
      localStream.getAudioTracks().forEach((track) => {
        track.addEventListener('mute', onTrackSignal, { signal: controller.signal });
        track.addEventListener('unmute', onTrackSignal, { signal: controller.signal });
        track.addEventListener('ended', onTrackSignal, { signal: controller.signal });
      });
      const video = videoRef.current;
      if (!video) throw new Error('视频区域还没有准备好，请刷新后重试。');
      video.srcObject = localStream;
      await video.play();
      assertCurrentSession();
      let plan = await getOrCreatePlan(planRequest.date, {
        recentSentences: planRequest.recentSentences,
        ageMonths: planRequest.ageMonths,
        themes: planRequest.themes,
        sentenceCandidates: planRequest.sentenceCandidates,
        signal: controller.signal,
        endpoint: apiUrl('/plan'),
      });
      assertCurrentSession();
      callbacksRef.current.onDailyPlanChange(plan);
      let talkHistory: TalkHistoryItem[] = [];
      let lastSentenceId: string | null = null;
      let lastTalkEnglish = '';
      let lastTalkZh = '';
      let recastCount = 0;
      const usedPraiseIds: string[] = [];

      pcStartedAt = performance.now();
      const pc = new RTCPeerConnection({ iceServers: [] });
      pcRef.current = pc;
      audioSenderRef.current = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
      const remoteStream = new MediaStream();
      remoteStreamRef.current = remoteStream;

      const tryInitializeModel = () => {
        const channel = channelRef.current;
        if (!isCurrentSession() || pcRef.current !== pc || updateSentRef.current || !sessionCreatedRef.current || pc.connectionState !== 'connected' || channel?.readyState !== 'open') return;
        updateSentRef.current = true;
        sessionUpdatedStartedAt = performance.now();
        try {
          channel.send(JSON.stringify({
            event_id: `session_${Date.now()}`,
            type: 'session.update',
            session: {
              modalities: ['text', 'audio'],
              audio: {
                input: { format: { type: 'pcm', sample_rate: 16000 } },
                output: { voice: settings.voice, format: { type: 'pcm', sample_rate: 24000 } },
              },
              input_audio_transcription: { model: 'qwen3-asr-flash-realtime' },
              instructions: speechInstructions,
              // 关掉服务端自动打断和自动响应，轮次完全由客户端控制，句子才不会被环境噪声截断。
              turn_detection: {
                type: 'semantic_vad',
                threshold: 0.35,
                prefix_padding_ms: 500,
                silence_duration_ms: 1600,
                create_response: false,
                interrupt_response: false,
              },
            },
          }));
        } catch {
          updateSentRef.current = false;
          sessionUpdatedRecorded = true;
          recordPerformance({ metric: 'realtime.session_updated', durationMs: performance.now() - (sessionUpdatedStartedAt ?? performance.now()), status: 'error', errorCode: 'event_channel', requestId, sessionId });
          callbacksRef.current.onError('实时事件通道还没有准备好，请重新开始。');
        }
      };

      const sendEvent = (payload: Record<string, unknown>) => {
        assertCurrentSession();
        const eventChannel = channelRef.current;
        if (eventChannel?.readyState !== 'open') throw new Error('实时事件通道已关闭。');
        eventChannel.send(JSON.stringify({ event_id: `event_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, ...payload }));
      };

      const pendingSpeechResponses: Array<{ startedAt: number; cancelled: boolean; childTurn: boolean; learningCardId: string | null; sentenceId: string | null; translation: string | null }> = [];
      let speechStoppedAt: number | null = null;
      let responseTiming: {
        requestId: string;
        startedAt: number;
        textRecorded: boolean;
        audioEventRecorded: boolean;
        playbackRecorded: boolean;
        visionResultReadyAt: number | null;
        childTurn: boolean;
        learningCardId: string | null;
  sentenceId: string | null;
        translation: string | null;
      } | null = null;
      let teachingResultReadyAt: number | null = null;
      const recordResponseMilestone = (metric: 'realtime.first_text' | 'realtime.first_audio_event' | 'realtime.first_audio_playback') => {
        if (!responseTiming) return;
        if (metric === 'realtime.first_audio_playback' && !responseTiming.audioEventRecorded) return;
        const flag = metric === 'realtime.first_text' ? 'textRecorded' : metric === 'realtime.first_audio_event' ? 'audioEventRecorded' : 'playbackRecorded';
        if (responseTiming[flag]) return;
        responseTiming[flag] = true;
        const now = performance.now();
        recordPerformance({ metric, durationMs: now - responseTiming.startedAt, status: 'ok', requestId: responseTiming.requestId, sessionId });
        if (responseTiming.visionResultReadyAt === null) return;
        if (metric === 'realtime.first_audio_event') {
          recordPerformance({ metric: 'vision.result_to_audio', durationMs: now - responseTiming.visionResultReadyAt, status: 'ok', requestId: responseTiming.requestId, sessionId });
        } else if (metric === 'realtime.first_audio_playback') {
          recordPerformance({ metric: 'vision.result_to_playback', durationMs: now - responseTiming.visionResultReadyAt, status: 'ok', requestId: responseTiming.requestId, sessionId });
        }
      };

      let activeNarrationText: string | null = null;
      const cancelPendingTalk = () => {
        talkSequenceRef.current += 1;
        talkAbortRef.current?.abort();
        talkAbortRef.current = null;
      };

      function clearLoopWait() {
        if (loopWaitTimerRef.current) window.clearTimeout(loopWaitTimerRef.current);
        loopWaitTimerRef.current = null;
      }

      function notifySessionEnd() {
        stop();
        callbacksRef.current.onSessionEnd();
      }

      // 挂起收尾：先取消待发决策与在播朗读（发 response.cancel），再把会话循环停掉。
      function suspendSession() {
        if (!isCurrentSession()) return;
        cancelPendingTalk();
        supersedePendingResponses();
        cancelActiveResponse();
        dispatchLoop({ type: 'stop', now: Date.now() });
      }

      function clearAutoIdentify() {
        if (autoIdentifyTimerRef.current !== null) window.clearTimeout(autoIdentifyTimerRef.current);
        autoIdentifyTimerRef.current = null;
      }

      // 自动识物改成事件驱动：条件成立时按失败起点排一次定时器，条件变化时由各处事件重排或取消。
      function scheduleAutoIdentify() {
        clearAutoIdentify();
        if (!isCurrentSession() || loopPausedRef.current) return;
        const loop = sessionLoopRef.current;
        if (!loop || loop.talkFailures < AUTO_IDENTIFY_TALK_FAILURES || loop.failureStartedAt <= 0) return;
        const delayMs = Math.max(0, loop.failureStartedAt + AUTO_IDENTIFY_AFTER_MS - Date.now());
        autoIdentifyTimerRef.current = window.setTimeout(() => {
          autoIdentifyTimerRef.current = null;
          if (!isCurrentSession() || loopPausedRef.current) return;
          const current = sessionLoopRef.current;
          const now = Date.now();
          if (!shouldAutoIdentifyAfterLoopFailures({
            active: activeRef.current,
            muted: mutedRef.current,
            cameraEnabled: cameraEnabledRef.current,
            identifying: identifyingRef.current,
            phase: phaseRef.current,
            loopFailureCount: current?.talkFailures || 0,
            loopFailedAt: current?.failureStartedAt || 0,
            now,
          })) return;
          dispatchLoop({ type: 'autoIdentified', now });
          requestIdentification('automatic_timeout');
        }, delayMs);
      }

      function talkGateSnapshot() {
        const track = localStreamRef.current?.getAudioTracks()[0] ?? null;
        return {
          sessionActive: activeRef.current && isCurrentSession() && lifecycleRef.current.sessionActive,
          trackMuted: track?.muted === true,
          trackEnded: !track || track.readyState !== 'live',
          connectionState: pc.connectionState,
        };
      }

      function finishLoop(text: string) {
        endingSessionRef.current = true;
        cancelPendingTalk();
        supersedePendingResponses();
        cancelActiveResponse();
        if (mutedRef.current || !speakText(text, { translation: SESSION_END_TRANSLATION })) notifySessionEnd();
      }

      // 快路径：孩子刚说完先用本地模板和一条具体夸奖接住这一轮，不等 /api/talk 回来。
      function speakQuickReply(childUtterance: string) {
        const quickReply = buildQuickReply(childUtterance, speechSpeed);
        const praise = pickSpeechPraise(childUtterance, plan.coreWords.map((word) => word.en), usedPraiseIds);
        const text = praise ? `${quickReply} ${praise.text}` : quickReply;
        if (!speakText(text, { childTurn: true })) return false;
        if (praise) {
          usedPraiseIds.push(praise.id);
          callbacksRef.current.onPraiseUsed(praise.id);
        }
        talkHistory = [...talkHistory, { role: 'child' as const, text: childUtterance }, { role: 'assistant' as const, text, quick: true }].slice(-20);
        // 模板先算“上一句”：后台决策回来时不会把它再读一遍。
        lastTalkEnglish = quickReply;
        lastTalkZh = '';
        return true;
      }

      function dispatchLoop(event: SessionLoopEvent) {
        if (!isCurrentSession() || !sessionLoopRef.current) return;
        const previousPhase = sessionLoopRef.current.phase;
        const transition = transitionSessionLoop(sessionLoopRef.current, event);
        sessionLoopRef.current = transition.state;
        clearLoopWait();
        scheduleAutoIdentify();
        const action = transition.action;
        if (!action) return;
        // 留白由状态机自己进入：这一段不朗读、不请求，只把时间留给孩子。
        const enteringSilence = previousPhase !== 'silence' && transition.state.phase === 'silence';
        if (event.type === 'waitElapsed' && (action.type === 'talk' || enteringSilence)) {
          callbacksRef.current.onChildNoResponse();
        }
        if (action.type === 'wait') {
          // 剩余时间重排和解除静音后的恢复都是同一段等待的延续，不算新的等待动作。
          if (event.type === 'speechFinished' || event.type === 'childSpeechStopped' || enteringSilence) callbacksRef.current.onMove('wait');
          // 留白期间界面停在“我在听”，麦克风照常开着，孩子随时可以出声。
          if (enteringSilence) updatePhase('listening');
          loopWaitTimerRef.current = window.setTimeout(() => {
            dispatchLoop({ type: 'waitElapsed', now: Date.now() });
          }, action.delayMs);
        } else if (action.type === 'talk') {
          // 上一句和承接词要在本地模板出声之前取：模板会把这一轮写进历史和"上一句"，但它只是这一轮的先声。
          const previousTurn = {
            lastSentence: lastTalkEnglish && lastTalkZh ? { en: lastTalkEnglish, zh: lastTalkZh } : null,
            lastAckWord: lastAckWord(talkHistory),
          };
          // 芽芽正在听或正在等孩子时，先让本地模板出声，后台再让模型决定下一句。
          const quickReplySpoken = action.childTurn
            && (previousPhase === 'waiting' || phaseRef.current === 'listening')
            && speakQuickReply(action.childUtterance);
          void requestTalk(action.childUtterance, action.state, action.childTurn, quickReplySpoken, previousTurn);
        } else if (action.type === 'end') {
          callbacksRef.current.onMove('end');
          finishLoop(action.text);
        }
      }

      function setLoopMuted(next: boolean) {
        dispatchLoop({ type: next ? 'mute' : 'unmute', now: Date.now() });
        if (!next || !isCurrentSession() || endingSessionRef.current) return;
        pendingTeachingRef.current = null;
        cancelPendingTalk();
        supersedePendingResponses();
        cancelActiveResponse();
        updatePhase('listening');
      }

      function setLoopPaused(paused: boolean) {
        if (!isCurrentSession()) return;
        pendingTeachingRef.current = null;
        cancelPendingTalk();
        supersedePendingResponses();
        cancelActiveResponse();
        dispatchLoop({ type: paused ? 'mute' : 'unmute', now: Date.now() });
        if (!paused) updatePhase('listening');
      }

      // 留白（wait）由状态机直接进入，不需要请求 /api/talk。
      async function requestTalk(
        childUtterance: string,
        requestedState: Exclude<TalkState, 'wait'>,
        childTurn: boolean,
        quickReplySpoken = false,
        previousTurn: { lastSentence: { en: string; zh: string } | null; lastAckWord: string } = { lastSentence: null, lastAckWord: '' },
      ) {
        if (!isCurrentSession() || !activeRef.current || mutedRef.current || endingSessionRef.current) return;
        const gate = talkGateSnapshot();
        if (!canRequestTalk(gate)) {
          // 轨道静默、轨道已结束或连接不可用时不再空转发请求，直接按挂起收尾。
          applyLifecycleSignal(gate.trackEnded
            ? { type: 'track', event: 'ended' }
            : gate.trackMuted
              ? { type: 'track', event: 'mute' }
              : { type: 'connection', state: gate.connectionState });
          return;
        }
        talkAbortRef.current?.abort();
        const talkController = new AbortController();
        const sequence = ++talkSequenceRef.current;
        talkAbortRef.current = talkController;
        const context = talkContextRef.current?.();
        const requestBody = JSON.stringify({
          plan,
          history: talkHistory,
          childUtterance,
          state: requestedState,
          objectLabel: context?.objectLabel ?? '',
          ageMonths: context?.ageMonths,
          scaffold: context?.scaffold,
          // 上一句和承接词用这一轮开口之前的快照：本地模板没有中文，也不算"上一句"，刚说过的话由对话历史带过去。
          lastSentence: previousTurn.lastSentence,
          recastCount,
          recentChildWords: recentChildWords(talkHistory, childUtterance),
          lastAckWord: previousTurn.lastAckWord,
          listenOnly,
        });
        let retried = false;
        pendingTeachingRef.current = null;
        const decisionStartedAt = performance.now();
        const decisionRequestId = createPerformanceRequestId();
        const recordDecision = (status: 'ok' | 'error', fallback: boolean, errorCode?: string) => {
          const durationMs = performance.now() - decisionStartedAt;
          recordPerformance({
            metric: 'talk.decision',
            durationMs,
            status,
            ...(status === 'error' ? { errorCode: errorCode || 'unknown' } : {}),
            requestId: decisionRequestId,
            sessionId,
          });
          // 服务端走句卡兜底，或这次请求失败后改用句卡，都记一次降级。
          if (fallback) recordPerformance({ metric: 'talk.fallback', durationMs, status: 'ok', requestId: decisionRequestId, sessionId });
        };
        // 等新句子准备好再取消在播朗读，决策失败或被取代时原句才不会被白白切断。
        if (!activeResponseRef.current) updatePhase('thinking');
        let result: TalkResult;
        let sentenceId: string | null = null;
        let httpErrorCode: string | null = null;
        let degraded = false;
        // 模型没给出决定（失败、超时或服务端降级）时改说本地模板，不静默读下一张句卡。
        const localReply = (): { result: TalkResult; sentenceId: string | null } => {
          if (childUtterance) return { result: { en: buildQuickReply(childUtterance, speechSpeed), zh: '', state: requestedState }, sentenceId: null };
          const current = lastSentenceId ? plan.sentences.find((sentence) => sentence.id === lastSentenceId) : null;
          if (current && (!listenOnly || !requiresVision(current.en))) {
            return { result: { en: current.en, zh: current.zh, state: requestedState }, sentenceId: current.id };
          }
          const next = nextPlanSentence(plan, lastSentenceId, listenOnly);
          return { result: { en: next.en, zh: next.zh, state: requestedState }, sentenceId: next.sentenceId };
        };
        try {
          while (true) {
            const timeoutId = window.setTimeout(() => talkController.abort(new DOMException('对话决策超时。', 'TimeoutError')), 25_000);
            try {
              // 家长在设置页选的每轮决策模型随请求头传给服务端；服务端只接受白名单里的值。
              const headers = appPassphraseHeaders({ 'Content-Type': 'application/json' });
              const talkerModel = talkerModelRef.current?.();
              if (talkerModel) headers.set('X-Talker-Model', talkerModel);
              const response = await fetch(apiUrl('/talk'), {
                method: 'POST',
                headers,
                body: requestBody,
                signal: talkController.signal,
              });
              reportAppPassphraseRejected(response);
              const data = await response.json().catch(() => ({})) as TalkResult & { error?: string; retryAfter?: number; fallback?: boolean };
              if (response.status === 429 && !retried) {
                retried = true;
                window.clearTimeout(timeoutId);
                await waitForRetry(retryAfterSeconds(response, data), talkController.signal);
                continue;
              }
              if (!response.ok || !isTalkResult(data)) {
                httpErrorCode = response.ok ? 'bad_payload' : httpPerformanceErrorCode(response.status);
                throw new Error(data.error || '对话结果格式不正确。');
              }
              const serverFallback = data.fallback === true || response.headers.get('X-Talk-Fallback') === '1';
              recordDecision('ok', serverFallback);
              dispatchLoop({ type: 'talkSucceeded', now: Date.now() });
              if (endingSessionRef.current) return;
              // 服务端标了降级：这一句不是模型决定的，改说本地模板。
              if (serverFallback) {
                ({ result, sentenceId } = localReply());
                degraded = true;
                break;
              }
              // wait / end 不带句子：不能走"和上一句重复就换句卡"的兜底，否则不出声的决定会被换成一句朗读。
              const decidedMove = resolveTalkMove(data);
              if (decidedMove === 'wait' || decidedMove === 'end') {
                result = data;
                break;
              }
              const repeated = requestedState !== 'recast' && normalizedEnglish(data.en) === normalizedEnglish(lastTalkEnglish);
              const matched = plan.sentences.find((sentence) => normalizedEnglish(sentence.en) === normalizedEnglish(data.en));
              // 只听模式下服务端已经挡住视觉句；这里再兜一层，保证屏幕朝下时没有一句依赖“看这里”。
              if (listenOnly && requiresVision(data.en)) {
                const next = nextPlanSentence(plan, lastSentenceId, true);
                result = next;
                sentenceId = next.sentenceId;
              } else if (matched && !repeated) {
                result = { ...data, en: matched.en, zh: matched.zh };
                sentenceId = matched.id;
              } else if (!repeated) {
                result = data;
              } else {
                const next = nextPlanSentence(plan, lastSentenceId, listenOnly);
                result = next;
                sentenceId = next.sentenceId;
              }
              break;
            } finally {
              window.clearTimeout(timeoutId);
            }
          }
        } catch (error) {
          if (!isCurrentSession() || sequence !== talkSequenceRef.current) return;
          recordDecision('error', true, httpErrorCode ?? performanceErrorCode(error));
          dispatchLoop({ type: 'talkFailed', now: Date.now() });
          if (endingSessionRef.current) return;
          ({ result, sentenceId } = localReply());
          degraded = true;
        } finally {
          if (talkAbortRef.current === talkController) talkAbortRef.current = null;
        }
        if (!isCurrentSession() || sequence !== talkSequenceRef.current || !activeRef.current || mutedRef.current || endingSessionRef.current) return;
        // 这一轮不是模型决定的（服务端兜底或请求失败）：只通知家长界面，不打断孩子。
        if (degraded) callbacksRef.current.onTalkDegraded?.();
        // 快路径已经用本地模板接过这一轮：后台决策失败时不再补一句，也不读下一张句卡。
        if (degraded && quickReplySpoken) {
          scheduleAutoIdentify();
          return;
        }
        const outcome = talkOutcome(result);
        if (outcome.kind === 'wait') {
          // 模型决定这一轮不出声：只更新会话状态让循环进入等待，不打断在播朗读。
          if (childTurn && childUtterance && !quickReplySpoken) talkHistory = [...talkHistory, { role: 'child' as const, text: childUtterance }].slice(-20);
          // 快路径的朗读还没收尾时由它的 response.done 推进循环，避免同一轮推进两次。
          if (!quickReplySpoken) dispatchLoop({ type: 'speechFinished', now: Date.now() });
          scheduleAutoIdentify();
          return;
        }
        if (outcome.kind === 'end') {
          callbacksRef.current.onMove('end');
          finishLoop(SESSION_END_TEXT);
          return;
        }
        // 新句子已经准备好，这时才让在播朗读让位；决策失败或被取代时原句不会被白白切断。
        supersedePendingResponses();
        cancelActiveResponse();
        const childHistory: TalkHistoryItem[] = childTurn && !quickReplySpoken ? [{ role: 'child', text: childUtterance }] : [];
        // 历史里同时留中文：提示词要看到上一轮的英文和中文，中英才不会各说各的。
        talkHistory = [...talkHistory, ...childHistory, { role: 'assistant' as const, text: outcome.text, zh: result.zh }].slice(-20);
        // 朗读不看句卡：句子照读，句卡只是给家长看的辅助信息，屏幕朝下也照常进行。
        if (speakText(outcome.text, { childTurn, translation: result.zh, sentenceId: sentenceId || undefined })) {
          // 只有真正读出去的那一句才算一次动作；读不出去的决策不进统计。
          callbacksRef.current.onMove(outcome.move);
          // 同一句被重述才累加；换句、孩子开口或换句卡兜底都从零开始。
          recastCount = requestedState === 'recast' && normalizedEnglish(result.en) === normalizedEnglish(lastTalkEnglish) ? recastCount + 1 : 0;
          lastSentenceId = sentenceId;
          lastTalkEnglish = result.en;
          lastTalkZh = result.zh;
          if (sentenceId) {
            plan = markSentenceUsed(plan, sentenceId);
            callbacksRef.current.onDailyPlanChange(plan);
          }
        }
        scheduleAutoIdentify();
      }

      const playbackSnapshot = (timing: { childTurn: boolean; learningCardId: string | null; sentenceId: string | null; translation: string | null } | null, interrupted: boolean): AssistantPlayback => ({
        childTurn: timing?.childTurn ?? false,
        learningCardId: timing?.learningCardId ?? null,
        sentenceId: timing?.sentenceId ?? null,
        translation: timing?.translation ?? null,
        interrupted,
      });

      // 被打断的朗读只收尾气泡，不记曝光，也不算一次完整回合。
      const finalizeInterrupted = (responseId: string, playback: AssistantPlayback) => {
        const draft = draftsRef.current.get(responseId);
        draftsRef.current.delete(responseId);
        const text = (draft?.audio || draft?.text || '').trim();
        if (text) callbacksRef.current.onAssistantDone(responseId, text, playback);
      };

      // 只作废排队中的旧朗读；更新的那条必须留着，否则它创建时会被误取消。
      const supersedePendingResponses = () => {
        pendingSpeechResponses.forEach((response) => { response.cancelled = true; });
      };

      const cancelActiveResponse = () => {
        const responseId = activeResponseRef.current;
        activeNarrationText = null;
        if (!responseId) return;
        const responseEstablished = responseTiming?.requestId === responseId;
        const playback = playbackSnapshot(responseTiming, true);
        activeResponseRef.current = null;
        responseTiming = null;
        teachingResultReadyAt = null;
        speechStoppedAt = null;
        finalizeInterrupted(responseId, playback);
        if (!responseEstablished) return;
        try {
          sendEvent({ type: 'response.cancel', response_id: responseId });
        } catch {
          return;
        }
      };

      const flushTeaching = () => {
        const pending = pendingTeachingRef.current;
        if (
          !isCurrentSession()
          || !pending
          || pending.generation !== generation
          || pending.task.sessionId !== sessionId
          || pending.task.captureSeq !== identificationSequenceRef.current
          || !activeRef.current
          || mutedRef.current
          || childSpeakingRef.current
          || activeResponseRef.current
          || phaseRef.current !== 'listening'
        ) return;
        pendingTeachingRef.current = null;
        const requestId = pending.task.taskId;
        const text = pending.result.status === 'ok'
          ? pending.result.answer || `${pending.result.card?.english || ''}. ${pending.result.card?.example || ''}`
          : 'Please point again.';
        teachingResultReadyAt = pending.resultReadyAt;
        recordPerformance({ metric: 'vision.teaching_dispatch', durationMs: performance.now() - pending.resultReadyAt, status: 'ok', requestId, sessionId });
        speakText(text, { learningCardId: pending.result.card?.id });
      };

      function speakText(text: string, options: SpeechPlaybackOptions = {}) {
        if (!isCurrentSession() || !activeRef.current || mutedRef.current) return false;
        // 留白期间不朗读：识物讲解和排队中的句子都要让位，等孩子先出声。
        if (sessionLoopRef.current?.phase === 'silence') return false;
        if (activeResponseRef.current && activeNarrationText === text) return false;
        if (sessionLoopRef.current?.phase === 'waiting') {
          dispatchLoop({ type: 'externalSpeechStarted', now: Date.now() });
        }
        pendingTeachingRef.current = null;
        supersedePendingResponses();
        cancelActiveResponse();
        activeNarrationText = text;
        try {
          updatePhase('thinking');
          activeResponseRef.current = `speak_${Date.now()}`;
          sendEvent({
            type: 'conversation.item.create',
            item: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: text.slice(0, 1000) }],
            },
          });
          pendingSpeechResponses.push({
            startedAt: performance.now(),
            cancelled: false,
            childTurn: options.childTurn === true,
            learningCardId: options.learningCardId || null,
            sentenceId: options.sentenceId || null,
            translation: options.translation || null,
          });
          sendEvent({ type: 'response.create' });
          return true;
        } catch {
          pendingSpeechResponses.pop();
          activeNarrationText = null;
          activeResponseRef.current = null;
          teachingResultReadyAt = null;
          updatePhase('listening');
          callbacksRef.current.onError('实时朗读暂时没有开始，请再试一次。');
          return false;
        }
      }

      function requestIdentification(trigger: IdentificationTrigger) {
        if (!isCurrentSession() || !activeRef.current) return;
        const generation = generationRef.current;
        const captureSeq = ++identificationSequenceRef.current;
        const task: VisionTaskIdentity = {
          taskId: `identify_${sessionId}_${captureSeq}`,
          sessionId,
          captureSeq,
        };
        const requestId = task.taskId;
        pendingTeachingRef.current = null;
        if (mutedRef.current || !cameraEnabledRef.current) {
          const result: IdentificationToolResult = {
            status: 'error', taskStatus: 'failed', ...task, requestId, message: '摄像头或麦克风没有开启，请家长帮助检查。',
          };
          pendingTeachingRef.current = { task, trigger, result, generation, resultReadyAt: performance.now() };
          flushTeaching();
          return;
        }

        activeIdentificationRef.current = { task, generation };
        identifyingRef.current = true;
        scheduleAutoIdentify();
        if (trigger === 'manual') {
          cancelPendingTalk();
          supersedePendingResponses();
          cancelActiveResponse();
          updatePhase('listening');
        }

        void (async () => {
          let result: IdentificationToolResult;
          try {
            result = await callbacksRef.current.onIdentifyRequest(trigger, task);
          } catch {
            result = { status: 'error', taskStatus: 'failed', ...task, requestId, message: '这次没有识别成功，请再指一次。' };
          }
          const activeTask = activeIdentificationRef.current?.task;
          if (
            generation !== generationRef.current
            || !activeRef.current
            || !activeTask
            || activeTask.taskId !== task.taskId
            || activeTask.sessionId !== task.sessionId
            || activeTask.captureSeq !== task.captureSeq
          ) return;
          activeIdentificationRef.current = null;
          identifyingRef.current = false;
          scheduleAutoIdentify();
          if (result.cancelled || result.taskStatus === 'cancelled' || result.taskStatus === 'expired') return;
          pendingTeachingRef.current = { task, trigger, result, generation, resultReadyAt: performance.now() };
          flushTeaching();
        })();
      }

      async function handleModelEvent(event: MessageEvent, channel: RTCDataChannel) {
        if (!isCurrentSession() || pcRef.current !== pc) return;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(message.type || '');
        if (type === 'session.created') {
          sessionCreatedRef.current = true;
          channelRef.current = channel;
          tryInitializeModel();
        } else if (type === 'session.updated') {
          if (!updateSentRef.current || mediaStartedRef.current) return;
          mediaStartedRef.current = true;
          if (sessionUpdatedStartedAt !== null) {
            sessionUpdatedRecorded = true;
            recordPerformance({ metric: 'realtime.session_updated', durationMs: performance.now() - sessionUpdatedStartedAt, status: 'ok', requestId, sessionId });
          }
          const audioTrack = localStream.getAudioTracks()[0];
          try {
            if (audioSenderRef.current && audioTrack) {
              audioTrack.enabled = !mutedRef.current;
              await audioSenderRef.current.replaceTrack(audioTrack);
            }
          } catch {
            if (isCurrentSession()) callbacksRef.current.onError('摄像头或麦克风接入失败，请结束后重新开始。');
            return;
          }
          if (!isCurrentSession()) return;
          if (recordingConsent && audioTrack) {
            try {
              const recorder = new ChildClipRecorder({
                stream: new MediaStream([audioTrack]),
                sessionId,
                date: planRequest.date,
                consent: recordingConsent,
                onClip: enqueueRecording,
                onError: (message) => callbacksRef.current.onError(message),
              });
              recorder.start();
              clipRecorderRef.current = recorder;
            } catch (error) {
              callbacksRef.current.onError(error instanceof Error ? error.message : '本地录音未能开启。');
            }
          }
          if (sessionTimerRef.current) window.clearTimeout(sessionTimerRef.current);
          sessionTimerRef.current = null;
          activeRef.current = true;
          setActive(true);
          updatePhase('listening');
          const maxMs = settings.sessionMinutes * 60_000 || SESSION_MAX_MS;
          sessionLoopRef.current = createSessionLoopState({ pauseBonusMs: listenOnly ? LISTEN_ONLY_PAUSE_BONUS_MS : 0 });
          scheduleAutoIdentify();
          sessionLimitTimerRef.current = window.setTimeout(() => {
            dispatchLoop({ type: 'sessionExpired', now: Date.now() });
          }, maxMs);
          dispatchLoop({ type: 'start', now: Date.now(), maxMs });
        } else if (type === 'input_audio_buffer.speech_started') {
          // 只记下孩子出声，不取消在播朗读；等真实转写回来再由新句子接管，噪声就不会把句子截断。
          childSpeakingRef.current = true;
          clipRecorderRef.current?.speechStarted();
          dispatchLoop({ type: 'childSpeechStarted', now: Date.now() });
          callbacksRef.current.onChildSpeechStart();
          cancelPendingTalk();
          if (!activeResponseRef.current) updatePhase('listening');
        } else if (type === 'input_audio_buffer.speech_stopped') {
          childSpeakingRef.current = false;
          clipRecorderRef.current?.speechStopped();
          dispatchLoop({ type: 'childSpeechStopped', now: Date.now() });
          speechStoppedAt = activeResponseRef.current ? null : performance.now();
          if (pendingTeachingRef.current) window.setTimeout(flushTeaching, 1500);
        } else if (type === 'conversation.item.input_audio_transcription.completed') {
          const transcript = String(message.transcript || '').trim();
          if (transcript) {
            callbacksRef.current.onChildTranscript(transcript);
            dispatchLoop({ type: 'childTranscript', now: Date.now(), text: transcript });
          }
        } else if (type === 'response.created') {
          const response = message.response as { id?: string } | undefined;
          const responseId = String(response?.id || message.response_id || 'current');
          const pending = pendingSpeechResponses.shift();
          if (!pending || pending.cancelled) {
            try {
              sendEvent({ type: 'response.cancel', response_id: responseId });
            } catch {
              return;
            }
            return;
          }
          activeResponseRef.current = responseId;
          responseTiming = {
            requestId: responseId,
            startedAt: pending.startedAt || speechStoppedAt || performance.now(),
            textRecorded: false,
            audioEventRecorded: false,
            playbackRecorded: false,
            visionResultReadyAt: teachingResultReadyAt,
            childTurn: pending.childTurn,
            learningCardId: pending.learningCardId,
            sentenceId: pending.sentenceId,
            translation: pending.translation,
          };
          teachingResultReadyAt = null;
          speechStoppedAt = null;
          draftsRef.current.set(responseId, { audio: '', text: '' });
          updatePhase('thinking');
        } else if (type === 'response.audio_transcript.delta' || type === 'response.output_audio_transcript.delta' || type === 'response.text.delta') {
          const responseId = String(message.response_id || 'current');
          if (activeResponseRef.current !== responseId) return;
          const draft = draftsRef.current.get(responseId) || { audio: '', text: '' };
          const delta = String(message.delta || '');
          if (delta) recordResponseMilestone('realtime.first_text');
          if (type === 'response.text.delta') draft.text += delta;
          else draft.audio += delta;
          draftsRef.current.set(responseId, draft);
          callbacksRef.current.onAssistantDelta(responseId, draft.audio || draft.text);
        } else if (type === 'response.audio_transcript.done' || type === 'response.output_audio_transcript.done' || type === 'response.text.done') {
          const responseId = String(message.response_id || 'current');
          if (activeResponseRef.current !== responseId) return;
          const draft = draftsRef.current.get(responseId) || { audio: '', text: '' };
          const transcript = String(message.transcript || message.text || '');
          if (transcript) recordResponseMilestone('realtime.first_text');
          if (type === 'response.text.done') draft.text = transcript || draft.text;
          else draft.audio = transcript || draft.audio;
          draftsRef.current.set(responseId, draft);
          callbacksRef.current.onAssistantDelta(responseId, draft.audio || draft.text);
        } else if (type === 'response.audio.started' || type === 'response.output_audio.started') {
          recordResponseMilestone('realtime.first_audio_event');
          updatePhase('speaking');
        } else if (type === 'response.done') {
          const response = message.response as { id?: string; status?: string } | undefined;
          const responseId = String(response?.id || message.response_id || 'current');
          if (activeResponseRef.current !== responseId) {
            finalizeInterrupted(responseId, playbackSnapshot(null, true));
            if (!activeResponseRef.current && !childSpeakingRef.current) flushTeaching();
            return;
          }
          const draft = draftsRef.current.get(responseId);
          const text = (draft?.audio || draft?.text || '').trim();
          // 服务端提前结束的响应不算完整播放：不记曝光，循环照常推进以免卡住。
          const playback = playbackSnapshot(responseTiming, String(response?.status || 'completed') !== 'completed');
          if (text) callbacksRef.current.onAssistantDone(responseId, text, playback);
          draftsRef.current.delete(responseId);
          activeNarrationText = null;
          activeResponseRef.current = null;
          responseTiming = null;
          updatePhase('listening');
          if (endingSessionRef.current) {
            notifySessionEnd();
            return;
          }
          dispatchLoop({ type: 'speechFinished', now: Date.now() });
          flushTeaching();
        } else if (type === 'response.cancelled') {
          const response = message.response as { id?: string } | undefined;
          const responseId = String(response?.id || message.response_id || '');
          if (responseId && activeResponseRef.current !== responseId) {
            finalizeInterrupted(responseId, playbackSnapshot(null, true));
            if (!activeResponseRef.current && !childSpeakingRef.current) flushTeaching();
            return;
          }
          if (activeResponseRef.current) finalizeInterrupted(activeResponseRef.current, playbackSnapshot(responseTiming, true));
          activeNarrationText = null;
          activeResponseRef.current = null;
          responseTiming = null;
          updatePhase('listening');
          scheduleAutoIdentify();
          flushTeaching();
        } else if (type === 'error' || type === 'session.error') {
          const error = message.error as { message?: string } | undefined;
          if (responseTiming) {
            const durationMs = performance.now() - responseTiming.startedAt;
            if (!responseTiming.textRecorded) recordPerformance({ metric: 'realtime.first_text', durationMs, status: 'error', errorCode: 'model_error', requestId: responseTiming.requestId, sessionId });
            if (!responseTiming.audioEventRecorded) recordPerformance({ metric: 'realtime.first_audio_event', durationMs, status: 'error', errorCode: 'model_error', requestId: responseTiming.requestId, sessionId });
          }
          responseTiming = null;
          teachingResultReadyAt = null;
          supersedePendingResponses();
          activeNarrationText = null;
          activeResponseRef.current = null;
          if (activeRef.current) updatePhase('listening');
          scheduleAutoIdentify();
          callbacksRef.current.onError(error?.message || '芽芽暂时没有连上，请重新开始。');
          flushTeaching();
        }
      }

      runtimeRef.current = { requestIdentification, speakText, setLoopMuted, setLoopPaused, suspendSession, rescheduleAutoIdentify: scheduleAutoIdentify };
      const bindDataChannel = (channel: RTCDataChannel) => {
        channelsRef.current.add(channel);
        channel.onopen = tryInitializeModel;
        channel.onmessage = (event) => {
          void handleModelEvent(event, channel).catch(() => {
            if (isCurrentSession()) callbacksRef.current.onError('实时消息处理失败，请结束后重新开始。');
          });
        };
        channel.onclose = () => {
          channelsRef.current.delete(channel);
        };
      };

      pc.ondatachannel = (event) => {
        if (isCurrentSession()) bindDataChannel(event.channel);
      };
      const channel = pc.createDataChannel('oai-events');
      channelRef.current = channel;
      bindDataChannel(channel);
      pc.ontrack = (event) => {
        if (!isCurrentSession() || event.track.kind !== 'audio' || !audioRef.current) return;
        const audio = audioRef.current;
        remoteStream.addTrack(event.track);
        audio.srcObject = remoteStream;
        audio.onplaying = () => {
          if (isCurrentSession()) recordResponseMilestone('realtime.first_audio_playback');
        };
        audio.play().catch(() => {
          if (!isCurrentSession()) return;
          if (responseTiming && !responseTiming.playbackRecorded) {
            responseTiming.playbackRecorded = true;
            recordPerformance({ metric: 'realtime.first_audio_playback', durationMs: performance.now() - responseTiming.startedAt, status: 'error', errorCode: 'playback_blocked', requestId: responseTiming.requestId, sessionId });
          }
          callbacksRef.current.onPlaybackBlocked();
        });
      };
      pc.onconnectionstatechange = () => {
        if (!isCurrentSession()) return;
        if (pc.connectionState === 'connected') {
          tryInitializeModel();
          return;
        }
        applyLifecycleSignal({ type: 'connection', state: pc.connectionState });
      };

      updatePhase('connecting');
      const offer = await pc.createOffer();
      assertCurrentSession();
      await pc.setLocalDescription(offer);
      assertCurrentSession();
      const iceStartedAt = performance.now();
      try {
        await waitForIceGathering(pc, controller.signal);
        recordPerformance({ metric: 'realtime.ice_gathering', durationMs: performance.now() - iceStartedAt, status: 'ok', requestId, sessionId });
      } catch (error) {
        if (isCurrentSession()) recordPerformance({ metric: 'realtime.ice_gathering', durationMs: performance.now() - iceStartedAt, status: 'error', errorCode: performanceErrorCode(error), requestId, sessionId });
        throw error;
      }
      assertCurrentSession();
      if (!pc.localDescription?.sdp) throw new Error('无法创建实时连接，请重试。');
      const sdpStartedAt = performance.now();
      let sdpRecorded = false;
      let serverMs: number | undefined;
      try {
        const response = await fetch(apiUrl('/realtime/offer'), {
          method: 'POST',
          headers: appPassphraseHeaders({ 'Content-Type': 'application/sdp', 'X-Request-Id': requestId }),
          body: pc.localDescription.sdp,
          signal: controller.signal,
        });
        reportAppPassphraseRejected(response);
        serverMs = serverTimingDuration(response);
        assertCurrentSession();
        if (!response.ok) {
          const data = await response.json().catch(() => null) as { error?: string } | null;
          assertCurrentSession();
          recordPerformance({ metric: 'realtime.sdp', durationMs: performance.now() - sdpStartedAt, status: 'error', errorCode: httpPerformanceErrorCode(response.status), requestId, sessionId, ...(serverMs === undefined ? {} : { serverMs }) });
          sdpRecorded = true;
          throw new Error(data?.error || '百炼实时连接失败，请检查服务端配置。');
        }
        const answer = normalizeAnswerSdp(await response.text());
        assertCurrentSession();
        recordPerformance({ metric: 'realtime.sdp', durationMs: performance.now() - sdpStartedAt, status: 'ok', requestId, sessionId, ...(serverMs === undefined ? {} : { serverMs }) });
        sdpRecorded = true;
        sessionTimerRef.current = window.setTimeout(() => {
          if (!isCurrentSession()) return;
          if (sessionUpdatedStartedAt !== null && !sessionUpdatedRecorded) {
            sessionUpdatedRecorded = true;
            recordPerformance({ metric: 'realtime.session_updated', durationMs: performance.now() - sessionUpdatedStartedAt, status: 'error', errorCode: 'timeout', requestId, sessionId });
          }
          callbacksRef.current.onError('百炼会话建立超时，请检查模型权限和业务空间配置。');
        }, 20_000);
        await pc.setRemoteDescription({ type: 'answer', sdp: answer });
        assertCurrentSession();
        pcSetupRecorded = true;
        recordPerformance({ metric: 'realtime.peer_connection', durationMs: performance.now() - (pcStartedAt ?? performance.now()), status: 'ok', requestId, sessionId });
      } catch (error) {
        if (!sdpRecorded && isCurrentSession()) {
          recordPerformance({ metric: 'realtime.sdp', durationMs: performance.now() - sdpStartedAt, status: 'error', errorCode: performanceErrorCode(error), requestId, sessionId, ...(serverMs === undefined ? {} : { serverMs }) });
        }
        throw error;
      }
    } catch (error) {
      if (!isCurrentSession()) return;
      if (pcStartedAt !== null && !pcSetupRecorded) {
        recordPerformance({ metric: 'realtime.peer_connection', durationMs: performance.now() - pcStartedAt, status: 'error', errorCode: performanceErrorCode(error), requestId, sessionId });
      }
      if (sessionUpdatedStartedAt !== null && !sessionUpdatedRecorded) {
        recordPerformance({ metric: 'realtime.session_updated', durationMs: performance.now() - sessionUpdatedStartedAt, status: 'error', errorCode: performanceErrorCode(error), requestId, sessionId });
      }
      stop();
      throw new Error(error instanceof DOMException ? cameraErrorMessage(error) : error instanceof Error ? error.message : '启动失败，请重试。');
    }
  }, [applyLifecycleSignal, stop, updatePhase]);

  return {
    videoRef,
    audioRef,
    phase,
    active,
    muted,
    cameraEnabled,
    start,
    stop,
    setMicrophoneMuted,
    toggleCamera,
    requestIdentification,
    speakText,
    setLoopPaused,
  };
}
