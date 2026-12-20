import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_SAFETY_THRESHOLDS,
  createAudioSafetyState,
  measureAudioFrame,
  processAudioFrame,
} from '../src/lib/audioSafety.ts';

function feed(frames, initial = createAudioSafetyState(), thresholds = AUDIO_SAFETY_THRESHOLDS) {
  let state = initial;
  const signals = [];
  for (const { at, ...frame } of frames) {
    const result = processAudioFrame(state, frame, at, thresholds);
    state = result.state;
    if (result.signal) signals.push(result.signal);
  }
  return { state, signals };
}

test('持续大声超过阈值才提醒；短促大声不会触发，且只建议通知不自动暂停', () => {
  const loud = { dbfs: -5, voiceBandRatio: 0.2, peakHz: 900 };
  const short = feed([0, 300, 600, 900].map((at) => ({ at, ...loud })));
  assert.equal(short.signals.length, 0);
  const sustained = feed([0, 300, 600, 900, 1200, 1500].map((at) => ({ at, ...loud })));
  assert.equal(sustained.signals.length, 1);
  assert.equal(sustained.signals[0].kind, 'loud_sound');
  assert.equal(sustained.signals[0].severity, 'notice');
  assert.equal(sustained.signals[0].durationMs, 1200);
  assert.equal(sustained.signals[0].peakDbfs, -5);
});

test('持续中低音量、人声频段能量与峰值频率同时满足才产生疑似哭闹信号', () => {
  const cry = { dbfs: -15, voiceBandRatio: 0.7, peakHz: 520 };
  const frames = Array.from({ length: 10 }, (_, index) => ({ at: index * 300, ...cry }));
  const result = feed(frames);
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].kind, 'possible_cry_like');
  assert.equal(result.signals[0].severity, 'pause');
  assert.equal(result.signals[0].durationMs, 2400);
  assert.equal(result.signals[0].source, 'local_audio');

  const highPitch = feed(frames.map((frame) => ({ ...frame, peakHz: 2000 })));
  assert.equal(highPitch.signals.length, 0, '高音但不在婴儿哭声近似频段不会触发');
  const noisy = feed(frames.map((frame) => ({ ...frame, voiceBandRatio: 0.2 })));
  assert.equal(noisy.signals.length, 0, '宽频噪声不会仅因大声被当成哭闹样声音');
});

test('冷却窗口抑制重复报警，冷却后可重新检测；采样中断会重置持续计时', () => {
  const cry = { dbfs: -15, voiceBandRatio: 0.7, peakHz: 520 };
  const first = Array.from({ length: 10 }, (_, index) => ({ at: index * 300, ...cry }));
  let result = feed(first);
  assert.equal(result.signals.length, 1);
  const repeat = Array.from({ length: 10 }, (_, index) => ({ at: 5000 + index * 300, ...cry }));
  result = feed(repeat, result.state);
  assert.equal(result.signals.length, 0);
  const later = Array.from({ length: 10 }, (_, index) => ({ at: 34_000 + index * 300, ...cry }));
  result = feed(later, result.state);
  assert.equal(result.signals.length, 1, '冷却结束后仍能检测新的持续事件');

  const gap = feed([{ at: 0, ...cry }, { at: 300, ...cry }, { at: 1800, ...cry }, { at: 2100, ...cry }]);
  assert.equal(gap.signals.length, 0);
  assert.equal(gap.state.cryStartedAt, 1800);
});

test('时域 RMS 转 dBFS、频段能量占比和峰值频率按本机分析计算', () => {
  const time = new Float32Array(1024).fill(0.5);
  const frequency = new Float32Array(512).fill(-100);
  const binHz = 48_000 / 1024;
  frequency[Math.round(500 / binHz)] = -20;
  const frame = measureAudioFrame({ time, frequency, sampleRate: 48_000 });
  assert.ok(Math.abs(frame.dbfs - 20 * Math.log10(0.5)) < 0.001);
  assert.ok(frame.peakHz >= 450 && frame.peakHz <= 550);
  assert.ok(frame.voiceBandRatio > 0.9);
  const quiet = measureAudioFrame({ time: new Float32Array(1024), frequency, sampleRate: 48_000 });
  assert.equal(quiet.dbfs, -100);
});
