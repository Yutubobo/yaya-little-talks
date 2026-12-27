import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl } from '../lib/api';
import { getOrCreatePlan, markSentenceUsed, selectNextSentence, type DailyPlan } from '../lib/dailyPlan';
import { shouldAutoIdentifyAfterLoopFailures } from '../lib/teaching';
import { retryAfterSeconds, waitForRetry } from '../lib/retry';
import { runTutorTalkAgentTask, TutorRateLimitError } from '../lib/tutorAgent.ts';
import { createTutorV2TurnId } from '../lib/tutorV2Client';
import { appPassphraseHeaders, reportAppPassphraseRejected } from '../lib/access';
import {
  createSessionLoopState,
  SESSION_MAX_MS,
  transitionSessionLoop,
  type SessionLoopEvent,
  type SessionLoopState,
} from '../lib/sessionLoop';
import { assertSecureMediaContext, cameraErrorMessage } from '../lib/media';
import { createPerformanceRequestId, httpPerformanceErrorCode, performanceErrorCode, recordPerformance, serverTimingDuration } from '../lib/performance';
import type { GuideScaffoldReport } from '../lib/rag';
import type { DailyPlanRequest, IdentificationToolResult, IdentificationTrigger, SessionPhase, TalkHistoryItem, TalkResult, TalkState, TutorSettings, VisionTaskIdentity } from '../lib/types';
import type { CourseContext } from '../lib/coursePackage';
import type { TutorV2Context, TutorV2TurnResponse } from '../../shared/tutorV2.ts';

export interface TalkContext {
  objectLabel: string;
  ageMonths: number;
  scaffold: GuideScaffoldReport;
  courseContext?: CourseContext | null;
  /** Present only when the explicit Tutor V2 text-mainline pilot is enabled. */
  tutorV2?: { learnerId: string; sessionId: string; sessionBindingKey?: string; context: TutorV2Context };
}

interface AssistantPlayback {
  childTurn: boolean;
  learningCardId: string | null;
  sentenceId: string | null;
  translation: string | null;
}

interface SpeechPlaybackOptions {
  childTurn?: boolean;
  learningCardId?: string;
  sentenceId?: string;
  translation?: string;
}

export interface RealtimeSpeechOptions {
  learningCardId?: string;
  sentenceId?: string;
  translation?: string;
}

