import { apiUrl } from './api';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './access';
import { buildTutorInstructions, TUTOR_TOOLS } from './tutor';
import type { TutorSettings } from './types';

interface RealtimeProbe {
  send: (payload: Record<string, unknown>) => void;
  close: () => void;
}

function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error('ICE 收集超时，请检查网络。')), 15_000);
    const check = () => {
      if (peer.iceGatheringState === 'complete') finish();
    };
    const finish = (error?: Error) => {
      window.clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', check);
      if (error) reject(error);
      else resolve();
    };
    peer.addEventListener('icegatheringstatechange', check);
  });
}

function normalizeAnswerSdp(sdp: string): string {
  return `${sdp.trim().replace(/\r?\n/g, '\r\n')}\r\n`;
}

export async function openRealtimeProbe(settings: TutorSettings, onEvent: (message: Record<string, unknown>) => void): Promise<RealtimeProbe> {
  const peer = new RTCPeerConnection({ iceServers: [] });
  const channels = new Set<RTCDataChannel>();
  let eventChannel: RTCDataChannel | null = null;
  let sessionCreated = false;
  let updateSent = false;
  let readyTimer = 0;
  let resolveReady: () => void = () => undefined;
  let rejectReady: (error: Error) => void = () => undefined;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const close = () => {
    if (readyTimer) window.clearTimeout(readyTimer);
    channels.forEach((channel) => channel.close());
    channels.clear();
    peer.close();
  };
  const tryInitialize = () => {
    if (updateSent || !sessionCreated || peer.connectionState !== 'connected' || eventChannel?.readyState !== 'open') return;
    updateSent = true;
    eventChannel.send(JSON.stringify({
      event_id: `admin_${Date.now()}`,
      type: 'session.update',
      session: {
        modalities: ['text', 'audio'],
        audio: {
          input: { format: { type: 'pcm', sample_rate: 16000 } },
          output: { voice: settings.voice, format: { type: 'pcm', sample_rate: 24000 } },
        },
        input_audio_transcription: { model: 'qwen3-asr-flash-realtime' },
        instructions: buildTutorInstructions(settings),
        tools: TUTOR_TOOLS,
        tool_choice: 'auto',
        turn_detection: { type: 'semantic_vad', threshold: 0.1, prefix_padding_ms: 500, silence_duration_ms: 1100 },
      },
    }));
  };
  const bindChannel = (channel: RTCDataChannel) => {
    channels.add(channel);
    channel.onopen = tryInitialize;
    channel.onmessage = (event) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (message.type === 'session.created') {
        eventChannel = channel;
        sessionCreated = true;
        tryInitialize();
      } else if (message.type === 'session.updated' && updateSent) {
        if (readyTimer) window.clearTimeout(readyTimer);
        readyTimer = 0;
        resolveReady();
      } else if (message.type === 'error' || message.type === 'session.error') {
        const error = message.error as { message?: string } | undefined;
        rejectReady(new Error(error?.message || '实时会话初始化失败。'));
      }
      onEvent(message);
    };
  };
  peer.ondatachannel = (event) => bindChannel(event.channel);
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') tryInitialize();
    if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
      rejectReady(new Error('SDP 成功，但 WebRTC 媒体连接未建立。'));
      onEvent({ type: 'error', error: { message: '实时连接已中断。' } });
    }
  };
  try {
    peer.addTransceiver('audio', { direction: 'sendrecv' });
    bindChannel(peer.createDataChannel('oai-events'));
    await peer.setLocalDescription(await peer.createOffer());
    await waitForIceGathering(peer);
    const sdp = peer.localDescription?.sdp;
    if (!sdp) throw new Error('浏览器没有生成 SDP。');
    const response = await fetch(apiUrl('/realtime/offer'), {
      method: 'POST',
      headers: appPassphraseHeaders({ 'Content-Type': 'application/sdp' }),
      body: sdp,
    });
    reportAppPassphraseRejected(response);
    if (!response.ok) {
      const data = await response.json().catch(() => ({})) as { error?: string };
      throw Object.assign(new Error(data.error || '实时连接失败。'), { status: response.status });
    }
    await peer.setRemoteDescription({ type: 'answer', sdp: normalizeAnswerSdp(await response.text()) });
    readyTimer = window.setTimeout(() => rejectReady(new Error('SDP 成功，但等待 session.updated 超时。')), 20_000);
    await ready;
    return {
      send: (payload) => {
        if (eventChannel?.readyState !== 'open') throw new Error('实时事件通道已关闭。');
        eventChannel.send(JSON.stringify({ event_id: `trial_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, ...payload }));
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
