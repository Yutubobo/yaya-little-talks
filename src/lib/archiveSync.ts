import {
  ArchiveAccessError,
  archiveEventKey,
  assertArchiveAccess,
  isArchiveId,
  validateArchiveLearningEvent,
  validateArchiveScope,
  validateSyncCursor,
  validateSyncOutboxItem,
  type ArchiveActor,
  type ArchiveLearningEvent,
  type ArchiveScope,
  type SyncBatchRequest,
  type SyncBatchResponse,
  type SyncCursor,
  type SyncOutboxItem,
} from './archiveContracts.ts';

/**
 * Phase D-2：离线 outbox → 幂等批量推送 → 游标推进 的客户端同步骨架。
 * - 不接真实后端/账号：transport 由调用方注入（测试用内存/假 HTTP）；App 未接入。
 * - 先写 outbox 再发送；eventId 幂等；重复/部分回执不重复计数；失败退避重试；游标只增不减。
 */

export const ARCHIVE_SYNC_FLAG_KEY = 'yaya-archive-sync-enabled-v1';
export const DEFAULT_SYNC_BATCH_SIZE = 20;
export const MAX_SYNC_BATCH_SIZE = 50;
export const MAX_SYNC_RETRY_DELAY_MS = 5 * 60_000;

type SyncStorage = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): SyncStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 默认关闭；真实远程后端/认证未接入前不得启用。 */
export function isArchiveSyncEnabled(storage: SyncStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(ARCHIVE_SYNC_FLAG_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setArchiveSyncEnabled(enabled: boolean, storage: SyncStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(ARCHIVE_SYNC_FLAG_KEY, enabled ? 'true' : 'false');
    return true;
  } catch {
    return false;
  }
}

export class ArchiveSyncError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ArchiveSyncError';
    this.code = code;
  }
}

export interface SyncOutboxStore {
  list(): Promise<SyncOutboxItem[]>;
  get(localId: string): Promise<SyncOutboxItem | null>;
  put(item: SyncOutboxItem): Promise<void>;
  delete(localIds: readonly string[]): Promise<void>;
}

export class MemorySyncOutboxStore implements SyncOutboxStore {
  private readonly items = new Map<string, SyncOutboxItem>();

  constructor(initial: readonly SyncOutboxItem[] = []) {
    for (const item of initial) {
      const validation = validateSyncOutboxItem(item);
      if (!validation.ok) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', `outbox 初始数据无效：${validation.errors[0]}`);
      this.items.set(item.localId, structuredClone(item));
    }
  }

  async list(): Promise<SyncOutboxItem[]> {
    return [...this.items.values()].map((item) => structuredClone(item));
  }

  async get(localId: string): Promise<SyncOutboxItem | null> {
    const item = this.items.get(localId);
    return item ? structuredClone(item) : null;
  }

  async put(item: SyncOutboxItem): Promise<void> {
    const validation = validateSyncOutboxItem(item);
    if (!validation.ok) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', `outbox item 无效：${validation.errors[0]}`);
    this.items.set(item.localId, structuredClone(item));
  }

  async delete(localIds: readonly string[]): Promise<void> {
    for (const localId of localIds) this.items.delete(localId);
  }
}

export interface SyncCursorStore {
  get(): Promise<SyncCursor | null>;
  set(cursor: SyncCursor): Promise<void>;
}

export class MemorySyncCursorStore implements SyncCursorStore {
  private cursor: SyncCursor | null;

  constructor(initial: SyncCursor | null = null) {
    if (initial && !validateSyncCursor(initial).ok) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', '初始同步游标无效。');
    this.cursor = initial ? structuredClone(initial) : null;
  }

  async get(): Promise<SyncCursor | null> {
    return this.cursor ? structuredClone(this.cursor) : null;
  }

  async set(cursor: SyncCursor): Promise<void> {
    const validation = validateSyncCursor(cursor);
    if (!validation.ok) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', `同步游标无效：${validation.errors[0]}`);
    this.cursor = structuredClone(cursor);
  }
}

