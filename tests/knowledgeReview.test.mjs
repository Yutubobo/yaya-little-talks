import test from 'node:test';
import assert from 'node:assert/strict';
import { State } from 'ts-fsrs';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveLearningEvents, evaluateKnowledgeStates } from '../src/lib/learningEvidence.ts';
import {
  KNOWLEDGE_REVIEW_VERSION,
  deriveDueKnowledgeReviews,
  deriveKnowledgeReviewMap,
  deriveKnowledgeReviews,
  isKnowledgeReviewDue,
  nextReviewAtForConcept,
} from '../src/lib/knowledgeReview.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE = '2026-12-19T01:00:00.000Z';

function comprehension(id, outcome, occurredAt = BASE, overrides = {}) {
  return {
    id,
    conceptId: 'word:apple',
    eventType: 'comprehension',
    outcome,
    confidence: outcome === 'success' ? 0.72 : outcome === 'partial' ? 0.5 : 0.3,
    source: 'game',
    contextId: 'unit-a::l1::words',
    occurredAt,
    schemaVersion: 1,
    ...overrides,
  };
}

function otherEvent(id, eventType, outcome, occurredAt = BASE, overrides = {}) {
  return { ...comprehension(id, outcome, occurredAt, overrides), eventType };
}

function intervalDays(review) {
  return (Date.parse(review.nextReviewAt) - Date.parse(review.lastReviewedAt)) / DAY_MS;
}

function selectionLedger(outcome, independent, supported) {
  const result = appendEvidence(emptyEvidenceLedger(), {
    kind: 'selection',
    context: 'guided_words',
    activityKey: 'unit-a::l1::words',
    targetId: 'apple',
    outcome,
    independent,
    supported,
    revealed: false,
  }, new Date(BASE));
  assert.ok(result, 'appendEvidence 应接受合法选择证据');
  return result.ledger;
}

test('没有任何 comprehension 证据就不排期；曝光、参与、表达、transfer 与 unknown 都不算', () => {
  assert.deepEqual(deriveKnowledgeReviews([]), []);
  assert.equal(nextReviewAtForConcept([], 'word:apple'), null);

  const noComprehension = [
    otherEvent('e-exposure', 'exposure', 'unknown', '2026-12-19T01:00:00.000Z'),
    otherEvent('e-participation', 'participation', 'success', '2026-12-19T01:01:00.000Z'),
    otherEvent('e-production', 'production', 'success', '2026-12-19T01:02:00.000Z'),
    otherEvent('e-transfer', 'transfer', 'success', '2026-12-20T01:00:00.000Z'),
    comprehension('e-unknown', 'unknown', '2026-12-20T02:00:00.000Z'),
  ];
  assert.deepEqual(deriveKnowledgeReviews(noComprehension), []);
  assert.equal(nextReviewAtForConcept(noComprehension, 'word:apple'), null);
  assert.equal(deriveKnowledgeReviewMap(noComprehension).size, 0);
  assert.deepEqual(deriveDueKnowledgeReviews(noComprehension, Date.parse('2030-01-01T00:00:00.000Z')), []);
});

test('comprehension 的 outcome 按固定评级映射：success=Good、partial=Hard、incorrect=Again，首评间隔不同', () => {
  const cases = [
    ['success', 'good', 3],
    ['partial', 'hard', 2],
    ['incorrect', 'again', 1],
  ];
  const gaps = [];
  for (const [outcome, label, days] of cases) {
    const events = [comprehension(`c-${outcome}`, outcome)];
    const [review] = deriveKnowledgeReviews(events);
    assert.equal(review.conceptId, 'word:apple');
    assert.equal(review.version, 'yaya-knowledge-review-v1');
    assert.equal(KNOWLEDGE_REVIEW_VERSION, 'yaya-knowledge-review-v1');
    assert.deepEqual(review.ratingSequence, [label]);
    assert.equal(review.reps, 1);
    assert.equal(review.lapses, 0);
    assert.equal(review.state, State.Review);
    assert.equal(review.lastReviewedAt, BASE);
    assert.equal(intervalDays(review), days);
    assert.equal(review.nextReviewAt, new Date(Date.parse(BASE) + days * DAY_MS).toISOString());
    assert.ok(review.stability > 0);
    assert.ok(review.difficulty > 0);
    assert.equal(nextReviewAtForConcept(events, 'word:apple'), review.nextReviewAt);
    assert.equal(nextReviewAtForConcept(events, 'word:other'), null);
    gaps.push(intervalDays(review));
  }
  assert.ok(gaps[0] > gaps[1] && gaps[1] > gaps[2], '成功 > 提示后 > 错误');
});

