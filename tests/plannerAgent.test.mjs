import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import { proposeTeachingCandidates } from '../src/lib/teachingOrchestrator.ts';
import { createClassroomProgress } from '../src/lib/classroom.ts';
import { fallbackTeachingChoice } from '../src/lib/teachingChoice.ts';
import { runPlannerTeachingChoice, validateTeachingChoiceOutcome } from '../src/lib/plannerAgent.ts';
import { clearAgentTaskLog, getAgentTaskLog } from '../src/lib/agentRuntime.ts';

const pkg = createBuiltinCoursePackage();
const refs = flattenCourseActivities(pkg);
const milkRef = refs.find((ref) => ref.activity.type === 'guided_words' && ref.activity.targets.some((target) => target.optionId === 'milk'));
const toyRef = refs.find((ref) => ref.activity.type === 'guided_words' && ref.activity.targets.some((target) => target.optionId === 'toy'));

function guidedCandidates() {
  let ledger = emptyEvidenceLedger();
  for (const [ref, targetId, time] of [[milkRef, 'milk', '08:00'], [toyRef, 'toy', '08:10']]) {
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: ref.key, targetId,
      outcome: 'hit', independent: true, supported: false, revealed: false,
    }, new Date(`2026-12-19T${time}:00.000Z`)).ledger;
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: ref.key, targetId,
      outcome: 'miss', independent: false, supported: false, revealed: false,
    }, new Date(`2026-12-19T${time}:05.000Z`)).ledger;
  }
  return proposeTeachingCandidates({
    course: pkg,
    progress: createClassroomProgress(pkg),
    knowledgeStates: deriveKnowledgeStates(ledger),
    ageMonths: 23,
    requestedMode: 'guided_words',
  });
}

function options(candidates, fetchImpl, extra = {}) {
  return {
    candidates,
    courseContext: {
      source: 'builtin',
      packageId: pkg.id,
      revision: pkg.revision,
      activityKey: candidates[0].decision.activityKey,
    },
    ageMonths: 23,
    fetchImpl,
    ...extra,
  };
}

test('V1.0 C 残余：Learning Planner 受限模型选择走 learning_planner hybrid 任务（仅选候选白名单）', async () => {
  clearAgentTaskLog();
  const candidates = guidedCandidates();
  assert.ok(candidates.length >= 2, '测试夹具需要至少两个合法候选');
  const chosen = candidates[1];
  let body = null;
  const fetchImpl = async (url, init) => {
    assert.match(String(url), /\/teaching\/choose$/);
    body = JSON.parse(String(init.body));
    return Response.json({
      candidateId: chosen.candidateId,
      selectedBy: 'model',
      promptVersion: 'yaya-teaching-choice-prompt-v1',
      model: 'qwen-test-model',
    });
  };
  const run = await runPlannerTeachingChoice(options(candidates, fetchImpl));
  assert.equal(run.outcome.decision, chosen.decision);
  assert.equal(run.outcome.selection.mode, 'model');
  assert.equal(run.outcome.selection.chosenCandidateId, chosen.candidateId);
  assert.deepEqual(body.candidates.map((item) => item.candidateId), candidates.map((item) => item.candidateId));
  assert.equal('children' in body, false);
  assert.equal(run.task.role, 'learning_planner');
  assert.equal(run.task.action, 'choose_teaching_decision');
  assert.equal(run.task.allowModel, true);
  assert.equal(run.taskResult.status, 'ok');
  assert.equal(run.taskResult.mode, 'hybrid');
  assert.equal(run.taskResult.attempts, 1);
  assert.equal(run.taskResult.fallbackUsed, false);
  assert.equal(run.taskResult.validation.ok, true);
  assert.equal(run.taskResult.validation.validator, 'teaching_choice_outcome_v1');
  const log = getAgentTaskLog();
  assert.equal(log.length, 1);
  assert.equal(log[0].role, 'learning_planner');
  assert.equal(log[0].action, 'choose_teaching_decision');
  assert.equal(log[0].status, 'ok');
  assert.equal(log[0].mode, 'hybrid');
  assert.equal('inputSummary' in log[0], false);
  assert.equal('output' in log[0], false);
});

