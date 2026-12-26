import test from 'node:test';
import assert from 'node:assert/strict';
import { appendEvidence, emptyEvidenceLedger, evidenceSummary } from '../src/lib/evidence.ts';
import { buildLearningReport } from '../src/lib/learningReport.ts';
import { buildParentReportV2, PARENT_REPORT_V2_POLICY_VERSION } from '../src/lib/parentReportV2.ts';

const NOW = new Date('2026-12-26T12:00:00.000Z');

function append(ledger, draft, at) {
  return appendEvidence(ledger, draft, new Date(at)).ledger;
}

function speechLedger() {
  let ledger = emptyEvidenceLedger();
  ledger = append(ledger, {
    kind: 'speech_target', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk', match: 'target_phrase_heard',
  }, '2026-12-25T01:00:00.000Z');
  ledger = append(ledger, {
    kind: 'speech_target', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk', match: 'partial_target',
  }, '2026-12-25T01:01:00.000Z');
  ledger = append(ledger, {
    kind: 'speech_target', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk', match: 'other_speech',
  }, '2026-12-25T01:02:00.000Z');
  ledger = append(ledger, {
    kind: 'exposure', context: 'live', activityKey: 'unit-23-meals::l1::live', targetId: 'meal-more-milk',
  }, '2026-12-25T01:03:00.000Z');
  return ledger;
}

function session() {
  return { startedAt: '2026-12-25T01:00:00.000Z', durationMs: 300_000, turns: 4, childUtterances: 3 };
}

test('parent report V2 turns existing speech_target counts into honest read-aloud clues without pronunciation or mastery claims', () => {
  const ledger = speechLedger();
  const report = buildLearningReport({ ledger, sessions: [session()], now: NOW });
  const evidence = evidenceSummary(ledger);
  const before = JSON.stringify({ report, evidence });
  const digest = buildParentReportV2({ report, evidence, generatedAt: NOW });

  assert.equal(digest.schemaVersion, 'yaya-parent-report-v2');
  assert.equal(digest.policyVersion, PARENT_REPORT_V2_POLICY_VERSION);
  assert.equal(digest.generatedAt, NOW.toISOString());
  assert.equal(digest.windowDays, 7);
  assert.equal(digest.providerCalls, 0);
  assert.equal(digest.readOnly, true);
  assert.equal(digest.writesMastery, false);
  assert.equal(digest.readAloud.samples, 3);
  assert.equal(digest.readAloud.targetPhraseHeard, 1);
  assert.equal(digest.readAloud.partialTarget, 1);
  assert.equal(digest.readAloud.otherSpeech, 1);
  assert.equal(digest.readAloud.hasClues, true);
  assert.match(digest.readAloud.summary, /共 3 次目标句转写线索/);
  assert.match(digest.readAloud.summary, /1 次包含目标文字、1 次部分匹配、1 次其他语音/);
  assert.match(digest.readAloud.summary, /不等于发音标准或已经掌握/);
  assert.match(digest.readAloud.summary, /不应当作说错/);
  assert.match(digest.readAloud.caveat, /不是发音\/音素\/声调评估/);
  assert.equal(digest.period.sessionCount, 1);
  assert.equal(digest.period.sessionMinutes, 5);
  assert.equal(digest.period.activeDays, 1);
  assert.equal(digest.period.vocalizationCount, 0);
  assert.equal(digest.expressionClues.length, 1);
  assert.equal(digest.expressionClues[0].conceptId, 'sentence:meal-more-milk');
  assert.equal(digest.expressionClues[0].productionEvidenceCount, 1, 'KnowledgeState counts successful text-match production clues only');
  assert.ok(digest.expressionClues[0].evidenceIds.length > 0);
  assert.ok(digest.parentTips.some((tip) => tip.includes('不贴“会说/不会说”标签')));
  assert.ok(digest.parentTips.some((tip) => tip.includes('不把未命中当失败')));
  assert.ok(digest.parentTips.every((tip) => !tip.includes('必须跟读')));
  assert.ok(digest.caveats.some((line) => line.includes('不调用模型')));
  assert.ok(digest.caveats.some((line) => line.includes('不修改 LearningEvidence/FSRS/Mastery')));
  for (const field of ['transcript', 'utterance', 'audio', 'rawText']) {
    assert.equal(field in digest, false);
  }
  assert.equal(JSON.stringify({ report, evidence }), before, 'must not mutate source report/evidence');
  assert.deepEqual(buildParentReportV2({ report, evidence, generatedAt: NOW }), digest);
  assert.ok(digest.evidenceIds.every((id) => report.assessment.evidenceIds.includes(id)));
});