test('从真实证据账本派生：独立命中=Good、提示后命中=Hard、错误=Again，下一次间隔依次为 3/2/1 天', () => {
  const good = deriveKnowledgeReviews(deriveLearningEvents(selectionLedger('hit', true, false)))[0];
  const hard = deriveKnowledgeReviews(deriveLearningEvents(selectionLedger('hit', false, true)))[0];
  const again = deriveKnowledgeReviews(deriveLearningEvents(selectionLedger('miss', false, false)))[0];
  assert.equal(good.conceptId, 'word:apple');
  assert.deepEqual(good.ratingSequence, ['good']);
  assert.deepEqual(hard.ratingSequence, ['hard']);
  assert.deepEqual(again.ratingSequence, ['again']);
  assert.deepEqual([intervalDays(good), intervalDays(hard), intervalDays(again)], [3, 2, 1]);
});

test('曝光、参与、表达、transfer 和 unknown 理解都不改变既有复习卡', () => {
  const baseline = deriveKnowledgeReviews([comprehension('c-1', 'success')])[0];
  const noisy = [
    comprehension('c-1', 'success'),
    otherEvent('x-exposure', 'exposure', 'unknown', '2026-12-19T01:01:00.000Z'),
    otherEvent('x-participation', 'participation', 'success', '2026-12-19T01:02:00.000Z'),
    otherEvent('x-production', 'production', 'success', '2026-12-19T01:03:00.000Z'),
    otherEvent('x-transfer', 'transfer', 'success', '2026-12-19T01:04:00.000Z'),
    comprehension('x-unknown', 'unknown', '2026-12-19T01:05:00.000Z'),
  ];
  const reviews = deriveKnowledgeReviews(noisy);
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0], baseline);
  assert.equal(reviews[0].reps, 1, '只有 comprehension 事件计入重放');
  assert.deepEqual(reviews[0].ratingSequence, ['good']);
});

test('乱序和重复事件幂等且确定：按 conceptId + occurredAt + id 重放并只认一次事件 id', () => {
  const apple1 = comprehension('apple-1', 'success', '2026-12-19T01:00:00.000Z');
  const apple2 = comprehension('apple-2', 'incorrect', '2026-12-22T02:00:00.000Z');
  const apple3 = comprehension('apple-3', 'partial', '2026-12-23T02:00:00.000Z');
  const milk = comprehension('milk-1', 'success', '2026-12-19T02:00:00.000Z', { conceptId: 'word:milk' });
  const canonicalInput = [apple1, apple2, apple3, milk];
  const expected = deriveKnowledgeReviews(canonicalInput);
  assert.deepEqual(expected.map((review) => review.conceptId), ['word:apple', 'word:milk']);
  assert.deepEqual(expected[0].ratingSequence, ['good', 'again', 'hard']);
  assert.equal(expected[0].reps, 3);
  assert.equal(expected[0].lapses, 1);
  assert.equal(expected[0].lastReviewedAt, '2026-12-23T02:00:00.000Z');
  assert.deepEqual(expected[1].ratingSequence, ['good']);
  assert.equal(expected[1].lastReviewedAt, '2026-12-19T02:00:00.000Z');

  const shuffled = [milk, apple3, apple1, apple2];
  assert.deepEqual(deriveKnowledgeReviews(shuffled), expected, '乱序输入结果一致');
  const duplicated = [apple3, milk, apple1, apple2, ...shuffled, apple2, milk];
  assert.deepEqual(deriveKnowledgeReviews(duplicated), expected, '重复 id 不重复计数');
  assert.deepEqual(deriveKnowledgeReviews([...canonicalInput, ...canonicalInput]), expected, '整批重复仍幂等');
  assert.deepEqual(deriveKnowledgeReviews(canonicalInput), expected, '同一输入重复调用结果稳定');

  const snapshot = JSON.parse(JSON.stringify(duplicated));
  deriveKnowledgeReviews(duplicated);
  assert.deepEqual(duplicated, snapshot, '不修改输入数组及事件对象');
  assert.deepEqual(shuffled.map((event) => event.id), ['milk-1', 'apple-3', 'apple-1', 'apple-2'], '不原地排序输入');
});

