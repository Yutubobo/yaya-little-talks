import type { TalkState } from './types';

export const WAIT_MS = 4_000;
export const SESSION_MAX_MS = 8 * 60_000;
export const SESSION_END_TEXT = 'Bye-bye! See you tomorrow.';
export const MAX_TALK_FAILURES = 3;

export type SessionLoopPhase = 'idle' | 'speaking' | 'waiting' | 'recast' | 'next';
export type SessionTalkState = Exclude<TalkState, 'wait'>;

export interface SessionLoopState {
  phase: SessionLoopPhase;
  muted: boolean;
  childSpeaking: boolean;
  missedResponses: number;
  talkFailures: number;
  failureStartedAt: number;
  startedAt: number | null;
  maxMs: number;
  waitStartedAt: number | null;
  waitRemainingMs: number;
  pendingTalk: SessionTalkState | null;
  finished: boolean;
}

export type SessionLoopEvent =
  | { type: 'start'; now: number; maxMs?: number }
  | { type: 'speechFinished'; now: number }
  | { type: 'waitElapsed'; now: number }
  | { type: 'childSpeechStarted'; now: number }
  | { type: 'childSpeechStopped'; now: number }
  | { type: 'childTranscript'; now: number; text: string }
  | { type: 'externalSpeechStarted'; now: number }
  | { type: 'mute'; now: number }
  | { type: 'unmute'; now: number }
  | { type: 'talkSucceeded'; now: number }
  | { type: 'talkFailed'; now: number }
  | { type: 'autoIdentified'; now: number }
  | { type: 'sessionExpired'; now: number }
  | { type: 'stop'; now: number };

export type SessionLoopAction =
  | { type: 'talk'; state: SessionTalkState; childUtterance: string; childTurn: boolean }
  | { type: 'wait'; delayMs: number }
  | { type: 'pause' }
  | { type: 'end'; text: string };

export interface SessionLoopTransition {
  state: SessionLoopState;
  action: SessionLoopAction | null;
}

export function createSessionLoopState(): SessionLoopState {
  return {
    phase: 'idle',
    muted: false,
    childSpeaking: false,
    missedResponses: 0,
    talkFailures: 0,
    failureStartedAt: 0,
    startedAt: null,
    maxMs: SESSION_MAX_MS,
    waitStartedAt: null,
    waitRemainingMs: WAIT_MS,
    pendingTalk: null,
    finished: false,
  };
}

function unchanged(state: SessionLoopState): SessionLoopTransition {
  return { state, action: null };
}

function talk(state: SessionLoopState, talkState: SessionTalkState, childUtterance = '', childTurn = false): SessionLoopTransition {
  return {
    state: {
      ...state,
      phase: talkState === 'model' ? 'speaking' : talkState,
      childSpeaking: false,
      waitStartedAt: null,
      pendingTalk: talkState,
    },
    action: { type: 'talk', state: talkState, childUtterance, childTurn },
  };
}

function waiting(state: SessionLoopState, now: number, delayMs = WAIT_MS): SessionLoopTransition {
  return {
    state: {
      ...state,
      phase: 'waiting',
      childSpeaking: false,
      waitStartedAt: now,
      waitRemainingMs: delayMs,
      pendingTalk: null,
    },
    action: { type: 'wait', delayMs },
  };
}

function ending(state: SessionLoopState): SessionLoopTransition {
  return {
    state: {
      ...state,
      phase: 'idle',
      childSpeaking: false,
      waitStartedAt: null,
      pendingTalk: null,
      finished: true,
    },
    action: { type: 'end', text: SESSION_END_TEXT },
  };
}

export function transitionSessionLoop(state: SessionLoopState, event: SessionLoopEvent): SessionLoopTransition {
  if (event.type === 'stop') return { state: createSessionLoopState(), action: { type: 'pause' } };
  if (state.startedAt !== null && !state.finished && event.now - state.startedAt >= state.maxMs) return ending(state);
  if (state.finished) return unchanged(state);

  switch (event.type) {
    case 'start':
      if (state.startedAt !== null) return unchanged(state);
      return talk({
        ...createSessionLoopState(),
        startedAt: event.now,
        maxMs: Math.max(1, event.maxMs ?? SESSION_MAX_MS),
      }, 'model');
    case 'speechFinished':
      if (!['speaking', 'recast', 'next'].includes(state.phase) || state.muted) return unchanged(state);
      return waiting(state, event.now);
    case 'waitElapsed': {
      if (state.phase !== 'waiting' || state.muted || state.childSpeaking || state.waitStartedAt === null) return unchanged(state);
      const elapsed = event.now - state.waitStartedAt;
      if (elapsed < state.waitRemainingMs) {
        return { state, action: { type: 'wait', delayMs: state.waitRemainingMs - elapsed } };
      }
      if (state.missedResponses === 0) {
        return talk({ ...state, missedResponses: 1 }, 'recast');
      }
      return talk({ ...state, missedResponses: 0 }, 'next');
    }
    case 'childSpeechStarted':
      if (state.phase === 'idle' || state.muted) return unchanged(state);
      return {
        state: {
          ...state,
          phase: 'waiting',
          childSpeaking: true,
          missedResponses: 0,
          waitStartedAt: null,
          waitRemainingMs: WAIT_MS,
          pendingTalk: null,
        },
        action: { type: 'pause' },
      };
    case 'childSpeechStopped':
      if (!state.childSpeaking || state.muted) return unchanged(state);
      return waiting(state, event.now);
    case 'childTranscript': {
      const text = event.text.trim();
      if (!text || state.phase === 'idle' || state.muted) return unchanged(state);
      return talk({ ...state, missedResponses: 0 }, 'model', text, true);
    }
    case 'externalSpeechStarted':
      if (state.phase !== 'waiting' || state.muted) return unchanged(state);
      return {
        state: { ...state, phase: 'speaking', childSpeaking: false, waitStartedAt: null, pendingTalk: null },
        action: { type: 'pause' },
      };
    case 'mute': {
      if (state.muted || state.phase === 'idle') return unchanged(state);
      const remaining = state.phase === 'waiting' && state.waitStartedAt !== null
        ? Math.max(0, state.waitRemainingMs - (event.now - state.waitStartedAt))
        : state.waitRemainingMs;
      return {
        state: { ...state, muted: true, childSpeaking: false, waitStartedAt: null, waitRemainingMs: remaining },
        action: { type: 'pause' },
      };
    }
    case 'unmute': {
      if (!state.muted) return unchanged(state);
      const resumed = { ...state, muted: false };
      if (resumed.phase === 'waiting') return waiting(resumed, event.now, resumed.waitRemainingMs);
      if (resumed.pendingTalk) return talk(resumed, resumed.pendingTalk);
      return unchanged(resumed);
    }
    case 'talkSucceeded':
      return { state: { ...state, talkFailures: 0, failureStartedAt: 0 }, action: null };
    case 'talkFailed': {
      const talkFailures = state.talkFailures + 1;
      return {
        state: {
          ...state,
          talkFailures,
          failureStartedAt: talkFailures === MAX_TALK_FAILURES ? event.now : state.failureStartedAt,
        },
        action: null,
      };
    }
    case 'autoIdentified':
      if (state.talkFailures < MAX_TALK_FAILURES) return unchanged(state);
      return { state: { ...state, failureStartedAt: event.now }, action: null };
    case 'sessionExpired':
      return unchanged(state);
  }
}
