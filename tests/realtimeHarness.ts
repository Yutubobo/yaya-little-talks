import { expect, type Page, type Route } from '@playwright/test';

export interface IdentifyRequest {
  excludeEnglish?: string[];
}

type IdentifyHandler = (route: Route, request: IdentifyRequest, index: number) => Promise<void> | void;

export async function installRealtimeHarness(page: Page, onIdentify?: IdentifyHandler, identifyDelayMs = 0) {
  const identifyRequests: IdentifyRequest[] = [];
  let realtimeOffers = 0;
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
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
      body: JSON.stringify(apple
        ? { status: 'ok', chinese: '苹果', english: 'apple', example: 'I eat an apple.', exampleChinese: '我吃一个苹果。' }
        : { status: 'ok', chinese: '香蕉', english: 'banana', example: 'I like this banana.', exampleChinese: '我喜欢这根香蕉。' }),
    });
  });
  await page.addInitScript(() => {
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 480 });
    HTMLMediaElement.prototype.play = async () => undefined;
    CanvasRenderingContext2D.prototype.drawImage = (() => undefined) as typeof CanvasRenderingContext2D.prototype.drawImage;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const canvas = document.createElement('canvas');
          canvas.width = 640;
          canvas.height = 480;
          return canvas.captureStream(1);
        },
      },
    });
    const testWindow = window as unknown as {
      sentRealtimeEvents: Array<Record<string, unknown>>;
      realtimeTransceivers: string[];
      fakeChannel: { onmessage?: (event: { data: string }) => void };
    };
    testWindow.sentRealtimeEvents = [];
    testWindow.realtimeTransceivers = [];
    class FakePeerConnection {
      connectionState = 'connected';
      iceGatheringState = 'complete';
      localDescription: { sdp: string } | null = null;
      onconnectionstatechange: (() => void) | null = null;
      ondatachannel: ((event: unknown) => void) | null = null;
      ontrack: ((event: unknown) => void) | null = null;
      addTransceiver(kind: string) {
        testWindow.realtimeTransceivers.push(kind);
        return { sender: { track: null, replaceTrack: async () => undefined } };
      }
      createDataChannel() {
        const channel = {
          readyState: 'open',
          onopen: null,
          onclose: null,
          onmessage: null,
          send: (payload: string) => testWindow.sentRealtimeEvents.push(JSON.parse(payload)),
          close: () => undefined,
        };
        testWindow.fakeChannel = channel as unknown as { onmessage?: (event: { data: string }) => void };
        return channel;
      }
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
      async setLocalDescription(offer: { sdp: string }) { this.localDescription = offer; }
      async setRemoteDescription() { return undefined; }
      getSenders() { return []; }
      close() { this.connectionState = 'closed'; }
    }
    Object.defineProperty(window, 'RTCPeerConnection', { configurable: true, value: FakePeerConnection });
    (window as unknown as { emitRealtime: (message: Record<string, unknown>) => void }).emitRealtime = (message) => {
      testWindow.fakeChannel.onmessage?.({ data: JSON.stringify(message) });
    };
  });
  return { identifyRequests, getOfferCount: () => realtimeOffers };
}

export async function emitRealtime(page: Page, message: Record<string, unknown>) {
  await page.evaluate((value) => {
    (window as unknown as { emitRealtime: (message: Record<string, unknown>) => void }).emitRealtime(value);
  }, message);
}

export async function realtimeEvents(page: Page) {
  return await page.evaluate(() => (window as unknown as { sentRealtimeEvents: Array<Record<string, unknown>> }).sentRealtimeEvents);
}

export async function completeResponse(page: Page, responseId: string, chunks: string[] = []) {
  await emitRealtime(page, { type: 'response.created', response: { id: responseId } });
  for (const delta of chunks) {
    await emitRealtime(page, { type: 'response.output_audio_transcript.delta', response_id: responseId, delta });
  }
  await emitRealtime(page, { type: 'response.done', response: { id: responseId } });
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
  await completeResponse(page, 'opening');
}