interface RealtimeCallbacks {
  onChildTranscript: (text: string) => void;
  onChildNoResponse: () => void;
  onChildSpeechStart: () => void;
  onTalkFailure?: (consecutiveFailures: number) => void;
  onTalkSuccess?: () => void;
  /** Optional observation of a successful Tutor V2 mainline turn (no extra call). */
  onTutorV2Turn?: (turn: TutorV2TurnResponse) => void;
  onNetworkError?: () => void;
  onNetworkRecovered?: () => void;
  onAssistantDelta: (responseId: string, text: string) => void;
  onAssistantDone: (responseId: string, text: string, playback: AssistantPlayback) => void;
  /** Optional client-local observation of provider-reported Realtime usage; never blocks the turn. */
  onRealtimeUsage?: (responseId: string, usage: unknown) => void;
  onIdentifyRequest: (trigger: IdentificationTrigger, task: VisionTaskIdentity) => Promise<IdentificationToolResult>;
  onVisionSessionEnd: (sessionId: string) => void;
  onDailyPlanChange: (plan: DailyPlan) => void;
  onSessionEnd: () => void;
  onError: (message: string) => void;
  /** 默认 camera+audio 的媒体获取失败，已自动改用仅麦克风继续本次实时（不持久化设置）。 */
  onMediaFallback?: () => void;
  onPlaybackBlocked: () => void;
  /** 音频真正开始播放（解除 playback_blocked 门控）。 */
  onPlaybackStarted?: () => void;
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

function nextPlanSentence(plan: DailyPlan, previousSentenceId: string | null) {
  const sentence = selectNextSentence(plan, previousSentenceId);
  if (!sentence) throw new Error('今日句卡没有可用句子。');
  return { en: sentence.en, zh: sentence.zh, state: 'next' as const, sentenceId: sentence.id };
}

function normalizedEnglish(text: string) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isTalkResult(value: TalkResult): boolean {
  return Boolean(value && typeof value.en === 'string' && value.en.trim() && typeof value.zh === 'string' && ['model', 'wait', 'recast', 'next'].includes(value.state));
}

function mergeAbortSignals(first: AbortSignal, second: AbortSignal): AbortSignal {
  const anyFn = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === 'function') return anyFn([first, second]);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (first.aborted || second.aborted) {
    controller.abort();
    return controller.signal;
  }
  first.addEventListener('abort', abort, { once: true });
  second.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

export function useRealtimeTutor(callbacks: RealtimeCallbacks, getTalkContext?: () => TalkContext) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const channelsRef = useRef(new Set<RTCDataChannel>());
  const audioSenderRef = useRef<RTCRtpSender | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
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
  const playbackBlockedRef = useRef(false);
  const generationRef = useRef(0);
  const sessionAbortRef = useRef<AbortController | null>(null);
  const phaseRef = useRef<SessionPhase>('idle');
  const inactivityTimerRef = useRef<number | null>(null);
  const loopWaitTimerRef = useRef<number | null>(null);
  const sessionLimitTimerRef = useRef<number | null>(null);
  const sessionLoopRef = useRef<SessionLoopState | null>(null);
  const endingSessionRef = useRef(false);
  const callbacksRef = useRef(callbacks);
  const talkContextRef = useRef(getTalkContext);
  const draftsRef = useRef(new Map<string, ResponseDraft>());
  const runtimeRef = useRef<RealtimeRuntime | null>(null);
  const mutedRef = useRef(false);
  const loopPausedRef = useRef(false);
  const cameraEnabledRef = useRef(true);
  const [phase, setPhase] = useState<SessionPhase>('idle');
  const [active, setActive] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [voiceOnlyActive, setVoiceOnlyActive] = useState(false);
  const [localAudioStream, setLocalAudioStream] = useState<MediaStream | null>(null);

  useEffect(() => {
    callbacksRef.current = callbacks;
  }, [callbacks]);

