import { expect, type Page, type Route } from '@playwright/test';

export interface IdentifyRequest {
  excludeEnglish?: string[];
  taskId: string;
  sessionId: string;
  captureSeq: number;
  ageMonths?: number;
  scaffold?: {
    level: number;
    consecutive_no_response: number;
    consecutive_english_responses: number;
  };
}

type IdentifyHandler = (route: Route, request: IdentifyRequest, index: number) => Promise<void> | void;

export function identifyResponse(request: IdentifyRequest, result: Record<string, unknown>) {
  return { ...result, taskId: request.taskId, sessionId: request.sessionId, captureSeq: request.captureSeq };
}

export interface RealtimeHarnessOptions {
  holdMedia?: boolean;
  holdIceGathering?: boolean;
  holdRemoteDescription?: boolean;
}

export interface PlanSentenceFixture {
  id: string;
  en: string;
  zh: string;
  isNew: boolean;
}

export function getPlanSentences(route: Route, count = 2): PlanSentenceFixture[] {
  const input = route.request().postDataJSON() as { sentenceCandidates?: PlanSentenceFixture[] };
  return (input.sentenceCandidates || []).slice(0, count).map((sentence) => ({ ...sentence }));
}

export async function installRealtimeHarness(page: Page, onIdentify?: IdentifyHandler, identifyDelayMs = 0, options: RealtimeHarnessOptions = {}) {
  const identifyRequests: IdentifyRequest[] = [];
  const guideRequests: Array<Record<string, unknown>> = [];
  let realtimeOffers = 0;
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
  await page.route('**/api/plan', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      scenario: '今日课程',
      sentences: getPlanSentences(route),
      coreWords: [],
    }),
  }));
  await page.route('**/api/talk', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ en: 'I like apples.', zh: '我喜欢苹果。', state: 'recast' }),
  }));
  await page.route('**/api/guides', (route) => {
    guideRequests.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ entries: [], scores: [] }),
    });
  });
  await page.route('**/api/realtime/offer', async (route) => {
    realtimeOffers += 1;
    await route.fulfill({ status: 200, contentType: 'application/sdp', body: 'v=0\r\n' });
  });
  await page.route('**/api/identify', async (route) => {
    const request = route.request().postDataJSON() as IdentifyRequest;
    identifyRequests.push(request);
    if (onIdentify) {
      await onIdentify(route, request, identifyRequests.length);
      return;
    }
    const apple = identifyRequests.length === 1;
    if (identifyDelayMs) await new Promise((resolve) => setTimeout(resolve, identifyDelayMs));
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(identifyResponse(request, apple
        ? { status: 'ok', chinese: '苹果', english: 'apple', example: 'I eat an apple.', exampleChinese: '我吃一个苹果。' }
        : { status: 'ok', chinese: '香蕉', english: 'banana', example: 'I like this banana.', exampleChinese: '我喜欢这根香蕉。' })),
    });
  });
  await page.addInitScript((harnessOptions) => {
    localStorage.setItem('yaya-parent-consent-v1', JSON.stringify({ version: 1, acceptedAt: '2026-01-01T00:00:00.000Z' }));
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 480 });
    HTMLMediaElement.prototype.play = async () => undefined;
    CanvasRenderingContext2D.prototype.drawImage = (() => undefined) as typeof CanvasRenderingContext2D.prototype.drawImage;
    type TestChannel = {
      readyState: string;
      onopen: (() => void) | null;
      onclose: (() => void) | null;
      onmessage: ((event: { data: string }) => void) | null;
      send: (payload: string) => void;
      close: () => void;
    };
    const testWindow = window as unknown as {
      sentRealtimeEvents: Array<Record<string, unknown>>;
      realtimeTransceivers: string[];
      fakeChannel: TestChannel;
      fakeChannels: TestChannel[];
      mediaStreams: MediaStream[];
      requestedMediaConstraints: Array<Record<string, unknown>>;
      pendingMedia: Array<() => void>;
      pendingRemoteDescriptions: Array<() => void>;
      realtimeIceListeners: number;
      realtimePeers: Array<{
        connectionState: string;
        iceGatheringState: string;
        audioTrack: MediaStreamTrack | null;
        completeIceGathering: () => void;
      }>;
    };
    testWindow.sentRealtimeEvents = [];
    testWindow.realtimeTransceivers = [];
    testWindow.fakeChannels = [];
    testWindow.mediaStreams = [];
    testWindow.requestedMediaConstraints = [];
    testWindow.pendingMedia = [];
    testWindow.pendingRemoteDescriptions = [];
    testWindow.realtimeIceListeners = 0;
    testWindow.realtimePeers = [];
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: (constraints?: MediaStreamConstraints) => new Promise<MediaStream>((resolve) => {
          testWindow.requestedMediaConstraints.push((constraints ?? {}) as Record<string, unknown>);
          const grant = () => {
            const stream = new MediaStream();
            const audioContext = new AudioContext();
            stream.addTrack(audioContext.createMediaStreamDestination().stream.getAudioTracks()[0]);
            if (constraints?.video) {
              const canvas = document.createElement('canvas');
              canvas.width = 640;
              canvas.height = 480;
              canvas.captureStream(1).getVideoTracks().forEach((track) => stream.addTrack(track));
            }
            testWindow.mediaStreams.push(stream);
            resolve(stream);
          };
          if (harnessOptions.holdMedia) testWindow.pendingMedia.push(grant);
          else grant();
        }),
      },
    });
    class FakePeerConnection {
      connectionState = 'connected';
      iceGatheringState = harnessOptions.holdIceGathering ? 'gathering' : 'complete';
      localDescription: { sdp: string } | null = null;
      audioTrack: MediaStreamTrack | null = null;
      iceListeners = new Set<() => void>();
      onconnectionstatechange: (() => void) | null = null;
      ondatachannel: ((event: unknown) => void) | null = null;
      ontrack: ((event: unknown) => void) | null = null;
      constructor() {
        testWindow.realtimePeers.push(this);
      }
      addTransceiver(kind: string) {
        testWindow.realtimeTransceivers.push(kind);
        return { sender: { track: null, replaceTrack: async (track: MediaStreamTrack) => { this.audioTrack = track; } } };
      }
      createDataChannel() {
        const channel: TestChannel = {
          readyState: 'open',
          onopen: null,
          onclose: null,
          onmessage: null,
          send: (payload: string) => testWindow.sentRealtimeEvents.push(JSON.parse(payload)),
          close: () => {
            if (channel.readyState === 'closed') return;
            channel.readyState = 'closed';
            channel.onclose?.();
          },
        };
        testWindow.fakeChannels.push(channel);
        testWindow.fakeChannel = channel;
        return channel;
      }
      addEventListener(type: string, listener: () => void) {
        if (type !== 'icegatheringstatechange' || this.iceListeners.has(listener)) return;
        this.iceListeners.add(listener);
        testWindow.realtimeIceListeners += 1;
      }
      removeEventListener(type: string, listener: () => void) {
        if (type !== 'icegatheringstatechange' || !this.iceListeners.delete(listener)) return;
        testWindow.realtimeIceListeners -= 1;
      }
      completeIceGathering() {
        this.iceGatheringState = 'complete';
        [...this.iceListeners].forEach((listener) => listener());
      }
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
      async setLocalDescription(offer: { sdp: string }) { this.localDescription = offer; }
      async setRemoteDescription() {
        if (harnessOptions.holdRemoteDescription) {
          await new Promise<void>((resolve) => testWindow.pendingRemoteDescriptions.push(resolve));
        }
      }
      getSenders() { return []; }
      close() { this.connectionState = 'closed'; }
    }
    Object.defineProperty(window, 'RTCPeerConnection', { configurable: true, value: FakePeerConnection });
    (window as unknown as { emitRealtime: (message: Record<string, unknown>, channelIndex?: number) => void }).emitRealtime = (message, channelIndex) => {
      const channel = channelIndex === undefined ? testWindow.fakeChannel : testWindow.fakeChannels[channelIndex];
      channel?.onmessage?.({ data: JSON.stringify(message) });
    };
  }, options);
  return { identifyRequests, guideRequests, getOfferCount: () => realtimeOffers };
}

