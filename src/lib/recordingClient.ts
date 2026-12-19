import { apiUrl } from './api';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './access';
import type { QueuedRecording } from './recordingQueue';

export interface RecordingEntry {
  date: string;
  sessionId: string;
  clip: string;
  key: string;
  size: number;
  modifiedAt: string;
}

export interface RecordingCatalog {
  recordings: RecordingEntry[];
  totalBytes: number;
  limitBytes: number;
  overLimit: boolean;
}

async function responseError(response: Response, fallback: string) {
  if (response.status === 401) reportAppPassphraseRejected(response);
  const data = await response.json().catch(() => null) as { error?: string } | null;
  const error = new Error(data?.error || fallback) as Error & { retryable?: boolean };
  error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
  return error;
}

export async function uploadRecording(item: QueuedRecording) {
  let response: Response;
  try {
    response = await fetch(apiUrl(`/recordings/${encodeURIComponent(item.date)}/${encodeURIComponent(item.sessionId)}/${encodeURIComponent(item.clip)}`), {
      method: 'POST',
      headers: appPassphraseHeaders({ 'Content-Type': 'audio/webm' }),
      body: item.blob,
    });
  } catch {
    throw new Error('暂时无法连接笔记本，录音仍保存在本机队列中。');
  }
  if (!response.ok) throw await responseError(response, '录音上传失败，请稍后重试。');
}

export async function fetchRecordingCatalog(): Promise<RecordingCatalog> {
  const response = await fetch(apiUrl('/recordings'), { headers: appPassphraseHeaders() });
  if (!response.ok) throw await responseError(response, '暂时无法读取录音列表。');
  const data = await response.json() as Partial<RecordingCatalog>;
  if (!Array.isArray(data.recordings) || typeof data.totalBytes !== 'number' || typeof data.limitBytes !== 'number') throw new Error('录音列表格式不正确。');
  return {
    recordings: data.recordings as RecordingEntry[],
    totalBytes: data.totalBytes,
    limitBytes: data.limitBytes,
    overLimit: data.overLimit === true,
  };
}

export async function fetchRecordingBlob(entry: RecordingEntry) {
  const response = await fetch(apiUrl(`/recordings/${encodeURIComponent(entry.date)}/${encodeURIComponent(entry.sessionId)}/${encodeURIComponent(entry.clip)}`), {
    headers: appPassphraseHeaders(),
  });
  if (!response.ok) throw await responseError(response, '录音回放失败，请稍后重试。');
  return response.blob();
}

export async function deleteRecordingsFromDisk(scope?: 'sprite') {
  const response = await fetch(apiUrl(scope === 'sprite' ? '/recordings?scope=sprite' : '/recordings'), { method: 'DELETE', headers: appPassphraseHeaders() });
  if (!response.ok) throw await responseError(response, '硬盘录音删除失败，请稍后重试。');
}
