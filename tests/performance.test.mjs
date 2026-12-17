import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boundedPerformanceRecords,
  PERFORMANCE_RECORD_LIMIT,
  sanitizePerformanceRecord,
  summarizePerformance,
  talkFallbackStats,
} from '../src/lib/performance.ts';

const sample = (metric, durationMs, status = 'ok') => ({ metric, durationMs, status, requestId: 'req_test-1234', sessionId: 'session_test-1', at: 1 });

test('performance summaries use nearest-rank P50 and P95', () => {
  const summary = summarizePerformance(Array.from({ length: 20 }, (_, index) => sample('vision.identify', index + 1)))['vision.identify'];
  assert.equal(summary.samples, 20);
  assert.equal(summary.failures, 0);
  assert.equal(summary.p50Ms, 10);
  assert.equal(summary.p95Ms, 19);
  assert.equal(summary.errorRate, 0);
});

test('performance summaries count failures separately for every stage', () => {
  const summary = summarizePerformance([
    sample('realtime.sdp', 100),
    sample('realtime.sdp', 300, 'error'),
    sample('realtime.sdp', 200),
    sample('tts.synthesis', 800, 'error'),
    sample('tts.synthesis', 600),
  ]);
  assert.deepEqual({
    samples: summary['realtime.sdp'].samples,
    failures: summary['realtime.sdp'].failures,
    errorRate: summary['realtime.sdp'].errorRate,
    p50Ms: summary['realtime.sdp'].p50Ms,
    p95Ms: summary['realtime.sdp'].p95Ms,
  }, { samples: 3, failures: 1, errorRate: 1 / 3 * 100, p50Ms: 200, p95Ms: 300 });
  assert.equal(summary['tts.synthesis'].failures, 1);
  assert.equal(summary['realtime.ice_gathering'].samples, 0);
  assert.equal(summary['realtime.ice_gathering'].p50Ms, null);
});

test('server timing percentiles only use responses that include numeric server timing', () => {
  const summary = summarizePerformance([
    { ...sample('tts.synthesis', 900), serverMs: 700 },
    sample('tts.synthesis', 500),
    { ...sample('tts.synthesis', 1100), serverMs: 800 },
  ])['tts.synthesis'];
  assert.equal(summary.serverSamples, 2);
  assert.equal(summary.serverP50Ms, 700);
  assert.equal(summary.serverP95Ms, 800);
});

test('performance records are bounded and keep the newest samples', () => {
  const records = boundedPerformanceRecords(Array.from({ length: PERFORMANCE_RECORD_LIMIT + 20 }, (_, index) => ({ ...sample('media.get_user_media', index), requestId: `req_${index}` })));
  assert.equal(records.length, PERFORMANCE_RECORD_LIMIT);
  assert.equal(records[0].durationMs, 20);
  assert.equal(records.at(-1).durationMs, PERFORMANCE_RECORD_LIMIT + 19);
});

test('record sanitization strips media, conversation and secret-shaped fields', () => {
  const record = sanitizePerformanceRecord({
    ...sample('vision.identify', 1200, 'error'),
    errorCode: 'http_5xx',
    text: 'complete child conversation',
    image: 'data:image/jpeg;base64,private',
    audio: 'raw audio',
    audioUrl: 'https://example.com/private.wav',
    apiKey: 'sk-not-allowed',
    sdp: 'v=0 private',
  });
  assert.deepEqual(Object.keys(record).sort(), ['at', 'durationMs', 'errorCode', 'metric', 'requestId', 'sessionId', 'status'].sort());
  assert.equal(JSON.stringify(record).includes('private'), false);
  assert.equal(JSON.stringify(record).includes('conversation'), false);
});

test('record sanitization rejects unknown metrics, identifiers and invalid durations', () => {
  assert.equal(sanitizePerformanceRecord(sample('unknown.metric', 10)), null);
  assert.equal(sanitizePerformanceRecord(sample('vision.identify', -1)), null);
  assert.equal(sanitizePerformanceRecord(sample('vision.identify', Number.NaN)), null);
  assert.equal(sanitizePerformanceRecord({ ...sample('vision.identify', 10), requestId: 'bad id with spaces' }), null);
  assert.equal(sanitizePerformanceRecord(null), null);
});

test('record timestamps preserve valid epoch milliseconds without duration limits', () => {
  const timestamp = Date.now();
  assert.equal(sanitizePerformanceRecord({ ...sample('vision.identify', 10), at: timestamp })?.at, timestamp);
  assert.equal(sanitizePerformanceRecord({ ...sample('vision.identify', 10), at: Number.NaN })?.at, 0);
});

test('talk decision and fallback records are summarized like every other metric', () => {
  assert.equal(sanitizePerformanceRecord(sample('talk.decision', 800))?.metric, 'talk.decision');
  assert.equal(sanitizePerformanceRecord(sample('talk.fallback', 800))?.metric, 'talk.fallback');
  const summary = summarizePerformance([sample('talk.decision', 800), sample('talk.decision', 400, 'error'), sample('talk.fallback', 400)]);
  assert.equal(summary['talk.decision'].samples, 2);
  assert.equal(summary['talk.decision'].failures, 1);
  assert.equal(summary['talk.fallback'].samples, 1);
});

test('a session window counts only its own decisions and fallbacks', () => {
  const records = [
    { ...sample('talk.decision', 900), at: 1_000 },
    { ...sample('talk.decision', 700), at: 2_000 },
    { ...sample('talk.fallback', 700), at: 2_000 },
    { ...sample('tts.synthesis', 300), at: 1_500 },
    { ...sample('talk.decision', 500), at: 9_000 },
  ];
  assert.deepEqual(talkFallbackStats(records, 1_000, 3_000), { decisions: 2, fallbacks: 1 });
  assert.deepEqual(talkFallbackStats(records, 5_000, 1_000), { decisions: 0, fallbacks: 0 });
  assert.deepEqual(talkFallbackStats([], 1_000, 3_000), { decisions: 0, fallbacks: 0 });
});