test('同一概念同一时刻的理解事件按 id 排序重放，结果与输入顺序无关', () => {
  const at = '2026-12-19T01:00:00.000Z';
  const aAgain = comprehension('e-a', 'incorrect', at);
  const bGood = comprehension('e-b', 'success', at);
  const reviews = deriveKnowledgeReviews([bGood, aAgain]);
  assert.deepEqual(reviews[0].ratingSequence, ['again', 'good'], '同刻按 id：e-a 先于 e-b');
  assert.deepEqual(deriveKnowledgeReviews([aAgain, bGood]), reviews);

  // 交换同一时刻两个 id 对应的 outcome，证明 id 排序确实参与决定最终排期（不是按输入顺序）：
  const swapped = deriveKnowledgeReviews([
    comprehension('e-b', 'incorrect', at),
    comprehension('e-a', 'success', at),
  ]);
  assert.deepEqual(swapped[0].ratingSequence, ['good', 'again']);
  assert.notEqual(swapped[0].nextReviewAt, reviews[0].nextReviewAt);
});

test('带时区偏移的 occurredAt 按真实时间排序，输出统一为 UTC ISO', () => {
  const withOffset = [
    comprehension('e-offset', 'success', '2026-12-19T09:00:00+08:00'), // == 2026-12-19T01:00:00.000Z
    comprehension('e-utc', 'partial', '2026-12-19T02:00:00.000Z'),
  ];
  const [review] = deriveKnowledgeReviews(withOffset);
  assert.deepEqual(review.ratingSequence, ['good', 'hard']);
  assert.equal(review.lastReviewedAt, '2026-12-19T02:00:00.000Z');
  assert.deepEqual(deriveKnowledgeReviews(withOffset), deriveKnowledgeReviews([
    comprehension('e-offset', 'success', '2026-12-19T01:00:00.000Z'),
    comprehension('e-utc', 'partial', '2026-12-19T02:00:00.000Z'),
  ]));
});

test('复习卡只排节奏：派生排期不修改 KnowledgeState 的 status/mastery，FSRS state 也不代表掌握', () => {
  const events = [
    comprehension('apple-1', 'success', '2026-12-19T01:00:00.000Z', { conceptId: 'word:apple', confidence: 0.72 }),
    otherEvent('milk-1', 'exposure', 'unknown', '2026-12-19T01:00:00.000Z', { conceptId: 'word:milk' }),
    comprehension('milk-2', 'incorrect', '2026-12-19T01:01:00.000Z', { conceptId: 'word:milk', confidence: 0.3 }),
    comprehension('pear-1', 'success', '2026-12-18T01:00:00.000Z', { conceptId: 'word:pear', confidence: 0.72, contextId: 'unit-a::l1::words' }),
    comprehension('pear-2', 'success', '2026-12-18T02:00:00.000Z', { conceptId: 'word:pear', confidence: 0.72, contextId: 'unit-b::l2::words' }),
    comprehension('pear-3', 'success', '2026-12-19T01:00:00.000Z', { conceptId: 'word:pear', confidence: 0.72, contextId: 'unit-b::l2::words' }),
  ];
  const snapshot = JSON.parse(JSON.stringify(events));
  const statesBefore = evaluateKnowledgeStates(events);
  const reviews = deriveKnowledgeReviews(events);
  const statesAfter = evaluateKnowledgeStates(events);
  assert.deepEqual(statesAfter, statesBefore, '仅派生排期不应改变 KnowledgeState');
  assert.deepEqual(events, snapshot, '事件历史不可变');

  const states = new Map(statesAfter.map((state) => [state.conceptId, state]));
  const byConcept = new Map(reviews.map((review) => [review.conceptId, review]));
  assert.equal(states.get('word:apple').status, 'developing');
  assert.equal(states.get('word:apple').masteryEstimate, 0.2);
  assert.equal(states.get('word:milk').status, 'introduced');
  assert.equal(states.get('word:milk').masteryEstimate, 0);
  assert.equal(states.get('word:pear').status, 'likely_mastered');
  assert.ok(states.get('word:pear').masteryEstimate > states.get('word:apple').masteryEstimate);

  // 三个概念的 FSRS state 相同（当前配置下首评后均为 Review），但 KnowledgeState 分别是
  // developing / introduced / likely_mastered：FSRS state 不是 KnowledgeStatus，也不是掌握度。
  for (const review of reviews) assert.equal(review.state, State.Review);
  assert.deepEqual(byConcept.get('word:apple').ratingSequence, ['good']);
  assert.deepEqual(byConcept.get('word:milk').ratingSequence, ['again']);
  assert.deepEqual(byConcept.get('word:pear').ratingSequence, ['good', 'good', 'good']);
  for (const review of reviews) {
    assert.equal('status' in review, false);
    assert.equal('masteryEstimate' in review, false);
  }

  // 仅时间到达 nextReviewAt 不会改写任何知识状态；due 只是复习节奏信号。
  const appleReview = byConcept.get('word:apple');
  assert.equal(isKnowledgeReviewDue(appleReview, Date.parse(appleReview.nextReviewAt)), true);
  assert.deepEqual(evaluateKnowledgeStates(events), statesBefore);
});

