import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSessionLoopState,
  MAX_TALK_FAILURES,
  SESSION_END_TEXT,
  SESSION_MAX_MS,
  SILENCE_MS,
  SILENT_ROUNDS_BEFORE_SILENCE,
  transitionSessionLoop,
  WAIT_AFTER_ACTION_MS,
  WAIT_AFTER_MODEL_MS,
  WAIT_AFTER_RECAST_MS,
  WAIT_MS,
} from '../src/lib/sessionLoop.ts';
import { shouldAutoIdentifyAfterLoopFailures } from '../src/lib/teaching.ts';
import { DEFAULT_SETTINGS } from '../src/lib/data.ts';
import { loadTutorSettings, saveTutorSettings } from '../src/lib/persona.ts';
import { validateTalkInput } from '../shared/dialogue.mjs';

function start(now = 0, maxMs = SESSION_MAX_MS) {
  const transition = transitionSessionLoop(createSessionLoopState(), { type: 'start', now, maxMs });
  assert.equal(transition.state.phase, 'speaking');
  assert.deepEqual(transition.action, { type: 'talk', state: 'model', childUtterance: '', childTurn: false });
  return transition.state;
}

// 一整轮（一个句卡）都没有回应：轻提示 → 重述 → 最后一级（换句，或连续两轮后留白）。
function noResponseRound(state, now) {
  let current = state;
  for (const [move, delayMs] of [['action', WAIT_AFTER_MODEL_MS], ['recast', WAIT_AFTER_ACTION_MS]]) {
    const waiting = transitionSessionLoop(current, { type: 'speechFinished', now });
    assert.deepEqual(waiting.action, { type: 'wait', delayMs });
    now += delayMs;
    const escalated = transitionSessionLoop(waiting.state, { type: 'waitElapsed', now });
    assert.deepEqual(escalated.action, { type: 'talk', state: move, childUtterance: '', childTurn: false });
    current = escalated.state;
    now += 1_000;
  }
  const waiting = transitionSessionLoop(current, { type: 'speechFinished', now });
  assert.deepEqual(waiting.action, { type: 'wait', delayMs: WAIT_AFTER_RECAST_MS });
  now += WAIT_AFTER_RECAST_MS;
  return { transition: transitionSessionLoop(waiting.state, { type: 'waitElapsed', now }), now };
}

test('the loop waits three seconds for a nudge, five for a recast and six before the next card', () => {
  assert.equal(WAIT_MS, 3_000);
  assert.equal(WAIT_AFTER_MODEL_MS, 3_000);
  assert.equal(WAIT_AFTER_ACTION_MS, 5_000);
  assert.equal(WAIT_AFTER_RECAST_MS, 6_000);
  assert.equal(SESSION_MAX_MS, 480_000);

  const afterModel = transitionSessionLoop(start(), { type: 'speechFinished', now: 1_000 });
  assert.equal(afterModel.state.phase, 'waiting');
  assert.deepEqual(afterModel.action, { type: 'wait', delayMs: 3_000 });
  assert.deepEqual(transitionSessionLoop(afterModel.state, { type: 'waitElapsed', now: 3_999 }).action, { type: 'wait', delayMs: 1 });

  const nudge = transitionSessionLoop(afterModel.state, { type: 'waitElapsed', now: 4_000 });
  assert.equal(nudge.state.phase, 'speaking');
  assert.equal(nudge.state.missedResponses, 0);
  assert.deepEqual(nudge.action, { type: 'talk', state: 'action', childUtterance: '', childTurn: false });

  const afterNudge = transitionSessionLoop(nudge.state, { type: 'speechFinished', now: 5_000 });
  assert.deepEqual(afterNudge.action, { type: 'wait', delayMs: 5_000 });
  assert.deepEqual(transitionSessionLoop(afterNudge.state, { type: 'waitElapsed', now: 9_999 }).action, { type: 'wait', delayMs: 1 });

  const recast = transitionSessionLoop(afterNudge.state, { type: 'waitElapsed', now: 10_000 });
  assert.deepEqual(recast.action, { type: 'talk', state: 'recast', childUtterance: '', childTurn: false });

  const afterRecast = transitionSessionLoop(recast.state, { type: 'speechFinished', now: 11_000 });
  assert.deepEqual(afterRecast.action, { type: 'wait', delayMs: 6_000 });
  assert.deepEqual(transitionSessionLoop(afterRecast.state, { type: 'waitElapsed', now: 16_999 }).action, { type: 'wait', delayMs: 1 });

  const next = transitionSessionLoop(afterRecast.state, { type: 'waitElapsed', now: 17_000 });
  assert.deepEqual(next.action, { type: 'talk', state: 'next', childUtterance: '', childTurn: false });
  assert.equal(next.state.missedResponses, 1);
  // 换句之后重新从第一级开始等，不接着上一级的计时。
  assert.deepEqual(transitionSessionLoop(next.state, { type: 'speechFinished', now: 18_000 }).action, { type: 'wait', delayMs: 3_000 });
});

