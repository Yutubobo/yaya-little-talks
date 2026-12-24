import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { buildConceptGraph } from '../src/lib/conceptGraph.ts';
import { runKnowledgeAgents } from '../src/lib/knowledgeAgents.ts';
import {
  AGENT_ROLES,
  AGENT_ROLE_IDS,
  AGENT_TASK_LOG_LIMIT,
  clearAgentTaskLog,
  createAgentTask,
  executeAgentTask,
  executeRuleAgentTaskSync,
  getAgentRole,
  getAgentTaskLog,
} from '../src/lib/agentRuntime.ts';

const NOW = Date.parse('2026-12-21T14:00:00.000Z');
const valid = (value) => ({ ok: Boolean(value) && value.ok === true, errors: value?.ok === true ? [] : ['bad output'] });

test('V1.0 C Agent 职责登记：六类逻辑职责如实区分可调用模块、确定性服务与模型服务，不虚构独立 Agent', () => {
  assert.equal(AGENT_ROLES.length, 6);
  assert.deepEqual(AGENT_ROLES.map((role) => role.role), [...AGENT_ROLE_IDS]);
  assert.deepEqual(AGENT_ROLES.map((role) => role.role), [
    'learning_planner', 'knowledge_analyst', 'teaching_tutor', 'assessment', 'learning_analyst', 'voice_script',
  ]);
  for (const role of AGENT_ROLES) {
    assert.equal(role.writesCoreState, false, `${role.role} 不得直接写核心状态`);
    assert.ok(role.boundary.length > 10);
    assert.ok(role.modules.length > 0);
  }
  assert.deepEqual(AGENT_ROLES.filter((role) => role.producesAgentRun).map((role) => role.role), ['knowledge_analyst', 'voice_script']);
  assert.deepEqual(AGENT_ROLES.filter((role) => role.callableModule).map((role) => role.role), ['learning_planner', 'knowledge_analyst', 'teaching_tutor', 'assessment', 'learning_analyst', 'voice_script']);
  assert.equal(getAgentRole('knowledge_analyst')?.usesModel, 'none');
  assert.equal(getAgentRole('learning_planner')?.usesModel, 'constrained_choice');
  assert.equal(getAgentRole('teaching_tutor')?.usesModel, 'realtime_model');
  assert.equal(getAgentRole('assessment')?.implementation, 'rule-service');
  assert.equal(getAgentRole('unknown'), null);
});

test('V1.0 C AgentTask：规范化预算/重试/证据/来源；规则角色禁止 allowModel', () => {
  const task = createAgentTask({
    role: 'knowledge_analyst',
    action: 'analyze_concept',
    evidenceIds: ['evt-1', 'evt-1', 'evt-2'],
    sourceRefKeys: ['doc#chunk#1', 'doc#chunk#1'],
    budgetMs: 1,
    maxAttempts: 99,
    allowModel: true,
    nowMs: NOW,
  });
  assert.equal(task.schemaVersion, 1);
  assert.equal(task.allowModel, false, '规则模板角色不能被标记为允许模型');
  assert.equal(task.budgetMs, 10);
  assert.equal(task.maxAttempts, 3);
  assert.deepEqual(task.evidenceIds, ['evt-1', 'evt-2']);
  assert.deepEqual(task.sourceRefKeys, ['doc#chunk#1']);
  assert.equal(task.createdAt, new Date(NOW).toISOString());
  assert.match(task.taskId, /^agenttask:knowledge_analyst:fnv1a-/);
  assert.ok(task.inputHash.startsWith('fnv1a-'));

  const modelTask = createAgentTask({ role: 'teaching_tutor', action: 'realtime_turn', allowModel: true, budgetMs: 80_000, maxAttempts: 0, nowMs: NOW });
  assert.equal(modelTask.allowModel, true);
  assert.equal(modelTask.budgetMs, 60_000);
  assert.equal(modelTask.maxAttempts, 1);
  assert.throws(() => createAgentTask({ role: 'not_a_role', action: 'x' }), /unknown_agent_role/);
});

