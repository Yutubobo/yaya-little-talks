import { useCallback, useEffect, useRef, useState } from 'react';
import { buildTutorInstructions, TUTOR_TOOLS } from '../lib/tutor';
import { apiUrl } from '../lib/api';
import { shouldAutoIdentify } from '../lib/teaching';
import { assertSecureMediaContext, cameraErrorMessage } from '../lib/media';
import { createPerformanceRequestId, httpPerformanceErrorCode, performanceErrorCode, recordPerformance, serverTimingDuration } from '../lib/performance';
import type { IdentificationToolResult, IdentificationTrigger, SessionPhase, TutorSettings, VisionTaskIdentity } from '../lib/types';

interface RealtimeCallbacks {
  onChildTranscript: (text: string) => void;
  onChildSpeechStart: () => void;
  onAssistantDelta: (responseId: string, text: string) => void;
  onAssistantDone: (responseId: string, text: string) => void;
  onIdentifyRequest: (trigger: IdentificationTrigger, task: VisionTaskIdentity) => Promise<IdentificationToolResult>;
  onVisionSessionEnd: (sessionId: string) => void;
  onLookupObject: (query: string) => Record<string, unknown>;
  onError: (message: string) => void;
  onPlaybackBlocked: () => void;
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
  requestIdentification: (trigger: IdentificationTrigger, callId?: string) => void;
  narrate: (text: string) => void;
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

export function useRealtimeTutor(callbacks: RealtimeCallbacks) {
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
  const handledToolCallsRef = useRef(new Set<string>());
  const pendingTeachingRef = useRef<PendingTeaching | null>(null);
  const childSpeakingRef = useRef(false);
  const activeResponseRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const sessionAbortRef = useRef<AbortController | null>(null);
  const phaseRef = useRef<SessionPhase>('idle');
  const lastChildSpeechRef = useRef(0);
  const inactivityTimerRef = useRef<number | null>(null);
  const callbacksRef = useRef(callbacks);
  const draftsRef = useRef(new Map<string, ResponseDraft>());
  const runtimeRef = useRef<RealtimeRuntime | null>(null);
  const mutedRef = useRef(false);
  const cameraEnabledRef = useRef(true);
  const [phase, setPhase] = useState<SessionPhase>('idle');
  const [active, setActive] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);

