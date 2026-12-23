import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import { buildLessonPlan } from '../src/lib/lessonPlan.ts';
import { buildAssessmentResult, buildLearningReport } from '../src/lib/learningReport.ts';
import {
  runAssessmentAnalyst,
  runLearningAnalyst,
  validateAssessmentResult,
  validateLearningReport,
} from '../src/lib/analystAgents.ts';
import { clearAgentTaskLog, getAgentTaskLog } from '../src/lib/agentRuntime.ts';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const pkg = createBuiltinCoursePackage();

function seededLedger() {
  let ledger = emptyEvidenceLedger();
  const hit = (at, activityKey, targetId, independent = true) => {
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey, targetId,
      outcome: 'hit', independent, supported: !independent, revealed: false,
    }, new Date(at)).ledger;
  };
  hit('2026-12-18T01:00:00.000Z', 'unit-23-meals::l1::words-a', 'apple');
  hit('2026-12-18T02:00:00.000Z', 'unit-23-meals::l2::words-b', 'apple');
  hit('2026-12-19T01:00:00.000Z', 'unit-23-meals::l2::words-b', 'apple');
  hit('2026-12-18T01:00:00.000Z', 'unit-23-meals::l1::words-a', 'water');
  hit('2026-12-19T01:00:00.000Z', 'unit-23-meals::l2::words-b', 'water');
  ledger = appendEvidence(ledger, {
    kind: 'selection', context: 'guided_words', activityKey: 'unit-23-meals::l2::words-b', targetId: 'water',
    outcome: 'miss', independent: false, supported: false, revealed: false,
  }, new Date('2026-12-20T01:00:00.000Z')).ledger;
  return ledger;
}

const sessions = [
  { startedAt: '2026-12-19T01:00:00.000Z', durationMs: 300_000, turns: 3, childUtterances: 2 },
];

function sampleInput() {
  const ledger = seededLedger();
  const plan = buildLessonPlan({
    course: pkg,
    progress: createClassroomProgress(pkg),
    knowledgeStates: deriveKnowledgeStates(ledger),
    ageMonths: 23,
    nowMs: NOW.getTime(),
    sessionMinutes: 8,
  });
  return { ledger, sessions, nextLessonPlan: plan, now: NOW, windowDays: 7 };
}

test('V1.0 C 残余：Assessment 规则服务经统一 AgentTask/AgentResult，结果与纯函数一致且只读', () => {
  clearAgentTaskLog();
  const ledger = seededLedger();
  const before = JSON.stringify(ledger);
  const run = runAssessmentAnalyst({ ledger, now: NOW });
  assert.equal(JSON.stringify(ledger), before, '考核评估必须只读，不修改证据账本');
  assert.deepEqual(run.assessment, buildAssessmentResult(ledger, NOW));
  assert.equal(run.taskResult.role, 'assessment');
  assert.equal(run.taskResult.status, 'ok');
  assert.equal(run.taskResult.mode, 'rule');
  assert.equal(run.taskResult.attempts, 1);
  assert.equal(run.taskResult.fallbackUsed, false);
  assert.equal(run.taskResult.validation.ok, true);
  assert.equal(run.taskResult.validation.validator, 'assessment_result_v1');
  assert.deepEqual(run.taskResult.evidenceIds, ledger.events.map((event) => event.id));
  assert.ok(run.taskResult.sourceRefKeys.includes('evidence-ledger:local'));
  assert.ok(run.taskResult.durationMs >= 0);
  assert.equal(validateAssessmentResult(run.assessment).ok, true);
  assert.equal(validateAssessmentResult({ schemaVersion: 'broken' }).ok, false);

  const log = getAgentTaskLog();
  assert.equal(log.length, 1);
  assert.equal(log[0].role, 'assessment');
  assert.equal(log[0].action, 'build_assessment_result');
  assert.equal(log[0].status, 'ok');
  assert.equal(log[0].mode, 'rule');
  assert.equal('inputSummary' in log[0], false);
  assert.equal('output' in log[0], false);
  assert.equal(JSON.stringify(log[0]).includes('孩子原话'), false);
});

