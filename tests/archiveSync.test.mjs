import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHIVE_SYNC_FLAG_KEY,
  ArchiveSyncError,
  MemorySyncCursorStore,
  MemorySyncOutboxStore,
  createArchiveSyncClient,
  createHttpArchiveSyncTransport,
  createLocalStorageSyncCursorStore,
  isArchiveSyncEnabled,
  outboxLocalId,
  setArchiveSyncEnabled,
} from '../src/lib/archiveSync.ts';
import {
  ArchiveAccessError,
  LOCAL_ARCHIVE_SCOPE,
} from '../src/lib/archiveContracts.ts';
import { createRemoteArchiveRepositories } from '../src/lib/archiveRemoteRepository.ts';
import { emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { emptyClassroomStore } from '../src/lib/classroom.ts';
import { TEXTBOOK_IMPORT_JOBS_STORAGE_KEY, emptyTextbookImportJobsStore } from '../src/lib/textbookImportJobs.ts';

function storageMock() {
  const map = new Map();
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
  };
}

const scope = { familyId: 'family-a', studentId: 'student-a1' };
const admin = { userId: 'u-admin', memberships: [{ familyId: 'family-a', role: 'family_admin' }] };
const child = { userId: 'u-child', memberships: [{ familyId: 'family-a', role: 'child', studentIds: ['student-a1'] }] };
const member = { userId: 'u-member', memberships: [{ familyId: 'family-a', role: 'member' }] };
const otherAdmin = { userId: 'u-other', memberships: [{ familyId: 'family-b', role: 'family_admin' }] };
const NOW = new Date('2026-12-22T06:00:00.000Z');

function makeEvent(eventId, overrides = {}) {
  return {
    eventId,
    familyId: 'family-a',
    studentId: 'student-a1',
    kind: 'exposure',
    occurredAt: '2026-12-22T05:59:00.000Z',
    schemaVersion: 1,
    payload: { targetId: 'meal-more-milk', context: 'live' },
    ...overrides,
  };
}

function successResponse(accepted = [], duplicate = [], cursor = 1, serverTime = '2026-12-22T06:00:01.000Z') {
  return { acceptedEventIds: accepted, duplicateEventIds: duplicate, cursor, serverTime };
}

