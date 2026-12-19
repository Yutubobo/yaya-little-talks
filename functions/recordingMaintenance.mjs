export const RECORDING_RETENTION_DAYS = 30;
export const RECORDING_LIMIT_BYTES = 5 * 1024 ** 3;
export const RECORDING_CLIP_LIMIT_BYTES = 8 * 1024 ** 2;

const RECORDING_KEY = /^recordings\/(\d{4}-\d{2}-\d{2})\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.webm$/;

export function recordingMetadata(entry) {
  const match = RECORDING_KEY.exec(entry.key);
  if (!match) return null;
  return { date: match[1], sessionId: entry.key.split('/')[2], clip: entry.key.split('/')[3], key: entry.key, size: entry.size, modifiedAt: entry.modifiedAt };
}

export async function recordingCatalog(storage) {
  const recordings = (await storage.list('recordings')).map(recordingMetadata).filter(Boolean);
  const totalBytes = recordings.reduce((total, entry) => total + entry.size, 0);
  return { recordings, totalBytes, limitBytes: RECORDING_LIMIT_BYTES, overLimit: totalBytes > RECORDING_LIMIT_BYTES };
}

export async function deleteAllRecordings(storage, sessionPrefix = '') {
  const recordings = await storage.list('recordings');
  let deleted = 0;
  for (const entry of recordings) {
    const metadata = recordingMetadata(entry);
    if (metadata && metadata.sessionId.startsWith(sessionPrefix) && await storage.delete(entry.key)) deleted += 1;
  }
  return deleted;
}

export async function cleanupRecordings(storage, now = new Date()) {
  const cutoff = new Date(now.getTime() - RECORDING_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  const recordings = await storage.list('recordings');
  let deleted = 0;
  let deletedBytes = 0;
  for (const entry of recordings) {
    const metadata = recordingMetadata(entry);
    if (!metadata || metadata.date >= cutoff) continue;
    if (await storage.delete(entry.key)) {
      deleted += 1;
      deletedBytes += entry.size;
    }
  }
  return { cutoff, deleted, deletedBytes };
}

function nextDailyDelay(now) {
  const next = new Date(now);
  next.setHours(3, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

export function scheduleRecordingCleanup(storage, options = {}) {
  const now = options.now || (() => new Date());
  const schedule = options.setTimeout || setTimeout;
  const onError = options.onError || (() => undefined);
  let stopped = false;
  let timer = null;

  const run = async () => {
    if (stopped) return;
    try {
      await cleanupRecordings(storage, now());
    } catch (error) {
      onError(error);
    } finally {
      if (!stopped) {
        timer = schedule(run, nextDailyDelay(now()));
        timer?.unref?.();
      }
    }
  };
  const ready = run();
  return {
    ready,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
