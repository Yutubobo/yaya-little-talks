import { deleteRecordingsFromDisk, uploadRecording } from './recordingClient';
import { IndexedDbRecordingQueueStore, RecordingUploadQueue, SPRITE_SESSION_PREFIX, type NewQueuedRecording } from './recordingQueue';

export const recordingUploadQueue = new RecordingUploadQueue(new IndexedDbRecordingQueueStore());

let activeFlush: Promise<unknown> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

async function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const items = await recordingUploadQueue.all();
  const now = Date.now();
  const next = Math.min(...items.map((item) => item.nextAttemptAt).filter((time) => time > now && time < Number.MAX_SAFE_INTEGER));
  if (!Number.isFinite(next)) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushRecordingQueue();
  }, Math.max(0, next - now));
}

export function flushRecordingQueue() {
  if (activeFlush) return activeFlush;
  activeFlush = recordingUploadQueue.flush(uploadRecording)
    .then(async (result) => {
      if (result.retrying) await scheduleRetry();
      return result;
    })
    .finally(() => { activeFlush = null; });
  return activeFlush;
}

export async function enqueueRecording(item: NewQueuedRecording) {
  await recordingUploadQueue.enqueue(item);
  void flushRecordingQueue();
}

export async function retryRecordingsNow() {
  await recordingUploadQueue.retryNow();
  return flushRecordingQueue();
}

async function deleteRecordingData(scope?: 'sprite') {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  if (activeFlush) await activeFlush.catch(() => undefined);
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  let failure: unknown = null;
  try {
    await deleteRecordingsFromDisk(scope);
  } catch (error) {
    failure = error;
  }
  if (scope === 'sprite') {
    await recordingUploadQueue.deleteWhere((item) => item.sessionId.startsWith(SPRITE_SESSION_PREFIX));
  } else {
    await recordingUploadQueue.clear();
  }
  if (failure) throw failure;
}

export async function deleteAllRecordingData() {
  return deleteRecordingData();
}

export async function deleteSpriteRecordingData() {
  return deleteRecordingData('sprite');
}
