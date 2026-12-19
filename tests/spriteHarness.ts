import { expect, type Page } from '@playwright/test';

export const spritePassphrase = 'family-sprite-browser-passphrase-2026';

interface SpriteHarnessOptions {
  consent?: boolean;
  failUpload?: boolean;
}

export async function installSpriteHarness(page: Page, options: SpriteHarnessOptions = {}) {
  const disk = new Map<string, Buffer>();
  const requests: Array<{ method: string; path: string; passphrase: string | undefined }> = [];
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, passphraseRequired: true, deploymentMode: 'local', region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime', visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash' }),
  }));
  await page.route('**/api/recordings*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ method: request.method(), path: `${url.pathname}${url.search}`, passphrase: request.headers()['x-app-passphrase'] });
    if (request.method() === 'GET' && url.pathname === '/api/recordings') {
      const recordings = [...disk.entries()].map(([key, bytes]) => {
        const [, date, sessionId, clip] = key.split('/');
        return { key, date, sessionId, clip, size: bytes.byteLength, modifiedAt: new Date(Number(bytes[0]) || Date.now()).toISOString() };
      });
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ recordings, totalBytes: recordings.reduce((sum, entry) => sum + entry.size, 0), limitBytes: 5 * 1024 ** 3, overLimit: false }) });
      return;
    }
    if (request.method() === 'DELETE' && url.pathname === '/api/recordings') {
      const spriteOnly = url.searchParams.get('scope') === 'sprite';
      let deleted = 0;
      for (const key of [...disk.keys()]) {
        if (!spriteOnly || key.split('/')[2].startsWith('sprite_')) {
          disk.delete(key);
          deleted += 1;
        }
      }
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ deleted }) });
      return;
    }
    const match = /^\/api\/recordings\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (!match) {
      await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'bad key' }) });
      return;
    }
    const key = `recordings/${match.slice(1).map(decodeURIComponent).join('/')}`;
    if (request.method() === 'POST') {
      if (options.failUpload) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'offline test' }) });
        return;
      }
      disk.set(key, request.postDataBuffer() || Buffer.alloc(0));
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ key }) });
      return;
    }
    if (request.method() === 'GET' && disk.has(key)) {
      await route.fulfill({ status: 200, contentType: 'audio/webm', headers: { 'Cache-Control': 'no-store' }, body: disk.get(key)! });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'missing' }) });
  });
  await page.addInitScript((withConsent) => {
    localStorage.setItem('yaya-app-passphrase-v1', 'family-sprite-browser-passphrase-2026');
    if (withConsent) {
      localStorage.setItem('mengbao-sprite-consent-v1', JSON.stringify({ version: 1, acceptedAt: '2026-12-19T08:00:00.000Z', householdAdultsAcknowledgedAt: '2026-12-19T08:00:00.000Z' }));
    }
    const state = {
      visible: true,
      mediaRequests: 0,
      streams: [] as MediaStream[],
      wakeLocks: [] as Array<{ released: boolean; onrelease: (() => void) | null; release: () => Promise<void> }>,
      recorders: [] as Array<{ state: string; startedAt: number | null; stoppedAt: number | null }>,
      contexts: [] as Array<{ state: string }>,
      notifications: [] as Array<{ title: string; body?: string }>,
      createdUrls: 0,
      revokedUrls: 0,
    };
    const testWindow = window as unknown as {
      spriteState: typeof state;
      setSpriteVisibility: (visible: boolean) => void;
      spriteDiagnostics: () => unknown;
    };
    testWindow.spriteState = state;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state.visible ? 'visible' : 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !state.visible });
    testWindow.setSpriteVisibility = (visible) => {
      state.visible = visible;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    testWindow.spriteDiagnostics = () => ({
      mediaRequests: state.mediaRequests,
      tracks: state.streams.flatMap((stream) => stream.getTracks().map((track) => ({ kind: track.kind, readyState: track.readyState }))),
      wakeLocks: state.wakeLocks.map((lock) => ({ released: lock.released })),
      recorders: state.recorders.map((recorder) => ({ state: recorder.state, startedAt: recorder.startedAt, stoppedAt: recorder.stoppedAt })),
      contexts: state.contexts.map((context) => ({ state: context.state })),
      notifications: state.notifications,
      createdUrls: state.createdUrls,
      revokedUrls: state.revokedUrls,
    });
    const NativeAudioContext = window.AudioContext;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          state.mediaRequests += 1;
          const context = new NativeAudioContext();
          const track = context.createMediaStreamDestination().stream.getAudioTracks()[0];
          const stream = new MediaStream([track]);
          state.streams.push(stream);
          void context.close();
          return stream;
        },
      },
    });
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          const lock = {
            released: false,
            onrelease: null,
            release: async () => { lock.released = true; },
          };
          state.wakeLocks.push(lock);
          return lock;
        },
      },
    });
    class FakeAnalyser {
      fftSize = 2048;
      frequencyBinCount = 1024;
      smoothingTimeConstant = 0;
      getFloatTimeDomainData(array: Float32Array) { array.fill(0.1); }
      getByteFrequencyData(array: Uint8Array) { array.fill(0); array[32] = 255; }
    }
    class FakeAudioContext {
      sampleRate = 48000;
      state = 'running';
      constructor() { state.contexts.push(this); }
      async resume() { this.state = 'running'; }
      async close() { this.state = 'closed'; }
      createAnalyser() { return new FakeAnalyser(); }
      createMediaStreamSource() { return { connect: () => undefined, disconnect: () => undefined }; }
      createMediaStreamDestination() { return new NativeAudioContext().createMediaStreamDestination(); }
    }
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: FakeAudioContext });
    class FakeMediaRecorder {
      static isTypeSupported() { return true; }
      state = 'inactive';
      startedAt: number | null = null;
      stoppedAt: number | null = null;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() { state.recorders.push(this); }
      start() { this.state = 'recording'; this.startedAt = Date.now(); }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.stoppedAt = Date.now();
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: FakeMediaRecorder });
    class FakeNotification {
      static permission = 'granted';
      static async requestPermission() { return 'granted'; }
      constructor(title: string, options?: { body?: string }) { state.notifications.push({ title, body: options?.body }); }
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: FakeNotification });
    const createObjectURL = URL.createObjectURL.bind(URL);
    const revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { state.createdUrls += 1; return createObjectURL(blob); };
    URL.revokeObjectURL = (url) => { state.revokedUrls += 1; revokeObjectURL(url); };
  }, options.consent === true);
  return { disk, requests };
}