  useEffect(() => {
    talkContextRef.current = getTalkContext;
  }, [getTalkContext]);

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
    if (inactivityTimerRef.current) window.clearInterval(inactivityTimerRef.current);
    if (loopWaitTimerRef.current) window.clearTimeout(loopWaitTimerRef.current);
    if (sessionLimitTimerRef.current) window.clearTimeout(sessionLimitTimerRef.current);
    sessionTimerRef.current = null;
    inactivityTimerRef.current = null;
    loopWaitTimerRef.current = null;
    sessionLimitTimerRef.current = null;
    sessionLoopRef.current = null;
    endingSessionRef.current = false;
    channelsRef.current.forEach((channel) => channel.close());
    channelsRef.current.clear();
    channelRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    audioSenderRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    setLocalAudioStream(null);
    remoteStreamRef.current?.getTracks().forEach((track) => track.stop());
    remoteStreamRef.current = null;
    sessionCreatedRef.current = false;
    updateSentRef.current = false;
    mediaStartedRef.current = false;
    draftsRef.current.clear();
    playbackBlockedRef.current = false;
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
    setVoiceOnlyActive(false);
    setActive(false);
    updatePhase('idle');
  }, [updatePhase]);

  useEffect(() => stop, [stop]);

  const setMicrophoneMuted = useCallback((next: boolean) => {
    mutedRef.current = next;
    runtimeRef.current?.setLoopMuted(next);
    setMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !next;
    });
  }, []);

  const toggleCamera = useCallback(() => {
    if (!localStreamRef.current?.getVideoTracks().length) return;
    const next = !cameraEnabledRef.current;
    cameraEnabledRef.current = next;
    setCameraEnabled(next);
    localStreamRef.current?.getVideoTracks().forEach((track) => {
      track.enabled = next;
    });
    pcRef.current?.getSenders().forEach((sender) => {
      if (sender.track?.kind === 'video') sender.track.enabled = next;
    });
  }, []);

  const requestIdentification = useCallback((trigger: IdentificationTrigger) => {
    if (!activeRef.current) return;
    runtimeRef.current?.requestIdentification(trigger);
  }, []);

  const speakText = useCallback((text: string, optionsOrCard?: string | RealtimeSpeechOptions) => {
    if (!activeRef.current || !runtimeRef.current || !text.trim()) return false;
    const options = typeof optionsOrCard === 'string' ? { learningCardId: optionsOrCard } : (optionsOrCard ?? {});
    return runtimeRef.current.speakText(text.trim(), options);
  }, []);

  // 只暂停主动会话循环，麦克风和实时朗读保持可用，点图游戏用同一通道朗读。
  const setLoopPaused = useCallback((paused: boolean) => {
    loopPausedRef.current = paused;
    runtimeRef.current?.setLoopPaused(paused);
  }, []);

  // iOS/Safari 可能在异步 ontrack 时拒绝 audio.play()；给出显式按钮，让用户手势再次尝试播放（不新建连接/不重发 response）。
  const replayAudio = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.play().catch(() => {
      playbackBlockedRef.current = true;
      callbacksRef.current.onPlaybackBlocked();
    });
  }, []);

  const start = useCallback(async (settings: TutorSettings, planRequest: DailyPlanRequest, options?: { conversationMode?: boolean }) => {
    stop();
    // 对话模式（ADR 0043）：不自动逐句播放今日句卡；孩子转写后由 /api/talk 自由生成回应，
    // 再由实时模型朗读。旧句卡循环仍由 LIVE_MODE=cards（config.liveMode !== 'chat'）保留。
    const conversationMode = options?.conversationMode === true;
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
    const isCurrentSession = () => generation === generationRef.current && sessionAbortRef.current === controller && !controller.signal.aborted;
    const assertCurrentSession = () => {
      if (!isCurrentSession()) throw new DOMException('实时会话已结束。', 'AbortError');
    };
    const speechInstructions = `${REALTIME_SPEECH_INSTRUCTIONS}\n英文朗读速度：${settings.speed === 'very-slow' ? '很慢' : settings.speed === 'slow' ? '慢速' : '自然'}。`;
    updatePhase('requesting');
    let mediaAttemptedVoiceOnly = settings.voiceOnlyMode === true;
    try {
      try {
        assertSecureMediaContext({ voiceOnly: settings.voiceOnlyMode === true });
      } catch (error) {
        recordPerformance({ metric: 'media.permission', durationMs: performance.now() - permissionStartedAt, status: 'error', errorCode: 'insecure_context', requestId, sessionId });
        throw error;
      }
      const mediaStartedAt = performance.now();
      let localStream: MediaStream;
      let voiceOnly = settings.voiceOnlyMode === true;
      const mediaConstraints = (audioOnly: boolean) => ({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        ...(audioOnly ? {} : {
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        }),
      });
      try {
        try {
          localStream = await navigator.mediaDevices.getUserMedia(mediaConstraints(voiceOnly));
        } catch (firstError) {
          if (!isCurrentSession()) return;
          const cameraFallbackEligible = !voiceOnly
            && firstError instanceof DOMException
            && ['NotAllowedError', 'SecurityError', 'NotFoundError', 'OverconstrainedError', 'NotReadableError'].includes(firstError.name);
          if (!cameraFallbackEligible) throw firstError;
          // 摄像头/全媒体失败：自动仅用麦克风重试一次（不持久化设置；本次会话 voiceOnlyActive=true）。
          // 若麦克风也失败，则把麦克风错误作为最终错误；性能只记录最终结果一次。
          mediaAttemptedVoiceOnly = true;
          voiceOnly = true;
          const fallbackStream = await navigator.mediaDevices.getUserMedia(mediaConstraints(true));
          if (!isCurrentSession()) {
            fallbackStream.getTracks().forEach((track) => track.stop());
            return;
          }
          localStream = fallbackStream;
          callbacksRef.current.onMediaFallback?.();
        }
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
      setLocalAudioStream(localStream);
      cameraEnabledRef.current = !voiceOnly;
      setCameraEnabled(!voiceOnly);
      setVoiceOnlyActive(voiceOnly);
      if (voiceOnly) {
        // 纯语音模式不请求/不显示摄像头画面；video 元素保持空 srcObject。
        if (videoRef.current) videoRef.current.srcObject = null;
      } else {
        const video = videoRef.current;
        if (!video) throw new Error('视频区域还没有准备好，请刷新后重试。');
        video.srcObject = localStream;
        await video.play();
        assertCurrentSession();
      }
      let plan = await getOrCreatePlan(planRequest.date, {
        recentSentences: planRequest.recentSentences,
        ageMonths: planRequest.ageMonths,
        themes: planRequest.themes,
        unitId: planRequest.unitId,
        courseContext: planRequest.courseContext,
        sentenceCandidates: planRequest.sentenceCandidates,
        signal: controller.signal,
        endpoint: apiUrl('/plan'),
      });
      assertCurrentSession();
      callbacksRef.current.onDailyPlanChange(plan);
      let talkHistory: TalkHistoryItem[] = [];
      let lastSentenceId: string | null = null;
      let lastTalkEnglish = '';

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
              turn_detection: {
                type: 'semantic_vad',
                threshold: 0.35,
                prefix_padding_ms: 500,
                silence_duration_ms: 1600,
                // 不让孩子语音/环境噪音触发实时模型“自发回答”：所有朗读都由 App 的 speakText（pending）发 response.create。
                // 没有 create_response:false 时，模型会用“只朗读”instructions 自由回应，出现不适合的英文/与 /api/talk 回答竞争。
                create_response: false,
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

      function finishLoop(text: string) {
        endingSessionRef.current = true;
        cancelPendingTalk();
        cancelActiveResponse();
        if (mutedRef.current || !speakText(text)) notifySessionEnd();
      }

      function dispatchLoop(event: SessionLoopEvent) {
        if (!isCurrentSession() || !sessionLoopRef.current) return;
        const transition = transitionSessionLoop(sessionLoopRef.current, event);
        sessionLoopRef.current = transition.state;
        clearLoopWait();
        const action = transition.action;
        if (!action) return;
        // 对话模式不做自动 recast/next：只保留“孩子说话→回应”的回合，避免机械逐句播放。
        if (conversationMode && action.type === 'wait') return;
        if (event.type === 'waitElapsed' && action.type === 'talk' && (action.state === 'recast' || action.state === 'next')) {
          callbacksRef.current.onChildNoResponse();
        }
        if (action.type === 'wait') {
          loopWaitTimerRef.current = window.setTimeout(() => {
            dispatchLoop({ type: 'waitElapsed', now: Date.now() });
          }, action.delayMs);
        } else if (action.type === 'talk') {
          void requestTalk(action.childUtterance, action.state, action.childTurn);
        } else if (action.type === 'end') {
          finishLoop(action.text);
        }
      }

      function setLoopMuted(next: boolean) {
        dispatchLoop({ type: next ? 'mute' : 'unmute', now: Date.now() });
        if (!next || !isCurrentSession() || endingSessionRef.current) return;
        pendingTeachingRef.current = null;
        cancelPendingTalk();
        cancelActiveResponse();
        updatePhase('listening');
      }

      function setLoopPaused(paused: boolean) {
        if (!isCurrentSession()) return;
        pendingTeachingRef.current = null;
        cancelPendingTalk();
        cancelActiveResponse();
        dispatchLoop({ type: paused ? 'mute' : 'unmute', now: Date.now() });
        if (!paused) updatePhase('listening');
      }

      async function requestTalk(childUtterance: string, requestedState: Exclude<TalkState, 'wait'>, childTurn: boolean) {
        if (!isCurrentSession() || !activeRef.current || mutedRef.current || endingSessionRef.current) return;
        talkAbortRef.current?.abort();
        const talkController = new AbortController();
        const sequence = ++talkSequenceRef.current;
        talkAbortRef.current = talkController;
        const context = talkContextRef.current?.();
        // Only chat/conversation mode participates in the Phase 1C pilot; cards
        // mode remains on the untouched V1 /api/talk path.
        const mainline = conversationMode ? context?.tutorV2 : undefined;
        const mainlineTurnId = mainline ? createTutorV2TurnId() : null;
        const requestBody = JSON.stringify({
          plan,
          history: talkHistory,
          childUtterance,
          state: requestedState,
          objectLabel: context?.objectLabel ?? '',
          ageMonths: context?.ageMonths,
          scaffold: context?.scaffold,
          courseContext: context?.courseContext,
          ...(conversationMode ? { conversation: true } : {}),
        });
        let retried = false;
        pendingTeachingRef.current = null;
        cancelActiveResponse();
        updatePhase('thinking');
        let result: TalkResult;
        let sentenceId: string | null = null;
        if (conversationMode) {
          // 默认真对话：一次 /api/talk 回合走统一 teaching_tutor AgentTask（25s 预算/校验/回退/内存日志）。
          // cards 模式与实时 WebRTC 传输/播放仍是既有服务路径；任务摘要不写孩子原话。
          try {
            const taskRun = await runTutorTalkAgentTask({
              budgetMs: 25_000,
              signal: talkController.signal,
              fallback: { en: 'Tell me more!', zh: '再多说一点吧！', state: 'model' },
              request: async (taskSignal) => {
                const signal = mergeAbortSignals(talkController.signal, taskSignal);
                if (mainline && mainlineTurnId) {
                  try {
                    const v2Response = await fetch(apiUrl('/teaching/turn'), {
                      method: 'POST',
                      headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
                      body: JSON.stringify({
                        learnerId: mainline.learnerId,
                        sessionId: mainline.sessionId,
                        turnId: mainlineTurnId,
                        ...(mainline.sessionBindingKey ? { sessionBindingKey: mainline.sessionBindingKey } : {}),
                        input: { type: 'text', text: childUtterance },
                        mode: 'interactive',
                        context: mainline.context,
                      }),
                      signal,
                    });
                    reportAppPassphraseRejected(v2Response);
                    const v2Data = await v2Response.json().catch(() => ({})) as
                      Partial<TutorV2TurnResponse> & { error?: unknown; retryAfter?: number };
                    if (v2Response.status === 429) throw new TutorRateLimitError(retryAfterSeconds(v2Response, v2Data));
                    if (v2Response.ok
                      && typeof v2Data.responseText === 'string' && v2Data.responseText.trim()
                      && typeof v2Data.translation === 'string' && v2Data.translation.trim()) {
                      const responseText = v2Data.responseText.trim();
                      const translation = v2Data.translation.trim();
                      const v2Turn = v2Data as TutorV2TurnResponse;
                      callbacksRef.current.onTutorV2Turn?.(v2Turn);
                      return { en: responseText, zh: translation, state: 'model' };
                    }
                    // V2 4xx/5xx/缺少双语文本 → 在同一 25s 任务预算内回退 V1 /api/talk。
                  } catch (error) {
                    if (error instanceof TutorRateLimitError) throw error;
                    if (signal.aborted) throw error;
                    // 网络/解析异常也走 V1 回退；真正失败再由 AgentTask 的安全文案收尾。
                  }
                }
                const response = await fetch(apiUrl('/talk'), {
                  method: 'POST',
                  headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
                  body: requestBody,
                  signal,
                });
                reportAppPassphraseRejected(response);
                const data = await response.json().catch(() => ({})) as TalkResult & { error?: string; retryAfter?: number };
                // 429 交给 tutorAgent 在 25s 任务预算之外等待并重试一次（默认 60s 也可等完），不占用请求预算。
                if (response.status === 429) throw new TutorRateLimitError(retryAfterSeconds(response, data));
                if (!response.ok || !isTalkResult(data)) throw new Error(data.error || '对话结果格式不正确。');
                return data;
              },
            });
            if (!isCurrentSession() || sequence !== talkSequenceRef.current) return;
            if (taskRun.taskResult.status !== 'ok') {
              dispatchLoop({ type: 'talkFailed', now: Date.now() });
              callbacksRef.current.onTalkFailure?.(sessionLoopRef.current?.talkFailures ?? 0);
              if (endingSessionRef.current) return;
            } else {
              dispatchLoop({ type: 'talkSucceeded', now: Date.now() });
              callbacksRef.current.onTalkSuccess?.();
              if (endingSessionRef.current) return;
            }
            result = taskRun.result;
            sentenceId = null;
          } catch {
            if (!isCurrentSession() || sequence !== talkSequenceRef.current) return;
            dispatchLoop({ type: 'talkFailed', now: Date.now() });
            callbacksRef.current.onTalkFailure?.(sessionLoopRef.current?.talkFailures ?? 0);
            if (endingSessionRef.current) return;
            result = { en: 'Tell me more!', zh: '再多说一点吧！', state: 'model' };
            sentenceId = null;
          } finally {
            if (talkAbortRef.current === talkController) talkAbortRef.current = null;
          }
        } else {
        try {
          while (true) {
            const timeoutId = window.setTimeout(() => talkController.abort(new DOMException('对话决策超时。', 'TimeoutError')), 25_000);
            try {
              const response = await fetch(apiUrl('/talk'), {
                method: 'POST',
                headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
                body: requestBody,
                signal: talkController.signal,
              });
              reportAppPassphraseRejected(response);
              const data = await response.json().catch(() => ({})) as TalkResult & { error?: string; retryAfter?: number };
              if (response.status === 429 && !retried) {
                retried = true;
                window.clearTimeout(timeoutId);
                await waitForRetry(retryAfterSeconds(response, data), talkController.signal);
                continue;
              }
              if (!response.ok || !isTalkResult(data)) throw new Error(data.error || '对话结果格式不正确。');
              dispatchLoop({ type: 'talkSucceeded', now: Date.now() });
              callbacksRef.current.onTalkSuccess?.();
              if (endingSessionRef.current) return;
              if (conversationMode) {
                // 自由对话：不要求回答逐字来自今日句卡，也不把回答当作句卡曝光。
                result = data;
                sentenceId = null;
              } else {
                const repeated = requestedState !== 'recast' && normalizedEnglish(data.en) === normalizedEnglish(lastTalkEnglish);
                const matched = plan.sentences.find((sentence) => normalizedEnglish(sentence.en) === normalizedEnglish(data.en));
                if (matched && !repeated) {
                  result = { ...data, en: matched.en, zh: matched.zh };
                  sentenceId = matched.id;
                } else if (!repeated) {
                  result = data;
                } else {
                  const next = nextPlanSentence(plan, lastSentenceId);
                  result = next;
                  sentenceId = next.sentenceId;
                }
              }
              break;
            } finally {
              window.clearTimeout(timeoutId);
            }
          }
        } catch {
          if (!isCurrentSession() || sequence !== talkSequenceRef.current) return;
          dispatchLoop({ type: 'talkFailed', now: Date.now() });
          callbacksRef.current.onTalkFailure?.(sessionLoopRef.current?.talkFailures ?? 0);
          if (endingSessionRef.current) return;
          if (conversationMode) {
            result = { en: 'Tell me more!', zh: '再多说一点吧！', state: 'model' };
            sentenceId = null;
          } else {
            const next = nextPlanSentence(plan, lastSentenceId);
            result = next;
            sentenceId = next.sentenceId;
          }
        } finally {
          if (talkAbortRef.current === talkController) talkAbortRef.current = null;
        }
        }
        if (!isCurrentSession() || sequence !== talkSequenceRef.current || !activeRef.current || mutedRef.current || endingSessionRef.current) return;
        const childHistory: TalkHistoryItem[] = childTurn ? [{ role: 'child', text: childUtterance }] : [];
        talkHistory = [...talkHistory, ...childHistory, { role: 'assistant' as const, text: result.en }].slice(-20);
        if (speakText(result.en, { childTurn, translation: result.zh, sentenceId: sentenceId || undefined })) {
          lastSentenceId = sentenceId;
          lastTalkEnglish = result.en;
          if (sentenceId) {
            plan = markSentenceUsed(plan, sentenceId);
            callbacksRef.current.onDailyPlanChange(plan);
          }
        }
      }

      const cancelActiveResponse = () => {
        activeNarrationText = null;
        pendingSpeechResponses.forEach((response) => { response.cancelled = true; });
        const responseId = activeResponseRef.current;
        if (!responseId) return;
        const responseEstablished = responseTiming?.requestId === responseId;
        activeResponseRef.current = null;
        responseTiming = null;
        teachingResultReadyAt = null;
        speechStoppedAt = null;
        draftsRef.current.delete(responseId);
        if (!responseEstablished) return;
        try {
          sendEvent({ type: 'response.cancel' });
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
        if (activeResponseRef.current && activeNarrationText === text) return false;
        if (sessionLoopRef.current?.phase === 'waiting') {
          dispatchLoop({ type: 'externalSpeechStarted', now: Date.now() });
        }
        pendingTeachingRef.current = null;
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
        if (trigger === 'manual') {
          cancelPendingTalk();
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
          if (result.cancelled || result.taskStatus === 'cancelled' || result.taskStatus === 'expired') return;
          pendingTeachingRef.current = { task, trigger, result, generation, resultReadyAt: performance.now() };
          flushTeaching();
        })();
      }

      function startInactivityWatch() {
        if (inactivityTimerRef.current) window.clearInterval(inactivityTimerRef.current);
        inactivityTimerRef.current = window.setInterval(() => {
          if (!isCurrentSession() || loopPausedRef.current) return;
          const now = Date.now();
          const loop = sessionLoopRef.current;
          if (!shouldAutoIdentifyAfterLoopFailures({
            active: activeRef.current,
            muted: mutedRef.current,
            cameraEnabled: cameraEnabledRef.current,
            identifying: identifyingRef.current,
            phase: phaseRef.current,
            loopFailureCount: loop?.talkFailures || 0,
            loopFailedAt: loop?.failureStartedAt || 0,
            now,
          })) return;
          dispatchLoop({ type: 'autoIdentified', now });
          requestIdentification('automatic_timeout');
        }, 2_000);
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
          try {
            const audioTrack = localStream.getAudioTracks()[0];
            if (audioSenderRef.current && audioTrack) {
              audioTrack.enabled = !mutedRef.current;
              await audioSenderRef.current.replaceTrack(audioTrack);
            }
          } catch {
            if (isCurrentSession()) callbacksRef.current.onError(voiceOnly ? '麦克风接入失败，请结束后重新开始。' : '摄像头或麦克风接入失败，请结束后重新开始。');
            return;
          }
          if (!isCurrentSession()) return;
          if (sessionTimerRef.current) window.clearTimeout(sessionTimerRef.current);
          sessionTimerRef.current = null;
          activeRef.current = true;
          setActive(true);
          updatePhase('listening');
          const maxMs = settings.sessionMinutes * 60_000 || SESSION_MAX_MS;
          sessionLoopRef.current = createSessionLoopState();
          startInactivityWatch();
          sessionLimitTimerRef.current = window.setTimeout(() => {
            dispatchLoop({ type: 'sessionExpired', now: Date.now() });
          }, maxMs);
          if (conversationMode) {
            // 对话模式：启动后安静等待孩子开口（不自动 talk/recast/next）；sessionExpired 仍走结束。
            sessionLoopRef.current = {
              ...createSessionLoopState(),
              phase: 'waiting',
              startedAt: Date.now(),
              maxMs,
            };
            updatePhase('listening');
          } else {
            dispatchLoop({ type: 'start', now: Date.now(), maxMs });
          }
        } else if (type === 'input_audio_buffer.speech_started') {
          childSpeakingRef.current = true;
          dispatchLoop({ type: 'childSpeechStarted', now: Date.now() });
          callbacksRef.current.onChildSpeechStart();
          cancelPendingTalk();
          cancelActiveResponse();
          updatePhase('listening');
        } else if (type === 'input_audio_buffer.speech_stopped') {
          childSpeakingRef.current = false;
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
          const response = message.response as { id?: string; usage?: unknown } | undefined;
          const responseId = String(response?.id || message.response_id || 'current');
          const usage = response?.usage ?? (message as { usage?: unknown }).usage;
          if (usage) callbacksRef.current.onRealtimeUsage?.(responseId, usage);
          if (activeResponseRef.current !== responseId) {
            draftsRef.current.delete(responseId);
            if (!activeResponseRef.current && !childSpeakingRef.current) flushTeaching();
            return;
          }
          const draft = draftsRef.current.get(responseId);
          const text = (draft?.audio || draft?.text || '').trim();
          const playback = {
            childTurn: responseTiming?.childTurn ?? false,
            learningCardId: responseTiming?.learningCardId ?? null,
            sentenceId: responseTiming?.sentenceId ?? null,
            translation: responseTiming?.translation ?? null,
          };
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
          if (conversationMode) {
            clearLoopWait();
            if (sessionLoopRef.current) {
              sessionLoopRef.current = {
                ...sessionLoopRef.current,
                phase: 'waiting',
                childSpeaking: false,
                waitStartedAt: null,
                pendingTalk: null,
              };
            }
            updatePhase('listening');
          } else {
            dispatchLoop({ type: 'speechFinished', now: Date.now() });
          }
          flushTeaching();
        } else if (type === 'response.cancelled') {
          const response = message.response as { id?: string } | undefined;
          const responseId = String(response?.id || message.response_id || '');
          if (responseId && activeResponseRef.current !== responseId) {
            draftsRef.current.delete(responseId);
            if (!activeResponseRef.current && !childSpeakingRef.current) flushTeaching();
            return;
          }
          if (activeResponseRef.current) draftsRef.current.delete(activeResponseRef.current);
          activeNarrationText = null;
          activeResponseRef.current = null;
          responseTiming = null;
          updatePhase('listening');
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
          pendingSpeechResponses.forEach((response) => { response.cancelled = true; });
          activeNarrationText = null;
          activeResponseRef.current = null;
          if (activeRef.current) updatePhase('listening');
          callbacksRef.current.onNetworkError?.();
          callbacksRef.current.onError(error?.message || '芽芽暂时没有连上，请重新开始。');
          flushTeaching();
        }
      }

      runtimeRef.current = { requestIdentification, speakText, setLoopMuted, setLoopPaused };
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
          if (!isCurrentSession()) return;
          playbackBlockedRef.current = false;
          callbacksRef.current.onPlaybackStarted?.();
          recordResponseMilestone('realtime.first_audio_playback');
        };
        audio.play().catch(() => {
          if (!isCurrentSession()) return;
          playbackBlockedRef.current = true;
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
          callbacksRef.current.onNetworkRecovered?.();
        }
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          callbacksRef.current.onNetworkError?.();
          callbacksRef.current.onError('实时连接中断了，请结束后重新开始。');
        }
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
      // 摄像头/麦克风的 DOMException 不是网络失败；其余启动失败（offer/SDP/连接）才算网络信号。
      if (!(error instanceof DOMException)) callbacksRef.current.onNetworkError?.();
      stop();
      throw new Error(error instanceof DOMException
        ? cameraErrorMessage(error, { voiceOnly: mediaAttemptedVoiceOnly })
        : error instanceof Error ? error.message : '启动失败，请重试。');
    }
  }, [stop, updatePhase]);

  return {
    videoRef,
    audioRef,
    phase,
    active,
    muted,
    cameraEnabled,
    voiceOnlyActive,
    localAudioStream,
    start,
    stop,
    setMicrophoneMuted,
    toggleCamera,
    requestIdentification,
    replayAudio,
    speakText,
    setLoopPaused,
  };
}
