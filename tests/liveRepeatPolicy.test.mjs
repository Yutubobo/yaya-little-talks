import test from 'node:test';
import assert from 'node:assert/strict';
import { canRepeatLiveSentence } from '../src/lib/liveRepeat.ts';

const base = {
  activeKind: 'live_dialogue',
  activeDecisionId: 'td-live-1',
  activeActivityKey: 'unit-live',
  liveActivityKey: 'unit-live',
  adviceStrategyId: 'repeat_same_prompt',
  adviceActivityKey: 'unit-live',
  realtimeActive: true,
  hasLastSentence: true,
  usedDecisionId: null,
};

test('A-2b-4d live repeat 资格守卫：必须当前 live decision+live activity+advice 一致+未重说；guided/绘本越界必须拒绝', () => {
  assert.equal(canRepeatLiveSentence(base), true);
  // verifier28 阻断：导学 active 时 realtime 仍 active、旧 live 句卡仍在 → 必须拒绝。
  assert.equal(canRepeatLiveSentence({ ...base, activeKind: 'guided_words', activeDecisionId: 'td-guided', activeActivityKey: 'unit-guided' }), false, 'guided_words active 不得执行 live repeat');
  assert.equal(canRepeatLiveSentence({ ...base, activeKind: 'guided_reading' }), false, 'guided_reading active 不得执行 live repeat');
  assert.equal(canRepeatLiveSentence({ ...base, activeKind: 'guided_words', activeActivityKey: 'unit-live', adviceActivityKey: 'unit-live' }), false, '即使 activityKey 巧合相同也不是 live');
  assert.equal(canRepeatLiveSentence({ ...base, activeKind: null, activeDecisionId: null, activeActivityKey: null }), false, '无 active decision（导学关闭后）不得执行');
  // 活动/advice 不一致（旧 live 句卡 + 新 live/guided 建议）。
  assert.equal(canRepeatLiveSentence({ ...base, activeActivityKey: 'unit-other', adviceActivityKey: 'unit-other', liveActivityKey: 'unit-live' }), false, 'active activity 与 live 当前活动不一致');
  assert.equal(canRepeatLiveSentence({ ...base, liveActivityKey: 'unit-other' }), false, 'liveActivityRef 不一致');
  assert.equal(canRepeatLiveSentence({ ...base, adviceActivityKey: 'unit-other' }), false, 'advice 活动不一致');
  assert.equal(canRepeatLiveSentence({ ...base, adviceStrategyId: 'pause_and_resume' }), false, '非 repeat_same_prompt 建议不得显示/执行');
  assert.equal(canRepeatLiveSentence({ ...base, adviceStrategyId: null }), false);
  assert.equal(canRepeatLiveSentence({ ...base, adviceActivityKey: null }), false, 'advice 无 activityKey 保守拒绝');
  assert.equal(canRepeatLiveSentence({ ...base, realtimeActive: false }), false, 'live 已结束不执行');
  assert.equal(canRepeatLiveSentence({ ...base, hasLastSentence: false }), false, '无上次句卡不执行');
  assert.equal(canRepeatLiveSentence({ ...base, usedDecisionId: 'td-live-1' }), false, '同一 decision 已重说过不得再次');
  assert.equal(canRepeatLiveSentence({ ...base, usedDecisionId: 'td-live-old' }), true, '旧 decision 的 used 不阻塞新 live decision');
  assert.equal(canRepeatLiveSentence({ ...base, activeDecisionId: null }), false);
  assert.equal(canRepeatLiveSentence({ ...base, activeActivityKey: null }), false);
});
