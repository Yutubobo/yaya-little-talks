import { expect, test } from '@playwright/test';

test('IndexedDB 离线 outbox 适配器：写入/重开持久/校验/删除，真实浏览器存储可用', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/lib/archiveOutbox.ts';
    const mod = await import(/* @vite-ignore */ modulePath) as {
      createIndexedDbSyncOutboxStore: (options?: { dbName?: string; storeName?: string }) => {
        list: () => Promise<Array<{ localId: string; attempts: number; nextAttemptAt?: string }>>;
        get: (localId: string) => Promise<unknown>;
        put: (item: unknown) => Promise<void>;
        delete: (localIds: string[]) => Promise<void>;
        close: () => Promise<void>;
      };
    };
    const dbName = `yaya-archive-sync-test-${Date.now()}`;
    const event = (eventId: string) => ({
      eventId, familyId: 'family-a', studentId: 'student-a1', kind: 'exposure',
      occurredAt: '2026-12-22T06:00:00.000Z', schemaVersion: 1, payload: { targetId: 'milk' },
    });
    const first = mod.createIndexedDbSyncOutboxStore({ dbName });
    const secondItem = { localId: 'outbox-b', event: event('evt-b'), attempts: 0, createdAt: '2026-12-22T06:00:02.000Z' };
    await first.put({ localId: 'outbox-a', event: event('evt-a'), attempts: 0, createdAt: '2026-12-22T06:00:01.000Z' });
    await first.put(secondItem);
    const initial = await first.list();
    const got = await first.get('outbox-a');
    let invalidRejected = false;
    try {
      await first.put({ localId: 'bad', event: { eventId: '' }, attempts: -1, createdAt: 'nope' });
    } catch {
      invalidRejected = true;
    }
    await first.close();

    // 重新打开同一 DB，outbox 仍在（刷新/离线恢复依赖）。
    const reopened = mod.createIndexedDbSyncOutboxStore({ dbName });
    const persisted = await reopened.list();
    await reopened.delete(['outbox-a']);
    const afterDelete = await reopened.list();
    // 退避元数据也能持久化/读回。
    await reopened.put({ ...secondItem, attempts: 2, nextAttemptAt: '2026-12-22T06:10:00.000Z', lastError: 'network down' });
    const retried = await reopened.get('outbox-b') as { attempts: number; nextAttemptAt?: string } | null;
    await reopened.close();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(dbName);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    return {
      initialIds: initial.map((item) => item.localId),
      gotId: (got as { localId?: string } | null)?.localId ?? null,
      invalidRejected,
      persistedIds: persisted.map((item) => item.localId),
      afterDeleteIds: afterDelete.map((item) => item.localId),
      retryAttempts: retried?.attempts ?? null,
      retryNextAt: retried?.nextAttemptAt ?? null,
    };
  });
  expect(result.initialIds).toEqual(['outbox-a', 'outbox-b']);
  expect(result.gotId).toBe('outbox-a');
  expect(result.invalidRejected).toBe(true);
  expect(result.persistedIds).toEqual(['outbox-a', 'outbox-b']);
  expect(result.afterDeleteIds).toEqual(['outbox-b']);
  expect(result.retryAttempts).toBe(2);
  expect(result.retryNextAt).toBe('2026-12-22T06:10:00.000Z');
});