test('到期后复习成功只追加 comprehension 证据：FSRS 不直接宣布掌握，KnowledgeState 仍按规则演进', () => {
  const events = [comprehension('a-1', 'success', '2026-12-19T01:00:00.000Z', { confidence: 0.72 })];
  const before = evaluateKnowledgeStates(events)[0];
  const firstReview = deriveKnowledgeReviews(events)[0];
  assert.equal(before.status, 'developing');
  assert.equal(before.masteryEstimate, 0.2);

  const reviewedEvents = [
    ...events,
    comprehension('a-2', 'success', firstReview.nextReviewAt, { confidence: 0.72 }),
  ];
  const after = evaluateKnowledgeStates(reviewedEvents)[0];
  assert.equal(after.comprehensionEvidenceCount, 2);
  assert.equal(after.status, 'developing', '两次成功仍在同一活动/上下文，不能升级为证据较充分');
  assert.ok(after.masteryEstimate > before.masteryEstimate && after.masteryEstimate < 0.5);

  const secondReview = deriveKnowledgeReviews(reviewedEvents)[0];
  assert.deepEqual(secondReview.ratingSequence, ['good', 'good']);
  assert.equal(secondReview.reps, 2);
  assert.ok(Date.parse(secondReview.nextReviewAt) > Date.parse(firstReview.nextReviewAt));
  assert.deepEqual(deriveKnowledgeReviews(events)[0], firstReview, '追加新证据不会回写旧排期计算');
});

test('isKnowledgeReviewDue：nextReviewAt <= nowMs 才到期，恰好相等为 true；缺失或无效时间一律 false', () => {
  const due = '2026-12-22T01:00:00.000Z';
  const dueMs = Date.parse(due);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: due }, dueMs - 1), false);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: due }, dueMs), true);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: due }, dueMs + 1), true);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: null }, dueMs), false);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: undefined }, dueMs), false);
  assert.equal(isKnowledgeReviewDue({}, dueMs), false);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: '' }, dueMs), false);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: 'not-a-date' }, dueMs), false);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: due }, Number.NaN), false);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: due }, Number.POSITIVE_INFINITY), false);
  assert.equal(isKnowledgeReviewDue({ nextReviewAt: due }, Number.NEGATIVE_INFINITY), false);

  const review = deriveKnowledgeReviews([comprehension('c-1', 'success')])[0];
  assert.equal(isKnowledgeReviewDue(review, Date.parse(review.nextReviewAt) - 1), false);
  assert.equal(isKnowledgeReviewDue(review, Date.parse(review.nextReviewAt)), true);
});