/** 本机同步游标持久化（localStorage）。多设备/多学生请为每个客户端使用不同 key 或传独立 storage。 */
export function createLocalStorageSyncCursorStore(options: {
  storage?: SyncStorage | null;
  key?: string;
  scope?: ArchiveScope;
  deviceId?: string;
} = {}): SyncCursorStore {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const wantsScoped = Boolean(options.scope || options.deviceId);
  if (wantsScoped && !(options.scope?.familyId && options.scope.studentId && options.deviceId)) {
    throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', '生成按作用域隔离的游标 key 需要同时提供 scope.familyId、scope.studentId 与 deviceId。');
  }
  const scopedKey = wantsScoped && options.scope?.studentId && options.deviceId
    ? `yaya-archive-sync-cursor-v1:${encodeURIComponent(options.scope.familyId)}:${encodeURIComponent(options.scope.studentId)}:${encodeURIComponent(options.deviceId)}`
    : null;
  const key = options.key ?? scopedKey ?? 'yaya-archive-sync-cursor-v1';
  return {
    async get() {
      if (!storage) return null;
      try {
        const raw = storage.getItem(key);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return validateSyncCursor(parsed).ok ? parsed as SyncCursor : null;
      } catch {
        return null;
      }
    },
    async set(cursor) {
      if (!storage) throw new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', '当前环境没有可用的本机游标存储。');
      const validation = validateSyncCursor(cursor);
      if (!validation.ok) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', `同步游标无效：${validation.errors[0]}`);
      try {
        storage.setItem(key, JSON.stringify(cursor));
      } catch {
        throw new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', '同步游标保存失败（本机存储不可用或已满）。');
      }
    },
  };
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** 给定 scope 的本地 outbox 幂等 localId（同 scope+eventId 恒定）。 */
export function outboxLocalId(scope: ArchiveScope, eventId: string): string {
  return `outbox-${fnv1a(`${scope.familyId}|${scope.studentId || ''}|${eventId}`)}`;
}

export interface ArchiveSyncTransport {
  pushEvents(request: SyncBatchRequest): Promise<SyncBatchResponse>;
}

export interface SyncFlushResult {
  sent: number;
  accepted: number;
  duplicate: number;
  remaining: number;
  cursor: number | null;
  error?: string;
}

export interface ArchiveSyncClient {
  enqueue(event: ArchiveLearningEvent): Promise<SyncOutboxItem>;
  flush(options?: { batchSize?: number; now?: Date }): Promise<SyncFlushResult>;
  pendingCount(): Promise<number>;
  getCursor(): Promise<SyncCursor | null>;
}

export interface ArchiveSyncClientOptions {
  actor: ArchiveActor;
  scope: ArchiveScope;
  deviceId: string;
  outbox: SyncOutboxStore;
  transport: ArchiveSyncTransport;
  cursorStore?: SyncCursorStore;
  batchSize?: number;
}

function validateBatchResponse(raw: unknown, sentEventIds: ReadonlySet<string>): { ok: boolean; errors: string[]; response?: SyncBatchResponse } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['同步响应必须是对象'] };
  const response = raw as Partial<SyncBatchResponse>;
  if (!Array.isArray(response.acceptedEventIds) || response.acceptedEventIds.some((id) => typeof id !== 'string')) errors.push('acceptedEventIds 无效');
  if (!Array.isArray(response.duplicateEventIds) || response.duplicateEventIds.some((id) => typeof id !== 'string')) errors.push('duplicateEventIds 无效');
  if (!Number.isSafeInteger(response.cursor) || (response.cursor as number) < 0) errors.push('cursor 无效');
  if (typeof response.serverTime !== 'string' || Number.isNaN(Date.parse(response.serverTime))) errors.push('serverTime 无效');
  if (errors.length === 0) {
    const accepted = response.acceptedEventIds as string[];
    const duplicate = response.duplicateEventIds as string[];
    const all = [...accepted, ...duplicate];
    if (all.some((id) => !sentEventIds.has(id))) errors.push('回执包含未发送的 eventId');
    if (new Set(all).size !== all.length) errors.push('回执 eventId 重复');
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], response: response as SyncBatchResponse };
}

function retryDelayMs(attempts: number): number {
  return Math.min(MAX_SYNC_RETRY_DELAY_MS, 1_000 * 2 ** Math.max(0, Math.min(attempts - 1, 9)));
}

function normalizeBatchSize(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(MAX_SYNC_BATCH_SIZE, Math.floor(value)));
}

/**
 * 创建离线同步客户端（只做 outbox→push；pull/多设备合并留 D-3）。
 * flush 不抛网络/回执异常：返回 error + 已做退避；调用方可根据 error 提示。
 */
