import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEACHING_STRATEGIES,
  TEACHING_STRATEGIES_VERSION,
  getTeachingStrategy,
  isSupportedReplanStrategy,
  strategiesSupportingActivity,
  strategyExpectedEvidence,
  supportedStrategiesForTrigger,
} from '../src/lib/teachingStrategies.ts';
import {
  SESSION_REPLAN_VERSION,
  evaluateSessionReplan,
} from '../src/lib/sessionReplan.ts';

const CURRENT_ORCHESTRATOR_STRATEGIES = [
  'time-budget-finish', 'no-eligible-activity', 'mode-unavailable',
  'review-needs', 'review-due', 'review-all-experienced',
  'introduce-live', 'extend-live',
  'guided-word-introduce', 'guided-word-practice', 'guided-word-consolidate', 'guided-reading',
];

test('策略注册表：所有现有 orchestrator strategyId 均在册、ID 唯一、fallback 合法、活动/证据通道一致', () => {
  assert.equal(TEACHING_STRATEGIES_VERSION, 'yaya-teaching-strategies-v1');
  const ids = TEACHING_STRATEGIES.map((strategy) => strategy.strategyId);
  assert.equal(new Set(ids).size, ids.length, 'strategyId 不得重复');
  for (const strategyId of CURRENT_ORCHESTRATOR_STRATEGIES) {
    const strategy = getTeachingStrategy(strategyId);
    assert.ok(strategy, `现有策略 ${strategyId} 必须登记`);
    assert.equal(strategy.supported, true, `现有策略 ${strategyId} 应标记 supported`);
  }
  for (const strategy of TEACHING_STRATEGIES) {
    if (strategy.fallbackStrategyId !== null) {
      assert.ok(getTeachingStrategy(strategy.fallbackStrategyId), `${strategy.strategyId} fallback 必须存在`);
    }
    assert.ok(Number.isInteger(strategy.maxRepeats) && strategy.maxRepeats >= 0);
    assert.ok(strategy.label.trim().length > 0);
    assert.ok(strategy.description.trim().length > 0);
    for (const activityType of strategy.activityTypes) {
      const evidence = strategy.expectedEvidence[activityType] || [];
      for (const kind of evidence) {
        if (activityType === 'live_dialogue') {
          assert.ok(['exposure', 'production'].includes(kind), `live 不应期待 ${kind}`);
        } else {
          assert.ok(['exposure', 'participation', 'comprehension', 'transfer'].includes(kind), `${activityType} 不应期待 ${kind}`);
        }
      }
    }
  }
  assert.equal(getTeachingStrategy('not-a-strategy'), null);
  assert.equal(getTeachingStrategy('review-reading'), null, '未接入的幽灵策略不得登记为 supported');
  assert.equal(getTeachingStrategy(null), null);
});

test('策略注册表：supported 过滤与 expectedEvidence/activityTypes 保持真实通道；planned 策略不能进入重规划候选', () => {
  assert.deepEqual(strategyExpectedEvidence('show_visual_example', 'guided_words'), ['comprehension']);
  assert.deepEqual(strategyExpectedEvidence('show_visual_example', 'live_dialogue'), []);
  assert.deepEqual(strategyExpectedEvidence('repeat_same_prompt', 'live_dialogue'), ['production']);
  assert.deepEqual(strategyExpectedEvidence('repeat_same_prompt', 'guided_words'), ['comprehension']);
  assert.deepEqual(strategyExpectedEvidence('pause_and_resume', 'guided_words'), []);
  assert.deepEqual(strategyExpectedEvidence('does-not-exist', 'guided_words'), []);

  const guided = strategiesSupportingActivity('guided_words').map((strategy) => strategy.strategyId);
  assert.ok(guided.includes('guided-word-practice'));
  assert.ok(!guided.includes('introduce-live'));
  assert.ok(!supportedStrategiesForTrigger('silence', 'guided_words').some((strategy) => strategy.strategyId === 'switch_to_pointing'));
  assert.ok(!supportedStrategiesForTrigger('incomplete', 'guided_words').some((strategy) => strategy.strategyId === 'guided_choice_2_options'));
  assert.equal(isSupportedReplanStrategy('shorten_sentence', 'incomplete', 'live_dialogue'), false, 'shorten_sentence 仍是计划项');
  assert.equal(isSupportedReplanStrategy('repeat_same_prompt', 'incomplete', 'live_dialogue'), true);
  assert.equal(isSupportedReplanStrategy('repeat_same_prompt', 'incomplete', null), true);
  assert.equal(isSupportedReplanStrategy('show_visual_example', 'incomplete', 'live_dialogue'), false);
  assert.equal(isSupportedReplanStrategy('show_visual_example', 'incomplete', 'guided_words'), true);
});

