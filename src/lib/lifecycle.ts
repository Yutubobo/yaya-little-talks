// 页面被挂起（切后台、锁屏、冻结）或采集链路失效时必须干净收尾；这里只做纯判断，副作用由 useRealtimeTutor 执行。

export type SuspendReason = 'screen-hidden' | 'microphone-muted' | 'microphone-ended' | 'connection-lost';

export const SUSPENDED_MESSAGE = '刚才屏幕关闭，会话已结束，点一下重新开始。';

export const SUSPEND_MESSAGES: Record<SuspendReason, string> = {
  'screen-hidden': SUSPENDED_MESSAGE,
  'microphone-muted': '麦克风被系统静音，会话已结束，点一下重新开始。',
  'microphone-ended': '麦克风已经断开，会话已结束，点一下重新开始。',
  'connection-lost': '实时连接中断了，会话已结束，点一下重新开始。',
};

export type LifecycleSignal =
  | { type: 'visibility'; hidden: boolean }
  | { type: 'pagehide' }
  | { type: 'freeze' }
  | { type: 'resume' }
  | { type: 'track'; event: 'mute' | 'unmute' | 'ended' }
  | { type: 'connection'; state: string };

export interface LifecycleState {
  sessionActive: boolean;
  hidden: boolean;
  pendingNotice: string | null;
}

export type LifecycleAction =
  | { type: 'end-session'; reason: SuspendReason; message: string; notify: boolean }
  | { type: 'notify'; message: string };

export interface LifecycleTransition {
  state: LifecycleState;
  action: LifecycleAction | null;
}

export function createLifecycleState(): LifecycleState {
  return { sessionActive: false, hidden: false, pendingNotice: null };
}

// 连接只在明确不可用时才算断；new / connecting 是正常建连过程。
const LOST_CONNECTION_STATES = new Set(['failed', 'disconnected', 'closed']);

function endSession(state: LifecycleState, reason: SuspendReason): LifecycleTransition {
  const message = SUSPEND_MESSAGES[reason];
  return {
    state: { ...state, sessionActive: false, pendingNotice: state.hidden ? message : null },
    action: { type: 'end-session', reason, message, notify: !state.hidden },
  };
}

function toHidden(state: LifecycleState): LifecycleTransition {
  const next = { ...state, hidden: true };
  if (!next.sessionActive) return { state: next, action: null };
  return endSession(next, 'screen-hidden');
}

// 回到前台只把挂起原因告诉家长，绝不重连：会话只能由家长点一下重新开始。
function toForeground(state: LifecycleState): LifecycleTransition {
  const next = { ...state, hidden: false };
  if (!next.pendingNotice) return { state: next, action: null };
  return { state: { ...next, pendingNotice: null }, action: { type: 'notify', message: next.pendingNotice } };
}

export function resolveLifecycleSignal(signal: LifecycleSignal, state: LifecycleState): LifecycleTransition {
  switch (signal.type) {
    case 'visibility':
      return signal.hidden ? toHidden(state) : toForeground(state);
    case 'pagehide':
    case 'freeze':
      return toHidden(state);
    case 'resume':
      return toForeground(state);
    case 'track':
      if (!state.sessionActive || signal.event === 'unmute') return { state, action: null };
      return endSession(state, signal.event === 'ended' ? 'microphone-ended' : 'microphone-muted');
    case 'connection':
      if (!state.sessionActive || !LOST_CONNECTION_STATES.has(signal.state)) return { state, action: null };
      return endSession(state, 'connection-lost');
  }
}

export interface TalkGateSnapshot {
  sessionActive: boolean;
  trackMuted: boolean;
  trackEnded: boolean;
  connectionState: string;
}

// 轨道静默、轨道已结束或连接不可用时不再发 /api/talk，避免后台空转。
export function canRequestTalk(snapshot: TalkGateSnapshot): boolean {
  return snapshot.sessionActive
    && !snapshot.trackMuted
    && !snapshot.trackEnded
    && snapshot.connectionState === 'connected';
}