export async function openSprite(page: Page) {
  await page.getByRole('button', { name: '打开萌宝精灵' }).click();
  await expect(page.getByRole('heading', { name: '萌宝精灵', exact: true })).toBeVisible();
}

export async function startSprite(page: Page) {
  await page.getByRole('button', { name: '萌宝精灵独立开关' }).click();
  await expect(page.getByRole('button', { name: '一键关闭' })).toBeVisible();
}

export async function spriteDiagnostics(page: Page) {
  return await page.evaluate(() => (window as unknown as { spriteDiagnostics: () => {
    mediaRequests: number;
    tracks: Array<{ kind: string; readyState: string }>;
    wakeLocks: Array<{ released: boolean }>;
    recorders: Array<{ state: string; startedAt: number | null; stoppedAt: number | null }>;
    contexts: Array<{ state: string }>;
    notifications: Array<{ title: string }>;
    createdUrls: number;
    revokedUrls: number;
  } }).spriteDiagnostics());
}

export async function queuedRecordingCount(page: Page) {
  return await page.evaluate(() => new Promise<number>((resolve, reject) => {
    const request = indexedDB.open('yaya-recording-queue-v1', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const count = database.transaction('clips', 'readonly').objectStore('clips').count();
      count.onsuccess = () => { database.close(); resolve(count.result); };
      count.onerror = () => reject(count.error);
    };
  }));
}
