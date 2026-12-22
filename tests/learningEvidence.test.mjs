import test from 'node:test';
import assert from 'node:assert/strict';
import { appendEvidence, emptyEvidenceLedger, migrateEvidenceLedger } from '../src/lib/evidence.ts';
import {
  MASTERY_POLICY,
  conceptDisplayName,
  deriveKnowledgeStates,
  deriveLearningEvents,
  evaluateKnowledgeStates,
  knowledgeStatusLabel,
} from '../src/lib/learningEvidence.ts';
import { nextReviewAtForConcept } from '../src/lib/knowledgeReview.ts';

function append(ledger, draft, at) {
  const result = appendEvidence(ledger, draft, new Date(at));
  assert.ok(result);
  return result.ledger;
}

function guidedHit(ledger, at, activityKey, targetId = 'apple', independent = true) {
  return append(ledger, {
    kind: 'selection', context: 'guided_words', activityKey, targetId,
    outcome: 'hit', independent, supported: !independent, revealed: false,
  }, at);
}

test('曝光 1 次或 100 次都只停留在已接触，不产生理解成功证据', () => {
  let ledger = emptyEvidenceLedger();
  for (let index = 0; index < 100; index += 1) {
    ledger = append(ledger, { kind: 'exposure', context: 'guided_words', activityKey: 'unit-a::lesson-a::words-apple', targetId: 'apple' }, new Date(Date.UTC(2026, 11, 18, 0, 0, index)).toISOString());
  }
  const states = deriveKnowledgeStates(ledger);
  assert.equal(states.length, 1);
  assert.equal(states[0].conceptId, 'word:apple');
  assert.equal(states[0].status, 'introduced');
  assert.equal(states[0].comprehensionEvidenceCount, 0);
  assert.equal(states[0].masteryEstimate, 0);
  assert.equal(states[0].policyVersion, MASTERY_POLICY.version);
});

test('独立点对才会增加理解成功证据；提示后点对只算部分证据', () => {
  let ledger = emptyEvidenceLedger();
  ledger = guidedHit(ledger, '2026-12-19T01:00:00.000Z', 'unit-a::l1::words', 'apple', false);
  let states = deriveKnowledgeStates(ledger);
  assert.equal(states[0].status, 'developing');
  assert.equal(states[0].comprehensionEvidenceCount, 0);
  assert.equal(states[0].masteryEstimate, 0, '提示后的命中不增加成功证据分数');

  ledger = guidedHit(ledger, '2026-12-19T01:05:00.000Z', 'unit-a::l1::words', 'apple', true);
  states = deriveKnowledgeStates(ledger);
  assert.equal(states[0].comprehensionEvidenceCount, 1);
  assert.equal(states[0].status, 'developing');
  assert.ok(states[0].masteryEstimate > 0 && states[0].masteryEstimate < 0.5);
});

