import test from 'node:test';
import assert from 'node:assert/strict';
import { VisionTaskManager } from '../src/lib/visionTasks.ts';

const identity = (sessionId, captureSeq) => ({
  taskId: `identify_${sessionId}_${captureSeq}`,
  sessionId,
  captureSeq,
});

test('vision tasks follow pending, processing, and completed without reopening terminal state', () => {
  const manager = new VisionTaskManager();
  const task = identity('session-a', 1);
  manager.begin(task);
  assert.equal(manager.getStatus(task.taskId), 'pending');
  assert.equal(manager.markProcessing(task), true);
  assert.equal(manager.getStatus(task.taskId), 'processing');
  assert.equal(manager.finish(task, 'completed'), true);
  assert.equal(manager.getStatus(task.taskId), 'completed');
  assert.equal(manager.finish(task, 'failed'), false);
  assert.equal(manager.cancelSession(task.sessionId), undefined);
  assert.equal(manager.getStatus(task.taskId), 'completed');
});

test('a newer capture expires and aborts the old target, whose late result cannot finish', () => {
  const manager = new VisionTaskManager();
  const first = identity('session-a', 1);
  const second = identity('session-a', 2);
  const firstTask = manager.begin(first);
  manager.markProcessing(first);
  const secondTask = manager.begin(second);
  manager.markProcessing(second);
  assert.equal(manager.getStatus(first.taskId), 'expired');
  assert.equal(firstTask.controller.signal.aborted, true);
  assert.equal(manager.finish(first, 'completed'), false);
  assert.equal(manager.isCurrent(second), true);
  assert.equal(manager.finish(second, 'completed'), true);
  assert.deepEqual(manager.snapshot().map((task) => task.status), ['expired', 'completed']);
});

test('an older capture sequence cannot replace the current target', () => {
  const manager = new VisionTaskManager();
  const current = identity('session-a', 2);
  manager.begin(current);
  manager.markProcessing(current);
  assert.throws(() => manager.begin(identity('session-a', 1)), /递增/);
  assert.equal(manager.isCurrent(current), true);
  assert.equal(manager.getStatus(current.taskId), 'processing');
});

test('session and capture identity both protect task updates', () => {
  const manager = new VisionTaskManager();
  const task = identity('session-a', 1);
  manager.begin(task);
  manager.markProcessing(task);
  assert.equal(manager.finish({ ...task, sessionId: 'session-b' }, 'completed'), false);
  assert.equal(manager.finish({ ...task, captureSeq: 99 }, 'completed'), false);
  assert.equal(manager.getStatus(task.taskId), 'processing');
  manager.cancelSession('session-b');
  assert.equal(manager.getStatus(task.taskId), 'processing');
  manager.cancelSession('session-a');
  assert.equal(manager.getStatus(task.taskId), 'cancelled');
});

test('starting or finishing work in another session does not change existing session tasks', () => {
  const manager = new VisionTaskManager();
  const first = identity('session-a', 1);
  const firstTask = manager.begin(first);
  manager.markProcessing(first);
  const second = identity('session-b', 1);
  const secondTask = manager.begin(second);
  manager.markProcessing(second);
  assert.equal(manager.getStatus(first.taskId), 'processing');
  assert.equal(firstTask.controller.signal.aborted, false);
  assert.equal(manager.getStatus(second.taskId), 'processing');
  assert.equal(manager.finish(first, 'completed'), true);
  assert.equal(manager.getStatus(second.taskId), 'processing');
  assert.equal(manager.finish(second, 'completed'), true);
  assert.equal(secondTask.controller.signal.aborted, false);
});

test('failures are terminal and independent from recognition uncertainty', () => {
  const manager = new VisionTaskManager();
  const failed = identity('session-a', 1);
  manager.begin(failed);
  manager.markProcessing(failed);
  assert.equal(manager.finish(failed, 'failed'), true);
  assert.equal(manager.getStatus(failed.taskId), 'failed');
  const completed = identity('session-a', 2);
  manager.begin(completed);
  manager.markProcessing(completed);
  manager.finish(completed, 'completed');
  assert.equal(manager.getStatus(completed.taskId), 'completed');
});

test('a current timeout abort settles as failed instead of being mistaken for cancellation', () => {
  const manager = new VisionTaskManager();
  const task = identity('session-a', 1);
  const active = manager.begin(task);
  manager.markProcessing(task);
  active.controller.abort(new DOMException('识别超时', 'TimeoutError'));
  assert.equal(manager.isCurrent(task), true);
  assert.equal(manager.finish(task, 'failed'), true);
  assert.equal(manager.getStatus(task.taskId), 'failed');
  assert.equal(manager.finish(task, 'completed'), false);
});

test('cancelAll aborts unfinished work without changing completed history', () => {
  const manager = new VisionTaskManager();
  const first = identity('session-a', 1);
  manager.begin(first);
  manager.markProcessing(first);
  manager.finish(first, 'completed');
  const second = identity('session-b', 1);
  const active = manager.begin(second);
  manager.markProcessing(second);
  manager.cancelAll();
  assert.equal(manager.getStatus(first.taskId), 'completed');
  assert.equal(manager.getStatus(second.taskId), 'cancelled');
  assert.equal(active.controller.signal.aborted, true);
  assert.equal(manager.hasActive(), false);
});
