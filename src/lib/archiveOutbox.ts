import { validateSyncOutboxItem, type SyncOutboxItem } from './archiveContracts.ts';
import { ArchiveSyncError, type SyncOutboxStore } from './archiveSync.ts';

/**
 * IndexedDB 离线 outbox 适配器（D-2）：
 * 先写本地持久队列，再在 flush 时通过 transport 推送。数据库/对象仓库名可配，默认不接 App。
 * Node 测试用 MemorySyncOutboxStore；此适配器由浏览器测试（真实 IndexedDB）验证。
 */
export interface IndexedDbOutboxOptions {
  dbName?: string;
  storeName?: string;
  indexedDB?: IDBFactory;
}

export interface IndexedDbSyncOutboxStore extends SyncOutboxStore {
  close(): Promise<void>;
}

export function createIndexedDbSyncOutboxStore(options: IndexedDbOutboxOptions = {}): IndexedDbSyncOutboxStore {
  const dbName = options.dbName ?? 'yaya-archive-sync-v1';
  const storeName = options.storeName ?? 'outbox';
  const factory = options.indexedDB ?? (typeof indexedDB !== 'undefined' ? indexedDB : null);
  if (!factory) throw new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', '当前环境不支持 IndexedDB，无法建立离线 outbox。');

  let dbPromise: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = factory.open(dbName, 1);
      } catch (error) {
        reject(new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', error instanceof Error ? error.message : 'IndexedDB 打开失败'));
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName, { keyPath: 'localId' });
      };
      request.onsuccess = () => {
        const db = request.result;
        // 其他标签页升级/删除数据库时主动关闭连接，避免阻塞。
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', request.error?.message || 'IndexedDB 打开失败'));
      request.onblocked = () => reject(new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', 'IndexedDB 被其他页面阻塞'));
    });
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  };

  const requestResult = <T>(request: IDBRequest<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', request.error?.message || 'IndexedDB 请求失败'));
  });

  const writeTransaction = async (mutate: (store: IDBObjectStore) => void): Promise<void> => {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(storeName, 'readwrite');
      } catch (error) {
        reject(new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', error instanceof Error ? error.message : 'IndexedDB 事务失败'));
        return;
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', transaction.error?.message || 'IndexedDB 写入失败'));
      transaction.onabort = () => reject(new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', transaction.error?.message || 'IndexedDB 写入被中止'));
      try {
        mutate(transaction.objectStore(storeName));
      } catch (error) {
        try { transaction.abort(); } catch { /* ignore */ }
        reject(new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', error instanceof Error ? error.message : 'IndexedDB 写入失败'));
      }
    });
  };

  return {
    async list() {
      const db = await open();
      let request: IDBRequest<SyncOutboxItem[]>;
      try {
        request = db.transaction(storeName, 'readonly').objectStore(storeName).getAll() as IDBRequest<SyncOutboxItem[]>;
      } catch (error) {
        throw new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', error instanceof Error ? error.message : 'IndexedDB outbox 不可用');
      }
      const items = await requestResult(request);
      return items
        .filter((item) => validateSyncOutboxItem(item).ok)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.localId.localeCompare(b.localId));
    },
    async get(localId) {
      const db = await open();
      let request: IDBRequest<SyncOutboxItem | undefined>;
      try {
        request = db.transaction(storeName, 'readonly').objectStore(storeName).get(localId) as IDBRequest<SyncOutboxItem | undefined>;
      } catch (error) {
        throw new ArchiveSyncError('ARCHIVE_SYNC_UNAVAILABLE', error instanceof Error ? error.message : 'IndexedDB outbox 不可用');
      }
      const item = await requestResult(request);
      return item && validateSyncOutboxItem(item).ok ? item : null;
    },
    async put(item) {
      const validation = validateSyncOutboxItem(item);
      if (!validation.ok) throw new ArchiveSyncError('ARCHIVE_INVALID_EVENT', `outbox item 无效：${validation.errors[0]}`);
      await writeTransaction((store) => { store.put(item); });
    },
    async delete(localIds) {
      if (localIds.length === 0) return;
      await writeTransaction((store) => {
        for (const localId of localIds) store.delete(localId);
      });
    },
    async close() {
      if (!dbPromise) return;
      try {
        const db = await dbPromise;
        db.close();
      } finally {
        dbPromise = null;
      }
    },
  };
}
