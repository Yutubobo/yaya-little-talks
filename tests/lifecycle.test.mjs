import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUSPENDED_MESSAGE,
  SUSPEND_MESSAGES,
  canRequestTalk,
  createLifecycleState,
  resolveLifecycleSignal,
} from '../src/lib/lifecycle.ts';

const active = () => ({ ...createLifecycleState(), sessionActive: true });

const liveGate = {
  sessionActive: true,
  trackMuted: false,
  trackEnded: false,
  connectionState: 'connected',
};

test('页面隐藏、pagehide、freeze 都产生结束会话动作，且不立刻打扰家长', () => {
  for (const signal of [{ type: 'visibility', hidden: true }, { type: 'pagehide' }, { type: 'freeze' }]) {
    const transition = resolveLifecycleSignal(signal, active());
    assert.deepEqual(transition.action, {
      type: 'end-session',
      reason: 'screen-hidden',
      message: SUSPENDED_MESSAGE,
      notify: false,
    });
    assert.equal(transition.state.sessionActive, false);
    assert.equal(transition.state.hidden, true);
    assert.equal(transition.state.pendingNotice, SUSPENDED_MESSAGE);
  }
});

test('回到前台只提醒家长，不会自动重连', () => {
  const suspended = resolveLifecycleSignal({ type: 'visibility', hidden: true }, active()).state;
  for (const signal of [{ type: 'visibility', hidden: false }, { type: 'resume' }]) {
    const transition = resolveLifecycleSignal(signal, suspended);
    assert.deepEqual(transition.action, { type: 'notify', message: SUSPENDED_MESSAGE });
    assert.equal(transition.state.sessionActive, false);
    assert.equal(transition.state.pendingNotice, null);
    assert.equal(transition.state.hidden, false);
    // 收尾之后再来一次挂起信号也不会重新拉起会话。
    const again = resolveLifecycleSignal({ type: 'visibility', hidden: true }, transition.state);
    assert.equal(again.action, null);
    assert.equal(again.state.sessionActive, false);
  }
});

test('没有会话时挂起或回到前台都不产生动作', () => {
  assert.equal(resolveLifecycleSignal({ type: 'visibility', hidden: true }, createLifecycleState()).action, null);
  assert.equal(resolveLifecycleSignal({ type: 'pagehide' }, createLifecycleState()).action, null);
  assert.equal(resolveLifecycleSignal({ type: 'resume' }, createLifecycleState()).action, null);
  assert.equal(resolveLifecycleSignal({ type: 'track', event: 'mute' }, createLifecycleState()).action, null);
  assert.equal(resolveLifecycleSignal({ type: 'connection', state: 'failed' }, createLifecycleState()).action, null);
});

test('麦克风轨道被系统静音或断开时结束会话，并挡住后续 talk 请求', () => {
  const muted = resolveLifecycleSignal({ type: 'track', event: 'mute' }, active());
  assert.deepEqual(muted.action, {
    type: 'end-session',
    reason: 'microphone-muted',
    message: SUSPEND_MESSAGES['microphone-muted'],
    notify: true,
  });
  assert.equal(muted.state.sessionActive, false);
  assert.equal(muted.state.pendingNotice, null);
  assert.equal(canRequestTalk({ ...liveGate, trackMuted: true }), false);

  const ended = resolveLifecycleSignal({ type: 'track', event: 'ended' }, active());
  assert.equal(ended.action?.type, 'end-session');
  assert.equal(ended.action?.reason, 'microphone-ended');
  assert.equal(canRequestTalk({ ...liveGate, trackEnded: true }), false);

  // 静音后即使恢复也不自动接着聊。
  const resumed = resolveLifecycleSignal({ type: 'track', event: 'unmute' }, muted.state);
  assert.equal(resumed.action, null);
  assert.equal(resumed.state.sessionActive, false);
});

test('挂起期间轨道或连接失效时，提醒留到回到前台再给', () => {
  const hidden = resolveLifecycleSignal({ type: 'visibility', hidden: true }, createLifecycleState()).state;
  const muted = resolveLifecycleSignal({ type: 'track', event: 'mute' }, { ...hidden, sessionActive: true });
  assert.equal(muted.action?.notify, false);
  assert.equal(muted.state.pendingNotice, SUSPEND_MESSAGES['microphone-muted']);
  const back = resolveLifecycleSignal({ type: 'visibility', hidden: false }, muted.state);
  assert.deepEqual(back.action, { type: 'notify', message: SUSPEND_MESSAGES['microphone-muted'] });
});

test('连接只在明确不可用时结束会话，建连过程不算断', () => {
  for (const state of ['new', 'connecting', 'connected']) {
    assert.equal(resolveLifecycleSignal({ type: 'connection', state }, active()).action, null);
  }
  for (const state of ['failed', 'disconnected', 'closed']) {
    const transition = resolveLifecycleSignal({ type: 'connection', state }, active());
    assert.equal(transition.action?.type, 'end-session');
    assert.equal(transition.action?.reason, 'connection-lost');
    assert.equal(transition.state.sessionActive, false);
    assert.equal(canRequestTalk({ ...liveGate, connectionState: state }), false);
  }
});

test('轨道正常且连接可用时才允许发 talk', () => {
  assert.equal(canRequestTalk(liveGate), true);
  assert.equal(canRequestTalk({ ...liveGate, sessionActive: false }), false);
});