test('two rounds without a response fall silent and silence closes the session', () => {
  assert.equal(SILENT_ROUNDS_BEFORE_SILENCE, 2);
  assert.ok(SILENCE_MS >= 15_000 && SILENCE_MS <= 20_000);

  const first = noResponseRound(start(), 0);
  assert.deepEqual(first.transition.action, { type: 'talk', state: 'next', childUtterance: '', childTurn: false });
  assert.equal(first.transition.state.missedResponses, 1);

  const second = noResponseRound(first.transition.state, first.now + 1_000);
  assert.equal(second.transition.state.phase, 'silence');
  assert.equal(second.transition.state.missedResponses, 2);
  // 留白是状态机自己进入的静音状态：不朗读、不请求。
  assert.deepEqual(second.transition.action, { type: 'wait', delayMs: SILENCE_MS });

  const silent = second.transition.state;
  assert.deepEqual(transitionSessionLoop(silent, { type: 'waitElapsed', now: second.now + SILENCE_MS - 1 }).action, { type: 'wait', delayMs: 1 });
  const ended = transitionSessionLoop(silent, { type: 'waitElapsed', now: second.now + SILENCE_MS });
  assert.equal(ended.state.phase, 'idle');
  assert.equal(ended.state.finished, true);
  assert.deepEqual(ended.action, { type: 'end', text: SESSION_END_TEXT });
  assert.equal(transitionSessionLoop(ended.state, { type: 'waitElapsed', now: second.now + SILENCE_MS + 1_000 }).action, null);
});

test('child speech interrupts waiting and only the transcript starts a model turn', () => {
  let state = transitionSessionLoop(start(), { type: 'speechFinished', now: 1_000 }).state;
  let transition = transitionSessionLoop(state, { type: 'childSpeechStarted', now: 2_000 });
  assert.equal(transition.state.phase, 'waiting');
  assert.equal(transition.state.childSpeaking, true);
  assert.deepEqual(transition.action, { type: 'pause' });
  state = transition.state;

  transition = transitionSessionLoop(state, { type: 'waitElapsed', now: 9_000 });
  assert.equal(transition.action, null);
  transition = transitionSessionLoop(state, { type: 'childTranscript', now: 2_500, text: ' ball ' });
  assert.equal(transition.state.phase, 'speaking');
  assert.equal(transition.state.childSpeaking, false);
  assert.deepEqual(transition.action, { type: 'talk', state: 'model', childUtterance: 'ball', childTurn: true });
});

test('the child speaking during silence cancels the quiet time and restarts the ladder', () => {
  const first = noResponseRound(start(), 0);
  const second = noResponseRound(first.transition.state, first.now + 1_000);
  assert.equal(second.transition.state.phase, 'silence');

  const speaking = transitionSessionLoop(second.transition.state, { type: 'childSpeechStarted', now: second.now + 2_000 });
  assert.equal(speaking.state.phase, 'waiting');
  assert.equal(speaking.state.childSpeaking, true);
  assert.equal(speaking.state.missedResponses, 0);
  assert.deepEqual(speaking.action, { type: 'pause' });
  // 等待计时已经作废：留白的时长过去也不会收尾。
  assert.equal(transitionSessionLoop(speaking.state, { type: 'waitElapsed', now: second.now + SILENCE_MS + 5_000 }).action, null);

  const answered = transitionSessionLoop(speaking.state, { type: 'childTranscript', now: second.now + 2_500, text: ' ball ' });
  assert.equal(answered.state.phase, 'speaking');
  assert.deepEqual(answered.action, { type: 'talk', state: 'model', childUtterance: 'ball', childTurn: true });
  // 孩子出过声，无回应轮数从零开始，这一轮走完还不会留白。
  const round = noResponseRound(answered.state, second.now + 3_000);
  assert.deepEqual(round.transition.action, { type: 'talk', state: 'next', childUtterance: '', childTurn: false });
});

test('muting during silence keeps the remaining quiet time and unmute resumes it', () => {
  const first = noResponseRound(start(), 0);
  const second = noResponseRound(first.transition.state, first.now + 1_000);
  const silenceAt = second.now;

  const muted = transitionSessionLoop(second.transition.state, { type: 'mute', now: silenceAt + 5_000 });
  assert.equal(muted.state.muted, true);
  assert.equal(muted.state.phase, 'silence');
  assert.equal(muted.state.waitRemainingMs, SILENCE_MS - 5_000);
  assert.deepEqual(muted.action, { type: 'pause' });
  // 静音期间既不朗读也不收尾。
  assert.equal(transitionSessionLoop(muted.state, { type: 'waitElapsed', now: silenceAt + SILENCE_MS }).action, null);
  assert.equal(transitionSessionLoop(muted.state, { type: 'childTranscript', now: silenceAt + SILENCE_MS, text: 'ball' }).action, null);

  const resumed = transitionSessionLoop(muted.state, { type: 'unmute', now: silenceAt + 60_000 });
  assert.deepEqual(resumed.action, { type: 'wait', delayMs: SILENCE_MS - 5_000 });
  assert.equal(resumed.state.phase, 'silence');
  assert.equal(resumed.state.muted, false);

  const ended = transitionSessionLoop(resumed.state, { type: 'waitElapsed', now: silenceAt + 60_000 + SILENCE_MS - 5_000 });
  assert.deepEqual(ended.action, { type: 'end', text: SESSION_END_TEXT });
});