export async function emitRealtime(page: Page, message: Record<string, unknown>, channelIndex?: number) {
  await page.evaluate(({ value, index }) => {
    (window as unknown as { emitRealtime: (message: Record<string, unknown>, channelIndex?: number) => void }).emitRealtime(value, index);
  }, { value: message, index: channelIndex });
}

export async function releaseMedia(page: Page) {
  await page.evaluate(() => {
    const pending = (window as unknown as { pendingMedia: Array<() => void> }).pendingMedia;
    const release = pending.shift();
    if (!release) throw new Error('没有等待授权的媒体请求');
    release();
  });
}

export async function completeIceGathering(page: Page) {
  await page.evaluate(() => {
    const peers = (window as unknown as { realtimePeers: Array<{ completeIceGathering: () => void }> }).realtimePeers;
    peers.forEach((peer) => peer.completeIceGathering());
  });
}

export async function releaseRemoteDescription(page: Page) {
  await page.evaluate(() => {
    const pending = (window as unknown as { pendingRemoteDescriptions: Array<() => void> }).pendingRemoteDescriptions;
    const release = pending.shift();
    if (!release) throw new Error('没有等待完成的 SDP 应答');
    release();
  });
}

export async function realtimeDiagnostics(page: Page) {
  return await page.evaluate(() => {
    const state = window as unknown as {
      mediaStreams: MediaStream[];
      pendingMedia: Array<() => void>;
      pendingRemoteDescriptions: Array<() => void>;
      realtimeIceListeners: number;
      realtimePeers: Array<{ connectionState: string; audioTrack: MediaStreamTrack | null }>;
    };
    return {
      mediaTracks: state.mediaStreams.map((stream) => stream.getTracks().map((track) => ({ kind: track.kind, readyState: track.readyState, enabled: track.enabled }))),
      pendingMedia: state.pendingMedia.length,
      pendingRemoteDescriptions: state.pendingRemoteDescriptions.length,
      iceListeners: state.realtimeIceListeners,
      peers: state.realtimePeers.map((peer) => ({ connectionState: peer.connectionState, audioTrackState: peer.audioTrack?.readyState || null })),
    };
  });
}

export async function realtimeEvents(page: Page) {
  return await page.evaluate(() => (window as unknown as { sentRealtimeEvents: Array<Record<string, unknown>> }).sentRealtimeEvents);
}

export async function completeResponse(page: Page, responseId: string, chunks: string[] = [], usage?: Record<string, unknown>) {
  await emitRealtime(page, { type: 'response.created', response: { id: responseId } });
  for (const delta of chunks) {
    await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: responseId, delta });
  }
  await emitRealtime(page, { type: 'response.done', response: { id: responseId, ...(usage ? { usage } : {}) } });
}

export async function startRealtime(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'response.create')).toBe(true);
  await completeResponse(page, 'opening');
}
