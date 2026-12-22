import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ArchiveAccessError,
  LOCAL_ARCHIVE_SCOPE,
  actorCan,
  archiveEventKey,
  assertArchiveAccess,
  isArchiveId,
  roleAllows,
  validateArchiveLearningEvent,
  validateArchiveScope,
  validateSyncCursor,
  validateSyncOutboxItem,
} from '../src/lib/archiveContracts.ts';

const admin = { userId: 'u-admin', memberships: [{ familyId: 'family-a', role: 'family_admin' }] };
const parentLimited = { userId: 'u-parent', memberships: [{ familyId: 'family-a', role: 'parent', studentIds: ['student-a1'] }] };
const member = { userId: 'u-member', memberships: [{ familyId: 'family-a', role: 'member' }] };
const child = { userId: 'u-child', memberships: [{ familyId: 'family-a', role: 'child', studentIds: ['student-a1'] }] };
const service = { userId: 'svc-sync', memberships: [{ familyId: 'family-a', role: 'service' }] };
const otherAdmin = { userId: 'u-other', memberships: [{ familyId: 'family-b', role: 'family_admin' }] };
const emptyChild = { userId: 'u-child-empty', memberships: [{ familyId: 'family-a', role: 'child', studentIds: [] }] };
const badStudentIds = { userId: 'u-bad-ids', memberships: [{ familyId: 'family-a', role: 'parent', studentIds: 'student-a1' }] };

