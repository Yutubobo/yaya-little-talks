import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveAccessError } from '../src/lib/archiveContracts.ts';
import { authorizeDeletion, createDeletionJob } from '../src/lib/archiveDeletion.ts';
import {
  createMemoryArchiveOwnershipResolver,
  resolveOwnedDeletionTarget,
} from '../src/lib/archiveOwnership.ts';

const NOW = new Date('2026-12-22T09:00:00.000Z');
const limitedParent = { userId: 'u-parent-limited', memberships: [{ familyId: 'family-a', role: 'parent', studentIds: ['student-a1'] }] };
const adminA = { userId: 'u-admin-a', memberships: [{ familyId: 'family-a', role: 'family_admin' }] };

test('D-4a 归属解析：document/asset 必须服务端 resolver；自报 studentId/归属不符/越权/直接 authorize 旁路均拒绝', async () => {
  const records = [
    { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1', studentId: 'student-a1' },
    { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2', studentId: 'student-a2' },
    { familyId: 'family-a', targetType: 'asset', targetId: 'asset-family', studentId: null },
    { familyId: 'family-a', targetType: 'document', targetId: 'doc-a2', studentId: 'student-a2' },
  ];
  const resolver = createMemoryArchiveOwnershipResolver(records);
  assert.deepEqual(await resolver.resolve({ familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1' }), records[0]);
  assert.equal(await resolver.resolve({ familyId: 'family-a', targetType: 'asset', targetId: 'missing' }), null);
  assert.throws(() => createMemoryArchiveOwnershipResolver([records[0], records[0]]), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT');
  assert.throws(() => createMemoryArchiveOwnershipResolver([{ familyId: 'family-a', targetType: 'document', targetId: 'doc', studentId: 'bad id' }]), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_SCOPE');

  // 缺 resolver：即使 admin 也不能删 document/asset。
  await assert.rejects(
    createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1' }, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  await assert.rejects(resolveOwnedDeletionTarget(undefined, { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1' }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT');
  await assert.rejects(resolveOwnedDeletionTarget(resolver, { familyId: 'family-a', targetType: 'asset', targetId: 'missing' }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT');
  await assert.rejects(resolveOwnedDeletionTarget(resolver, { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1', studentId: 'student-a2' }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT');

  // 自报 studentId 无法把 a2 的资源变成白名单内；真实归属由 resolver 回填。
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2', studentId: 'student-a1' }, ownership: resolver, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  const allowed = await createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1' }, ownership: resolver, now: NOW });
  assert.equal(allowed.manifest.target.studentId, 'student-a1');
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'document', targetId: 'doc-a2' }, ownership: resolver, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-family' }, ownership: resolver, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  // 自定义 resolver 返回 studentId=undefined/缺字段：不得被当成 owner=null 放宽给 limited parent。
  const malformedResolver = {
    async resolve() { return { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1', studentId: undefined }; },
  };
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1' }, ownership: malformedResolver, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  const malformedResolverNullClaim = {
    async resolve() { return { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1' }; },
  };
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1' }, ownership: malformedResolverNullClaim, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );

  // 直接 authorizeDeletion 不能作为 document/asset 的旁路（即使 admin/带 studentId 声明）。
  assert.throws(
    () => authorizeDeletion(limitedParent, { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1', studentId: 'student-a1' }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  assert.throws(
    () => authorizeDeletion(adminA, { familyId: 'family-a', targetType: 'document', targetId: 'doc-a2' }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
});
