import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSessionLoopState,
  MAX_TALK_FAILURES,
  SESSION_END_TEXT,
  SESSION_MAX_MS,
  transitionSessionLoop,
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

function speechFinished(state, now) {
  const transition = transitionSessionLoop(state, { type: 'speechFinished', now });
  assert.equal(transition.state.phase, 'waiting');
  assert.deepEqual(transition.action, { type: 'wait', delayMs: WAIT_MS });
  return transition.state;
}

test('session loop proactively recasts after four seconds and advances after two missed responses', () => {
  let state = start();
  assert.equal(WAIT_MS, 4_000);
  assert.equal(SESSION_MAX_MS, 480_000);
  state = speechFinished(state, 1_000);

  let transition = transitionSessionLoop(state, { type: 'waitElapsed', now: 4_999 });
  assert.deepEqual(transition.action, { type: 'wait', delayMs: 1 });
  transition = transitionSessionLoop(state, { type: 'waitElapsed', now: 5_000 });
  assert.equal(transition.state.phase, 'recast');
  assert.equal(transition.state.missedResponses, 1);
  assert.deepEqual(transition.action, { type: 'talk', state: 'recast', childUtterance: '', childTurn: false });

  state = speechFinished(transition.state, 6_000);
  transition = transitionSessionLoop(state, { type: 'waitElapsed', now: 10_000 });
  assert.equal(transition.state.phase, 'next');
  assert.equal(transition.state.missedResponses, 0);
  assert.deepEqual(transition.action, { type: 'talk', state: 'next', childUtterance: '', childTurn: false });
  assert.equal(speechFinished(transition.state, 11_000).phase, 'waiting');
});

test('child speech interrupts waiting and only the transcript starts a model turn', () => {
  let state = speechFinished(start(), 1_000);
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

test('muting pauses remaining wait time and unmuting resumes without self-talk', () => {
  let state = speechFinished(start(), 1_000);
  let transition = transitionSessionLoop(state, { type: 'mute', now: 2_000 });
  assert.equal(transition.state.muted, true);
  assert.equal(transition.state.waitRemainingMs, 3_000);
  assert.deepEqual(transition.action, { type: 'pause' });
  state = transition.state;

  assert.equal(transitionSessionLoop(state, { type: 'waitElapsed', now: 20_000 }).action, null);
  assert.equal(transitionSessionLoop(state, { type: 'childTranscript', now: 20_000, text: 'ball' }).action, null);
  transition = transitionSessionLoop(state, { type: 'unmute', now: 30_000 });
  assert.deepEqual(transition.action, { type: 'wait', delayMs: 3_000 });
  assert.equal(transition.state.muted, false);
  transition = transitionSessionLoop(transition.state, { type: 'waitElapsed', now: 33_000 });
  assert.equal(transition.action.state, 'recast');

  transition = transitionSessionLoop(transition.state, { type: 'mute', now: 34_000 });
  transition = transitionSessionLoop(transition.state, { type: 'unmute', now: 40_000 });
  assert.equal(transition.action.state, 'recast');
});

test('session limit emits one fixed goodbye and ignores later loop events', () => {
  const state = speechFinished(start(0, 1_000), 500);
  assert.equal(transitionSessionLoop(state, { type: 'sessionExpired', now: 999 }).action, null);
  const ended = transitionSessionLoop(state, { type: 'sessionExpired', now: 1_000 });
  assert.equal(ended.state.phase, 'idle');
  assert.equal(ended.state.finished, true);
  assert.deepEqual(ended.action, { type: 'end', text: SESSION_END_TEXT });
  assert.equal(SESSION_END_TEXT, 'Bye-bye! See you tomorrow.');
  assert.equal(transitionSessionLoop(ended.state, { type: 'waitElapsed', now: 2_000 }).action, null);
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
