import { apiUrl } from './api';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './access';

export interface ObsidianVaultStatus {
  vaultId: string;
  includeDirs: string[];
  excludeDirs: string[];
  lastSyncAt: string | null;
  lastStatus: string;
  lastError: string | null;
  noteCount: number;
  noteStatusCounts: Record<string, number>;
}

export interface ObsidianActiveGeneration {
  generationId: string;
  createdAt: string | null;
  sourceCount: number;
  chunkCount: number;
  obsidianSourceCount: number;
  obsidianChunkCount: number;
}

export interface ObsidianIndexResult {
  vaultId: string | null;
  activeNotes: number;
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  chunkCount: number;
  embeddedChunkCount: number;
  reusedVectorCount: number;
  generationId: string | null;
  addedNotes: string[];
  updatedNotes: string[];
  removedNotes: string[];
  skippedCount: number;
  skippedNotes: Array<{ path: string; reason: string }>;
  scanWarningCount: number;
  scanWarnings: Array<{ path: string; reason: string }>;
}

export interface ObsidianIndexJob {
  state: 'idle' | 'running' | 'succeeded' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  result?: ObsidianIndexResult | null;
  error?: { error: { code: string; message: string } } | null;
}

export interface ObsidianStatusResponse {
  enabled: boolean;
  configured: boolean;
  configIssue: string | null;
  vault: {
    vaultId: string | null;
    includeDirs: string[];
    excludeDirs: string[];
  };
  databaseReady: boolean;
  databaseIssue: string | null;
  schemaVersion: string | null;
  activeGeneration: ObsidianActiveGeneration | null;
  vaults: ObsidianVaultStatus[];
  job: ObsidianIndexJob;
}

export class ObsidianApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ObsidianApiError';
    this.code = code;
  }
}

async function readResponse(response: Response): Promise<unknown> {
  reportAppPassphraseRejected(response);
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const raw = body?.error;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const detail = raw as { code?: unknown; message?: unknown };
      throw new ObsidianApiError(
        typeof detail.code === 'string' ? detail.code : `http_${response.status}`,
        typeof detail.message === 'string' && detail.message ? detail.message : '本地 Obsidian 知识库请求失败。',
      );
    }
    throw new ObsidianApiError(`http_${response.status}`, '本地 Obsidian 知识库请求失败。');
  }
  if (!body || typeof body !== 'object') throw new ObsidianApiError('bad_response', '本地知识库返回了无法识别的状态。');
  return body;
}

export async function fetchObsidianStatus(signal?: AbortSignal): Promise<ObsidianStatusResponse> {
  const response = await fetch(apiUrl('/knowledge/sources/obsidian/status'), {
    headers: appPassphraseHeaders(),
    signal,
    cache: 'no-store',
  });
  return await readResponse(response) as ObsidianStatusResponse;
}

export async function triggerObsidianIndex(): Promise<{ started: boolean; job: ObsidianIndexJob }> {
  const response = await fetch(apiUrl('/knowledge/sources/obsidian/index'), {
    method: 'POST',
    headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
    body: '{}',
  });
  return await readResponse(response) as { started: boolean; job: ObsidianIndexJob };
}