test('跨活动、跨日期积累三次独立理解后才成为证据较充分，错误后转为需要再复习', () => {
  let ledger = emptyEvidenceLedger();
  ledger = guidedHit(ledger, '2026-12-18T01:00:00.000Z', 'unit-a::l1::words-a', 'apple');
  ledger = guidedHit(ledger, '2026-12-18T02:00:00.000Z', 'unit-b::l2::words-b', 'apple');
  let states = deriveKnowledgeStates(ledger);
  assert.equal(states[0].status, 'developing', '同一天两个活动仍不足以宣布证据较充分');
  ledger = guidedHit(ledger, '2026-12-19T01:00:00.000Z', 'unit-b::l2::words-b', 'apple');
  states = deriveKnowledgeStates(ledger);
  assert.equal(states[0].status, 'likely_mastered');
  assert.equal(states[0].comprehensionEvidenceCount, 3);
  assert.equal(states[0].transferEvidenceCount, 1);
  const derivedEvents = deriveLearningEvents(ledger);
  const transferEvents = derivedEvents.filter((event) => event.conceptId === 'word:apple' && event.eventType === 'transfer');
  assert.equal(transferEvents.length, 1, '在第二个新活动/上下文独立成功时生成显式 transfer 事件');
  assert.equal(transferEvents[0].outcome, 'success');
  assert.ok(states[0].evidenceIds.includes(transferEvents[0].id));
  assert.equal(states[0].evidenceIds.length, states[0].evidenceCount);
  assert.ok(states[0].confidence >= 0.7);
  assert.equal(states[0].nextReviewAt, nextReviewAtForConcept(derivedEvents, 'word:apple'), 'FSRS 只提供 nextReviewAt 复习节奏，不改写上方掌握状态');
  assert.ok(states[0].nextReviewAt && Number.isFinite(Date.parse(states[0].nextReviewAt)));

  ledger = append(ledger, {
    kind: 'selection', context: 'guided_words', activityKey: 'unit-b::l2::words-b', targetId: 'apple',
    outcome: 'miss', independent: false, supported: false, revealed: false,
  }, '2026-12-19T01:05:00.000Z');
  states = deriveKnowledgeStates(ledger);
  assert.equal(states[0].status, 'needs_review');
  assert.equal(states[0].comprehensionEvidenceCount, 3, '一次没点中不清除历史成功证据');
});

test('证据截断先丢 exposure、保高信息证据：追加大量曝光不会抹掉 likely_mastered 与 FSRS nextReviewAt', () => {
  let ledger = emptyEvidenceLedger();
  ledger = guidedHit(ledger, '2026-12-18T01:00:00.000Z', 'unit-a::l1::words-a', 'apple');
  ledger = guidedHit(ledger, '2026-12-18T02:00:00.000Z', 'unit-b::l2::words-b', 'apple');
  ledger = guidedHit(ledger, '2026-12-19T01:00:00.000Z', 'unit-b::l2::words-b', 'apple');
  const before = deriveKnowledgeStates(ledger).find((state) => state.conceptId === 'word:apple');
  assert.equal(before.status, 'likely_mastered');
  assert.ok(before.nextReviewAt);
  const comprehensionBefore = before.comprehensionEvidenceCount;

  for (let index = 0; index < 800; index += 1) {
    ledger = append(ledger, {
      kind: 'exposure', context: 'guided_words', activityKey: 'unit-b::l2::words-b', targetId: 'apple',
    }, new Date(Date.UTC(2026, 11, 20, 0, 0, index)).toISOString());
  }
  assert.ok(ledger.events.length <= 900, '核心 600 + 曝光 200 + 发声 100 分开计数，总上限 900');
  const exposureCount = ledger.events.filter((event) => event.kind === 'exposure').length;
  assert.ok(exposureCount <= 200, '低信息 exposure 最多保留 200 条');
  assert.equal(ledger.events.filter((event) => event.kind === 'selection').length, 3, '三条理解证据必须都保留');

  const after = deriveKnowledgeStates(ledger).find((state) => state.conceptId === 'word:apple');
  assert.ok(after);
  assert.equal(after.status, 'likely_mastered', '追加 exposure 不得把证据较充分降级为已接触');
  assert.equal(after.comprehensionEvidenceCount, comprehensionBefore);
  assert.equal(after.nextReviewAt, before.nextReviewAt, 'FSRS 排期必须保持');
  assert.equal(after.masteryEstimate, before.masteryEstimate);

  // 重新载入（migrateEvidenceLedger）同样走压缩，不能重新截尾抹证据。
  const migrated = migrateEvidenceLedger(JSON.stringify(ledger));
  assert.deepEqual(migrated.events.map((event) => event.id), ledger.events.map((event) => event.id));
  assert.equal(deriveKnowledgeStates(migrated).find((state) => state.conceptId === 'word:apple').status, 'likely_mastered');
});

