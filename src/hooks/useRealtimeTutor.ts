import { useCallback, useEffect, useRef, useState } from 'react';
import { buildTutorInstructions, TUTOR_TOOLS } from '../lib/tutor';
import { apiUrl } from '../lib/api';
import { shouldAutoIdentify } from '../lib/teaching';
import { assertSecureMediaContext, cameraErrorMessage } from '../lib/media';
import type { IdentificationToolResult, SessionPhase, TutorSettings } from '../lib/types';

interface RealtimeCallbacks {
  onChildTranscript: (text: string) => void;
  onAssistantDelta: (responseId: string, text: string) => void;
  onAssistantDone: (responseId: string, text: string) => void;
  onIdentifyRequest: (trigger: 'child_request' | 'automatic_timeout') => Promise<IdentificationToolResult>;
  onLookupObject: (query: string) => Record<string, unknown>;
  onError: (message: string) => void;
  onPlaybackBlocked: () => void;
}

interface ResponseDraft {
  audio: string;
  text: string;
}

function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', check);
      reject(new Error('实时连接等待超时，请检查网络后重试。'));
    }, 15_000);
    const check = () => {
      if (pc.iceGatheringState !== 'complete') return;
      window.clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    pc.addEventListener('icegatheringstatechange', check);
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
  const generationRef = useRef(0);
  const phaseRef = useRef<SessionPhase>('idle');
  const lastChildSpeechRef = useRef(0);
  const inactivityTimerRef = useRef<number | null>(null);
  const callbacksRef = useRef(callbacks);
  const draftsRef = useRef(new Map<string, ResponseDraft>());
  const mutedRef = useRef(false);
  const cameraEnabledRef = useRef(true);
  const [phase, setPhase] = useState<SessionPhase>('idle');
  const [active, setActive] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);

  useEffect(() => {
    callbacksRef.current = callbacks;
  }, [callbacks]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const stop = useCallback(() => {
    generationRef.current += 1;
    activeRef.current = false;
    identifyingRef.current = false;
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
    if (audioRef.current) audioRef.current.srcObject = null;
    mutedRef.current = false;
    cameraEnabledRef.current = true;
    setMuted(false);
    setCameraEnabled(true);
    setActive(false);
    setPhase('idle');
  }, []);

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

  const start = useCallback(async (settings: TutorSettings, memorySummary = '') => {
    stop();
    setPhase('requesting');
    try {
      assertSecureMediaContext();
      const localStream = await navigator.mediaDevices.getUserMedia({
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
      localStreamRef.current = localStream;
      const video = videoRef.current;
      if (!video) throw new Error('视频区域还没有准备好，请刷新后重试。');
      video.srcObject = localStream;
      await video.play();

      const pc = new RTCPeerConnection({ iceServers: [] });
      pcRef.current = pc;
      audioSenderRef.current = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
      const remoteStream = new MediaStream();
      remoteStreamRef.current = remoteStream;

      const tryInitializeModel = () => {
        const channel = channelRef.current;
        if (updateSentRef.current || !sessionCreatedRef.current || pc.connectionState !== 'connected' || channel?.readyState !== 'open') return;
        updateSentRef.current = true;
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
              instructions: buildTutorInstructions(settings.speed, memorySummary),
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
          callbacksRef.current.onError('实时事件通道还没有准备好，请重新开始。');
        }
      };

      const sendEvent = (payload: Record<string, unknown>) => {
        const eventChannel = channelRef.current;
        if (eventChannel?.readyState !== 'open') throw new Error('实时事件通道已关闭。');
        eventChannel.send(JSON.stringify({ event_id: `event_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, ...payload }));
      };

      const sendToolResult = (callId: string, result: Record<string, unknown> | IdentificationToolResult) => {
        sendEvent({
          type: 'conversation.item.create',
          item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(result) },
        });
        sendEvent({ type: 'response.create' });
      };

      async function identifyAndRespond(callId: string | null) {
        if (identifyingRef.current) {
          if (callId) sendToolResult(callId, { status: 'unclear', message: '我正在仔细看另一个物品，请等我说完。' });
          return;
        }
        const generation = generationRef.current;
        identifyingRef.current = true;
        lastChildSpeechRef.current = Date.now();
        setPhase('thinking');
        let result: IdentificationToolResult;
        try {
          result = activeRef.current && !mutedRef.current && cameraEnabledRef.current
            ? await callbacksRef.current.onIdentifyRequest(callId ? 'child_request' : 'automatic_timeout')
            : { status: 'error', message: '摄像头或麦克风没有开启，请家长帮助检查。' };
        } catch {
          result = { status: 'error', message: '这次没有识别成功，请再指一次。' };
        }
        if (generation !== generationRef.current || !activeRef.current) return;
        try {
          if (callId) {
            sendToolResult(callId, result);
          } else {
            sendEvent({
              type: 'conversation.item.create',
              item: {
                type: 'message',
                role: 'user',
                content: [{
                  type: 'input_text',
                  text: `[系统教学事件：孩子已经两分钟没有开口，应用已尝试识别另一个物品。]\n识别结果：${JSON.stringify(result)}\n如果 status 为 ok，请立即用卡片教孩子中文、英文和一个生活化例句，再邀请跟读；如果不是 ok，只诚实给出一条简短引导，不要重复旧卡片。`,
                }],
              },
            });
            sendEvent({ type: 'response.create' });
          }
        } finally {
          if (generation === generationRef.current) identifyingRef.current = false;
        }
      }

      function startInactivityWatch() {
        if (inactivityTimerRef.current) window.clearInterval(inactivityTimerRef.current);
        lastChildSpeechRef.current = Date.now();
        inactivityTimerRef.current = window.setInterval(() => {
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
          void identifyAndRespond(null).catch(() => callbacksRef.current.onError('自动换物暂时没有成功，请再指一个物品。'));
        }, 2_000);
      }

      async function handleModelEvent(event: MessageEvent, channel: RTCDataChannel) {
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
          try {
            const audioTrack = localStream.getAudioTracks()[0];
            if (audioSenderRef.current && audioTrack) {
              audioTrack.enabled = !mutedRef.current;
              await audioSenderRef.current.replaceTrack(audioTrack);
            }
          } catch {
            callbacksRef.current.onError('摄像头或麦克风接入失败，请结束后重新开始。');
            return;
          }
          if (sessionTimerRef.current) window.clearTimeout(sessionTimerRef.current);
          sessionTimerRef.current = null;
          activeRef.current = true;
          setActive(true);
          setPhase('listening');
          startInactivityWatch();
          channel.send(JSON.stringify({ event_id: `hello_${Date.now()}`, type: 'response.create' }));
        } else if (type === 'input_audio_buffer.speech_started') {
          lastChildSpeechRef.current = Date.now();
        } else if (type === 'conversation.item.input_audio_transcription.completed') {
          const transcript = String(message.transcript || '').trim();
          lastChildSpeechRef.current = Date.now();
          if (transcript) callbacksRef.current.onChildTranscript(transcript);
        } else if (type === 'response.function_call_arguments.done') {
          const callId = String(message.call_id || '');
          const name = String(message.name || '');
          if (!callId) return;
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(String(message.arguments || '{}')) as Record<string, unknown>;
          } catch {
            sendToolResult(callId, { status: 'error', message: '工具参数格式不正确。' });
            return;
          }
          if (name === 'request_object_identification') {
            await identifyAndRespond(callId);
          } else if (name === 'lookup_object') {
            const query = String(args.query || '').trim().slice(0, 80);
            const result = query ? callbacksRef.current.onLookupObject(query) : { found: false, message: '请提供要查询的物品。' };
            sendToolResult(callId, result);
          } else {
            sendToolResult(callId, { status: 'error', message: '不支持这个工具。' });
          }
        } else if (type === 'response.created') {
          setPhase('thinking');
          const response = message.response as { id?: string } | undefined;
          if (response?.id) draftsRef.current.set(response.id, { audio: '', text: '' });
        } else if (type === 'response.audio_transcript.delta' || type === 'response.output_audio_transcript.delta' || type === 'response.text.delta') {
          const responseId = String(message.response_id || 'current');
          const draft = draftsRef.current.get(responseId) || { audio: '', text: '' };
          const delta = String(message.delta || '');
          if (type === 'response.text.delta') draft.text += delta;
          else draft.audio += delta;
          draftsRef.current.set(responseId, draft);
          callbacksRef.current.onAssistantDelta(responseId, draft.audio || draft.text);
        } else if (type === 'response.audio_transcript.done' || type === 'response.output_audio_transcript.done' || type === 'response.text.done') {
          const responseId = String(message.response_id || 'current');
          const draft = draftsRef.current.get(responseId) || { audio: '', text: '' };
          const transcript = String(message.transcript || message.text || '');
          if (type === 'response.text.done') draft.text = transcript || draft.text;
          else draft.audio = transcript || draft.audio;
          draftsRef.current.set(responseId, draft);
          callbacksRef.current.onAssistantDelta(responseId, draft.audio || draft.text);
        } else if (type === 'response.audio.started' || type === 'response.output_audio.started') {
          setPhase('speaking');
        } else if (type === 'response.done') {
          const response = message.response as { id?: string } | undefined;
          const responseId = String(response?.id || message.response_id || 'current');
          const draft = draftsRef.current.get(responseId);
          const text = (draft?.audio || draft?.text || '').trim();
          if (text) callbacksRef.current.onAssistantDone(responseId, text);
          draftsRef.current.delete(responseId);
          lastChildSpeechRef.current = Date.now();
          setPhase('listening');
        } else if (type === 'response.cancelled') {
          lastChildSpeechRef.current = Date.now();
          setPhase('listening');
        } else if (type === 'error' || type === 'session.error') {
          const error = message.error as { message?: string } | undefined;
          callbacksRef.current.onError(error?.message || '芽芽暂时没有连上，请重新开始。');
        }
      }

      const bindDataChannel = (channel: RTCDataChannel) => {
        channelsRef.current.add(channel);
        channel.onopen = tryInitializeModel;
        channel.onmessage = (event) => {
          void handleModelEvent(event, channel).catch(() => {
            callbacksRef.current.onError('实时消息处理失败，请结束后重新开始。');
          });
        };
        channel.onclose = () => {
          channelsRef.current.delete(channel);
        };
      };

      pc.ondatachannel = (event) => bindDataChannel(event.channel);
      const channel = pc.createDataChannel('oai-events');
      channelRef.current = channel;
      bindDataChannel(channel);
      pc.ontrack = (event) => {
        if (event.track.kind !== 'audio' || !audioRef.current) return;
        remoteStream.addTrack(event.track);
        audioRef.current.srcObject = remoteStream;
        audioRef.current.play().catch(() => callbacksRef.current.onPlaybackBlocked());
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') tryInitializeModel();
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          callbacksRef.current.onError('实时连接中断了，请结束后重新开始。');
        }
      };

      setPhase('connecting');
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc);
      if (!pc.localDescription?.sdp) throw new Error('无法创建实时连接，请重试。');
      const response = await fetch(apiUrl('/realtime/offer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: pc.localDescription.sdp,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(data?.error || '百炼实时连接失败，请检查服务端配置。');
      }
      const answer = normalizeAnswerSdp(await response.text());
      sessionTimerRef.current = window.setTimeout(() => {
        callbacksRef.current.onError('百炼会话建立超时，请检查模型权限和业务空间配置。');
      }, 20_000);
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch (error) {
      stop();
      throw new Error(error instanceof DOMException ? cameraErrorMessage(error) : error instanceof Error ? error.message : '启动失败，请重试。');
    }
  }, [stop]);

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
  };
}