  useEffect(() => {
    callbacksRef.current = callbacks;
  }, [callbacks]);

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
    handledToolCallsRef.current.clear();
    pendingTeachingRef.current = null;
    childSpeakingRef.current = false;
    activeResponseRef.current = null;
    runtimeRef.current = null;
    if (sessionTimerRef.current) window.clearTimeout(sessionTimerRef.current);
    if (inactivityTimerRef.current) window.clearInterval(inactivityTimerRef.current);
    sessionTimerRef.current = null;
    inactivityTimerRef.current = null;
    channelsRef.current.forEach((channel) => channel.close());
    channelsRef.current.clear();
    channelRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    audioSenderRef.current = null;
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
    cameraEnabledRef.current = true;
    setMuted(false);
    setCameraEnabled(true);
    setActive(false);
    updatePhase('idle');
  }, [updatePhase]);

  useEffect(() => stop, [stop]);

  const setMicrophoneMuted = useCallback((next: boolean) => {
    mutedRef.current = next;
    if (!next) lastChildSpeechRef.current = Date.now();
    setMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !next;
    });
  }, []);

  const toggleCamera = useCallback(() => {
    const next = !cameraEnabledRef.current;
    cameraEnabledRef.current = next;
    if (next) lastChildSpeechRef.current = Date.now();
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

  const narrate = useCallback((text: string) => {
    if (!activeRef.current || !runtimeRef.current || !text.trim()) return false;
    runtimeRef.current.narrate(text.trim());
    return true;
  }, []);

  const start = useCallback(async (settings: TutorSettings, memorySummary = '') => {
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
    const isCurrentSession = () => generation === generationRef.current && sessionAbortRef.current === controller && !controller.signal.aborted;
    const assertCurrentSession = () => {
      if (!isCurrentSession()) throw new DOMException('实时会话已结束。', 'AbortError');
    };
    const baseInstructions = buildTutorInstructions(settings, memorySummary);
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
      const video = videoRef.current;
      if (!video) throw new Error('视频区域还没有准备好，请刷新后重试。');
      video.srcObject = localStream;
      await video.play();
      assertCurrentSession();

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
              instructions: baseInstructions,
              tools: TUTOR_TOOLS,
              tool_choice: 'auto',
              turn_detection: {
                type: 'semantic_vad',
                threshold: 0.1,
                prefix_padding_ms: 500,
                silence_duration_ms: 1100,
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

      let pendingResponseStartedAt: number | null = null;
      let speechStoppedAt: number | null = null;
      let responseTiming: {
        requestId: string;
        startedAt: number;
        textRecorded: boolean;
        audioEventRecorded: boolean;
        playbackRecorded: boolean;
        visionResultReadyAt: number | null;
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

      const guidedResponseIds = new Set<string>();
      let guidedResponsePending = false;
      let activeNarrationText: string | null = null;
      const sendGuidedResponse = (instruction: string) => {
        guidedResponsePending = true;
        try {
          sendEvent({
            type: 'session.update',
            session: {
              instructions: `${baseInstructions}\n\n【一次性应用指令，不是孩子发言】\n${instruction}\n只用于紧接着的 response.create；后续普通对话不要重复执行这条指令。`,
            },
          });
          pendingResponseStartedAt = performance.now();
          sendEvent({ type: 'response.create' });
        } catch (error) {
          guidedResponsePending = false;
          pendingResponseStartedAt = null;
          throw error;
        }
      };
      const restoreGuidedInstructions = (responseId: string) => {
        if (!guidedResponseIds.delete(responseId)) return;
        try {
          sendEvent({ type: 'session.update', session: { instructions: baseInstructions } });
        } catch {
          return;
        }
      };

      const sendToolResult = (callId: string, result: Record<string, unknown> | IdentificationToolResult, followUp = true) => {
        sendEvent({
          type: 'conversation.item.create',
          item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(result) },
        });
        if (!followUp) return;
        pendingResponseStartedAt = performance.now();
        sendEvent({ type: 'response.create' });
      };

      const cancelActiveResponse = () => {
        activeNarrationText = null;
        const responseId = activeResponseRef.current;
        if (!responseId) return;
        activeResponseRef.current = null;
        responseTiming = null;
        teachingResultReadyAt = null;
        pendingResponseStartedAt = null;
        speechStoppedAt = null;
        draftsRef.current.delete(responseId);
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
          || childSpeakingRef.current
          || activeResponseRef.current
          || phaseRef.current !== 'listening'
        ) return;
        pendingTeachingRef.current = null;
        const requestId = pending.task.taskId;
        const source = pending.trigger === 'automatic_timeout'
          ? '孩子已经两分钟没有开口，应用尝试识别另一个物品'
          : pending.trigger === 'manual' ? '孩子或家长点击了点选识物' : '孩子刚才提出了识物需求';
        try {
          updatePhase('thinking');
          activeResponseRef.current = `teaching_${requestId}`;
          teachingResultReadyAt = pending.resultReadyAt;
          recordPerformance({ metric: 'vision.teaching_dispatch', durationMs: performance.now() - pending.resultReadyAt, status: 'ok', requestId, sessionId });
          sendGuidedResponse(`[系统识物完成事件：${source}；requestId=${requestId}；task_id=${pending.task.taskId}；session_id=${pending.task.sessionId}；capture_seq=${pending.task.captureSeq}。]\n识别结果：${JSON.stringify(pending.result)}\n如果 status 为 ok，请立即开始教学，严格按这个顺序输出：第一句直接说出物品中文和英文，例如“这是苹果，apple”，不要先说“我来看看”、描述等待或解释识别过程；第二句使用结果中的 example 和 exampleChinese，按当前年龄段给一个易懂的生活化例子；最后把核心英文单词慢慢示范两遍，再温柔邀请孩子愿意时跟读一遍。孩子不回应时不批评、不催促，也不要无限重复。孩子插话时遵守取消与最新发言。如果不是 ok，只诚实给出一条简短引导，不要重复旧卡片。识别结果之外不要编造物品事实。`);
        } catch {
          activeResponseRef.current = null;
          teachingResultReadyAt = null;
          updatePhase('listening');
          callbacksRef.current.onError('识物结果暂时没有送回对话，请再试一次。');
        }
      };

      function narrate(text: string) {
        if (!isCurrentSession() || !activeRef.current) return;
        if (activeResponseRef.current && activeNarrationText === text) return;
        pendingTeachingRef.current = null;
        cancelActiveResponse();
        activeNarrationText = text;
        try {
          updatePhase('thinking');
          activeResponseRef.current = `narrate_${Date.now()}`;
          sendGuidedResponse(`[系统点读事件]\n请用当前音色和设定语速只朗读下面这段教学内容，不要增加第二种声音，不要追加讲解：\n${text.slice(0, 1000)}`);
        } catch {
          activeNarrationText = null;
          activeResponseRef.current = null;
          updatePhase('listening');
          callbacksRef.current.onError('实时点读暂时没有开始，请再试一次。');
        }
      }

      function requestIdentification(trigger: IdentificationTrigger, callId?: string) {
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
          if (callId) sendToolResult(callId, result);
          else {
            pendingTeachingRef.current = { task, trigger, result, generation, resultReadyAt: performance.now() };
            flushTeaching();
          }
          return;
        }

        activeIdentificationRef.current = { task, generation };
        identifyingRef.current = true;
        lastChildSpeechRef.current = Date.now();
        if (callId) {
          sendToolResult(callId, {
            status: 'pending',
            requestId,
            ...task,
            message: '识物已在后台执行，界面会显示识别状态。孩子继续说话时正常回应；不要重复调用或猜测。实际结果稍后通过系统识物完成事件返回。',
          }, false);
        } else if (trigger === 'manual') {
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
          lastChildSpeechRef.current = Date.now();
          if (result.cancelled || result.taskStatus === 'cancelled' || result.taskStatus === 'expired') return;
          pendingTeachingRef.current = { task, trigger, result, generation, resultReadyAt: performance.now() };
          flushTeaching();
        })();
      }

      function startInactivityWatch() {
        if (inactivityTimerRef.current) window.clearInterval(inactivityTimerRef.current);
        lastChildSpeechRef.current = Date.now();
        inactivityTimerRef.current = window.setInterval(() => {
          if (!isCurrentSession()) return;
          const now = Date.now();
          if (!shouldAutoIdentify({
            active: activeRef.current,
            muted: mutedRef.current,
            cameraEnabled: cameraEnabledRef.current,
            identifying: identifyingRef.current,
            phase: phaseRef.current,
            lastChildSpeechAt: lastChildSpeechRef.current,
            now,
          })) return;
          lastChildSpeechRef.current = now;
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
            if (isCurrentSession()) callbacksRef.current.onError('摄像头或麦克风接入失败，请结束后重新开始。');
            return;
          }
          if (!isCurrentSession()) return;
          if (sessionTimerRef.current) window.clearTimeout(sessionTimerRef.current);
          sessionTimerRef.current = null;
          activeRef.current = true;
          setActive(true);
          updatePhase('listening');
          startInactivityWatch();
          activeResponseRef.current = `hello_${Date.now()}`;
          pendingResponseStartedAt = performance.now();
          sendEvent({
            type: 'response.create',
            response: {
              instructions: '[系统开场事件]\n请使用当前角色方案中已经配置的开场白，只完成这一段简短开场，不要追加第二段，不要调用工具。',
            },
          });
        } else if (type === 'input_audio_buffer.speech_started') {
          childSpeakingRef.current = true;
          lastChildSpeechRef.current = Date.now();
          callbacksRef.current.onChildSpeechStart();
          cancelActiveResponse();
          updatePhase('listening');
        } else if (type === 'input_audio_buffer.speech_stopped') {
          childSpeakingRef.current = false;
          lastChildSpeechRef.current = Date.now();
          speechStoppedAt = activeResponseRef.current ? null : performance.now();
          if (pendingTeachingRef.current) window.setTimeout(flushTeaching, 1500);
        } else if (type === 'conversation.item.input_audio_transcription.completed') {
          const transcript = String(message.transcript || '').trim();
          lastChildSpeechRef.current = Date.now();
          if (transcript) callbacksRef.current.onChildTranscript(transcript);
        } else if (type === 'response.function_call_arguments.done') {
          const callId = String(message.call_id || '');
          const name = String(message.name || '');
          if (!callId || handledToolCallsRef.current.has(callId)) return;
          handledToolCallsRef.current.add(callId);
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(String(message.arguments || '{}')) as Record<string, unknown>;
          } catch {
            sendToolResult(callId, { status: 'error', message: '工具参数格式不正确。' });
            return;
          }
          if (name === 'request_object_identification') {
            requestIdentification('child_request', callId);
          } else if (name === 'lookup_object') {
            const query = String(args.query || '').trim().slice(0, 80);
            const result = query ? callbacksRef.current.onLookupObject(query) : { found: false, message: '请提供要查询的物品。' };
            sendToolResult(callId, result);
          } else {
            sendToolResult(callId, { status: 'error', message: '不支持这个工具。' });
          }
        } else if (type === 'response.created') {
          const response = message.response as { id?: string } | undefined;
          const responseId = String(response?.id || message.response_id || 'current');
          if (guidedResponsePending) {
            guidedResponsePending = false;
            guidedResponseIds.add(responseId);
          }
          activeResponseRef.current = responseId;
          responseTiming = {
            requestId: responseId,
            startedAt: pendingResponseStartedAt ?? speechStoppedAt ?? performance.now(),
            textRecorded: false,
            audioEventRecorded: false,
            playbackRecorded: false,
            visionResultReadyAt: teachingResultReadyAt,
          };
          teachingResultReadyAt = null;
          pendingResponseStartedAt = null;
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
          const response = message.response as { id?: string } | undefined;
          const responseId = String(response?.id || message.response_id || 'current');
          restoreGuidedInstructions(responseId);
          if (activeResponseRef.current !== responseId) {
            draftsRef.current.delete(responseId);
            if (!activeResponseRef.current && !childSpeakingRef.current) flushTeaching();
            return;
          }
          const draft = draftsRef.current.get(responseId);
          const text = (draft?.audio || draft?.text || '').trim();
          if (text) callbacksRef.current.onAssistantDone(responseId, text);
          draftsRef.current.delete(responseId);
          activeNarrationText = null;
          activeResponseRef.current = null;
          responseTiming = null;
          lastChildSpeechRef.current = Date.now();
          updatePhase('listening');
          flushTeaching();
        } else if (type === 'response.cancelled') {
          const response = message.response as { id?: string } | undefined;
          const responseId = String(response?.id || message.response_id || '');
          restoreGuidedInstructions(responseId || String(activeResponseRef.current || ''));
          if (responseId && activeResponseRef.current !== responseId) {
            draftsRef.current.delete(responseId);
            if (!activeResponseRef.current && !childSpeakingRef.current) flushTeaching();
            return;
          }
          if (activeResponseRef.current) draftsRef.current.delete(activeResponseRef.current);
          activeNarrationText = null;
          activeResponseRef.current = null;
          responseTiming = null;
          lastChildSpeechRef.current = Date.now();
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
          pendingResponseStartedAt = null;
          activeNarrationText = null;
          activeResponseRef.current = null;
          if (activeRef.current) updatePhase('listening');
          callbacksRef.current.onError(error?.message || '芽芽暂时没有连上，请重新开始。');
          flushTeaching();
        }
      }

      runtimeRef.current = { requestIdentification, narrate };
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
        if (pc.connectionState === 'connected') tryInitializeModel();
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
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
          headers: { 'Content-Type': 'application/sdp', 'X-Request-Id': requestId },
          body: pc.localDescription.sdp,
          signal: controller.signal,
        });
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
  }, [stop, updatePhase]);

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
    narrate,
  };
}