test('V1.0 C 同步规则运行时：校验成功/回退/错误/预算与内存诊断日志（不含原文）', () => {
  clearAgentTaskLog();
  const okTask = createAgentTask({ role: 'knowledge_analyst', action: 'analyze', inputSummary: 'concept:word:milk', evidenceIds: ['evt-1'], sourceRefKeys: ['doc#chunk'], budgetMs: 100, nowMs: NOW });
  const ok = executeRuleAgentTaskSync({
    task: okTask,
    input: { secretChildText: '孩子原话不能进日志' },
    execute: () => ({ ok: true, text: 'output text should not be logged' }),
    validate: valid,
    validatorName: 'testValidator',
  });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.mode, 'rule');
  assert.equal(ok.attempts, 1);
  assert.equal(ok.fallbackUsed, false);
  assert.equal(ok.validation.ok, true);
  assert.deepEqual(ok.evidenceIds, ['evt-1']);
  assert.deepEqual(ok.sourceRefKeys, ['doc#chunk']);
  const logEntry = getAgentTaskLog().at(-1);
  assert.equal(logEntry.role, 'knowledge_analyst');
  assert.equal(logEntry.status, 'ok');
  assert.deepEqual(logEntry.evidenceIds, ['evt-1']);
  assert.equal(logEntry.sourceRefCount, 1);
  assert.equal('inputSummary' in logEntry, false);
  assert.equal('output' in logEntry, false);
  assert.equal(JSON.stringify(logEntry).includes('孩子原话'), false);
  assert.equal(JSON.stringify(logEntry).includes('output text'), false);

  const invalid = executeRuleAgentTaskSync({
    task: okTask, input: null,
    execute: () => ({ ok: false }),
    validate: valid,
    validatorName: 'testValidator',
    fallback: () => ({ ok: true, fallback: true }),
  });
  assert.equal(invalid.status, 'fallback');
  assert.equal(invalid.mode, 'rule');
  assert.equal(invalid.fallbackUsed, true);
  assert.equal(invalid.errorCode, 'invalid_output');
  assert.equal(invalid.output.fallback, true);
  assert.equal(invalid.validation.ok, true);

  const empty = executeRuleAgentTaskSync({
    task: okTask, input: null,
    execute: () => null,
    validate: () => ({ ok: true, errors: [] }),
    validatorName: 'permissiveValidator',
  });
  assert.equal(empty.status, 'error');
  assert.equal(empty.errorCode, 'invalid_output');
  assert.equal(empty.output, null);

  const failed = executeRuleAgentTaskSync({
    task: createAgentTask({ role: 'voice_script', action: 'voice', maxAttempts: 2, budgetMs: 100, nowMs: NOW }),
    input: null,
    execute: () => { throw new Error('boom'); },
    validate: valid,
    validatorName: 'testValidator',
  });
  assert.equal(failed.status, 'error');
  assert.equal(failed.errorCode, 'execution_error');
  assert.equal(failed.attempts, 2);
  assert.equal(failed.output, null);

  const overBudget = executeRuleAgentTaskSync({
    task: createAgentTask({ role: 'voice_script', action: 'slow', budgetMs: 10, nowMs: NOW }),
    input: null,
    execute: () => { const end = Date.now() + 20; while (Date.now() < end) { /* busy */ } return { ok: true }; },
    validate: valid,
    validatorName: 'testValidator',
  });
  assert.equal(overBudget.status, 'error');
  assert.equal(overBudget.errorCode, 'budget_exceeded');

  // 日志有上限且不写入敏感任务字段
  for (let index = 0; index < AGENT_TASK_LOG_LIMIT + 10; index += 1) {
    executeRuleAgentTaskSync({ task: okTask, input: null, execute: () => ({ ok: true }), validate: valid, validatorName: 'v' });
  }
  assert.equal(getAgentTaskLog().length, AGENT_TASK_LOG_LIMIT);
  clearAgentTaskLog();
  assert.equal(getAgentTaskLog().length, 0);
});