test('重规划：无信号/已完成/中断/时间不足/家长/网络等优先级正确且不宣布掌握', () => {
  const noSignal = evaluateSessionReplan({});
  assert.equal(noSignal.version, SESSION_REPLAN_VERSION);
  assert.equal(noSignal.action, 'continue');
  assert.equal(noSignal.strategyId, null);
  assert.deepEqual(noSignal.reasonCodes, ['no_signal']);
  assert.equal(noSignal.modelSelectable, false);
  assert.match(noSignal.rationale, /保持当前计划继续/);

  const finish = evaluateSessionReplan({
    remainingMs: 45_000,
    lastOutcome: { status: 'incomplete' },
    consecutiveSilences: 5,
  });
  assert.equal(finish.action, 'finish');
  assert.equal(finish.strategyId, 'time-budget-finish');
  assert.deepEqual(finish.reasonCodes, ['time_budget']);
  assert.equal(evaluateSessionReplan({ remainingMs: 60_000 }).action, 'finish', '恰好剩余 60 秒按不足 1 分钟收尾');
  assert.equal(evaluateSessionReplan({ remainingMs: 60_001 }).action, 'continue', '超过 60 秒不提前收尾');

  for (const [key, code] of [['parentPaused', 'parent_pause'], ['parentSkipped', 'parent_skip'], ['networkError', 'network_error']]) {
    const paused = evaluateSessionReplan({ [key]: true, lastOutcome: { status: 'incomplete' } });
    assert.equal(paused.action, 'pause');
    assert.equal(paused.strategyId, 'pause_and_resume');
    assert.deepEqual(paused.reasonCodes, [code]);
    assert.equal(paused.modelSelectable, false);
  }

  const interrupted = evaluateSessionReplan({ lastOutcome: { status: 'interrupted' }, activityTitle: '听词点图' });
  assert.equal(interrupted.action, 'pause');
  assert.equal(interrupted.strategyId, 'pause_and_resume');
  assert.match(interrupted.rationale, /不把中断当作已掌握/);

  const completed = evaluateSessionReplan({ lastOutcome: { status: 'completed' }, activityTitle: '听词点图' });
  assert.equal(completed.action, 'continue');
  assert.equal(completed.strategyId, null);
  assert.deepEqual(completed.reasonCodes, ['completed']);
  assert.match(completed.rationale, /一次完成不等于长期掌握/);

  const hits = evaluateSessionReplan({ consecutiveHits: 2 });
  assert.equal(hits.action, 'continue');
  assert.deepEqual(hits.reasonCodes, ['consecutive_hits']);
  assert.match(hits.rationale, /不直接宣布掌握/);
});