test('parent report V2 leaves speech feedback empty and non-judgmental when there are no speech clues', () => {
  const empty = emptyEvidenceLedger();
  const report = buildLearningReport({ ledger: empty, sessions: [], now: NOW });
  const digest = buildParentReportV2({ report, evidence: evidenceSummary(empty), generatedAt: NOW });
  assert.equal(digest.readAloud.samples, 0);
  assert.equal(digest.readAloud.targetPhraseHeard, 0);
  assert.equal(digest.readAloud.partialTarget, 0);
  assert.equal(digest.readAloud.otherSpeech, 0);
  assert.equal(digest.readAloud.hasClues, false);
  assert.match(digest.readAloud.summary, /没有记录不等于不会说/);
  assert.ok(digest.parentTips.some((tip) => tip.includes('不要求重复或跟读')));
  assert.deepEqual(digest.expressionClues, []);
  assert.deepEqual(digest.reviewFocus, []);
  assert.equal(digest.nextStep, null);
  assert.deepEqual(digest.evidenceIds, []);
  assert.deepEqual(digest.statusCounts, { unknown: 0, introduced: 0, developing: 0, likely_mastered: 0, needs_review: 0 });
  assert.match(digest.caveats.join(' '), /没有证据时留白/);
});

test('parent report V2 surfaces only bounded review focus and the first existing next step without writing anything', () => {
  const ledger = speechLedger();
  const base = buildLearningReport({ ledger, sessions: [session()], now: NOW });
  const concept = base.assessment.concepts[0];
  const report = {
    ...base,
    assessment: { ...base.assessment, evidenceIds: Array.from({ length: 100 }, (_, index) => `evidence-${index}`) },
    reviews: [
      { conceptId: concept.conceptId, label: concept.label, nextReviewAt: '2026-12-25T01:00:00.000Z', due: true, evidenceIds: concept.evidenceIds },
      { conceptId: 'sentence:other-1', label: 'Other one', nextReviewAt: '2026-12-27T01:00:00.000Z', due: false, evidenceIds: ['x'] },
      { conceptId: 'sentence:other-2', label: 'Other two', nextReviewAt: '2026-12-28T01:00:00.000Z', due: false, evidenceIds: [] },
      { conceptId: 'sentence:ignored', label: 'Ignored', nextReviewAt: '2026-12-29T01:00:00.000Z', due: false, evidenceIds: [] },
    ],
    nextSteps: [
      { order: 1, stepId: 's1', title: '短复习活动', activityKey: 'a1', reason: '先复习', conceptIds: ['sentence:meal-more-milk'], expectedEvidence: ['exposure'], readiness: 'start_now' },
      { order: 2, stepId: 's2', title: '不应展示', activityKey: 'a2', reason: '后续', conceptIds: [], expectedEvidence: [], readiness: 'after_previous_step' },
    ],
  };
  const digest = buildParentReportV2({ report, evidence: evidenceSummary(ledger), generatedAt: NOW });
  assert.equal(digest.reviewFocus.length, 3);
  assert.equal(digest.reviewFocus[0].due, true);
  assert.equal(digest.reviewFocus[0].conceptId, concept.conceptId);
  assert.equal(digest.reviewFocus[0].evidenceCount, concept.evidenceCount);
  assert.equal(digest.reviewFocus[2].evidenceCount, 0);
  assert.deepEqual(digest.nextStep, { title: '短复习活动', reason: '先复习', expectedEvidence: ['exposure'] });
  assert.ok(digest.parentTips.some((tip) => tip.includes('先做一次短复习')));
  assert.ok(digest.parentTips.some((tip) => tip.includes('当前建议的下一步：短复习活动')));
  assert.equal(digest.evidenceIds.length, 80);
  assert.equal(new Set(digest.evidenceIds).size, 80);
  assert.equal(digest.readOnly, true);
  assert.equal(digest.writesMastery, false);
  assert.equal(digest.providerCalls, 0);
});
