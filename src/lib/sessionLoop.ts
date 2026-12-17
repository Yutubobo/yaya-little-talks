import { assign, createActor, emit, enqueueActions, setup } from 'xstate';
import type { TalkState } from './types';
import {
  MAX_TALK_FAILURES,
  SESSION_END_TEXT,
  SESSION_END_TRANSLATION,
  SESSION_MAX_MS,
  SILENCE_MS,
  SILENT_ROUNDS_BEFORE_SILENCE,
  WAIT_AFTER_ACTION_MS,
  WAIT_AFTER_MODEL_MS,
  WAIT_AFTER_RECAST_MS,
} from './sessionLoopConstants.ts';

export {
  MAX_TALK_FAILURES,
  SESSION_END_TEXT,
  SESSION_END_TRANSLATION,
  SESSION_MAX_MS,
  SILENCE_MS,
  SILENT_ROUNDS_BEFORE_SILENCE,
  WAIT_AFTER_ACTION_MS,
  WAIT_AFTER_MODEL_MS,
  WAIT_AFTER_RECAST_MS,
};

// 示范后的第一级等待；分级等待的其余数值集中在 sessionLoopConstants.ts。
export const WAIT_MS = WAIT_AFTER_MODEL_MS;

export type SessionLoopPhase = 'idle' | 'speaking' | 'waiting' | 'silence';

// 状态机的精确状态：分级等待的每一级都是独立状态，phase 只给界面和 hook 用。
export type SessionLoopStage =
  | 'idle'
  | 'speaking'
  | 'childSpeaking'
  | 'waitAfterModel'
  | 'waitAfterAction'
  | 'waitAfterRecast'
  | 'silence';

export type SessionTalkState = Exclude<TalkState, 'wait'>;

