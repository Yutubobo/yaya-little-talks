import type { SessionPhase } from './types';

export const AUTO_IDENTIFY_AFTER_MS = 120_000;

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