test('重规划：guided incomplete/连续未命中给出 show_visual_example + repeat_same_prompt 合法候选与重复预算', () => {
  const guided = evaluateSessionReplan({
    lastOutcome: { status: 'incomplete' },
    activityType: 'guided_words',
    activityTitle: '听词点图',
  });
  assert.equal(guided.action, 'change_strategy');
  assert.equal(guided.strategyId, 'show_visual_example');
  assert.equal(guided.strategyLabel, '给出可视化示范');
  assert.deepEqual(guided.candidateStrategyIds, ['show_visual_example', 'repeat_same_prompt']);
  assert.equal(guided.modelSelectable, true);
  assert.deepEqual(guided.reasonCodes, ['incomplete']);
  assert.match(guided.rationale, /不冒充独立理解|也不宣布掌握/);
  assert.ok(!guided.candidateStrategyIds.includes('guided_choice_2_options'), '未实现策略不得成为候选');

  const usedVisualOnce = evaluateSessionReplan({
    consecutiveMisses: 2,
    activityType: 'guided_words',
    activityTitle: '听词点图',
    repeatCounts: { show_visual_example: 1 },
  });
  assert.equal(usedVisualOnce.strategyId, 'repeat_same_prompt');
  assert.deepEqual(usedVisualOnce.candidateStrategyIds, ['repeat_same_prompt']);
  assert.equal(usedVisualOnce.modelSelectable, false);

  const exhausted = evaluateSessionReplan({
    consecutiveMisses: 2,
    activityType: 'guided_words',
    repeatCounts: { show_visual_example: 1, repeat_same_prompt: 1 },
  });
  assert.equal(exhausted.action, 'pause');
  assert.equal(exhausted.strategyId, 'pause_and_resume');
  assert.deepEqual(exhausted.reasonCodes, ['incomplete_budget_exhausted']);
  assert.equal(exhausted.modelSelectable, false);

  // live 的 shorten_sentence 尚未实现：只能给 repeat_same_prompt，不冒充缩短句子。
  const live = evaluateSessionReplan({
    lastOutcome: { status: 'incomplete' },
    activityType: 'live_dialogue',
    activityTitle: '实时对话',
  });
  assert.equal(live.strategyId, 'repeat_same_prompt');
  assert.deepEqual(live.candidateStrategyIds, ['repeat_same_prompt']);
  assert.equal(live.modelSelectable, false);
  assert.ok(!live.candidateStrategyIds.includes('shorten_sentence'));

  // 活动类型未知时不能把 guided-only 的 show_visual_example 当成通用候选。
  const unknownType = evaluateSessionReplan({ lastOutcome: { status: 'incomplete' } });
  assert.equal(unknownType.strategyId, 'repeat_same_prompt');
  assert.deepEqual(unknownType.candidateStrategyIds, ['repeat_same_prompt']);
  assert.equal(unknownType.modelSelectable, false);
});

test('重规划：连续沉默/talk 失败优先于未达标；按 maxRepeats 收窄候选并最终暂停', () => {
  const silence = evaluateSessionReplan({
    consecutiveSilences: 2,
    activityType: 'guided_words',
    lastOutcome: { status: 'incomplete' },
  });
  assert.equal(silence.action, 'change_strategy');
  assert.equal(silence.strategyId, 'repeat_same_prompt');
  assert.deepEqual(silence.reasonCodes, ['silence']);
  assert.match(silence.rationale, /不推断孩子不配合|不强迫继续/);
  assert.deepEqual(silence.candidateStrategyIds, ['repeat_same_prompt']);

  const talkFailure = evaluateSessionReplan({
    talkFailures: 2,
    activityType: 'live_dialogue',
  });
  assert.equal(talkFailure.strategyId, 'repeat_same_prompt');
  assert.deepEqual(talkFailure.reasonCodes, ['talk_failure']);
  assert.match(talkFailure.rationale, /不假装模型已经成功回应/);

  const talkExhausted = evaluateSessionReplan({
    talkFailures: 3,
    activityType: 'live_dialogue',
    repeatCounts: { repeat_same_prompt: 1 },
  });
  assert.equal(talkExhausted.action, 'pause');
  assert.deepEqual(talkExhausted.reasonCodes, ['talk_failure_budget_exhausted']);
  assert.equal(talkExhausted.strategyId, 'pause_and_resume');

  const silenceExhausted = evaluateSessionReplan({
    consecutiveSilences: 3,
    activityType: 'guided_words',
    repeatCounts: { repeat_same_prompt: 1 },
  });
  assert.equal(silenceExhausted.action, 'pause');
  assert.deepEqual(silenceExhausted.reasonCodes, ['silence_budget_exhausted']);
});

test('重规划：纯函数/确定性/坏输入安全，不修改 repeatCounts', () => {
  const input = {
    lastOutcome: { status: 'incomplete' },
    activityType: 'guided_words',
    activityTitle: '听词点图',
    consecutiveMisses: 2,
    repeatCounts: { show_visual_example: 0, repeat_same_prompt: 0 },
  };
  const frozen = JSON.stringify(input);
  const a = evaluateSessionReplan(input);
  const b = evaluateSessionReplan(input);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(input), frozen);

  const bad = evaluateSessionReplan({
    remainingMs: Number.NaN,
    consecutiveMisses: -3,
    consecutiveSilences: Number.POSITIVE_INFINITY,
    talkFailures: 'x',
    repeatCounts: { show_visual_example: -9, repeat_same_prompt: Number.NaN },
    lastOutcome: { status: 'bogus' },
  });
  assert.equal(bad.action, 'continue');
  assert.equal(bad.strategyId, null);
  assert.deepEqual(evaluateSessionReplan(null), evaluateSessionReplan({}));
  assert.deepEqual(evaluateSessionReplan(undefined).reasonCodes, ['no_signal']);
});