test('V1.0 C 残余：Learning Analyst 规则服务经评估→报告两次 AgentTask，结果与纯函数一致', () => {
  clearAgentTaskLog();
  const input = sampleInput();
  const before = JSON.stringify(input.ledger);
  const run = runLearningAnalyst(input);
  assert.equal(JSON.stringify(input.ledger), before, '学习分析必须只读，不修改证据账本');
  assert.deepEqual(run.assessment, buildAssessmentResult(input.ledger, NOW));
  assert.deepEqual(run.report, buildLearningReport(input));
  assert.equal(run.report.assessment.schemaVersion, 'yaya-assessment-v1');
  assert.deepEqual(run.taskResults.map((item) => item.role), ['assessment', 'learning_analyst']);
  assert.deepEqual(run.taskResults.map((item) => item.status), ['ok', 'ok']);
  assert.equal(run.taskResults[1].validation.validator, 'learning_report_v1');
  assert.equal(run.taskResults[1].attempts, 1);
  assert.equal(run.taskResults[1].mode, 'rule');
  assert.ok(run.taskResults[1].evidenceIds.length >= 3);
  assert.ok(run.taskResults[1].sourceRefKeys.includes('lesson-plan:next'));
  assert.equal(validateLearningReport(run.report).ok, true);
  assert.equal(validateLearningReport({ schemaVersion: 'broken' }).ok, false);

  const log = getAgentTaskLog();
  assert.deepEqual(log.map((entry) => entry.role), ['assessment', 'learning_analyst']);
  assert.deepEqual(log.map((entry) => entry.action), ['build_assessment_result', 'build_learning_report']);
  assert.equal(log[1].durationMs >= 0, true);
  // 日志只有摘要，不包含输入字符串/报告全文/输出文本。
  const serialized = JSON.stringify(log);
  assert.equal(serialized.includes('output'), false);
  assert.equal(serialized.includes('孩子原话'), false);
  assert.equal(serialized.includes('Apple'), false);
});

test('V1.0 C 残余：空账本仍走统一任务并保持既有空态；重复调用追加日志且不改输出', () => {
  clearAgentTaskLog();
  const empty = emptyEvidenceLedger();
  const first = runLearningAnalyst({ ledger: empty, sessions: [], now: NOW, windowDays: 7 });
  const second = runLearningAnalyst({ ledger: empty, sessions: [], now: NOW, windowDays: 7 });
  assert.deepEqual(first.report, second.report);
  assert.deepEqual(first.taskResults.map((item) => item.status), ['ok', 'ok']);
  assert.equal(first.report.period.evidenceCount, 0);
  assert.equal(first.report.assessment.counts.unknown, 0);
  const roles = getAgentTaskLog().map((entry) => entry.role);
  assert.deepEqual(roles, ['assessment', 'learning_analyst', 'assessment', 'learning_analyst']);
  for (const entry of getAgentTaskLog()) {
    assert.equal(entry.status, 'ok');
    assert.equal(entry.mode, 'rule');
    assert.equal(entry.sourceRefCount > 0, true);
  }
});

test('V1.0 C 残余：不传 now 时 assessment 与 report.assessment 共享同一次生成时间（不二次取时）', () => {
  clearAgentTaskLog();
  const run = runLearningAnalyst({ ledger: seededLedger(), sessions: [] });
  assert.equal(run.assessment.generatedAt, run.report.assessment.generatedAt);
  assert.equal(run.report.generatedAt, run.assessment.generatedAt);
  assert.deepEqual(run.assessment, run.report.assessment);
  assert.equal(run.taskResults[0].output.generatedAt, run.report.assessment.generatedAt);
  assert.equal(run.taskResults[1].output.assessment.generatedAt, run.report.assessment.generatedAt);
  assert.deepEqual(getAgentTaskLog().map((entry) => entry.role), ['assessment', 'learning_analyst']);
});
