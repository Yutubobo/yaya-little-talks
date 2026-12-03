import type { VisionTaskIdentity, VisionTaskStatus } from './types';

export interface VisionTask extends VisionTaskIdentity {
  status: VisionTaskStatus;
  controller: AbortController;
  timeoutId: number | null;
}

const unfinished = (status: VisionTaskStatus) => status === 'pending' || status === 'processing';

function sameIdentity(task: VisionTask, identity: VisionTaskIdentity) {
  return task.taskId === identity.taskId
    && task.sessionId === identity.sessionId
    && task.captureSeq === identity.captureSeq;
}

export class VisionTaskManager {
  private tasks = new Map<string, VisionTask>();
  private activeTaskIds = new Map<string, string>();
  private latestCaptureSeq = new Map<string, number>();

  begin(identity: VisionTaskIdentity): VisionTask {
    if (this.tasks.has(identity.taskId)) throw new Error('识物任务 ID 重复。');
    const latest = this.latestCaptureSeq.get(identity.sessionId) || 0;
    if (!Number.isSafeInteger(identity.captureSeq) || identity.captureSeq <= latest) {
      throw new Error('新识物任务必须使用递增的画面序号。');
    }
    const activeId = this.activeTaskIds.get(identity.sessionId);
    const active = activeId ? this.tasks.get(activeId) : undefined;
    if (active && unfinished(active.status)) this.transition(active, 'expired');
    const task: VisionTask = { ...identity, status: 'pending', controller: new AbortController(), timeoutId: null };
    this.tasks.set(task.taskId, task);
    this.latestCaptureSeq.set(task.sessionId, task.captureSeq);
    this.activeTaskIds.set(task.sessionId, task.taskId);
    return task;
  }

  markProcessing(identity: VisionTaskIdentity) {
    const task = this.tasks.get(identity.taskId);
    return Boolean(task && this.isCurrent(identity) && this.transition(task, 'processing'));
  }

  finish(identity: VisionTaskIdentity, status: 'completed' | 'failed') {
    const task = this.tasks.get(identity.taskId);
    return Boolean(task && this.isCurrent(identity) && this.transition(task, status));
  }

  cancelSession(sessionId: string) {
    for (const task of this.tasks.values()) {
      if (task.sessionId === sessionId && unfinished(task.status)) this.transition(task, 'cancelled');
    }
  }

  cancelAll() {
    for (const task of this.tasks.values()) {
      if (unfinished(task.status)) this.transition(task, 'cancelled');
    }
  }

  isCurrent(identity: VisionTaskIdentity) {
    const task = this.tasks.get(identity.taskId);
    return Boolean(
      task
      && this.activeTaskIds.get(identity.sessionId) === identity.taskId
      && sameIdentity(task, identity)
      && unfinished(task.status),
    );
  }

  hasActive() {
    return [...this.tasks.values()].some((task) => unfinished(task.status));
  }

  getStatus(taskId: string) {
    return this.tasks.get(taskId)?.status;
  }

  snapshot() {
    return [...this.tasks.values()].map(({ taskId, sessionId, captureSeq, status }) => ({ taskId, sessionId, captureSeq, status }));
  }

  private transition(task: VisionTask, next: VisionTaskStatus) {
    const allowed = (task.status === 'pending' && ['processing', 'cancelled', 'expired'].includes(next))
      || (task.status === 'processing' && ['completed', 'failed', 'cancelled', 'expired'].includes(next));
    if (!allowed) return false;
    task.status = next;
    if (task.timeoutId !== null) window.clearTimeout(task.timeoutId);
    task.timeoutId = null;
    if (!unfinished(next)) {
      if (this.activeTaskIds.get(task.sessionId) === task.taskId) this.activeTaskIds.delete(task.sessionId);
      if (next === 'cancelled' || next === 'expired') task.controller.abort();
    }
    return true;
  }
}
