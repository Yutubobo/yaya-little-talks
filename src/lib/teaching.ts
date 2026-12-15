import type { SessionPhase } from './types';

export const AUTO_IDENTIFY_AFTER_MS = 120_000;
export const AUTO_IDENTIFY_TALK_FAILURES = 3;

export interface InactivitySnapshot {
  active: boolean;
  muted: boolean;
  cameraEnabled: boolean;
  identifying: boolean;
  phase: SessionPhase;
  lastChildSpeechAt: number;
  now: number;
}

export function shouldAutoIdentify(state: InactivitySnapshot) {
  return state.active
    && !state.muted
    && state.cameraEnabled
    && !state.identifying
    && state.phase === 'listening'
    && state.lastChildSpeechAt > 0
    && state.now - state.lastChildSpeechAt >= AUTO_IDENTIFY_AFTER_MS;
}

export interface LoopFailureSnapshot extends Omit<InactivitySnapshot, 'lastChildSpeechAt'> {
  loopFailureCount: number;
  loopFailedAt: number;
}

export function shouldAutoIdentifyAfterLoopFailures(state: LoopFailureSnapshot) {
  return state.loopFailureCount >= AUTO_IDENTIFY_TALK_FAILURES
    && shouldAutoIdentify({ ...state, lastChildSpeechAt: state.loopFailedAt });
}