test('角色能力矩阵与作用域：admin/parent 可管理；member 只读；child 读写但受 studentIds 限制；跨家庭拒绝', () => {
  assert.equal(roleAllows('family_admin', 'delete'), true);
  assert.equal(roleAllows('parent', 'manage_consent'), true);
  assert.equal(roleAllows('member', 'read'), true);
  assert.equal(roleAllows('member', 'write'), false);
  assert.equal(roleAllows('child', 'read'), true);
  assert.equal(roleAllows('child', 'write_learning'), true);
  assert.equal(roleAllows('child', 'write'), false, 'child 不能改课程/同意/档案结构');
  assert.equal(roleAllows('child', 'export'), false);
  assert.equal(roleAllows('child', 'delete'), false);
  assert.equal(roleAllows('service', 'delete'), true);
  assert.equal(roleAllows('family_admin', 'manage_members'), true);
  assert.equal(roleAllows('parent', 'manage_members'), false, '家庭资料/成员变更仅 family_admin');
  assert.equal(roleAllows('service', 'manage_members'), true);
  assert.equal(roleAllows('member', 'manage_members'), false);
  assert.equal(roleAllows('not-a-role', 'read'), false);

  assert.equal(actorCan(admin, { familyId: 'family-a', studentId: 'student-a1' }, 'delete'), true);
  assert.equal(actorCan(parentLimited, { familyId: 'family-a', studentId: 'student-a1' }, 'export'), true);
  assert.equal(actorCan(parentLimited, { familyId: 'family-a', studentId: 'student-a2' }, 'read'), false, 'studentIds 白名单限制');
  assert.equal(actorCan(parentLimited, { familyId: 'family-a' }, 'read'), true, '家庭级数据不传 studentId 时不受学生白名单限制');
  assert.equal(actorCan(member, { familyId: 'family-a', studentId: 'student-a1' }, 'read'), true);
  assert.equal(actorCan(member, { familyId: 'family-a', studentId: 'student-a1' }, 'write'), false);
  assert.equal(actorCan(child, { familyId: 'family-a', studentId: 'student-a1' }, 'write_learning'), true);
  assert.equal(actorCan(child, { familyId: 'family-a', studentId: 'student-a1' }, 'write'), false);
  assert.equal(actorCan(child, { familyId: 'family-a', studentId: 'student-a2' }, 'write_learning'), false);
  assert.equal(actorCan(child, { familyId: 'family-a', studentId: 'student-a2' }, 'read'), false);
  assert.equal(actorCan(child, { familyId: 'family-a' }, 'read'), true, 'child 可读家庭级课程内容');
  assert.equal(actorCan(child, { familyId: 'family-a' }, 'write_learning'), false, 'child 写学习事件必须带学生作用域');
  assert.equal(actorCan(emptyChild, { familyId: 'family-a', studentId: 'student-a1' }, 'read'), false, 'child 空白名单必须 deny-all');
  assert.equal(actorCan(emptyChild, { familyId: 'family-a', studentId: 'student-a1' }, 'write_learning'), false);
  assert.equal(actorCan(badStudentIds, { familyId: 'family-a', studentId: 'student-a2' }, 'read'), false, '畸形 studentIds 不能失败开放');
  assert.equal(actorCan(service, { familyId: 'family-a', studentId: 'student-a2' }, 'write'), true);
  assert.equal(actorCan(otherAdmin, { familyId: 'family-a', studentId: 'student-a1' }, 'read'), false, '两个家庭互相不可读');
  assert.equal(actorCan(null, { familyId: 'family-a' }, 'read'), false);
  assert.equal(actorCan({ userId: 'bad id!', memberships: admin.memberships }, { familyId: 'family-a' }, 'read'), false);
  assert.equal(actorCan(admin, { familyId: '' }, 'read'), false);

  assert.deepEqual(validateArchiveScope(LOCAL_ARCHIVE_SCOPE), { ok: true, errors: [] });
  assert.equal(validateArchiveScope({ familyId: 'family-a' }).ok, true);
  assert.equal(validateArchiveScope({ familyId: 'bad family' }).ok, false);
  assert.equal(validateArchiveScope({ familyId: 'family-a', studentId: '' }).ok, false);
  assert.equal(validateArchiveScope(null).ok, false);
  assert.equal(isArchiveId('family-a'), true);
  assert.equal(isArchiveId('family-a; drop table'), false);

  assert.throws(
    () => assertArchiveAccess(otherAdmin, { familyId: 'family-a', studentId: 'student-a1' }, 'read'),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  assert.throws(
    () => assertArchiveAccess(admin, { familyId: 'bad family' }, 'read'),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_SCOPE',
  );
  assert.doesNotThrow(() => assertArchiveAccess(admin, { familyId: 'family-a', studentId: 'student-a1' }, 'read'));
});

test('学习事件信封/同步 outbox 校验：eventId 幂等键、非法时间/作用域/超大 payload/坏 attempt 被拒', () => {
  const event = {
    eventId: 'evt-0001', familyId: 'family-a', studentId: 'student-a1', deviceId: 'device-1',
    kind: 'exposure', occurredAt: '2026-12-22T03:00:00.000Z', schemaVersion: 1,
    payload: { targetId: 'meal-more-milk', context: 'live' },
  };
  assert.deepEqual(validateArchiveLearningEvent(event), { ok: true, errors: [] });
  assert.equal(archiveEventKey(event), 'family-a|student-a1|evt-0001');
  assert.deepEqual(validateArchiveLearningEvent({ ...event, deviceId: undefined }), { ok: true, errors: [] });

  const invalid = (patch, pattern) => {
    const result = validateArchiveLearningEvent({ ...event, ...patch });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => pattern.test(error)), result.errors.join(' | '));
  };
  invalid({ eventId: '' }, /eventId/);
  invalid({ familyId: 'family a' }, /familyId/);
  invalid({ studentId: 'bad/id' }, /studentId/);
  invalid({ deviceId: 'has space' }, /deviceId/);
  invalid({ kind: '' }, /kind/);
  invalid({ occurredAt: 'not-a-date' }, /occurredAt/);
  invalid({ schemaVersion: 0 }, /schemaVersion/);
  invalid({ payload: 'raw string' }, /payload/);
  invalid({ payload: { blob: 'x'.repeat(33_000) } }, /payload 过大/);
  invalid({ payload: { text: '汉'.repeat(10_001) } }, /payload 过大/, '按 UTF-8 字节而非 UTF-16 长度判断');
  invalid({ payload: { text: '汉'.repeat(7_000) } }, /payload 过大/, 'UTF-8 字节超 20KB 上限（为 jsonb 膨胀留余量）');
  assert.equal(validateArchiveLearningEvent({ ...event, payload: { text: '汉'.repeat(6_000) } }).ok, true);
  const circular = {}; circular.self = circular;
  const circularResult = validateArchiveLearningEvent({ ...event, payload: circular });
  assert.equal(circularResult.ok, false, '循环引用不应抛异常');
  assert.ok(circularResult.errors.some((error) => error.includes('无法序列化')));
  const bigIntResult = validateArchiveLearningEvent({ ...event, payload: { n: 1n } });
  assert.equal(bigIntResult.ok, false);
  assert.equal(validateArchiveLearningEvent(null).ok, false);
  assert.equal(validateArchiveLearningEvent([]).ok, false);

  const outbox = { localId: 'outbox-1', event, attempts: 0, createdAt: '2026-12-22T03:00:01.000Z' };
  assert.deepEqual(validateSyncOutboxItem(outbox), { ok: true, errors: [] });
  assert.equal(validateSyncOutboxItem({ ...outbox, localId: '' }).ok, false);
  assert.equal(validateSyncOutboxItem({ ...outbox, attempts: -1 }).ok, false);
  assert.equal(validateSyncOutboxItem({ ...outbox, createdAt: 'x' }).ok, false);
  assert.equal(validateSyncOutboxItem({ ...outbox, nextAttemptAt: 'x' }).ok, false);
  assert.equal(validateSyncOutboxItem({ ...outbox, event: { ...event, eventId: '' } }).ok, false);
  assert.equal(validateSyncOutboxItem(null).ok, false);
  const cursor = { familyId: 'family-a', studentId: 'student-a1', deviceId: 'device-1', lastServerSeq: 42, updatedAt: '2026-12-22T03:05:00.000Z' };
  assert.deepEqual(validateSyncCursor(cursor), { ok: true, errors: [] });
  assert.equal(validateSyncCursor({ ...cursor, lastServerSeq: -1 }).ok, false);
  assert.equal(validateSyncCursor({ ...cursor, lastServerSeq: 1.5 }).ok, false);
  assert.equal(validateSyncCursor({ ...cursor, deviceId: 'bad device' }).ok, false);
  assert.equal(validateSyncCursor({ ...cursor, updatedAt: 'nope' }).ok, false);
  assert.equal(validateSyncCursor(null).ok, false);
  // 不同家庭/学生使用相同 eventId 不会互相去重（幂等键包含作用域）。
  assert.notEqual(archiveEventKey(event), archiveEventKey({ ...event, studentId: 'student-a2' }));
  assert.notEqual(archiveEventKey(event), archiveEventKey({ ...event, familyId: 'family-b' }));
});
