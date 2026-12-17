import { SESSION_MOVES, type SessionMove } from './sessions.ts';
import type { TalkResult } from './types.ts';

// 老服务端只回 state，按 state 推回 move；用 Map 避免原型上的键被当成合法状态。
const MOVES_BY_STATE = new Map<string, SessionMove>([
  ['model', 'model'],
  ['action', 'action'],
  ['wait', 'wait'],
  ['recast', 'recast'],
  ['next', 'next'],
]);

export function resolveTalkMove(value: { move?: unknown; state?: unknown }): SessionMove | null {
  if (value.move !== undefined && value.move !== null) {
    return typeof value.move === 'string' && (SESSION_MOVES as readonly string[]).includes(value.move) ? value.move as SessionMove : null;
  }
  return typeof value.state === 'string' ? MOVES_BY_STATE.get(value.state) ?? null : null;
}

export function isTalkResult(value: unknown): value is TalkResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<TalkResult>;
  if (typeof result.en !== 'string' || typeof result.zh !== 'string') return false;
  const move = resolveTalkMove(result);
  if (!move) return false;
  // wait / end 不朗读，允许没有文本；其余动作必须有一句英文。
  return move === 'wait' || move === 'end' ? true : Boolean(result.en.trim());
}

export type TalkOutcome =
  | { kind: 'speak'; move: SessionMove; text: string }
  | { kind: 'wait'; move: 'wait' }
  | { kind: 'end'; move: 'end' };

// wait 只更新会话状态、不出声；end 走收尾流程；其余动作照旧朗读 en。
export function talkOutcome(result: TalkResult): TalkOutcome {
  const move = resolveTalkMove(result) ?? 'next';
  if (move === 'wait') return { kind: 'wait', move };
  if (move === 'end') return { kind: 'end', move };
  return { kind: 'speak', move, text: result.en };
}