test('V1.0 C 残余：Planner 任务保留网络失败/非法响应回退 c1 与预算/来源约束', async () => {
  clearAgentTaskLog();
  const candidates = guidedCandidates();
  const first = candidates[0].candidateId;

  const network = await runPlannerTeachingChoice(options(candidates, async () => { throw new TypeError('network down'); }));
  assert.equal(network.outcome.selection.mode, 'fallback');
  assert.equal(network.outcome.selection.chosenCandidateId, first);
  assert.equal(network.outcome.selection.fallbackReason, 'network_error');
  assert.equal(network.outcome.decision, candidates[0].decision);
  assert.equal(network.taskResult.status, 'ok');
  assert.equal(network.taskResult.mode, 'hybrid');
  assert.equal(network.taskResult.fallbackUsed, false);

  const invalid = await runPlannerTeachingChoice(options(candidates, async () => Response.json({ candidateId: 'not-allowed', selectedBy: 'model' })));
  assert.equal(invalid.outcome.selection.mode, 'fallback');
  assert.equal(invalid.outcome.selection.fallbackReason, 'invalid_choice_response');
  assert.equal(invalid.outcome.selection.chosenCandidateId, first);

  const log = getAgentTaskLog();
  assert.deepEqual(log.map((entry) => entry.role), ['learning_planner', 'learning_planner']);
  assert.ok(log.every((entry) => entry.status === 'ok' && entry.mode === 'hybrid'));
  const timeout = await runPlannerTeachingChoice(options(candidates, async () => Response.json({ candidateId: first, selectedBy: 'model' }), { timeoutMs: 5000 }));
  assert.equal(timeout.task.budgetMs, 5500);
  assert.ok(timeout.task.sourceRefKeys.every((key) => key.startsWith('teaching-candidate:')));
  assert.equal(timeout.taskResult.output.decision, timeout.outcome.decision);
});

test('V1.0 C 残余：Planner 输出校验拒绝越权候选/错配 decision；规则 fallback 通过', () => {
  const candidates = guidedCandidates();
  const fallback = fallbackTeachingChoice(candidates, 'network_error');
  assert.equal(validateTeachingChoiceOutcome(fallback, candidates).ok, true);
  assert.equal(validateTeachingChoiceOutcome({ ...fallback, decision: candidates[1].decision }, candidates).ok, false);
  assert.equal(validateTeachingChoiceOutcome({
    decision: candidates[0].decision,
    selection: { mode: 'model', candidateIds: ['c1'], chosenCandidateId: candidates[0].candidateId },
  }, candidates).ok, false);
  assert.equal(validateTeachingChoiceOutcome({ decision: candidates[0].decision, selection: { mode: 'bogus', candidateIds: candidates.map((c) => c.candidateId), chosenCandidateId: candidates[0].candidateId } }, candidates).ok, false);
  assert.equal(validateTeachingChoiceOutcome(null, candidates).ok, false);
});

test('V1.0 C 残余：Planner 任务内部 30ms 超时由 AbortSignal 接管并回退 c1，不等待网络永不返回', async () => {
  clearAgentTaskLog();
  const candidates = guidedCandidates();
  let aborted = false;
  const fetchImpl = (_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => {
      aborted = true;
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  });
  const started = Date.now();
  const run = await runPlannerTeachingChoice(options(candidates, fetchImpl, { timeoutMs: 30 }));
  const elapsedMs = Date.now() - started;
  assert.equal(aborted, true);
  assert.ok(elapsedMs < 1000, `应快速回退，实际 ${elapsedMs}ms`);
  assert.equal(run.outcome.selection.mode, 'fallback');
  assert.equal(run.outcome.selection.fallbackReason, 'timeout');
  assert.equal(run.outcome.selection.chosenCandidateId, candidates[0].candidateId);
  assert.equal(run.taskResult.status, 'ok');
  assert.equal(run.taskResult.validation.ok, true);
});

test('V1.0 C 残余：fetch 忽略 abort 时由 runtime 1s 预算硬超时接管，status=fallback/rule/fallbackUsed=true', async () => {
  clearAgentTaskLog();
  const candidates = guidedCandidates();
  const fetchImpl = () => new Promise(() => {});
  const started = Date.now();
  const run = await runPlannerTeachingChoice(options(candidates, fetchImpl, { timeoutMs: 30 }));
  const elapsedMs = Date.now() - started;
  assert.ok(elapsedMs >= 900 && elapsedMs < 2000, `runtime 预算应约 1s 硬超时，实际 ${elapsedMs}ms`);
  assert.equal(run.task.budgetMs, 1000);
  assert.equal(run.taskResult.status, 'fallback');
  assert.equal(run.taskResult.mode, 'rule');
  assert.equal(run.taskResult.fallbackUsed, true);
  assert.equal(run.taskResult.errorCode, 'timeout');
  assert.equal(run.taskResult.attempts, 1);
  assert.equal(run.taskResult.validation.ok, true);
  assert.equal(run.outcome.selection.mode, 'fallback');
  assert.equal(run.outcome.selection.chosenCandidateId, candidates[0].candidateId);
  assert.equal(run.outcome.selection.fallbackReason, 'agent_task_failed');
  assert.equal(getAgentTaskLog().at(-1).status, 'fallback');
});
