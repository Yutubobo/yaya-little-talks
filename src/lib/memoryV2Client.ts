import type { LearnerMemoryType } from '../../shared/contracts/memory.ts';
import type {
  MemoryCandidateOutcome,
  MemoryCandidateSubmitRequest,
  MemoryCandidateSubmitResult,
  MemoryListStatus,
  MemoryPatchRequest,
  MemoryRecallRequest,
  MemoryRecallResponse,
  MemorySettingsRequest,
  MemoryV2ClearResponse,
  MemoryV2DeleteResponse,
  MemoryV2ExportEnvelope,
  MemoryV2ImportResponse,
  MemoryV2ListResponse,
  MemoryV2SettingsResponse,
  MemoryV2Summary,
} from '../../shared/memoryV2.ts';
import { apiUrl } from './api.ts';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './access.ts';

export const MEMORY_V2_LOCAL_LEARNER_ID = 'local-learner';

export class MemoryV2ApiError extends Error {
  code: string;
  details: string[];
  constructor(code: string, message: string, details: string[] = []) {
    super(message);
    this.name = 'MemoryV2ApiError';
    this.code = code;
    this.details = details;
  }
}

async function readResponse<T>(response: Response): Promise<T> {
  reportAppPassphraseRejected(response);
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const raw = body?.error;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const detail = raw as { code?: unknown; message?: unknown; details?: unknown };
      throw new MemoryV2ApiError(
        typeof detail.code === 'string' ? detail.code : `http_${response.status}`,
        typeof detail.message === 'string' && detail.message ? detail.message : '长期记忆请求失败。',
        Array.isArray(detail.details) ? detail.details.filter((item): item is string => typeof item === 'string') : [],
      );
    }
    throw new MemoryV2ApiError(`http_${response.status}`, '长期记忆请求失败。');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new MemoryV2ApiError('bad_response', '长期记忆返回了无法识别的结果。');
  }
  return body as T;
}

function learnerQuery(learnerId: string): string {
  return `learnerId=${encodeURIComponent(learnerId)}`;
}

export async function fetchMemorySummary(
  learnerId = MEMORY_V2_LOCAL_LEARNER_ID,
  signal?: AbortSignal,
): Promise<MemoryV2Summary> {
  const response = await fetch(apiUrl(`/memory/summary?${learnerQuery(learnerId)}`), {
    headers: appPassphraseHeaders(),
    signal,
    cache: 'no-store',
  });
  return await readResponse<MemoryV2Summary>(response);
}

export async function fetchMemoryItems(input: {
  learnerId?: string;
  type?: LearnerMemoryType | '';
  status?: MemoryListStatus;
  limit?: number;
}, signal?: AbortSignal): Promise<MemoryV2ListResponse> {
  const learnerId = input.learnerId ?? MEMORY_V2_LOCAL_LEARNER_ID;
  const params = new URLSearchParams({ learnerId });
  if (input.type) params.set('type', input.type);
  if (input.status) params.set('status', input.status);
  params.set('limit', String(Math.max(1, Math.min(100, Math.floor(input.limit ?? 50)))));
  const response = await fetch(apiUrl(`/memory/items?${params.toString()}`), {
    headers: appPassphraseHeaders(),
    signal,
    cache: 'no-store',
  });
  return await readResponse<MemoryV2ListResponse>(response);
}

export async function submitMemoryCandidates(
  candidates: MemoryCandidateSubmitRequest['candidates'],
  learnerId = MEMORY_V2_LOCAL_LEARNER_ID,
): Promise<MemoryCandidateSubmitResult> {
  const payload: MemoryCandidateSubmitRequest = { learnerId, candidates };
  const response = await fetch(apiUrl('/memory/candidates'), {
    method: 'POST',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  return await readResponse<MemoryCandidateSubmitResult>(response);
}

export type MemoryUpdatePatch = Omit<MemoryPatchRequest, 'id' | 'learnerId'>;

export async function updateMemory(
  id: string,
  patch: MemoryUpdatePatch,
  learnerId = MEMORY_V2_LOCAL_LEARNER_ID,
): Promise<{ item: MemoryV2ListResponse['items'][number]; versions: unknown[]; links: unknown[] }> {
  const response = await fetch(apiUrl(`/memory/items/${encodeURIComponent(id)}`), {
    method: 'PATCH',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ...patch, learnerId }),
  });
  return await readResponse(response);
}