test('muting pauses remaining wait time and unmuting resumes without self-talk', () => {
  let state = transitionSessionLoop(start(), { type: 'speechFinished', now: 1_000 }).state;
  let transition = transitionSessionLoop(state, { type: 'mute', now: 2_000 });
  assert.equal(transition.state.muted, true);
  assert.equal(transition.state.waitRemainingMs, 2_000);
  assert.deepEqual(transition.action, { type: 'pause' });
  state = transition.state;

  assert.equal(transitionSessionLoop(state, { type: 'waitElapsed', now: 20_000 }).action, null);
  assert.equal(transitionSessionLoop(state, { type: 'childTranscript', now: 20_000, text: 'ball' }).action, null);
  transition = transitionSessionLoop(state, { type: 'unmute', now: 30_000 });
  assert.deepEqual(transition.action, { type: 'wait', delayMs: 2_000 });
  assert.equal(transition.state.muted, false);
  transition = transitionSessionLoop(transition.state, { type: 'waitElapsed', now: 32_000 });
  assert.equal(transition.action.state, 'action');

  transition = transitionSessionLoop(transition.state, { type: 'mute', now: 33_000 });
  transition = transitionSessionLoop(transition.state, { type: 'unmute', now: 40_000 });
  assert.equal(transition.action.state, 'action');
});

test('session limit emits one fixed goodbye and ignores later loop events', () => {
  const state = transitionSessionLoop(start(0, 1_000), { type: 'speechFinished', now: 500 }).state;
  assert.equal(transitionSessionLoop(state, { type: 'sessionExpired', now: 999 }).action, null);
  const ended = transitionSessionLoop(state, { type: 'sessionExpired', now: 1_000 });
  assert.equal(ended.state.phase, 'idle');
  assert.equal(ended.state.finished, true);
  assert.deepEqual(ended.action, { type: 'end', text: SESSION_END_TEXT });
  assert.equal(SESSION_END_TEXT, 'Bye-bye! See you tomorrow.');
  assert.equal(transitionSessionLoop(ended.state, { type: 'waitElapsed', now: 2_000 }).action, null);
});

test('the session limit still closes a session that is holding silence', () => {
  const first = noResponseRound(start(0, 60_000), 0);
  const second = noResponseRound(first.transition.state, first.now + 1_000);
  assert.equal(second.transition.state.phase, 'silence');

  const ended = transitionSessionLoop(second.transition.state, { type: 'sessionExpired', now: 60_000 });
  assert.equal(ended.state.finished, true);
  assert.deepEqual(ended.action, { type: 'end', text: SESSION_END_TEXT });
});

test('automatic identification requires three consecutive talk failures and its own two-minute delay', () => {
  let state = start();
  for (let index = 1; index <= MAX_TALK_FAILURES; index += 1) {
    state = transitionSessionLoop(state, { type: 'talkFailed', now: index * 100 }).state;
  }
  assert.equal(state.talkFailures, 3);
  assert.equal(state.failureStartedAt, 300);
  const snapshot = {
    active: true,
    muted: false,
    cameraEnabled: true,
    identifying: false,
    phase: 'listening',
    loopFailureCount: state.talkFailures,
    loopFailedAt: state.failureStartedAt,
  };
  assert.equal(shouldAutoIdentifyAfterLoopFailures({ ...snapshot, now: 120_299 }), false);
  assert.equal(shouldAutoIdentifyAfterLoopFailures({ ...snapshot, now: 120_300 }), true);
  assert.equal(shouldAutoIdentifyAfterLoopFailures({ ...snapshot, loopFailureCount: 2, now: 999_999 }), false);
  assert.equal(shouldAutoIdentifyAfterLoopFailures({ ...snapshot, muted: true, now: 120_300 }), false);
  state = transitionSessionLoop(state, { type: 'talkSucceeded', now: 400 }).state;
  assert.equal(state.talkFailures, 0);
  assert.equal(state.failureStartedAt, 0);
});

test('proactive talk permits silence input and parent session duration persists safely', () => {
  const plan = {
    scenario: '玩球',
    sentences: [{ en: 'Big ball.', zh: '大球。', isNew: true }],
    coreWords: [{ en: 'ball', zh: '球' }],
  };
  assert.equal(validateTalkInput({ plan, history: [], childUtterance: '', state: 'recast' }).childUtterance, '');
  assert.equal(validateTalkInput({ plan, history: [], childUtterance: '', state: 'action' }).state, 'action');
  assert.equal(DEFAULT_SETTINGS.sessionMinutes, 8);
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  };
  assert.equal(saveTutorSettings({ ...DEFAULT_SETTINGS, sessionMinutes: 12 }, storage), true);
  assert.equal(loadTutorSettings(storage).sessionMinutes, 12);
  storage.setItem('yaya-settings-v1', JSON.stringify({ sessionMinutes: 30 }));
  assert.equal(loadTutorSettings(storage).sessionMinutes, 8);
});
