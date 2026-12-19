import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalCryDetector, extractAudioFeatures } from '../src/lib/cryDetection.ts';
import { SPRITE_CLIP_DURATION_MS, SpriteClipRecorder } from '../src/lib/spriteClipRecorder.ts';
import { loadSpriteConsent, saveSpriteConsent, SPRITE_CONSENT_KEY } from '../src/lib/spritePrivacy.ts';
import { loadRecordingConsent } from '../src/lib/recordingPrivacy.ts';
import { loadSpriteTimeline, recordSpriteClip, recordSpriteInterruption, removeSpriteClipEvents } from '../src/lib/spriteTimeline.ts';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function consent() {
  return { version: 1, acceptedAt: '2026-12-19T08:00:00.000Z', householdAdultsAcknowledgedAt: '2026-12-19T08:00:00.000Z' };
}

function clipInput(overrides = {}) {
  return {
    id: 'cry_one', key: 'recordings/2026-12-19/sprite_one/cry_one.webm', date: '2026-12-19', sessionId: 'sprite_one', clip: 'cry_one.webm',
    consentVersion: 1, acceptedAt: '2026-12-19T08:00:00.000Z', blob: new Blob([new Uint8Array([1])], { type: 'audio/webm' }),
    createdAt: 10_000, source: 'sprite', trigger: 'cry', startedAt: 0, endedAt: 10_000, durationMs: 10_000,
    ...overrides,
  };
}

test('sprite consent is versioned, off by default and independent from tutor recording consent', () => {
  const storage = memoryStorage();
  assert.equal(loadSpriteConsent(storage), null);
  assert.equal(loadRecordingConsent(storage), null);
  const saved = saveSpriteConsent(true, storage, new Date('2026-12-19T08:00:00.000Z'));
  assert.equal(saved.householdAdultsAcknowledgedAt, saved.acceptedAt);
  assert.deepEqual(loadSpriteConsent(storage), saved);
  assert.equal(loadRecordingConsent(storage), null);
  assert.ok(storage.getItem(SPRITE_CONSENT_KEY));
  storage.setItem(SPRITE_CONSENT_KEY, JSON.stringify({ version: 0, acceptedAt: 'invalid' }));
  assert.equal(loadSpriteConsent(storage), null);
  assert.equal(saveSpriteConsent(false, storage), null);
  assert.equal(loadSpriteConsent(storage), null);
});

test('local cry heuristic requires sustained energy and matching spectrum without a model dependency', () => {
  const time = new Float32Array(2048).fill(0.1);
  const frequencies = new Uint8Array(1024);
  frequencies[32] = 255;
  const features = extractAudioFeatures(time, frequencies, 48_000);
  assert.ok(Math.abs(features.rms - 0.1) < 0.00001);
  assert.equal(features.spectralCentroidHz, 750);
  assert.equal(features.cryBandRatio, 1);
  const detector = new LocalCryDetector();
  assert.equal(detector.observe(features, 0), false);
  assert.equal(detector.observe(features, 100), false);
  assert.equal(detector.observe(features, 200), false);
  assert.equal(detector.observe(features, 300), true);
  assert.equal(detector.observe(features, 400), false);
  const quiet = { ...features, rms: 0.001 };
  for (let at = 0; at <= 1000; at += 100) assert.equal(detector.observe(quiet, at), false);
  const lowFrequency = { ...features, spectralCentroidHz: 100 };
  for (let at = 0; at <= 1000; at += 100) assert.equal(detector.observe(lowFrequency, at), false);
});

test('sprite recorder captures only the ten seconds after trigger and preserves exact boundaries', async () => {
  let now = 50_000;
  let scheduled = null;
  const writes = [];
  const recorder = {
    state: 'inactive', ondataavailable: null, onstop: null, onerror: null, startedAt: null, stoppedAt: null,
    start() { this.state = 'recording'; this.startedAt = now; },
    stop() {
      this.state = 'inactive';
      this.stoppedAt = now;
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }) });
      this.onstop?.();
    },
  };
  const capture = new SpriteClipRecorder({
    stream: {}, sessionId: 'sprite_test', date: '2026-12-19', consent: consent(),
    onClip: async (clip) => { writes.push(clip); }, onError: (message) => { throw new Error(message); },
    now: () => now,
    recorderFactory: () => recorder,
    setTimeoutFn: (callback, delay) => { scheduled = { callback, delay }; return 1; },
    clearTimeoutFn: () => undefined,
  });
  capture.prepare();
  assert.equal(recorder.state, 'inactive');
  assert.equal(recorder.startedAt, null);
  const startedAt = capture.trigger();
  assert.equal(startedAt, 50_000);
  assert.equal(recorder.startedAt, 50_000);
  assert.equal(scheduled.delay, SPRITE_CLIP_DURATION_MS);
  assert.equal(capture.trigger(), null);
  now += SPRITE_CLIP_DURATION_MS;
  scheduled.callback();
  await capture.waitForWrites();
  assert.equal(recorder.stoppedAt, 60_000);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].startedAt, 50_000);
  assert.equal(writes[0].endedAt, 60_000);
  assert.equal(writes[0].durationMs, 10_000);
  assert.equal(writes[0].createdAt, 60_000);
  assert.equal(writes[0].key, `recordings/2026-12-19/sprite_test/${writes[0].clip}`);
  capture.dispose();
});

test('disposing during a clip discards it instead of uploading a partial recording', async () => {
  let scheduled = null;
  const writes = [];
  const recorder = {
    state: 'inactive', ondataavailable: null, onstop: null, onerror: null,
    start() { this.state = 'recording'; },
    stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['partial']) }); this.onstop?.(); },
  };
  const capture = new SpriteClipRecorder({
    stream: {}, sessionId: 'sprite_test', date: '2026-12-19', consent: consent(),
    onClip: async (clip) => { writes.push(clip); }, onError: () => undefined,
    recorderFactory: () => recorder,
    setTimeoutFn: (callback) => { scheduled = callback; return 1; }, clearTimeoutFn: () => undefined,
  });
  capture.prepare();
  capture.trigger();
  capture.dispose();
  await capture.waitForWrites();
  scheduled?.();
  assert.equal(recorder.state, 'inactive');
  assert.equal(writes.length, 0);
});

test('timeline records monitoring interruption and deleting clips preserves only interruption events', () => {
  const storage = memoryStorage();
  recordSpriteInterruption(new Date('2026-12-19T09:00:00.000Z'), storage);
  recordSpriteClip(clipInput(), storage);
  const events = loadSpriteTimeline(storage);
  assert.deepEqual(events.map((event) => event.type), ['cry', 'interrupted']);
  assert.equal(events[0].startedAt, 0);
  assert.equal(events[0].endedAt, 10_000);
  assert.equal(events[0].durationMs, 10_000);
  assert.equal(events[1].at, '2026-12-19T09:00:00.000Z');
  const remaining = removeSpriteClipEvents(storage);
  assert.deepEqual(remaining.map((event) => event.type), ['interrupted']);
  assert.deepEqual(loadSpriteTimeline(storage), remaining);
});