test('feature flag 默认关闭；Memory outbox 校验；enqueue 幂等/作用域/角色；flush 接收/去重/批量/游标只增', async () => {
  const storage = storageMock();
  assert.equal(isArchiveSyncEnabled(storage), false);
  assert.equal(setArchiveSyncEnabled(true, storage), true);
  assert.equal(storage.getItem(ARCHIVE_SYNC_FLAG_KEY), 'true');
  assert.equal(isArchiveSyncEnabled(storage), true);
  setArchiveSyncEnabled(false, storage);
  assert.equal(isArchiveSyncEnabled(storage), false);
  assert.equal(isArchiveSyncEnabled(null), false);
  const localCursor = createLocalStorageSyncCursorStore({ storage, key: 'cursor-test' });
  const cursorValue = { familyId: 'family-a', studentId: 'student-a1', deviceId: 'device-1', lastServerSeq: 4, updatedAt: '2026-12-22T06:00:00.000Z' };
  await localCursor.set(cursorValue);
  assert.deepEqual(await localCursor.get(), cursorValue);
  storage.setItem('cursor-test', '{broken');
  assert.equal(await localCursor.get(), null);
  await assert.rejects(createLocalStorageSyncCursorStore({ storage: null }).set(cursorValue), (error) => error instanceof ArchiveSyncError);
  const scopedStorage = storageMock();
  const scopedCursor = createLocalStorageSyncCursorStore({ storage: scopedStorage, scope, deviceId: 'device-1' });
  await scopedCursor.set(cursorValue);
  assert.ok([...scopedStorage.map.keys()].some((key) => key.includes('family-a') && key.includes('student-a1') && key.includes('device-1')), 'scoped key 应隔离 family/student/device');
  assert.deepEqual(await scopedCursor.get(), cursorValue);
  assert.throws(() => createLocalStorageSyncCursorStore({ storage: scopedStorage, scope }), (error) => error instanceof ArchiveSyncError, '仅 scope 不给 deviceId 时不得静默回退全局 key');

  const outbox = new MemorySyncOutboxStore();
  const requests = [];
  let nextResponse = successResponse(['evt-1', 'evt-2'], ['evt-3'], 7);
  const transport = { async pushEvents(request) { requests.push(request); return nextResponse; } };
  const cursorStore = new MemorySyncCursorStore();
  const client = createArchiveSyncClient({ actor: admin, scope, deviceId: 'device-1', outbox, transport, cursorStore });
  assert.equal(outboxLocalId(scope, 'evt-1'), outboxLocalId(scope, 'evt-1'));
  assert.notEqual(outboxLocalId(scope, 'evt-1'), outboxLocalId({ ...scope, studentId: 'student-a2' }, 'evt-1'));

  assert.equal((await client.enqueue(makeEvent('evt-1'))).attempts, 0);
  const dup = await client.enqueue(makeEvent('evt-1'));
  assert.equal(dup.localId, outboxLocalId(scope, 'evt-1'));
  await client.enqueue(makeEvent('evt-2', { deviceId: 'other-device' }));
  await client.enqueue(makeEvent('evt-3'));
  assert.equal(await client.pendingCount(), 3, '同 eventId 重复 enqueue 不增加 outbox');
  await assert.rejects(client.enqueue(makeEvent('evt-other', { studentId: 'student-a2' })), (error) => error instanceof ArchiveSyncError && error.code === 'ARCHIVE_FORBIDDEN');
  await assert.rejects(client.enqueue({ ...makeEvent('evt-bad'), occurredAt: 'nope' }), (error) => error instanceof ArchiveSyncError && error.code === 'ARCHIVE_INVALID_EVENT');
  await assert.rejects(client.enqueue(makeEvent('evt-bad-2', { payload: 'raw' })), (error) => error instanceof ArchiveSyncError && error.code === 'ARCHIVE_INVALID_EVENT');

  const first = await client.flush({ now: NOW });
  assert.deepEqual({ sent: first.sent, accepted: first.accepted, duplicate: first.duplicate, remaining: first.remaining, cursor: first.cursor }, { sent: 3, accepted: 2, duplicate: 1, remaining: 0, cursor: 7 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].deviceId, 'device-1');
  assert.deepEqual(requests[0].events.map((event) => event.eventId).sort(), ['evt-1', 'evt-2', 'evt-3']);
  assert.ok(requests[0].events.every((event) => event.deviceId === 'device-1'), '缺省 deviceId 由客户端补上');
  assert.equal((await cursorStore.get()).lastServerSeq, 7);
  assert.equal(await client.pendingCount(), 0);

  // 已确认事件重试由服务端 duplicate 回执吸收；游标不回退。
  await client.enqueue(makeEvent('evt-1'));
  nextResponse = successResponse([], ['evt-1'], 5, '2026-12-22T06:00:02.000Z');
  const retry = await client.flush({ now: NOW });
  assert.equal(retry.duplicate, 1);
  assert.equal(retry.accepted, 0);
  assert.equal(retry.cursor, 7, '服务端 cursor 变小不得覆盖本地更大游标');
  assert.equal((await cursorStore.get()).lastServerSeq, 7);
  assert.equal(await client.pendingCount(), 0);

  // 批量上限与没有到期任务。
  const batchClient = createArchiveSyncClient({ actor: admin, scope, deviceId: 'device-1', outbox: new MemorySyncOutboxStore(), transport, batchSize: 2 });
  for (let index = 1; index <= 5; index += 1) await batchClient.enqueue(makeEvent(`batch-${index}`));
  nextResponse = successResponse(['batch-1', 'batch-2'], [], 9);
  const batch = await batchClient.flush({ now: NOW });
  assert.equal(batch.sent, 2);
  assert.equal(batch.remaining, 3);
  assert.equal(batch.cursor, 9);
  nextResponse = successResponse(['batch-3', 'batch-4'], [], 11);
  assert.equal((await batchClient.flush({ now: NOW, batchSize: 2 })).sent, 2);
  nextResponse = successResponse(['batch-5'], [], 12);
  assert.equal((await batchClient.flush({ now: NOW, batchSize: 2 })).sent, 1);
  assert.equal((await batchClient.flush({ now: NOW })).sent, 0);

  // 同实例并发 flush 串行化：不会互相覆盖游标，也不会把已确认条目复活。
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  let concurrentCalls = 0;
  const concurrentTransport = {
    async pushEvents(request) {
      concurrentCalls += 1;
      if (concurrentCalls === 1) await gate;
      return successResponse(request.events.map((event) => event.eventId), [], concurrentCalls === 1 ? 20 : 5);
    },
  };
  const concurrentOutbox = new MemorySyncOutboxStore();
  const concurrentCursor = new MemorySyncCursorStore();
  const concurrentClient = createArchiveSyncClient({ actor: admin, scope, deviceId: 'device-1', outbox: concurrentOutbox, transport: concurrentTransport, cursorStore: concurrentCursor });
  await concurrentClient.enqueue(makeEvent('concurrent-1'));
  const pendingFirst = concurrentClient.flush({ now: NOW });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await concurrentClient.enqueue(makeEvent('concurrent-2'));
  const pendingSecond = concurrentClient.flush({ now: NOW });
  releaseGate();
  const [firstConcurrent, secondConcurrent] = await Promise.all([pendingFirst, pendingSecond]);
  assert.equal(concurrentCalls, 2);
  assert.equal(firstConcurrent.cursor, 20);
  assert.equal(secondConcurrent.cursor, 20, '第二个 flush 不得把游标从 20 回退到 5');
  assert.equal((await concurrentCursor.get()).lastServerSeq, 20);
  assert.equal(await concurrentOutbox.list().then((items) => items.length), 0);

  // batchSize=NaN 不得绕过上限；非法值回退默认 20。
  const nanTransport = { async pushEvents(request) { return successResponse(request.events.map((event) => event.eventId), [], 30); } };
  const nanClient = createArchiveSyncClient({ actor: admin, scope, deviceId: 'device-1', outbox: new MemorySyncOutboxStore(), transport: nanTransport, batchSize: Number.NaN });
  for (let index = 1; index <= 21; index += 1) await nanClient.enqueue(makeEvent(`nan-${index}`));
  const nanFirst = await nanClient.flush({ now: NOW });
  assert.equal(nanFirst.sent, 20);
  assert.equal(nanFirst.remaining, 1);
  assert.equal((await nanClient.flush({ now: NOW, batchSize: Number.NaN })).sent, 1);

  // 默认/全局游标 key 中若残留其他 scope/设备的游标，不得被当成本客户端进度。
  const foreignCursor = new MemorySyncCursorStore({ familyId: 'family-b', studentId: 'student-b1', deviceId: 'device-9', lastServerSeq: 100, updatedAt: '2026-12-22T05:00:00.000Z' });
  const foreignClient = createArchiveSyncClient({ actor: admin, scope, deviceId: 'device-1', outbox: new MemorySyncOutboxStore(), transport: { async pushEvents(request) { return successResponse(request.events.map((event) => event.eventId), [], 5); } }, cursorStore: foreignCursor });
  await foreignClient.enqueue(makeEvent('foreign-1'));
  const foreignResult = await foreignClient.flush({ now: NOW });
  assert.equal(foreignResult.cursor, 5, '不匹配游标不能导致 100 被返回');
  assert.equal((await foreignCursor.get()).familyId, 'family-a');
  assert.equal((await foreignCursor.get()).lastServerSeq, 5);

  // 权限：member 无写学习权限；child 必须带白名单学生作用域；other-family admin 不能写本 scope。
  assert.throws(() => createArchiveSyncClient({ actor: member, scope, deviceId: 'd', outbox, transport }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');
  assert.throws(() => createArchiveSyncClient({ actor: otherAdmin, scope, deviceId: 'd', outbox, transport }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');
  assert.throws(() => createArchiveSyncClient({ actor: child, scope: { ...scope, studentId: 'student-a2' }, deviceId: 'd', outbox, transport }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');
  const childClient = createArchiveSyncClient({ actor: child, scope, deviceId: 'd2', outbox: new MemorySyncOutboxStore(), transport });
  assert.equal((await childClient.enqueue(makeEvent('child-1'))).event.eventId, 'child-1');
});

test('同步失败/退避/部分回执/坏回执：不丢 outbox、不推进游标、不重复计数；HTTP transport 校验回执', async () => {
  const outbox = new MemorySyncOutboxStore();
  const cursorStore = new MemorySyncCursorStore({ familyId: 'family-a', studentId: 'student-a1', deviceId: 'device-1', lastServerSeq: 3, updatedAt: '2026-12-22T05:00:00.000Z' });
  let response = successResponse([], [], 1);
  let fail = false;
  const transport = {
    async pushEvents() {
      if (fail) throw new Error('network down');
      return response;
    },
  };
  const client = createArchiveSyncClient({ actor: admin, scope, deviceId: 'device-1', outbox, transport, cursorStore });
  await client.enqueue(makeEvent('fail-1'));
  fail = true;
  const failed = await client.flush({ now: NOW });
  assert.equal(failed.sent, 1);
  assert.equal(failed.accepted, 0);
  assert.equal(failed.remaining, 1);
  assert.match(failed.error, /network down/);
  assert.equal((await cursorStore.get()).lastServerSeq, 3, '失败不推进游标');
  let items = await outbox.list();
  assert.equal(items.length, 1);
  assert.equal(items[0].attempts, 1);
  assert.ok(items[0].nextAttemptAt && Date.parse(items[0].nextAttemptAt) > NOW.getTime());
  assert.equal((await client.flush({ now: NOW })).sent, 0, '退避期内不重发');
  const dueAt = new Date(items[0].nextAttemptAt);
  fail = false;
  response = successResponse(['fail-1'], [], 8);
  const recovered = await client.flush({ now: dueAt });
  assert.equal(recovered.sent, 1);
  assert.equal(recovered.accepted, 1);
  assert.equal(recovered.remaining, 0);
  assert.equal((await cursorStore.get()).lastServerSeq, 8);

  // 部分回执：只确认 1 条，另一条保留并退避；游标推进到服务端回执值。
  await client.enqueue(makeEvent('partial-1'));
  await client.enqueue(makeEvent('partial-2'));
  response = successResponse(['partial-1'], [], 10);
  const partial = await client.flush({ now: NOW });
  assert.equal(partial.sent, 2);
  assert.equal(partial.accepted, 1);
  assert.equal(partial.remaining, 1);
  assert.equal(partial.cursor, 10);
  items = await outbox.list();
  assert.equal(items.length, 1);
  assert.equal(items[0].event.eventId, 'partial-2');
  assert.equal(items[0].attempts, 1);

  // 坏回执：包含未发送 ID / 负 cursor / 非数组 → 全部保留并退避，不推进游标。
  const badOutbox = new MemorySyncOutboxStore();
  const badCursor = new MemorySyncCursorStore();
  let badResponse = { acceptedEventIds: ['not-sent'], duplicateEventIds: [], cursor: 99, serverTime: '2026-12-22T06:00:00.000Z' };
  const badClient = createArchiveSyncClient({ actor: admin, scope, deviceId: 'device-1', outbox: badOutbox, cursorStore: badCursor, transport: { async pushEvents() { return badResponse; } } });
  await badClient.enqueue(makeEvent('bad-1'));
  const bad = await badClient.flush({ now: NOW });
  assert.match(bad.error, /未发送/);
  assert.equal(bad.remaining, 1);
  assert.equal(await badCursor.get(), null);
  badResponse = { acceptedEventIds: [], duplicateEventIds: [], cursor: -1, serverTime: '2026-12-22T06:00:00.000Z' };
  const bad2 = await badClient.flush({ now: new Date(NOW.getTime() + 5000) });
  assert.match(bad2.error, /cursor/);
  assert.equal((await badOutbox.list()).length, 1);
  // accepted/duplicate 重叠、坏 serverTime 均视为坏回执（继续退避、不删除）。
  badResponse = { acceptedEventIds: ['bad-1'], duplicateEventIds: ['bad-1'], cursor: 5, serverTime: '2026-12-22T06:00:00.000Z' };
  const bad3 = await badClient.flush({ now: new Date(NOW.getTime() + 60_000) });
  assert.match(bad3.error, /重复/);
  badResponse = { acceptedEventIds: ['bad-1'], duplicateEventIds: [], cursor: 5, serverTime: 'not-a-time' };
  const bad4 = await badClient.flush({ now: new Date(NOW.getTime() + 120_000) });
  assert.match(bad4.error, /serverTime/);
  assert.equal((await badOutbox.list()).length, 1);

  // 指数退避上限：attempts=10 起 nextAttemptAt 延迟封顶 300000ms（1s→5min，不再无界增长）。
  const retryOutbox = new MemorySyncOutboxStore();
  const retryClient = createArchiveSyncClient({ actor: admin, scope, deviceId: 'device-1', outbox: retryOutbox, transport: { async pushEvents() { throw new Error('always down'); } } });
  await retryClient.enqueue(makeEvent('retry-cap-1'));
  let at = NOW;
  let lastDelay = 0;
  let previousNext = NOW.getTime();
  for (let attempt = 1; attempt <= 11; attempt += 1) {
    await retryClient.flush({ now: at });
    const item = (await retryOutbox.list())[0];
    assert.equal(item.attempts, attempt);
    const next = Date.parse(item.nextAttemptAt);
    lastDelay = next - at.getTime();
    previousNext = next;
    at = new Date(next);
  }
  assert.equal(previousNext, at.getTime());
  assert.equal(lastDelay, 300_000, 'attempts=11 时退避应为 300s 上限');

  // 游标持久化失败：不得先删已确认事件（否则事件丢失且游标未推进）；保留 outbox，等下次重试由服务端幂等吸收。
  const quotaOutbox = new MemorySyncOutboxStore();
  const quotaClient = createArchiveSyncClient({
    actor: admin, scope, deviceId: 'device-1', outbox: quotaOutbox,
    transport: { async pushEvents() { return successResponse(['quota-1'], [], 20); } },
    cursorStore: { async get() { return null; }, async set() { throw new Error('quota exceeded'); } },
  });
  await quotaClient.enqueue(makeEvent('quota-1'));
  const quotaResult = await quotaClient.flush({ now: NOW });
  assert.match(quotaResult.error, /quota exceeded/);
  assert.equal(quotaResult.remaining, 1, '游标保存失败时不丢 outbox');
  assert.equal(quotaResult.cursor, null);
  assert.equal((await quotaOutbox.list())[0].attempts, 1);

  // HTTP transport：校验状态码/JSON/未发送回执，带 Bearer token；不发真实网络。
  const seen = [];
  let httpResponse = { ok: true, status: 200, json: async () => successResponse(['http-1'], [], 12) };
  const http = createHttpArchiveSyncTransport({
    baseUrl: 'https://archive.example.test/',
    fetchImpl: async (url, init) => { seen.push({ url, init }); return httpResponse; },
    getAccessToken: () => 'test-token',
  });
  const request = { deviceId: 'device-1', events: [makeEvent('http-1')] };
  assert.equal((await http.pushEvents(request)).cursor, 12);
  assert.equal(seen[0].url, 'https://archive.example.test/api/archive/sync/push');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer test-token');
  assert.equal(JSON.parse(seen[0].init.body).events[0].eventId, 'http-1');
  httpResponse = { ok: false, status: 503, json: async () => ({}) };
  await assert.rejects(http.pushEvents(request), (error) => error instanceof ArchiveSyncError && error.code === 'ARCHIVE_SYNC_UNAVAILABLE');
  httpResponse = { ok: true, status: 200, json: async () => ({ acceptedEventIds: ['rogue'], duplicateEventIds: [], cursor: 1, serverTime: '2026-12-22T06:00:00.000Z' }) };
  await assert.rejects(http.pushEvents(request), (error) => error instanceof ArchiveSyncError && error.code === 'ARCHIVE_SYNC_INVALID_RESPONSE');
});

test('RemoteRepository：feature flag 默认关闭；开启后按 actor 预检并委托 remote API（不限制单一本机作用域）', async () => {
  const calls = [];
  const api = {
    async loadEvidence(scope) { calls.push(['loadEvidence', scope.familyId]); return emptyEvidenceLedger(); },
    async saveEvidence(scope) { calls.push(['saveEvidence', scope.familyId]); },
    async appendEvidence(scope, draft) { calls.push(['appendEvidence', scope.familyId, draft.kind]); return { event: { id: 'e1', kind: draft.kind, at: NOW.toISOString(), context: draft.context, activityKey: null, targetId: null, outcome: 'hit', independent: true, supported: false, revealed: false }, duplicate: false }; },
    async loadClassroom(scope) { calls.push(['loadClassroom', scope.familyId]); return emptyClassroomStore(); },
    async saveClassroom(scope) { calls.push(['saveClassroom', scope.familyId]); },
    async loadCourseLibrary(scope) { calls.push(['loadCourseLibrary', scope.familyId]); return { version: 1, activeId: 'builtin', imported: [] }; },
    async saveCourseLibrary(scope) { calls.push(['saveCourseLibrary', scope.familyId]); },
    async loadTeachingDecisions(scope) { calls.push(['loadTeachingDecisions', scope.familyId]); return { version: 1, nextSeq: 1, entries: [] }; },
    async saveTeachingDecisions(scope) { calls.push(['saveTeachingDecisions', scope.familyId]); },
    async loadImportJobs(scope) { calls.push(['loadImportJobs', scope.familyId]); return emptyTextbookImportJobsStore(); },
    async saveImportJobs(scope) { calls.push(['saveImportJobs', scope.familyId]); },
  };
  assert.throws(() => createRemoteArchiveRepositories({ actor: admin, api }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_SYNC_DISABLED');

  const repos = createRemoteArchiveRepositories({ actor: admin, api, enabled: true });
  assert.deepEqual(await repos.evidence.load(scope), emptyEvidenceLedger());
  assert.deepEqual(await repos.classroom.load(scope), emptyClassroomStore());
  await repos.evidence.save(scope, emptyEvidenceLedger());
  await repos.evidence.append(scope, { kind: 'exposure', context: 'live' });
  await repos.importJobs.load(scope);
  assert.ok(calls.some((call) => call[0] === 'appendEvidence'));
  assert.ok(calls.some((call) => call[0] === 'loadImportJobs'));

  const memberRepos = createRemoteArchiveRepositories({ actor: member, api, enabled: true });
  await memberRepos.evidence.load(scope);
  await assert.rejects(memberRepos.evidence.save(scope, emptyEvidenceLedger()), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');
  await assert.rejects(memberRepos.evidence.append(scope, { kind: 'exposure', context: 'live' }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');

  const childRepos = createRemoteArchiveRepositories({ actor: child, api, enabled: true });
  await childRepos.evidence.append(scope, { kind: 'exposure', context: 'live' });
  await assert.rejects(childRepos.evidence.save(scope, emptyEvidenceLedger()), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');

  // Remote 适配器不套用本机单家庭限制：同一 actor 若有其他家庭 membership 可访问该 family（最终由服务端 RLS 判定）。
  const dual = { userId: 'u-dual', memberships: [{ familyId: 'family-a', role: 'family_admin' }, { familyId: 'family-b', role: 'family_admin' }] };
  const dualRepos = createRemoteArchiveRepositories({ actor: dual, api, enabled: true });
  await dualRepos.evidence.load({ familyId: 'family-b', studentId: 'student-b1' });
  const otherRepos = createRemoteArchiveRepositories({ actor: otherAdmin, api, enabled: true });
  await assert.rejects(otherRepos.evidence.load(scope), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');

  // 不变量：feature flag key 未误写入其他存储。
  assert.equal(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY.startsWith('yaya-textbook-import-jobs'), true);
  assert.equal(LOCAL_ARCHIVE_SCOPE.familyId, 'local-family');
});
