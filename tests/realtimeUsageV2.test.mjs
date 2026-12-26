import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRealtimeResponseUsage, normalizeRealtimeUsage } from '../shared/realtimeUsageV2.ts';
import {
  clearRealtimeUsageRecords,
  loadRealtimeUsageRecords,
  recordRealtimeUsageWithStorage,
  REALTIME_USAGE_STORAGE_KEY,
  summarizeRealtimeUsageRecords,
} from '../src/lib/realtimeUsage.ts';

const realtimeUsage = {
  input_tokens: 100,
  output_tokens: 40,
  total_tokens: 140,
  input_token_details: { cached_tokens: 20, text_tokens: 25, audio_tokens: 75 },
  output_token_details: { text_tokens: 15, audio_tokens: 25 },
  transcript: 'not allowed child utterance',
  audio: 'not allowed raw audio',
};

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

test('Realtime response.usage is normalized only when real token accounting is present', () => {
  assert.deepEqual(extractRealtimeResponseUsage({ type: 'response.done', response: { id: 'r1', usage: realtimeUsage } }), {
    source: 'realtime_response_usage',
    promptTokens: 100,
    completionTokens: 40,
    totalTokens: 140,
    cachedPromptTokens: 20,
    reasoningTokens: 0,
    textInputTokens: 25,
    audioInputTokens: 75,
    textOutputTokens: 15,
    audioOutputTokens: 25,
  });
  assert.equal(extractRealtimeResponseUsage({ type: 'response.done', usage: { input_tokens: 7, output_tokens: 3 } }).totalTokens, 10);
  assert.equal('transcript' in extractRealtimeResponseUsage({ response: { usage: realtimeUsage } }), false);
  assert.equal('audio' in normalizeRealtimeUsage(realtimeUsage), false);

  for (const invalid of [
    null, {}, { input_tokens: -1, output_tokens: 2 }, { input_tokens: 2.5, output_tokens: 2 },
    { input_tokens: 5, output_tokens: 2, total_tokens: 6 }, { prompt_tokens: '5', completion_tokens: 2 },
    { input_tokens: 5, output_tokens: 2, total_tokens: 20, input_token_details: { cached_tokens: 99 } },
  ]) {
    const normalized = normalizeRealtimeUsage(invalid);
    if (invalid && typeof invalid === 'object' && invalid.total_tokens === 20) {
      assert.equal(normalized.cachedPromptTokens, 5, 'cached count is bounded to reported prompt tokens');
      assert.equal(normalized.totalTokens, 20, 'declared total stays provider-reported');
    } else {
      assert.equal(normalized, null);
    }
  }
  assert.equal(extractRealtimeResponseUsage({ type: 'response.done', response: { id: 'no-usage' } }), null);
});

test('Realtime usage capture is bounded, deduplicated, content-free and clearable', () => {
  const storage = memoryStorage();
  assert.equal(recordRealtimeUsageWithStorage(storage, 'r1', realtimeUsage, new Date('2026-12-26T11:00:00.000Z')), true);
  assert.equal(recordRealtimeUsageWithStorage(storage, 'r1', realtimeUsage, new Date('2026-12-26T11:00:01.000Z')), false);
  assert.equal(recordRealtimeUsageWithStorage(storage, 'invalid', { input_tokens: 1 }), false);
  let records = loadRealtimeUsageRecords(storage);
  assert.equal(records.length, 1);
  assert.equal(records[0].responseId, 'r1');
  assert.equal(records[0].totalTokens, 140);
  const serialized = storage.getItem(REALTIME_USAGE_STORAGE_KEY);
  for (const forbidden of ['not allowed child utterance', 'not allowed raw audio', 'transcript', 'audio"']) {
    assert.equal(serialized.includes(forbidden), false);
  }

  for (let index = 2; index <= 105; index += 1) {
    assert.equal(recordRealtimeUsageWithStorage(storage, `r${index}`, {
      input_tokens: 10, output_tokens: 5, total_tokens: 15,
    }), true);
  }
  records = loadRealtimeUsageRecords(storage);
  assert.equal(records.length, 100);
  assert.equal(records[0].responseId, 'r6');
  assert.equal(records.at(-1).responseId, 'r105');
  const summary = summarizeRealtimeUsageRecords(records);
  assert.equal(summary.calls, 100);
  assert.equal(summary.totalTokens, 1500);
  assert.equal(summary.audioInputTokens, 0);

  clearRealtimeUsageRecords(storage);
  assert.deepEqual(loadRealtimeUsageRecords(storage), []);
  storage.setItem(REALTIME_USAGE_STORAGE_KEY, '{broken');
  assert.deepEqual(loadRealtimeUsageRecords(storage), []);
});