test('事件日期无效或字段不完整时安全跳过，有效理解仍正常排期', () => {
  const events = [
    comprehension('bad-1', 'success', 'not-a-date'),
    comprehension('bad-2', 'incorrect', ''),
    comprehension('bad-3', 'partial', '2026-13-40T99:99:99.000Z'),
    comprehension('bad-4', 'success', '2026-12-19T01:00:00.000Z', { conceptId: '' }),
    comprehension('bad-5', 'success', '2026-12-19T01:00:00.000Z', { id: '' }),
    comprehension('good-1', 'success', '2026-12-19T01:00:00.000Z'),
    comprehension('good-2', 'partial', '2026-12-20T01:00:00.000Z'),
  ];
  const reviews = deriveKnowledgeReviews(events);
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0].ratingSequence, ['good', 'hard']);
  assert.equal(reviews[0].reps, 2);
  assert.equal(reviews[0].lastReviewedAt, '2026-12-20T01:00:00.000Z');
  assert.equal(nextReviewAtForConcept(events, 'word:apple'), reviews[0].nextReviewAt);
  assert.equal(nextReviewAtForConcept(events, ''), null);

  const invalidOnly = [
    comprehension('only-bad', 'success', 'bad', { conceptId: 'word:banana' }),
    comprehension('only-bad-2', 'incorrect', '2026-99-99T00:00:00.000Z', { conceptId: 'word:banana' }),
  ];
  assert.deepEqual(deriveKnowledgeReviews(invalidOnly), []);
  assert.equal(nextReviewAtForConcept(invalidOnly, 'word:banana'), null);
});

test('deriveKnowledgeReviewMap 与 deriveDueKnowledgeReviews 方便集成查表和按到期时间优先取复习', () => {
  const events = [
    comprehension('apple-1', 'success', '2026-12-19T01:00:00.000Z', { conceptId: 'word:apple' }),
    comprehension('milk-1', 'incorrect', '2026-12-19T01:00:00.000Z', { conceptId: 'word:milk' }),
    comprehension('pear-1', 'partial', '2026-12-19T01:00:00.000Z', { conceptId: 'word:pear' }),
  ];
  const map = deriveKnowledgeReviewMap(events);
  assert.deepEqual([...map.keys()], ['word:apple', 'word:milk', 'word:pear']);
  assert.equal(map.get('word:apple').nextReviewAt, '2026-12-22T01:00:00.000Z');
  assert.equal(map.get('word:milk').nextReviewAt, '2026-12-20T01:00:00.000Z');
  assert.equal(map.get('word:pear').nextReviewAt, '2026-12-21T01:00:00.000Z');
  assert.equal(nextReviewAtForConcept(events, 'word:apple'), map.get('word:apple').nextReviewAt);
  assert.equal(map.has('word:grape'), false);
  assert.equal(nextReviewAtForConcept(events, 'word:grape'), null);

  const atPearDue = Date.parse('2026-12-21T01:00:00.000Z');
  assert.deepEqual(
    deriveDueKnowledgeReviews(events, atPearDue).map((review) => review.conceptId),
    ['word:milk', 'word:pear'],
  );
  assert.deepEqual(deriveDueKnowledgeReviews(events, Date.parse('2026-12-19T00:59:59.999Z')), []);
  assert.deepEqual(deriveDueKnowledgeReviews(events, Number.NaN), []);
});

test('极端未来/过去时间戳的安全跳过，不会让 FSRS 日期计算溢出或破坏同概念有效排期', () => {
  const safe = comprehension('safe', 'success', BASE);
  const extremeFuture = comprehension('extreme-future', 'success', '+275760-09-13T00:00:00.000Z');
  const extremePast = comprehension('extreme-past', 'success', '-271821-04-20T00:00:00.000Z');
  const reviews = deriveKnowledgeReviews([extremeFuture, safe, extremePast]);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].conceptId, 'word:apple');
  assert.equal(reviews[0].nextReviewAt, nextReviewAtForConcept([safe], 'word:apple'));
  assert.doesNotThrow(() => evaluateKnowledgeStates([extremeFuture, safe, extremePast]));
});