export function createArchiveSyncClient(options: ArchiveSyncClientOptions): ArchiveSyncClient {
  if (!options.scope.studentId || !validateArchiveScope(options.scope).ok) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '同步需要明确的家庭+学生作用域。');
  }
  if (!isArchiveId(options.deviceId)) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', 'deviceId 无效。');
  const scope = { ...options.scope, studentId: options.scope.studentId };
  const cursorStore = options.cursorStore ?? new MemorySyncCursorStore();
  const requestedBatchSize = normalizeBatchSize(options.batchSize, DEFAULT_SYNC_BATCH_SIZE);
  assertArchiveAccess(options.actor, scope, 'write_learning');

  async function readMatchingCursor(): Promise<SyncCursor | null> {
    const cursor = await cursorStore.get();
    if (!cursor) return null;
    // 默认 localStorage key 可能被其他 scope/设备复用；不匹配的游标不得当作本客户端进度。
    if (cursor.familyId !== scope.familyId || cursor.studentId !== scope.studentId || cursor.deviceId !== options.deviceId) return null;
    return cursor;
  }

  async function enqueue(rawEvent: ArchiveLearningEvent): Promise<SyncOutboxItem> {
    assertArchiveAccess(options.actor, scope, 'write_learning');
    const validation = validateArchiveLearningEvent(rawEvent);
    if (!validation.ok) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', `学习事件无效：${validation.errors[0]}`);
    const event = rawEvent;
    if (event.familyId !== scope.familyId || event.studentId !== scope.studentId) {
      throw new ArchiveSyncError('ARCHIVE_FORBIDDEN', '事件作用域与同步客户端不一致。');
    }
    const existing = await options.outbox.list();
    const sameEvent = existing.find((item) => archiveEventKey(item.event) === archiveEventKey(event));
    if (sameEvent) return sameEvent;
    const item: SyncOutboxItem = {
      localId: outboxLocalId(scope, event.eventId),
      // 本客户端 outbox 的事件统一标记为本设备（不信任调用方塞入的其他 deviceId）。
      event: { ...event, deviceId: options.deviceId },
      attempts: 0,
      createdAt: new Date().toISOString(),
    };
    const itemValidation = validateSyncOutboxItem(item);
    if (!itemValidation.ok) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', `outbox item 无效：${itemValidation.errors[0]}`);
    await options.outbox.put(item);
    return item;
  }

  async function markFailure(items: readonly SyncOutboxItem[], reason: string, now: Date): Promise<void> {
    for (const item of items) {
      const attempts = item.attempts + 1;
      await options.outbox.put({
        ...item,
        attempts,
        nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)).toISOString(),
        lastError: reason.slice(0, 500),
      });
    }
  }

  async function flushInternal(flushOptions: { batchSize?: number; now?: Date } = {}): Promise<SyncFlushResult> {
    assertArchiveAccess(options.actor, scope, 'write_learning');
    const now = flushOptions.now ?? new Date();
    const allItems = await options.outbox.list();
    const batchSize = normalizeBatchSize(flushOptions.batchSize, requestedBatchSize);
    const currentRemaining = async (): Promise<number> => {
      try { return (await options.outbox.list()).length; } catch { return allItems.length; }
    };
    const due = allItems
      .filter((item) => !item.nextAttemptAt || Date.parse(item.nextAttemptAt) <= now.getTime())
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.localId.localeCompare(b.localId));
    const sentItems: SyncOutboxItem[] = [];
    const sentKeys = new Set<string>();
    for (const item of due) {
      if (sentItems.length >= batchSize) break;
      const validation = validateSyncOutboxItem(item);
      if (!validation.ok) continue;
      const key = archiveEventKey(item.event);
      if (sentKeys.has(key)) continue;
      if (item.event.familyId !== scope.familyId || item.event.studentId !== scope.studentId) continue;
      sentItems.push(item);
      sentKeys.add(key);
    }
    if (sentItems.length === 0) {
      return { sent: 0, accepted: 0, duplicate: 0, remaining: allItems.length, cursor: (await readMatchingCursor())?.lastServerSeq ?? null };
    }
    const sentEventIds = new Set(sentItems.map((item) => item.event.eventId));
    let rawResponse: unknown;
    try {
      rawResponse = await options.transport.pushEvents({ deviceId: options.deviceId, events: sentItems.map((item) => item.event) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : '同步请求失败';
      await markFailure(sentItems, reason, now);
      return { sent: sentItems.length, accepted: 0, duplicate: 0, remaining: await currentRemaining(), cursor: (await readMatchingCursor())?.lastServerSeq ?? null, error: reason };
    }
    const validated = validateBatchResponse(rawResponse, sentEventIds);
    if (!validated.ok || !validated.response) {
      const reason = `同步回执无效：${validated.errors[0] || '未知错误'}`;
      await markFailure(sentItems, reason, now);
      return { sent: sentItems.length, accepted: 0, duplicate: 0, remaining: await currentRemaining(), cursor: (await readMatchingCursor())?.lastServerSeq ?? null, error: reason };
    }
    const response = validated.response;
    const acknowledged = new Set([...response.acceptedEventIds, ...response.duplicateEventIds]);
    const acknowledgedLocalIds = sentItems.filter((item) => acknowledged.has(item.event.eventId)).map((item) => item.localId);
    const unacknowledged = sentItems.filter((item) => !acknowledged.has(item.event.eventId));
    const previous = await readMatchingCursor();
    const nextCursor: SyncCursor = {
      familyId: scope.familyId,
      studentId: scope.studentId,
      deviceId: options.deviceId,
      lastServerSeq: Math.max(previous?.lastServerSeq ?? 0, response.cursor),
      updatedAt: response.serverTime,
    };
    if (!validateSyncCursor(nextCursor).ok) {
      const reason = '同步游标无效';
      await markFailure(sentItems, reason, now);
      return { sent: sentItems.length, accepted: 0, duplicate: 0, remaining: await currentRemaining(), cursor: previous?.lastServerSeq ?? null, error: reason };
    }
    try {
      // 先持久化游标再删 outbox：游标写入失败时不丢待发送事件（重试由服务端 eventId 幂等吸收）。
      await cursorStore.set(nextCursor);
    } catch (error) {
      const reason = error instanceof Error ? error.message : '同步游标保存失败';
      await markFailure(sentItems, reason, now);
      return { sent: sentItems.length, accepted: 0, duplicate: 0, remaining: await currentRemaining(), cursor: previous?.lastServerSeq ?? null, error: reason };
    }
    await options.outbox.delete(acknowledgedLocalIds);
    if (unacknowledged.length) await markFailure(unacknowledged, '服务端未确认该事件', now);
    const remaining = await options.outbox.list();
    return {
      sent: sentItems.length,
      accepted: response.acceptedEventIds.length,
      duplicate: response.duplicateEventIds.length,
      remaining: remaining.length,
      cursor: nextCursor.lastServerSeq,
    };
  }

  // 同客户端内串行化 flush：避免重叠 flush 的读-改-写游标互相覆盖/把已确认条目复活。
  let flushQueue: Promise<unknown> = Promise.resolve();
  function flush(flushOptions: { batchSize?: number; now?: Date } = {}): Promise<SyncFlushResult> {
    const run = flushQueue.then(() => flushInternal(flushOptions), () => flushInternal(flushOptions));
    flushQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  return {
    enqueue,
    flush,
    async pendingCount() { return (await options.outbox.list()).length; },
    getCursor: () => readMatchingCursor(),
  };
}

/** 未来 HTTP 端点适配器（仅接口与校验；当前仓库没有该服务端路由，App 未启用）。 */
export interface HttpArchiveSyncOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  getAccessToken?: () => string | null;
  path?: string;
}

export function createHttpArchiveSyncTransport(options: HttpArchiveSyncOptions): ArchiveSyncTransport {
  const fetchImpl = options.fetchImpl ?? fetch;
  const path = options.path ?? '/api/archive/sync/push';
  return {
    async pushEvents(request) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const token = options.getAccessToken?.() || null;
      if (token) headers.Authorization = `Bearer ${token}`;
      const normalizedPath = path.startsWith('/') ? path : `/${path}`;
      const response = await fetchImpl(`${options.baseUrl.replace(/\/$/, '')}${normalizedPath}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', `同步服务返回 ${response.status}`);
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new ArchiveSyncError('ARCHIVE_SYNC_INVALID_RESPONSE', '同步服务返回的不是合法 JSON');
      }
      const validation = validateBatchResponse(parsed, new Set(request.events.map((event) => event.eventId)));
      if (!validation.ok || !validation.response) {
        throw new ArchiveSyncError('ARCHIVE_SYNC_INVALID_RESPONSE', validation.errors[0] || '同步回执无效');
      }
      return validation.response;
    },
  };
}