test('V1.0 B1a 发声参与信号另有 100 上限：700 条 vocalization 不能挤掉 selection/KnowledgeState', () => {
  let ledger = emptyEvidenceLedger();
  ledger = guidedHit(ledger, '2026-12-18T01:00:00.000Z', 'unit-a::l1::words-a', 'apple');
  ledger = guidedHit(ledger, '2026-12-18T02:00:00.000Z', 'unit-b::l2::words-b', 'apple');
  ledger = guidedHit(ledger, '2026-12-19T01:00:00.000Z', 'unit-b::l2::words-b', 'apple');
  const before = deriveKnowledgeStates(ledger).find((state) => state.conceptId === 'word:apple');
  assert.equal(before.status, 'likely_mastered');
  for (let index = 0; index < 700; index += 1) {
    ledger = append(ledger, { kind: 'vocalization', context: 'live', activityKey: 'unit-b::l2::live' }, new Date(Date.UTC(2026, 11, 20, 1, 0, index)).toISOString());
  }
  assert.equal(ledger.events.filter((event) => event.kind === 'selection').length, 3, '3 条理解证据不能被 vocalization 挤掉');
  assert.equal(ledger.events.filter((event) => event.kind === 'vocalization').length, 100, 'vocalization 独立上限 100');
  assert.ok(ledger.events.length <= 900);
  const after = deriveKnowledgeStates(ledger).find((state) => state.conceptId === 'word:apple');
  assert.equal(after.status, 'likely_mastered');
  assert.equal(after.nextReviewAt, before.nextReviewAt);
});

test('ASR 文字命中只作为低置信候选表达，不能单独升到证据较充分', () => {
  let ledger = emptyEvidenceLedger();
  for (const [index, at] of ['2026-12-18T01:00:00.000Z', '2026-12-18T02:00:00.000Z', '2026-12-19T01:00:00.000Z'].entries()) {
    ledger = append(ledger, {
      kind: 'speech_target', context: 'live', activityKey: `unit-a::l1::live-${index}`, targetId: 'meal-more-milk', match: 'target_phrase_heard',
    }, at);
  }
  const states = deriveKnowledgeStates(ledger);
  assert.equal(states[0].conceptId, 'sentence:meal-more-milk');
  assert.equal(states[0].status, 'developing');
  assert.equal(states[0].comprehensionEvidenceCount, 0);
  assert.equal(states[0].productionEvidenceCount, 3);
  const events = deriveLearningEvents(ledger);
  assert.ok(events.every((event) => event.eventType !== 'production' || event.confidence <= 0.55));
});

test('不同概念互相隔离，重复的学习事件 ID 幂等且原始转写不会进入事件', () => {
  let ledger = emptyEvidenceLedger();
  ledger = guidedHit(ledger, '2026-12-19T01:00:00.000Z', 'unit-a::l1::words', 'apple');
  ledger = append(ledger, { kind: 'exposure', context: 'guided_words', activityKey: 'unit-a::l1::words', targetId: 'milk' }, '2026-12-19T01:01:00.000Z');
  ledger = append(ledger, { kind: 'speech_target', context: 'live', activityKey: 'unit-a::l1::live', targetId: 's1', match: 'other_speech', transcript: 'raw secret transcript' }, '2026-12-19T01:02:00.000Z');
  const states = deriveKnowledgeStates(ledger);
  assert.deepEqual(states.map((state) => [state.conceptId, state.status]), [
    ['word:apple', 'developing'],
    ['sentence:s1', 'unknown'],
    ['word:milk', 'introduced'],
  ]);
  const events = deriveLearningEvents(ledger);
  assert.equal(JSON.stringify(events).includes('raw secret transcript'), false);
  assert.deepEqual(evaluateKnowledgeStates([...events, ...events]), states);
  assert.equal(conceptDisplayName('word:apple'), 'apple');
  assert.equal(knowledgeStatusLabel('likely_mastered'), '证据较充分');
});
