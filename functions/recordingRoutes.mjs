import { deleteAllRecordings, RECORDING_CLIP_LIMIT_BYTES, recordingCatalog } from './recordingMaintenance.mjs';
import { recordingKey } from './storageKeys.mjs';

export const RECORDING_RATE_LIMIT = 12;

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function recordingPath(pathname) {
  if (/(?:^|\/)recordings\/?$/.test(pathname)) return { collection: true };
  const match = /(?:^|\/)recordings\/([^/]+)\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (!match) return /(?:^|\/)recordings(?:\/|$)/.test(pathname) ? { collection: false, invalid: true } : null;
  try {
    const [date, sessionId, clip] = match.slice(1).map((part) => decodeURIComponent(part));
    return { collection: false, date, sessionId, clip, key: recordingKey(date, sessionId, clip) };
  } catch {
    return { collection: false, invalid: true };
  }
}

export function isRecordingPath(pathname) {
  return recordingPath(pathname) !== null;
}

async function readClip(request) {
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > RECORDING_CLIP_LIMIT_BYTES) {
    return { error: json({ error: '录音片段不能超过 8 MiB。' }, 413) };
  }
  if (!request.body) return { bytes: new Uint8Array() };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > RECORDING_CLIP_LIMIT_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { error: json({ error: '录音片段不能超过 8 MiB。' }, 413) };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes };
}

export async function handleRecordingRequest(request, storage) {
  const path = recordingPath(new URL(request.url).pathname);
  if (!path) return json({ error: '接口不存在。' }, 404);
  if (path.invalid) return json({ error: '录音地址不合法。' }, 400);
  try {
    if (path.collection) {
      if (request.method === 'GET') return json(await recordingCatalog(storage));
      if (request.method === 'DELETE') {
        const scope = new URL(request.url).searchParams.get('scope');
        if (scope !== null && scope !== 'sprite') return json({ error: '录音删除范围不正确。' }, 400);
        return json({ deleted: await deleteAllRecordings(storage, scope === 'sprite' ? 'sprite_' : '') });
      }
      return json({ error: '请求方式不正确。' }, 405);
    }
    if (request.method === 'GET') {
      const bytes = await storage.get(path.key);
      if (!bytes) return json({ error: '没有找到这段录音。' }, 404);
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': 'audio/webm',
          'Content-Length': String(bytes.byteLength),
          'Content-Disposition': `inline; filename="${path.clip}"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    if (request.method !== 'POST') return json({ error: '请求方式不正确。' }, 405);
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'audio/webm') {
      return json({ error: '只支持浏览器生成的 WebM 录音。' }, 415);
    }
    const { bytes, error } = await readClip(request);
    if (error) return error;
    if (!bytes.byteLength) return json({ error: '录音片段为空。' }, 400);
    await storage.put(path.key, bytes);
    return json({ key: path.key, size: bytes.byteLength }, 201);
  } catch (cause) {
    if (cause?.message === '存储键不合法。') return json({ error: '录音地址不合法。' }, 400);
    return json({ error: '录音存储暂时不可用，请稍后重试。' }, 500);
  }
}
