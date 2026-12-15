import test from 'node:test';
import assert from 'node:assert/strict';
import { retryAfterSeconds, waitForRetry } from '../src/lib/retry.ts';

test('429 retryAfter accepts JSON seconds and the standard header with a safe fallback', () => {
  assert.equal(retryAfterSeconds(Response.json({ retryAfter: 2 }), { retryAfter: 2 }), 2);
  assert.equal(retryAfterSeconds(new Response(null, { headers: { 'Retry-After': '3' } }), {}), 3);
  assert.equal(retryAfterSeconds(Response.json({ retryAfter: 0 }), { retryAfter: 0 }), 60);
  assert.equal(retryAfterSeconds(Response.json({ retryAfter: 1.2 }), { retryAfter: 1.2 }), 2);
  assert.equal(retryAfterSeconds(Response.json({ retryAfter: 999 }), { retryAfter: 999 }), 300);
});

test('retry wait completes and honors session cancellation', async () => {
  const controller = new AbortController();
  await waitForRetry(0.001, controller.signal);
  const waiting = waitForRetry(60, controller.signal);
  controller.abort();
  await assert.rejects(waiting, (error) => error.name === 'AbortError');
  await assert.rejects(waitForRetry(1, controller.signal), (error) => error.name === 'AbortError');
});