export async function deleteMemory(id: string, learnerId = MEMORY_V2_LOCAL_LEARNER_ID): Promise<MemoryV2DeleteResponse> {
  const response = await fetch(apiUrl(`/memory/items/${encodeURIComponent(id)}?${learnerQuery(learnerId)}`), {
    method: 'DELETE',
    headers: appPassphraseHeaders(),
  });
  return await readResponse<MemoryV2DeleteResponse>(response);
}

export async function clearLearnerMemory(learnerId = MEMORY_V2_LOCAL_LEARNER_ID): Promise<MemoryV2ClearResponse> {
  const response = await fetch(apiUrl(`/memory/learners/${encodeURIComponent(learnerId)}`), {
    method: 'DELETE',
    headers: appPassphraseHeaders(),
  });
  return await readResponse<MemoryV2ClearResponse>(response);
}

export async function exportMemoryBackup(
  learnerId = MEMORY_V2_LOCAL_LEARNER_ID,
): Promise<MemoryV2ExportEnvelope> {
  const response = await fetch(apiUrl(`/memory/export?${learnerQuery(learnerId)}`), {
    headers: appPassphraseHeaders(),
    cache: 'no-store',
  });
  return await readResponse<MemoryV2ExportEnvelope>(response);
}

export async function importMemoryBackup(
  backup: MemoryV2ExportEnvelope,
  learnerId = MEMORY_V2_LOCAL_LEARNER_ID,
): Promise<MemoryV2ImportResponse> {
  const response = await fetch(apiUrl('/memory/import'), {
    method: 'POST',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ learnerId, mode: 'replace', backup }),
  });
  return await readResponse<MemoryV2ImportResponse>(response);
}

export async function setMemoryDisabledTypes(
  disabledTypes: LearnerMemoryType[],
  learnerId = MEMORY_V2_LOCAL_LEARNER_ID,
): Promise<MemoryV2SettingsResponse> {
  const payload: MemorySettingsRequest = { learnerId, disabledTypes };
  const response = await fetch(apiUrl(`/memory/learners/${encodeURIComponent(learnerId)}/settings`), {
    method: 'PUT',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  return await readResponse<MemoryV2SettingsResponse>(response);
}

export async function recallMemory(
  query: string,
  options: { learnerId?: string; limit?: number; types?: LearnerMemoryType[] } = {},
): Promise<MemoryRecallResponse> {
  const payload: MemoryRecallRequest = {
    learnerId: options.learnerId ?? MEMORY_V2_LOCAL_LEARNER_ID,
    query,
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.types ? { types: options.types } : {}),
  };
  const response = await fetch(apiUrl('/memory/recall'), {
    method: 'POST',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  return await readResponse<MemoryRecallResponse>(response);
}

export function describeCandidateOutcome(outcome: MemoryCandidateOutcome): string {
  switch (outcome.outcome) {
    case 'created':
      return '已保存为待确认记忆；家长确认后才会参与召回。';
    case 'merged':
      return '与相同记忆合并了新的来源，并更新了置信度。';
    case 'duplicate':
      return '相同内容和来源的记忆已存在，没有重复保存或抬高置信度。';
    case 'conflict':
      return '已保存为候选，但与现有记忆冲突；确认时需要选择替代。';
    case 'type_disabled':
      return '这类记忆已关闭，本次候选没有写入。';
    case 'skipped_expired':
      return '候选已过期，本次没有写入。';
    default:
      return '候选已处理。';
  }
}
