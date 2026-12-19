function invalidKey() {
  throw new Error('存储键不合法。');
}

function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function recordingKey(date, sessionId, clip) {
  if (!validDate(date) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.webm$/.test(clip)) invalidKey();
  return `recordings/${date}/${sessionId}/${clip}`;
}

export function snapshotKey(date) {
  if (!validDate(date)) invalidKey();
  return `snapshots/${date}.json`;
}
