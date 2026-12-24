import test from 'node:test';
import assert from 'node:assert/strict';
import { clearAgentTaskLog, getAgentTaskLog } from '../src/lib/agentRuntime.ts';
import { runTutorTalkAgentTask, TutorRateLimitError, validateTutorTalkOutput } from '../src/lib/tutorAgent.ts';

const fallback = { en: 'Tell me more!', zh: '再多说一点吧！', state: 'model' };

test('Teaching Tutor chat 回合进入统一 AgentTask：预算、校验、hybrid 结果与内存日志', async () => {
  clearAgentTaskLog();
  let seenSignal;
  const run = await runTutorTalkAgentTask({
    fallback,
    request: async (signal) => {
      seenSignal = signal;
      return { en: 'Apple! Yummy apple.', zh: '苹果！甜甜的苹果。', state: 'model' };
    },
  });
  assert.equal(run.result.en, 'Apple! Yummy apple.');
  assert.equal(run.task.role, 'teaching_tutor');
  assert.equal(run.task.action, 'chat_turn');
  assert.equal(run.task.allowModel, true);
  assert.equal(run.task.budgetMs, 25_000);
  assert.equal(run.task.maxAttempts, 1);
  assert.equal(run.task.inputSummary, 'free_chat_turn');
  assert.deepEqual(run.task.evidenceIds, []);
  assert.equal(run.taskResult.status, 'ok');
  assert.equal(run.taskResult.mode, 'hybrid');
  assert.equal(run.taskResult.attempts, 1);
  assert.equal(run.taskResult.fallbackUsed, false);
  assert.ok(seenSignal instanceof AbortSignal);
  const log = getAgentTaskLog();
  assert.equal(log.at(-1).role, 'teaching_tutor');
  assert.equal(log.at(-1).action, 'chat_turn');
  assert.equal(log.at(-1).status, 'ok');
  assert.equal(log.at(-1).errorCode, null);
  // 日志/任务摘要不得包含孩子原话或媒体；只有固定摘要。
  assert.ok(!JSON.stringify(log).includes('childUtterance'));
  assert.ok(!JSON.stringify(log).includes('audio'));
  assert.equal(validateTutorTalkOutput({ en: 'a', zh: 'b', state: 'model' }).ok, true);
  assert.equal(validateTutorTalkOutput({ en: '', zh: 'b', state: 'model' }).ok, false);
  assert.equal(validateTutorTalkOutput({ en: 'a', zh: 'b', state: 'bogus' }).ok, false);
});

test('Teaching Tutor chat 任务：非法输出/超时均走校验过的安全回退并记日志', async () => {
  clearAgentTaskLog();
  const invalid = await runTutorTalkAgentTask({
    fallback,
    request: async () => ({ en: '', zh: '', state: 'bogus' }),
  });
  assert.equal(invalid.taskResult.status, 'fallback');
  assert.equal(invalid.taskResult.fallbackUsed, true);
  assert.equal(invalid.result.en, fallback.en);
  assert.equal(invalid.taskResult.validation.ok, true);
  assert.equal(getAgentTaskLog().at(-1).role, 'teaching_tutor');
  assert.equal(getAgentTaskLog().at(-1).status, 'fallback');

  const timedOut = await runTutorTalkAgentTask({
    fallback,
    budgetMs: 25,
    request: () => new Promise(() => {}),
  });
  assert.equal(timedOut.taskResult.status, 'fallback');
  assert.equal(timedOut.taskResult.errorCode, 'timeout');
  assert.equal(timedOut.taskResult.attempts, 1);
  assert.equal(timedOut.result.en, fallback.en);
  assert.equal(getAgentTaskLog().at(-1).status, 'fallback');
});

test('Teaching Tutor chat 429：等待在 25s 任务预算之外，默认 60s 可重试一次；第二次/取消不无限重试', async () => {
  clearAgentTaskLog();
  const waits = [];
  let calls = 0;
  const retried = await runTutorTalkAgentTask({
    fallback,
    budgetMs: 25,
    waitForRetry: async (seconds) => {
      waits.push(seconds);
      await new Promise((resolve) => setTimeout(resolve, 30));
    },
    request: async () => {
      calls += 1;
      if (calls === 1) throw new TutorRateLimitError(60);
      return { en: 'Apple!', zh: '苹果！', state: 'model' };
    },
  });
  assert.deepEqual(waits, [60]);
  assert.equal(calls, 2);
  assert.equal(retried.taskResult.status, 'ok');
  assert.equal(retried.taskResult.fallbackUsed, false);
  assert.equal(retried.result.en, 'Apple!');
  assert.equal(getAgentTaskLog().length, 2);
  assert.equal(getAgentTaskLog()[0].status, 'fallback');
  assert.equal(getAgentTaskLog()[1].status, 'ok');

  clearAgentTaskLog();
  let secondCalls = 0;
  const secondWaits = [];
  const second = await runTutorTalkAgentTask({
    fallback,
    budgetMs: 25,
    waitForRetry: async (seconds) => { secondWaits.push(seconds); },
    request: async () => {
      secondCalls += 1;
      throw new TutorRateLimitError(1);
    },
  });
  assert.equal(secondCalls, 2);
  assert.deepEqual(secondWaits, [1]);
  assert.equal(second.taskResult.status, 'fallback');
  assert.equal(second.result.en, fallback.en);

  clearAgentTaskLog();
  const controller = new AbortController();
  controller.abort();
  let cancelledCalls = 0;
  const cancelledWaits = [];
  const cancelled = await runTutorTalkAgentTask({
    fallback,
    budgetMs: 25,
    signal: controller.signal,
    waitForRetry: async (seconds) => { cancelledWaits.push(seconds); },
    request: async () => {
      cancelledCalls += 1;
      throw new TutorRateLimitError(60);
    },
  });
  assert.equal(cancelledCalls, 1);
  assert.deepEqual(cancelledWaits, []);
  assert.equal(cancelled.taskResult.status, 'fallback');
  assert.equal(cancelled.result.en, fallback.en);
});