export interface SessionLoopState {
  phase: SessionLoopPhase;
  stage: SessionLoopStage;
  muted: boolean;
  childSpeaking: boolean;
  // 连续多少轮（句卡）走完整个梯子都没有回应；孩子一出声就清零。
  missedResponses: number;
  talkFailures: number;
  failureStartedAt: number;
  startedAt: number | null;
  maxMs: number;
  waitStartedAt: number | null;
  waitRemainingMs: number;
  pendingTalk: SessionTalkState | null;
  finished: boolean;
  // 只听模式在分级等待初值上各加的停顿，默认 0，不改变原有节奏。
  pauseBonusMs: number;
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

export interface SessionLoopOptions {
  pauseBonusMs?: number;
}

export function createSessionLoopState(options: SessionLoopOptions = {}): SessionLoopState {
  const pauseBonusMs = Number.isFinite(options.pauseBonusMs) ? Math.max(0, Math.floor(options.pauseBonusMs as number)) : 0;
  return {
    phase: 'idle',
    stage: 'idle',
    muted: false,
    childSpeaking: false,
    missedResponses: 0,
    talkFailures: 0,
    failureStartedAt: 0,
    startedAt: null,
    maxMs: SESSION_MAX_MS,
    waitStartedAt: null,
    waitRemainingMs: WAIT_MS + pauseBonusMs,
    pendingTalk: null,
    finished: false,
    pauseBonusMs,
  };
}

function phaseOf(stage: SessionLoopStage): SessionLoopPhase {
  if (stage === 'speaking') return 'speaking';
  if (stage === 'silence') return 'silence';
  if (stage === 'idle') return 'idle';
  return 'waiting';
}

// 分级等待：示范 → 轻提示 → 重述 → 换句，两轮都没有回应就留白，留白之后收尾。
const sessionLoopMachine = setup({
  types: {
    context: {} as SessionLoopState,
    events: {} as SessionLoopEvent,
    emitted: {} as { type: 'loopAction'; action: SessionLoopAction },
  },
  guards: {
    notStarted: ({ context }) => context.startedAt === null && !context.finished,
    notFinished: ({ context }) => !context.finished,
    notMuted: ({ context }) => !context.muted,
    isMuted: ({ context }) => context.muted,
    canInterrupt: ({ context }) => context.startedAt !== null && !context.finished && !context.muted,
    canMute: ({ context }) => context.startedAt !== null && !context.finished && !context.muted,
    hasPendingTalk: ({ context }) => context.muted && context.pendingTalk !== null,
    lastTalkWasAction: ({ context }) => !context.muted && context.pendingTalk === 'action',
    lastTalkWasRecast: ({ context }) => !context.muted && context.pendingTalk === 'recast',
    sessionExpired: ({ context, event }) => context.startedAt !== null
      && !context.finished
      && event.now - context.startedAt >= context.maxMs,
    hasTranscript: ({ context, event }) => context.startedAt !== null
      && !context.finished
      && !context.muted
      && event.type === 'childTranscript'
      && event.text.trim() !== '',
    waitNotElapsed: ({ context, event }) => !context.muted
      && context.waitStartedAt !== null
      && event.now - context.waitStartedAt < context.waitRemainingMs,
    waitElapsed: ({ context, event }) => !context.muted
      && context.waitStartedAt !== null
      && event.now - context.waitStartedAt >= context.waitRemainingMs,
    silenceDue: ({ context, event }) => !context.muted
      && context.waitStartedAt !== null
      && event.now - context.waitStartedAt >= context.waitRemainingMs
      && context.missedResponses + 1 >= SILENT_ROUNDS_BEFORE_SILENCE,
    needsFailureStamp: ({ context }) => !context.finished && context.talkFailures >= MAX_TALK_FAILURES,
  },
  actions: {
    resetLoop: enqueueActions(({ context, enqueue }) => {
      enqueue.assign(createSessionLoopState({ pauseBonusMs: context.pauseBonusMs }));
      enqueue.emit({ type: 'loopAction', action: { type: 'pause' } });
    }),
    beginSession: enqueueActions(({ context, event, enqueue }) => {
      enqueue.assign({
        ...createSessionLoopState({ pauseBonusMs: context.pauseBonusMs }),
        startedAt: event.now,
        maxMs: Math.max(1, event.type === 'start' && event.maxMs !== undefined ? event.maxMs : SESSION_MAX_MS),
        pendingTalk: 'model',
      });
      enqueue.emit({ type: 'loopAction', action: { type: 'talk', state: 'model', childUtterance: '', childTurn: false } });
    }),
    beginWaitAfterModel: enqueueActions(({ context, event, enqueue }) => {
      const delayMs = WAIT_AFTER_MODEL_MS + context.pauseBonusMs;
      enqueue.assign({ waitStartedAt: event.now, waitRemainingMs: delayMs, pendingTalk: null, childSpeaking: false });
      enqueue.emit({ type: 'loopAction', action: { type: 'wait', delayMs } });
    }),
    beginWaitAfterAction: enqueueActions(({ context, event, enqueue }) => {
      const delayMs = WAIT_AFTER_ACTION_MS + context.pauseBonusMs;
      enqueue.assign({ waitStartedAt: event.now, waitRemainingMs: delayMs, pendingTalk: null, childSpeaking: false });
      enqueue.emit({ type: 'loopAction', action: { type: 'wait', delayMs } });
    }),
    beginWaitAfterRecast: enqueueActions(({ context, event, enqueue }) => {
      const delayMs = WAIT_AFTER_RECAST_MS + context.pauseBonusMs;
      enqueue.assign({ waitStartedAt: event.now, waitRemainingMs: delayMs, pendingTalk: null, childSpeaking: false });
      enqueue.emit({ type: 'loopAction', action: { type: 'wait', delayMs } });
    }),
    // 留白是状态机自己进入的静音状态：不朗读、不请求，只把时间留给孩子。
    beginSilence: enqueueActions(({ context, event, enqueue }) => {
      const delayMs = SILENCE_MS + context.pauseBonusMs;
      enqueue.assign({
        waitStartedAt: event.now,
        waitRemainingMs: delayMs,
        pendingTalk: null,
        childSpeaking: false,
        missedResponses: context.missedResponses + 1,
      });
      enqueue.emit({ type: 'loopAction', action: { type: 'wait', delayMs } });
    }),
    emitRemainingWait: emit(({ context, event }) => ({
      type: 'loopAction',
      action: { type: 'wait', delayMs: Math.max(0, context.waitRemainingMs - (event.now - (context.waitStartedAt ?? event.now))) },
    })),
    resumeWait: enqueueActions(({ context, event, enqueue }) => {
      enqueue.assign({ muted: false, waitStartedAt: event.now });
      enqueue.emit({ type: 'loopAction', action: { type: 'wait', delayMs: context.waitRemainingMs } });
    }),
    requestAction: enqueueActions(({ enqueue }) => {
      enqueue.assign({ waitStartedAt: null, pendingTalk: 'action' });
      enqueue.emit({ type: 'loopAction', action: { type: 'talk', state: 'action', childUtterance: '', childTurn: false } });
    }),
    requestRecast: enqueueActions(({ enqueue }) => {
      enqueue.assign({ waitStartedAt: null, pendingTalk: 'recast' });
      enqueue.emit({ type: 'loopAction', action: { type: 'talk', state: 'recast', childUtterance: '', childTurn: false } });
    }),
    requestNext: enqueueActions(({ context, enqueue }) => {
      enqueue.assign({ waitStartedAt: null, pendingTalk: 'next', missedResponses: context.missedResponses + 1 });
      enqueue.emit({ type: 'loopAction', action: { type: 'talk', state: 'next', childUtterance: '', childTurn: false } });
    }),
    finishSession: enqueueActions(({ enqueue }) => {
      enqueue.assign({ finished: true, childSpeaking: false, waitStartedAt: null, pendingTalk: null });
      enqueue.emit({ type: 'loopAction', action: { type: 'end', text: SESSION_END_TEXT } });
    }),
    // 孩子任何时候出声都立刻回到“接住”路径：等待计时作废，无回应轮数清零。
    pauseForChildSpeech: enqueueActions(({ context, enqueue }) => {
      enqueue.assign({
        childSpeaking: true,
        missedResponses: 0,
        waitStartedAt: null,
        waitRemainingMs: WAIT_AFTER_MODEL_MS + context.pauseBonusMs,
        pendingTalk: null,
      });
      enqueue.emit({ type: 'loopAction', action: { type: 'pause' } });
    }),
    answerChild: enqueueActions(({ event, enqueue }) => {
      enqueue.assign({ childSpeaking: false, missedResponses: 0, waitStartedAt: null, pendingTalk: 'model' });
      enqueue.emit({
        type: 'loopAction',
        action: { type: 'talk', state: 'model', childUtterance: event.type === 'childTranscript' ? event.text.trim() : '', childTurn: true },
      });
    }),
    pauseForExternalSpeech: enqueueActions(({ enqueue }) => {
      enqueue.assign({ childSpeaking: false, waitStartedAt: null, pendingTalk: null });
      enqueue.emit({ type: 'loopAction', action: { type: 'pause' } });
    }),
    muteLoop: enqueueActions(({ context, event, enqueue }) => {
      const remaining = context.waitStartedAt === null
        ? context.waitRemainingMs
        : Math.max(0, context.waitRemainingMs - (event.now - context.waitStartedAt));
      enqueue.assign({ muted: true, childSpeaking: false, waitStartedAt: null, waitRemainingMs: remaining });
      enqueue.emit({ type: 'loopAction', action: { type: 'pause' } });
    }),
    unmuteLoop: assign({ muted: false }),
    repeatPendingTalk: enqueueActions(({ context, enqueue }) => {
      enqueue.assign({ muted: false });
      enqueue.emit({ type: 'loopAction', action: { type: 'talk', state: context.pendingTalk as SessionTalkState, childUtterance: '', childTurn: false } });
    }),
    markTalkSucceeded: assign({ talkFailures: 0, failureStartedAt: 0 }),
    markTalkFailed: assign(({ context, event }) => {
      const talkFailures = context.talkFailures + 1;
      return { talkFailures, failureStartedAt: talkFailures === MAX_TALK_FAILURES ? event.now : context.failureStartedAt };
    }),
    markAutoIdentified: assign(({ event }) => ({ failureStartedAt: event.now })),
  },
}).createMachine({
  id: 'sessionLoop',
  context: createSessionLoopState(),
  initial: 'idle',
  on: {
    stop: { target: '.idle', actions: 'resetLoop' },
    sessionExpired: { guard: 'sessionExpired', target: '.idle', actions: 'finishSession' },
    childSpeechStarted: { guard: 'canInterrupt', target: '.childSpeaking', actions: 'pauseForChildSpeech' },
    childTranscript: { guard: 'hasTranscript', target: '.speaking', actions: 'answerChild' },
    mute: { guard: 'canMute', actions: 'muteLoop' },
    // 状态自己没接住的解除静音只清标志，不补动作（例如外部朗读期间静音）。
    unmute: { guard: 'isMuted', actions: 'unmuteLoop' },
    talkSucceeded: { guard: 'notFinished', actions: 'markTalkSucceeded' },
    talkFailed: { guard: 'notFinished', actions: 'markTalkFailed' },
    autoIdentified: { guard: 'needsFailureStamp', actions: 'markAutoIdentified' },
  },
  states: {
    idle: {
      on: {
        start: { guard: 'notStarted', target: 'speaking', actions: 'beginSession' },
      },
    },
    speaking: {
      on: {
        speechFinished: [
          { guard: 'lastTalkWasAction', target: 'waitAfterAction', actions: 'beginWaitAfterAction' },
          { guard: 'lastTalkWasRecast', target: 'waitAfterRecast', actions: 'beginWaitAfterRecast' },
          { guard: 'notMuted', target: 'waitAfterModel', actions: 'beginWaitAfterModel' },
        ],
        unmute: { guard: 'hasPendingTalk', actions: 'repeatPendingTalk' },
      },
    },
    childSpeaking: {
      on: {
        childSpeechStopped: { guard: 'notMuted', target: 'waitAfterModel', actions: 'beginWaitAfterModel' },
        externalSpeechStarted: { guard: 'notMuted', target: 'speaking', actions: 'pauseForExternalSpeech' },
        unmute: { guard: 'isMuted', target: 'waitAfterModel', actions: ['unmuteLoop', 'beginWaitAfterModel'] },
      },
    },
    waitAfterModel: {
      on: {
        waitElapsed: [
          { guard: 'waitNotElapsed', actions: 'emitRemainingWait' },
          { guard: 'waitElapsed', target: 'speaking', actions: 'requestAction' },
        ],
        externalSpeechStarted: { guard: 'notMuted', target: 'speaking', actions: 'pauseForExternalSpeech' },
        unmute: { guard: 'isMuted', actions: 'resumeWait' },
      },
    },
    waitAfterAction: {
      on: {
        waitElapsed: [
          { guard: 'waitNotElapsed', actions: 'emitRemainingWait' },
          { guard: 'waitElapsed', target: 'speaking', actions: 'requestRecast' },
        ],
        externalSpeechStarted: { guard: 'notMuted', target: 'speaking', actions: 'pauseForExternalSpeech' },
        unmute: { guard: 'isMuted', actions: 'resumeWait' },
      },
    },
    waitAfterRecast: {
      on: {
        waitElapsed: [
          { guard: 'waitNotElapsed', actions: 'emitRemainingWait' },
          { guard: 'silenceDue', target: 'silence', actions: 'beginSilence' },
          { guard: 'waitElapsed', target: 'speaking', actions: 'requestNext' },
        ],
        externalSpeechStarted: { guard: 'notMuted', target: 'speaking', actions: 'pauseForExternalSpeech' },
        unmute: { guard: 'isMuted', actions: 'resumeWait' },
      },
    },
    silence: {
      on: {
        waitElapsed: [
          { guard: 'waitNotElapsed', actions: 'emitRemainingWait' },
          { guard: 'waitElapsed', target: 'idle', actions: 'finishSession' },
        ],
        unmute: { guard: 'isMuted', actions: 'resumeWait' },
      },
    },
  },
});

// 纯函数适配层：对外仍然是 transitionSessionLoop(state, event)，内部每次事件都跑一遍状态机。
export function transitionSessionLoop(state: SessionLoopState, event: SessionLoopEvent): SessionLoopTransition {
  // 到期后任何事件都直接收尾（stop 除外），不必等定时器那一拍。
  const expired = event.type !== 'stop'
    && state.startedAt !== null
    && !state.finished
    && event.now - state.startedAt >= state.maxMs;
  let action: SessionLoopAction | null = null;
  const actor = createActor(sessionLoopMachine, {
    snapshot: sessionLoopMachine.resolveState({ value: state.stage, context: state }),
  });
  actor.on('loopAction', (emitted) => {
    action = emitted.action;
  });
  actor.start();
  actor.send(expired ? { type: 'sessionExpired', now: event.now } : event);
  const snapshot = actor.getSnapshot();
  actor.stop();
  const stage = snapshot.value as SessionLoopStage;
  return { state: { ...snapshot.context, stage, phase: phaseOf(stage) }, action };
}
