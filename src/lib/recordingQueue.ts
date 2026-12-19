export const RECORDING_QUEUE_LIMIT = 40;
export const RECORDING_QUEUE_BYTES = 64 * 1024 ** 2;
export const RECORDING_CLIP_BYTES = 8 * 1024 ** 2;
export const SPRITE_SESSION_PREFIX = 'sprite_';

export interface QueuedRecording {
  id: string;
  key: string;
  date: string;
  sessionId: string;
  clip: string;
  consentVersion: number;
  acceptedAt: string;
  blob: Blob;
  createdAt: number;
  source?: 'sprite';
  trigger?: 'cry';
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
}

export type NewQueuedRecording = Omit<QueuedRecording, 'attempts' | 'nextAttemptAt' | 'lastError'>;

export interface RecordingQueueStore {
  all(): Promise<QueuedRecording[]>;
  put(item: QueuedRecording): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
}

export class IndexedDbRecordingQueueStore implements RecordingQueueStore {
  private database: Promise<IDBDatabase> | null = null;

  private open() {
    this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('yaya-recording-queue-v1', 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('clips')) request.result.createObjectStore('clips', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('录音队列不可用。'));
      request.onblocked = () => reject(new Error('请先关闭其他芽芽页面，再使用录音队列。'));
    });
    return this.database;
  }

  private async operation<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
    const database = await this.open();
    return new Promise<T>((resolve, reject) => {
      const transaction = database.transaction('clips', mode);
      const request = action(transaction.objectStore('clips'));
      let result: T;
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error || new Error('录音队列操作失败。'));
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error || new Error('录音队列事务失败。'));
      transaction.onabort = () => reject(transaction.error || new Error('录音队列事务已取消。'));
    });
  }

  all() {
    return this.operation('readonly', (store) => store.getAll() as IDBRequest<QueuedRecording[]>);
  }

  put(item: QueuedRecording) {
    return this.operation('readwrite', (store) => store.put(item) as IDBRequest<IDBValidKey>).then(() => undefined);
  }

  delete(id: string) {
    return this.operation('readwrite', (store) => store.delete(id) as IDBRequest<undefined>);
  }

  clear() {
    return this.operation('readwrite', (store) => store.clear() as IDBRequest<undefined>);
  }
}

export class RecordingUploadQueue {
  private store: RecordingQueueStore;
  private now: () => number;

  constructor(store: RecordingQueueStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  all() {
    return this.store.all();
  }

  async enqueue(input: NewQueuedRecording) {
    if (!input.id || !input.key || input.blob.size <= 0 || input.blob.size > RECORDING_CLIP_BYTES) throw new Error('录音片段为空或太大。');
    const existing = await this.store.all();
    if (existing.some((item) => item.id === input.id || item.key === input.key)) throw new Error('这段录音已经在队列中。');
    const bytes = existing.reduce((total, item) => total + item.blob.size, 0);
    if (existing.length >= RECORDING_QUEUE_LIMIT || bytes + input.blob.size > RECORDING_QUEUE_BYTES) {
      throw new Error('待上传录音队列已满，请先联网上传或删除全部录音。');
    }
    await this.store.put({ ...input, attempts: 0, nextAttemptAt: this.now() });
  }

  async flush(upload: (item: QueuedRecording) => Promise<void>) {
    const items = (await this.store.all()).sort((a, b) => a.createdAt - b.createdAt);
    let uploaded = 0;
    let retrying = 0;
    let failed = 0;
    for (const item of items) {
      if (item.nextAttemptAt > this.now()) continue;
      try {
        await upload(item);
        await this.store.delete(item.id);
        uploaded += 1;
      } catch (error) {
        const attempts = item.attempts + 1;
        const retryable = (error as { retryable?: boolean }).retryable !== false;
        const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempts - 1, 6));
        await this.store.put({
          ...item,
          attempts,
          nextAttemptAt: retryable ? this.now() + delay : Number.MAX_SAFE_INTEGER,
          lastError: (error instanceof Error ? error.message : '上传失败').slice(0, 200),
        });
        if (retryable) retrying += 1;
        else failed += 1;
      }
    }
    return { uploaded, retrying, failed, pending: items.length - uploaded };
  }

  async retryNow() {
    const items = await this.store.all();
    for (const item of items) await this.store.put({ ...item, attempts: 0, nextAttemptAt: this.now(), lastError: undefined });
  }

  async deleteWhere(predicate: (item: QueuedRecording) => boolean) {
    const items = await this.store.all();
    for (const item of items) {
      if (predicate(item)) await this.store.delete(item.id);
    }
  }

  clear() {
    return this.store.clear();
  }
}