test('V1.0 C 异步运行时：模型任务预算超时、重试一次、非法输出/超时回退规则且校验', async () => {
  clearAgentTaskLog();
  const modelTask = createAgentTask({ role: 'teaching_tutor', action: 'realtime_turn', allowModel: true, budgetMs: 500, maxAttempts: 2, nowMs: NOW });
  const ok = await executeAgentTask({
    task: modelTask, input: { childTranscript: '孩子原话不能进日志' },
    execute: async () => ({ ok: true, text: '模型输出' }),
    validate: valid, validatorName: 'testValidator',
  });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.mode, 'model');
  assert.equal(ok.attempts, 1);
  assert.equal(ok.validation.ok, true);
  assert.equal(JSON.stringify(getAgentTaskLog().at(-1)).includes('孩子原话'), false);
  assert.equal(JSON.stringify(getAgentTaskLog().at(-1)).includes('模型输出'), false);

  let calls = 0;
  const retried = await executeAgentTask({
    task: modelTask, input: null,
    execute: async () => { calls += 1; if (calls === 1) throw new Error('first failed'); return { ok: true }; },
    validate: valid, validatorName: 'testValidator',
  });
  assert.equal(retried.status, 'ok');
  assert.equal(retried.attempts, 2);
  assert.equal(calls, 2);

  const timedOut = await executeAgentTask({
    task: createAgentTask({ role: 'teaching_tutor', action: 'timeout', allowModel: true, budgetMs: 25, maxAttempts: 1, nowMs: NOW }),
    input: null,
    execute: () => new Promise(() => { /* never resolves */ }),
    validate: valid, validatorName: 'testValidator',
  });
  assert.equal(timedOut.status, 'error');
  assert.equal(timedOut.errorCode, 'timeout');
  assert.equal(timedOut.attempts, 1);
  assert.ok(timedOut.durationMs >= 15);

  const fellBack = await executeAgentTask({
    task: createAgentTask({ role: 'teaching_tutor', action: 'timeout_with_fallback', allowModel: true, budgetMs: 25, maxAttempts: 1, nowMs: NOW }),
    input: { secret: '孩子原话' },
    execute: () => new Promise(() => {}),
    validate: valid, validatorName: 'testValidator',
    fallback: async () => ({ ok: true, fallback: 'rule' }),
  });
  assert.equal(fellBack.status, 'fallback');
  assert.equal(fellBack.mode, 'rule');
  assert.equal(fellBack.fallbackUsed, true);
  assert.equal(fellBack.errorCode, 'timeout');
  assert.equal(fellBack.output.fallback, 'rule');
  assert.equal(fellBack.validation.ok, true);

  let invalidCalls = 0;
  const invalidFallback = await executeAgentTask({
    task: createAgentTask({ role: 'teaching_tutor', action: 'invalid_output', allowModel: true, budgetMs: 500, maxAttempts: 2, nowMs: NOW }),
    input: null,
    execute: async () => { invalidCalls += 1; return { ok: false }; },
    validate: valid, validatorName: 'testValidator',
    fallback: () => ({ ok: true, fallback: 'safe' }),
  });
  assert.equal(invalidCalls, 2, '非法输出应按 maxAttempts 重试');
  assert.equal(invalidFallback.status, 'fallback');
  assert.equal(invalidFallback.errorCode, 'invalid_output');
  assert.equal(invalidFallback.output.fallback, 'safe');
  clearAgentTaskLog();
});

test('V1.0 C 集成：知识点分析/语音脚本经统一运行时产出 AgentResult，仍保留原 AgentRun 与只读边界', () => {
  clearAgentTaskLog();
  const course = createBuiltinCoursePackage();
  const graph = buildConceptGraph(course);
  const result = runKnowledgeAgents(graph, { conceptId: 'word:milk', course, nowMs: NOW });
  assert.equal(result.taskResults?.length, 2);
  assert.deepEqual(result.taskResults.map((item) => item.role), ['knowledge_analyst', 'voice_script']);
  assert.ok(result.taskResults.every((item) => item.status === 'ok' && item.mode === 'rule' && item.attempts === 1 && item.validation.ok));
  assert.ok(result.taskResults.every((item) => item.sourceRefKeys.length > 0));
  assert.equal(result.agentRuns.length, 2);
  assert.ok(result.agentRuns.every((run) => run.durationMs === 0));
  const log = getAgentTaskLog();
  assert.deepEqual(log.map((entry) => entry.role), ['knowledge_analyst', 'voice_script']);
  assert.ok(log.every((entry) => entry.status === 'ok' && entry.sourceRefCount > 0));
  assert.equal(JSON.stringify(log).includes('More milk'), false, '日志不得记录脚本/分析原文');
  clearAgentTaskLog();
});
