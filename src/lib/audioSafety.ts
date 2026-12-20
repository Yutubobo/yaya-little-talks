import type { SafetySignal } from './safety.ts';

export interface AudioFrame {
  dbfs: number;
  voiceBandRatio: number;
  peakHz: number;
}

export interface AudioSafetyThresholds {
  loudDbfs: number;
  loudSustainMs: number;
  cryDbfs: number;
  cryVoiceBandRatio: number;
  cryMinHz: number;
  cryMaxHz: number;
  crySustainMs: number;
  cooldownMs: number;
  resetAfterGapMs: number;
}

// 声学阈值只是本机近似规则，需要在目标设备和真实客厅环境重新标定；不是哭声/吼叫的身份判断。
export const AUDIO_SAFETY_THRESHOLDS: AudioSafetyThresholds = {
  loudDbfs: -10,
  loudSustainMs: 1_100,
  cryDbfs: -21,
  cryVoiceBandRatio: 0.55,
  cryMinHz: 250,
  cryMaxHz: 1_200,
  crySustainMs: 2_400,
  cooldownMs: 30_000,
  resetAfterGapMs: 900,
};

export interface AudioSafetyState {
  loudStartedAt: number | null;
  loudPeakDbfs: number;
  cryStartedAt: number | null;
  cryPeakDbfs: number;
  cooldownUntilLoud: number;
  cooldownUntilCry: number;
  lastFrameAt: number | null;
}

export type AudioSafetySignal = Omit<SafetySignal, 'kind' | 'severity' | 'source'> & {
  kind: 'loud_sound' | 'possible_cry_like';
  severity: 'notice' | 'pause';
  source: 'local_audio';
};

export interface AudioSafetyResult {
  state: AudioSafetyState;
  signal: AudioSafetySignal | null;
}

export function createAudioSafetyState(): AudioSafetyState {
  return {
    loudStartedAt: null,
    loudPeakDbfs: -100,
    cryStartedAt: null,
    cryPeakDbfs: -100,
    cooldownUntilLoud: 0,
    cooldownUntilCry: 0,
    lastFrameAt: null,
  };
}

function resetWindow(state: AudioSafetyState): AudioSafetyState {
  return { ...state, loudStartedAt: null, loudPeakDbfs: -100, cryStartedAt: null, cryPeakDbfs: -100 };
}

function validFrame(frame: AudioFrame): boolean {
  return Number.isFinite(frame.dbfs) && Number.isFinite(frame.voiceBandRatio) && Number.isFinite(frame.peakHz)
    && frame.dbfs > -100 && frame.dbfs <= 0 && frame.voiceBandRatio >= 0 && frame.voiceBandRatio <= 1 && frame.peakHz >= 0 && frame.peakHz <= 24_000;
}

export function processAudioFrame(
  input: AudioSafetyState,
  frame: AudioFrame,
  nowMs: number,
  thresholds: AudioSafetyThresholds = AUDIO_SAFETY_THRESHOLDS,
): AudioSafetyResult {
  if (!Number.isFinite(nowMs)) return { state: input, signal: null };
  let state: AudioSafetyState = { ...input, lastFrameAt: nowMs };
  if (!validFrame(frame) || frame.dbfs < thresholds.cryDbfs) {
    return { state: resetWindow(state), signal: null };
  }
  if (input.lastFrameAt !== null && nowMs - input.lastFrameAt > thresholds.resetAfterGapMs) {
    state = resetWindow(state);
  }

  const cryLike = frame.dbfs >= thresholds.cryDbfs
    && frame.voiceBandRatio >= thresholds.cryVoiceBandRatio
    && frame.peakHz >= thresholds.cryMinHz
    && frame.peakHz <= thresholds.cryMaxHz;
  if (cryLike) {
    state.cryStartedAt = state.cryStartedAt ?? nowMs;
    state.cryPeakDbfs = Math.max(state.cryPeakDbfs, frame.dbfs);
  } else {
    state.cryStartedAt = null;
    state.cryPeakDbfs = -100;
  }

  if (frame.dbfs >= thresholds.loudDbfs) {
    state.loudStartedAt = state.loudStartedAt ?? nowMs;
    state.loudPeakDbfs = Math.max(state.loudPeakDbfs, frame.dbfs);
  } else {
    state.loudStartedAt = null;
    state.loudPeakDbfs = -100;
  }

  if (state.cryStartedAt !== null && nowMs - state.cryStartedAt >= thresholds.crySustainMs && nowMs >= state.cooldownUntilCry) {
    const durationMs = nowMs - state.cryStartedAt;
    const peakDbfs = Math.round(state.cryPeakDbfs * 10) / 10;
    const signal: AudioSafetySignal = { kind: 'possible_cry_like', severity: 'pause', source: 'local_audio', durationMs, peakDbfs };
    return {
      state: {
        ...resetWindow(state),
        cooldownUntilCry: nowMs + thresholds.cooldownMs,
        cooldownUntilLoud: nowMs + thresholds.cooldownMs,
      },
      signal,
    };
  }
  if (state.loudStartedAt !== null && nowMs - state.loudStartedAt >= thresholds.loudSustainMs && nowMs >= state.cooldownUntilLoud) {
    const durationMs = nowMs - state.loudStartedAt;
    const peakDbfs = Math.round(state.loudPeakDbfs * 10) / 10;
    const signal: AudioSafetySignal = { kind: 'loud_sound', severity: 'notice', source: 'local_audio', durationMs, peakDbfs };
    return {
      state: {
        ...resetWindow(state),
        cooldownUntilLoud: nowMs + thresholds.cooldownMs,
      },
      signal,
    };
  }
  return { state, signal: null };
}

export interface AudioAnalyserFrame {
  time: Float32Array<ArrayBuffer>;
  frequency: Float32Array<ArrayBuffer>;
  sampleRate: number;
}

// 计算本机声学帧：总体 dBFS、250–1200Hz 能量占比和该频段峰值。上传/存储都由上层禁止。
export function measureAudioFrame({ time, frequency, sampleRate }: AudioAnalyserFrame): AudioFrame {
  let sumSquares = 0;
  for (let index = 0; index < time.length; index += 1) sumSquares += time[index] * time[index];
  const rms = Math.sqrt(sumSquares / Math.max(1, time.length));
  const dbfs = rms > 0 ? Math.max(-100, Math.min(0, 20 * Math.log10(rms))) : -100;
  const binHz = sampleRate / Math.max(2, frequency.length * 2);
  let totalEnergy = 0;
  let voiceEnergy = 0;
  let peakHz = 0;
  let peakPower = -Infinity;
  for (let index = 1; index < frequency.length; index += 1) {
    const hz = index * binHz;
    if (hz < 80 || hz > 6_000) continue;
    const power = 10 ** (frequency[index] / 10);
    totalEnergy += power;
    if (hz >= 250 && hz <= 1_200) {
      voiceEnergy += power;
      if (power > peakPower) {
        peakPower = power;
        peakHz = hz;
      }
    }
  }
  return { dbfs, voiceBandRatio: totalEnergy > 0 ? voiceEnergy / totalEnergy : 0, peakHz };
}
