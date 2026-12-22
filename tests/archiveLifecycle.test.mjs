import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryArchiveAuditSink, validateArchiveAuditEntry } from '../src/lib/archiveAudit.ts';
import {
  createDeletionJob,
  executeDeletionJob,
} from '../src/lib/archiveDeletion.ts';
import {
  createExportJob,
  executeExportJob,
} from '../src/lib/archiveExport.ts';
import { revokeConsentAndPurge } from '../src/lib/archiveRevocation.ts';
import { createMemoryArchiveOwnershipResolver } from '../src/lib/archiveOwnership.ts';
import { ArchiveAccessError } from '../src/lib/archiveContracts.ts';

const NOW = new Date('2026-12-22T08:00:00.000Z');
const adminA = { userId: 'u-admin-a', memberships: [{ familyId: 'family-a', role: 'family_admin' }] };
const parentA = { userId: 'u-parent-a', memberships: [{ familyId: 'family-a', role: 'parent' }] };
const limitedParent = { userId: 'u-parent-limited', memberships: [{ familyId: 'family-a', role: 'parent', studentIds: ['student-a1'] }] };
const memberA = { userId: 'u-member-a', memberships: [{ familyId: 'family-a', role: 'member' }] };
const adminB = { userId: 'u-admin-b', memberships: [{ familyId: 'family-b', role: 'family_admin' }] };

function ownershipResolver() {
  return createMemoryArchiveOwnershipResolver([
    { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a', studentId: 'student-a1' },
    { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2', studentId: 'student-a2' },
    { familyId: 'family-a', targetType: 'asset', targetId: 'asset-family', studentId: null },
    { familyId: 'family-a', targetType: 'document', targetId: 'doc-a', studentId: 'student-a2' },
    { familyId: 'family-b', targetType: 'asset', targetId: 'asset-b', studentId: 'student-b1' },
  ]);
}

/** 数据模型：每个 target 拥有的 DB 行/对象/向量/缓存；family 级 = 成员并集。 */
function dataset() {
  return {
    rows: { 'student-a1': 5, 'student-a2': 3, 'student-b1': 4, 'doc-a': 2, 'asset-a': 1, 'consent-a': 1, 'family-a': 12, 'family-b': 4 },
    objects: {
      'student-a1': ['media/a/s1-1', 'media/a/s1-2'],
      'student-a2': ['media/a/s2-1'],
      'student-b1': ['media/b/s3-1'],
      'doc-a': ['docs/a/doc-a.pdf', 'docs/a/doc-a-thumb'],
      'asset-a': ['assets/a/asset-a'],
    },
    vectors: { 'student-a1': ['vec-a-s1'], 'student-a2': ['vec-a-s2'], 'student-b1': ['vec-b-s3'], 'doc-a': ['vec-a-doc'] },
    cache: { 'student-a1': ['cache:a1'], 'student-a2': ['cache:a2'], 'student-b1': ['cache:b1'], 'doc-a': ['cache:doc-a'], 'asset-a': ['cache:asset-a'] },
  };
}

function keyOf(target) {
  if (target.targetType === 'student') return target.targetId;
  if (target.targetType === 'document') return target.targetId;
  if (target.targetType === 'asset') return target.targetId;
  if (target.targetType === 'consent') return target.targetId;
  return target.familyId;
}

function compileData(target) {
  const data = dataset();
  const key = keyOf(target);
  if (target.targetType === 'family') {
    const ids = Object.keys(data.rows).filter((id) => {
      if (id === target.familyId) return false;
      if (target.familyId === 'family-a') return ['student-a1', 'student-a2', 'doc-a', 'asset-a', 'consent-a'].includes(id);
      return id === 'student-b1';
    });
    const union = (map) => [...new Set(ids.flatMap((id) => map[id] || []))];
    return { rows: ids.reduce((sum, id) => sum + data.rows[id], 0), objects: union(data.objects), vectors: union(data.vectors), cache: union(data.cache) };
  }
  return { rows: data.rows[key] || 0, objects: data.objects[key] || [], vectors: data.vectors[key] || [], cache: data.cache[key] || [] };
}

function createMemoryDeletionAdapters(options = {}) {
  const data = dataset();
  const active = { objects: new Set(Object.values(data.objects).flat()), vectors: new Set(Object.values(data.vectors).flat()), cache: new Set(Object.values(data.cache).flat()), deletedRows: new Set() };
  const calls = { objects: [], vectors: [], cache: [], backups: [] };
  const adapters = {
    calls,
    active,
    async deleteDatabaseRows(target) {
      if (options.failDatabase) throw new Error('db delete failed');
      const d = compileData(target);
      active.deletedRows.add(keyOf(target));
      return { deletedRows: d.rows, objectKeys: d.objects, vectorKeys: d.vectors, cacheTags: d.cache };
    },
    async deleteObjects(keys) {
      calls.objects.push([...keys]);
      if (options.failObjectsOnce) { options.failObjectsOnce = false; throw new Error('object delete failed'); }
      if (options.failObjects) throw new Error('object delete failed');
      let count = 0;
      for (const key of keys) {
        if (options.leaveResidual === key) continue;
        if (active.objects.delete(key)) count += 1;
      }
      return count;
    },
    async deleteVectors(keys) {
      calls.vectors.push([...keys]);
      if (options.failVectors) throw new Error('vector delete failed');
      let count = 0;
      for (const key of keys) if (active.vectors.delete(key)) count += 1;
      return count;
    },
    async invalidateCache(tags) {
      calls.cache.push([...tags]);
      let count = 0;
      for (const tag of tags) if (active.cache.delete(tag)) count += 1;
      return count;
    },
    async scheduleBackupPurge(target, retentionDays) {
      calls.backups.push({ target, retentionDays });
      if (options.failBackup) throw new Error('backup schedule failed');
      return { purgeAfter: new Date(NOW.getTime() + retentionDays * 86_400_000).toISOString() };
    },
    async verifyCleanup(target) {
      if (options.malformedVerify) return {};
      if (options.verifyThrows) throw new Error('verify unavailable');
      const d = compileData(target);
      const residual = [
        ...d.objects.filter((key) => active.objects.has(key)),
        ...d.vectors.filter((key) => active.vectors.has(key)),
        ...d.cache.filter((tag) => active.cache.has(tag)),
      ];
      if (!active.deletedRows.has(keyOf(target))) residual.push('database_rows');
      return { clean: residual.length === 0, residual };
    },
  };
  return adapters;
}

test('删除任务：manifest 五层、失败可恢复、验证通过才 completed、幂等重跑不重复审计', async () => {
  const adapters = createMemoryDeletionAdapters({ failObjectsOnce: true });
  const audit = new MemoryArchiveAuditSink();
  const job = await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' }, now: NOW, retentionDays: 30, audit });
  assert.equal(job.status, 'queued');
  assert.deepEqual(job.manifest.steps.map((step) => step.kind), ['database_rows', 'object_storage', 'vector_index', 'cache', 'backup_retention']);
  assert.equal((await audit.list('family-a')).filter((entry) => entry.action === 'archive.deletion.requested').length, 1);

  // 对象删除临时失败：数据库行已删、对象仍在；任务 failed，不 completed，不调度备份，审计 failed。
  const first = await executeDeletionJob(job, { adapters, audit, now: new Date(NOW.getTime() + 1000) });
  assert.equal(first.job.status, 'failed');
  assert.match(first.job.failureReason, /object_storage/);
  const step = (kind) => first.job.manifest.steps.find((item) => item.kind === kind);
  assert.equal(step('database_rows').status, 'done');
  assert.equal(step('object_storage').status, 'failed');
  assert.equal(step('object_storage').attempts, 1);
  assert.equal(step('vector_index').status, 'pending');
  assert.equal(step('backup_retention').status, 'pending');
  assert.equal(adapters.active.objects.has('media/a/s1-1'), true, '对象失败时尚未删');
  assert.ok((await audit.list('family-a')).some((entry) => entry.action === 'archive.deletion.failed'));
  assert.equal(first.job.manifest.backupPurgeAfter, undefined);

  // 恢复执行：跳过已完成 database_rows，重试对象删除并完成向量/缓存/备份调度。
  const retryAt = new Date(NOW.getTime() + 60_000);
  const second = await executeDeletionJob(first.job, { adapters, audit, now: retryAt });
  assert.equal(second.job.status, 'completed');
  assert.equal(second.job.manifest.verified, true);
  assert.equal(second.job.manifest.steps.find((item) => item.kind === 'database_rows').attempts, 1, '已完成的 DB 步骤不重跑');
  assert.equal(second.job.manifest.steps.find((item) => item.kind === 'object_storage').attempts, 2);
  assert.equal(second.job.manifest.steps.find((item) => item.kind === 'backup_retention').status, 'scheduled');
  assert.equal(second.job.manifest.backupPurgeAfter, new Date(NOW.getTime() + 30 * 86_400_000).toISOString());
  assert.equal(adapters.calls.backups.length, 1);
  assert.equal(adapters.calls.backups[0].retentionDays, 30);
  assert.equal(adapters.active.objects.has('media/a/s1-1'), false);
  assert.equal(adapters.active.objects.has('media/a/s1-2'), false);
  assert.equal(adapters.active.vectors.has('vec-a-s1'), false);
  assert.equal(adapters.active.cache.has('cache:a1'), false);
  // 只删目标学生，不能波及 sibling/family-b。
  assert.equal(adapters.active.objects.has('media/a/s2-1'), true);
  assert.equal(adapters.active.objects.has('media/b/s3-1'), true);
  assert.equal(adapters.active.vectors.has('vec-a-s2'), true);
  assert.equal(adapters.active.cache.has('cache:a2'), true);
  const entries = await audit.list('family-a');
  assert.equal(entries.filter((entry) => entry.action === 'archive.deletion.completed').length, 1);
  assert.ok(entries.every((entry) => validateArchiveAuditEntry(entry).ok));
  const completed = entries.find((entry) => entry.action === 'archive.deletion.completed');
  assert.equal(completed.metadata.deletedRows, 5);
  assert.equal(completed.metadata.deletedObjects, 2);
  assert.equal(completed.metadata.verified, true);
  assert.equal(JSON.stringify(entries).includes('media/a/s1-1'), false, '审计不记录原始对象 key 列表/正文');

  // 已完成任务重跑：返回同状态，不重复审计/删除。
  const auditBefore = (await audit.list('family-a')).length;
  const again = await executeDeletionJob(second.job, { adapters, audit, now: new Date(retryAt.getTime() + 5000) });
  assert.equal(again.job.status, 'completed');
  assert.equal(again.auditEntries.length, 0);
  assert.equal((await audit.list('family-a')).length, auditBefore);
});

test('删除范围/验证：跨家庭与越权拒绝；family 删除覆盖全家庭但不动 B；verify 残留时 failed', async () => {
  const adapters = createMemoryDeletionAdapters();
  const audit = new MemoryArchiveAuditSink();
  await assert.rejects(
    createDeletionJob({ actor: adminB, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' }, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  await assert.rejects(
    createDeletionJob({ actor: parentA, target: { familyId: 'family-a', targetType: 'family', targetId: 'family-a' }, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    '删除整个家庭仅 admin',
  );
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a2' }, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    '受限 parent 不能删白名单外学生',
  );
  assert.ok(await createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' }, now: NOW }));
  await assert.rejects(
    createDeletionJob({ actor: memberA, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' }, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  // 阻断 B2 + 归属解析回归：document/asset 必须有服务端 ownership resolver；声明 studentId 必须与真实归属一致；
  // 受限 parent 只能删除解析归属在自己白名单内的资源；无学生归属的家庭级资源仅 admin/service；consent 仍仅 admin/service。
  await assert.rejects(
    createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a' }, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    '缺归属解析器不能删除 document/asset（即使 admin）',
  );
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2' }, now: NOW, ownership: ownershipResolver() }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    '受限 parent 不能删除归属 a2 的资产',
  );
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2', studentId: 'student-a1' }, now: NOW, ownership: ownershipResolver() }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    '自报 studentId=a1 不能把 a2 的资产变成白名单内',
  );
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a', studentId: 'student-a2' }, now: NOW, ownership: ownershipResolver() }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    '声明 studentId 与真实归属不一致必须拒绝',
  );
  assert.ok(await createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a', studentId: 'student-a1' }, now: NOW, ownership: ownershipResolver() }));
  const resolvedAsset = await createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a' }, now: NOW, ownership: ownershipResolver() });
  assert.equal(resolvedAsset.manifest.target.studentId, 'student-a1', '无声明时由服务端 resolver 回填真实归属');
  await assert.rejects(
    createDeletionJob({ actor: parentA, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-family' }, now: NOW, ownership: ownershipResolver() }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    '无学生归属的家庭级 asset 仅 admin/service（即使有 resolver）',
  );
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-family' }, now: NOW, ownership: ownershipResolver() }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  assert.ok(await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-family' }, now: NOW, ownership: ownershipResolver() }));
  assert.ok(await createDeletionJob({ actor: parentA, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a' }, now: NOW, ownership: ownershipResolver() }));
  await assert.rejects(
    createDeletionJob({ actor: parentA, target: { familyId: 'family-a', targetType: 'consent', targetId: 'consent-model-a2' }, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    'parent 不能通过通用删除旁路 consent 撤销授权',
  );
  await assert.rejects(
    createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'document', targetId: 'doc-a' }, now: NOW, ownership: ownershipResolver() }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    'doc-a 归属 a2，受限家长 a1 不得删除',
  );
  assert.ok(await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'consent', targetId: 'consent-model-a2' }, now: NOW }));

  // 家庭删除：覆盖 A 的全部学生/文档/资产；B 数据保留。
  const familyJob = await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'family', targetId: 'family-a' }, now: NOW, audit });
  const familyResult = await executeDeletionJob(familyJob, { adapters, audit, now: NOW });
  assert.equal(familyResult.job.status, 'completed');
  for (const key of ['media/a/s1-1', 'media/a/s2-1', 'docs/a/doc-a.pdf', 'assets/a/asset-a']) assert.equal(adapters.active.objects.has(key), false);
  assert.equal(adapters.active.objects.has('media/b/s3-1'), true);
  assert.equal(adapters.active.vectors.has('vec-b-s3'), true);
  assert.equal(adapters.active.cache.has('cache:b1'), true);
  assert.ok(adapters.calls.objects.some((keys) => keys.includes('docs/a/doc-a.pdf') && keys.includes('media/a/s1-1')));

  // verifyCleanup 有残留：failed，不标 completed，记录 residual。
  const residualAdapters = createMemoryDeletionAdapters({ leaveResidual: 'media/a/s1-2' });
  const residualAudit = new MemoryArchiveAuditSink();
  const residualJob = await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' }, now: NOW, audit: residualAudit });
  const residualResult = await executeDeletionJob(residualJob, { adapters: residualAdapters, audit: residualAudit, now: NOW });
  assert.equal(residualResult.job.status, 'failed');
  assert.equal(residualResult.job.manifest.verified, false);
  assert.deepEqual(residualResult.job.manifest.residual, ['media/a/s1-2']);
  assert.match(residualResult.job.failureReason, /残留/);
  const residualEntries = await residualAudit.list('family-a');
  assert.ok(residualEntries.some((entry) => entry.action === 'archive.deletion.failed'));
  assert.equal((await residualAudit.list('family-a')).some((entry) => entry.action === 'archive.deletion.completed'), false);
  // 阻断 B1 回归：residual 明细只留在 manifest；审计/failureReason 不得含对象/向量/缓存 key。
  const residualAuditText = JSON.stringify(residualEntries);
  for (const forbidden of ['media/a/s1-2', 'media/a/s1-1', 'vec-a-s1', 'cache:a1']) {
    assert.equal(residualAuditText.includes(forbidden), false, `审计不应包含 ${forbidden}`);
    assert.equal(residualResult.job.failureReason.includes(forbidden), false, `failureReason 不应包含 ${forbidden}`);
  }
  const failedEntry = residualEntries.find((entry) => entry.action === 'archive.deletion.failed');
  assert.equal(failedEntry.metadata.residualCount, 1);
  assert.equal('residual' in failedEntry.metadata, false, '审计只留残留数量，不留 key 列表');

  // 同 now 重试（verify 残留仍未修复）：随机 nonce 避免审计 ID 冲突，仍 failed 不 completed。
  const sameNowRetry = await executeDeletionJob(residualResult.job, { adapters: residualAdapters, audit: residualAudit, now: NOW });
  assert.equal(sameNowRetry.job.status, 'failed');
  assert.equal((await residualAudit.list('family-a')).filter((entry) => entry.action === 'archive.deletion.failed').length, 2);

  // 适配器 verifyCleanup 返回畸形 / 抛错：failed，不 throw、不 completed。
  const malformedAdapters = createMemoryDeletionAdapters({ malformedVerify: true });
  const malformedJob = await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' }, now: NOW });
  const malformed = await executeDeletionJob(malformedJob, { adapters: malformedAdapters, now: NOW });
  assert.equal(malformed.job.status, 'failed');
  assert.match(malformed.job.failureReason, /清理校验失败/);
  const throwingVerify = createMemoryDeletionAdapters({ verifyThrows: true });
  const throwingJob = await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' }, now: NOW });
  const throwing = await executeDeletionJob(throwingJob, { adapters: throwingVerify, now: NOW });
  assert.equal(throwing.job.status, 'failed');
  assert.match(throwing.job.failureReason, /清理校验失败/);

  // 伪造/缺步骤 manifest：在产生任何删除副作用前拒绝。
  const forged = structuredClone(malformedJob);
  forged.manifest.steps = forged.manifest.steps.filter((step) => step.kind !== 'backup_retention');
  const forgedAdapters = createMemoryDeletionAdapters();
  await assert.rejects(executeDeletionJob(forged, { adapters: forgedAdapters, now: NOW }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT');
  assert.equal(forgedAdapters.active.deletedRows.size, 0, '畸形 manifest 不应执行数据库删除');

  // 删除数据库失败也不能 completed。
  const dbFailAdapters = createMemoryDeletionAdapters({ failDatabase: true });
  const dbFailJob = await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' }, now: NOW });
  const dbFailResult = await executeDeletionJob(dbFailJob, { adapters: dbFailAdapters, now: NOW });
  assert.equal(dbFailResult.job.status, 'failed');
  assert.equal(dbFailResult.job.manifest.steps.find((item) => item.kind === 'database_rows').status, 'failed');
  assert.equal(dbFailResult.job.manifest.verified, false);
});

function createExportFixture() {
  const families = {
    'family-a': { familyData: { settings: { voice: 'Momo' }, courses: ['course-a'] }, students: { 'student-a1': { evidence: ['evt-a1'], secret: 'only-a1' }, 'student-a2': { evidence: ['evt-a2'], secret: 'only-a2' } } },
    'family-b': { familyData: { settings: { voice: 'B' }, courses: ['course-b'] }, students: { 'student-b1': { evidence: ['evt-b1'], secret: 'only-b1' } } },
  };
  const writes = new Map();
  return {
    writes,
    source: {
      async listStudentIds(familyId) { return Object.keys(families[familyId]?.students || {}); },
      async collectFamily(familyId) { const f = families[familyId]; if (!f) throw new Error('no family'); return structuredClone(f.familyData); },
      async collectStudent(familyId, studentId) { const f = families[familyId]; if (!f || !f.students[studentId]) throw new Error('no student'); return structuredClone(f.students[studentId]); },
    },
    writer: { async put(key, body) { writes.set(key, body); return { bytes: new TextEncoder().encode(body).byteLength }; } },
  };
}

test('导出：只含授权 family/student；受限 parent 白名单；跨家庭泄漏/写失败 fail-closed；checksum/bytes/expiry/审计', async () => {
  const audit = new MemoryArchiveAuditSink();
  const fixture = createExportFixture();
  const job = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW, audit });
  assert.equal(job.requestedStudentIds, null);
  assert.equal(job.allowedStudentIds, null);
  assert.equal(job.expiresAt, new Date(NOW.getTime() + 7 * 86_400_000).toISOString());
  const result = await executeExportJob(job, { source: fixture.source, writer: fixture.writer, audit, now: NOW });
  assert.equal(result.job.status, 'completed');
  assert.equal(result.job.manifest.studentCount, 2);
  assert.ok(result.job.storageKey.startsWith('exports/family-a/'));
  const body = fixture.writes.get(result.job.storageKey);
  assert.ok(body);
  assert.equal(result.job.manifest.bytes, new TextEncoder().encode(body).byteLength);
  assert.match(result.job.manifest.checksum, /^fnv1a-[0-9a-f]{8}$/);
  const payload = JSON.parse(body);
  assert.equal(payload.familyId, 'family-a');
  assert.deepEqual(payload.students.map((item) => item.studentId), ['student-a1', 'student-a2']);
  assert.equal(body.includes('only-b1'), false);
  assert.equal(body.includes('course-b'), false);
  assert.equal(body.includes('only-a1'), true);
  const entries = await audit.list('family-a');
  assert.equal(entries.filter((entry) => entry.action === 'archive.export.requested').length, 1);
  assert.equal(entries.filter((entry) => entry.action === 'archive.export.completed').length, 1);
  assert.equal(JSON.stringify(entries).includes('only-a1'), false, '审计不含导出正文');
  assert.equal(entries.find((entry) => entry.action === 'archive.export.completed').metadata.bytes, result.job.manifest.bytes);
  assert.equal((await audit.list('family-b')).length, 0);

  // 已完成导出重跑：不重复写/重复审计。
  const writesBefore = fixture.writes.size;
  const auditBefore = entries.length;
  const again = await executeExportJob(result.job, { source: fixture.source, writer: fixture.writer, audit, now: NOW });
  assert.equal(again.auditEntries.length, 0);
  assert.equal(fixture.writes.size, writesBefore);
  assert.equal((await audit.list('family-a')).length, auditBefore);

  // 受限 parent：默认只导出白名单学生；显式请求白名单外学生被拒；member 不能导出。
  const limitedAudit = new MemoryArchiveAuditSink();
  const limited = await createExportJob({ actor: limitedParent, familyId: 'family-a', now: NOW, audit: limitedAudit });
  assert.deepEqual(limited.allowedStudentIds, ['student-a1']);
  assert.deepEqual(limited.requestedStudentIds, null);
  const limitedResult = await executeExportJob(limited, { source: fixture.source, writer: fixture.writer, audit: limitedAudit, now: NOW });
  assert.deepEqual(JSON.parse(fixture.writes.get(limitedResult.job.storageKey)).students.map((item) => item.studentId), ['student-a1']);
  await assert.rejects(
    createExportJob({ actor: limitedParent, familyId: 'family-a', studentIds: ['student-a2'], now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  await assert.rejects(
    createExportJob({ actor: memberA, familyId: 'family-a', now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  await assert.rejects(
    createExportJob({ actor: adminB, familyId: 'family-a', now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );

  // 跨家庭泄漏：源数据夹带 family-b → failed、不写对象、审计 failed。
  const leakAudit = new MemoryArchiveAuditSink();
  const leakWrites = new Map();
  const leakSource = {
    async listStudentIds() { return ['student-a1']; },
    async collectFamily() { return { settings: { familyId: 'family-b' } }; },
    async collectStudent() { return { evidence: [] }; },
  };
  const leakJob = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW, audit: leakAudit });
  const leakResult = await executeExportJob(leakJob, { source: leakSource, writer: { async put(key, body) { leakWrites.set(key, body); return {}; } }, audit: leakAudit, now: NOW });
  assert.equal(leakResult.job.status, 'failed');
  assert.match(leakResult.job.failureReason, /其他家庭|范围校验/);
  assert.equal(leakWrites.size, 0, 'fail-closed 不写对象');
  assert.ok((await leakAudit.list('family-a')).some((entry) => entry.action === 'archive.export.failed'));

  // writer 失败：failed，不伪造 completed。
  const writeFailAudit = new MemoryArchiveAuditSink();
  const writeFailJob = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW, audit: writeFailAudit });
  const writeFailResult = await executeExportJob(writeFailJob, { source: fixture.source, writer: { async put() { throw new Error('bucket unavailable'); } }, audit: writeFailAudit, now: NOW });
  assert.equal(writeFailResult.job.status, 'failed');
  assert.match(writeFailResult.job.failureReason, /导出失败/);
  const writeFailEntries = await writeFailAudit.list('family-a');
  assert.equal(writeFailEntries.some((entry) => entry.action === 'archive.export.completed'), false);
  assert.equal(JSON.stringify(writeFailEntries).includes('bucket unavailable'), false);
  assert.equal(JSON.stringify(writeFailEntries).includes('only-a1'), false, '外部错误含正文时不能写入审计');

  // source 抛含正文的原始错误：失败审计/failureReason 只留安全摘要。
  const rawErrorAudit = new MemoryArchiveAuditSink();
  const rawErrorJob = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW, audit: rawErrorAudit });
  const rawErrorResult = await executeExportJob(rawErrorJob, {
    source: { async listStudentIds() { return ['student-a1']; }, async collectFamily() { throw new Error('RAW_SECRET_BODY only-a1'); }, async collectStudent() { return {}; } },
    writer: fixture.writer, audit: rawErrorAudit, now: NOW,
  });
  assert.equal(rawErrorResult.job.status, 'failed');
  assert.match(rawErrorResult.job.failureReason, /导出失败/);
  assert.equal(JSON.stringify(await rawErrorAudit.list('family-a')).includes('RAW_SECRET_BODY'), false);
  assert.equal(rawErrorResult.job.failureReason.includes('RAW_SECRET_BODY'), false);

  // 过期任务不得执行（expiry 不只是记录）。
  const expiredWrites = new Map();
  const expiredAudit = new MemoryArchiveAuditSink();
  const expiredJob = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW, expiresInDays: 1, audit: expiredAudit });
  const expiredResult = await executeExportJob(expiredJob, { source: fixture.source, writer: { async put(key, body) { expiredWrites.set(key, body); return {}; } }, audit: expiredAudit, now: new Date(NOW.getTime() + 2 * 86_400_000) });
  assert.equal(expiredResult.job.status, 'failed');
  assert.match(expiredResult.job.failureReason, /过期/);
  assert.equal(expiredWrites.size, 0);
  assert.equal((await expiredAudit.list('family-a')).some((entry) => entry.action === 'archive.export.completed'), false);

  // writer 返回 bytes 必须与正文 UTF-8 字节数一致；不一致 fail-closed，不 completed。
  const byteWrites = new Map();
  const byteJob = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW });
  const byteResult = await executeExportJob(byteJob, { source: fixture.source, writer: { async put(key, body) { byteWrites.set(key, body); return { bytes: new TextEncoder().encode(body).byteLength }; } }, now: NOW });
  assert.equal(byteResult.job.status, 'completed');
  assert.equal(byteResult.job.manifest.bytes, new TextEncoder().encode(byteWrites.get(byteResult.job.storageKey)).byteLength);
  const mismatchJob = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW });
  const mismatchResult = await executeExportJob(mismatchJob, { source: fixture.source, writer: { async put() { return { bytes: 1 }; } }, now: NOW });
  assert.equal(mismatchResult.job.status, 'failed');
  assert.match(mismatchResult.job.failureReason, /字节数/);

  // 损坏/无效 expiresAt 不得绕过过期检查。
  const invalidExpiryWrites = new Map();
  const invalidExpiryJob = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW });
  invalidExpiryJob.expiresAt = 'not-a-date';
  const invalidExpiryResult = await executeExportJob(invalidExpiryJob, { source: fixture.source, writer: { async put(key, body) { invalidExpiryWrites.set(key, body); return {}; } }, now: NOW });
  assert.equal(invalidExpiryResult.job.status, 'failed');
  assert.match(invalidExpiryResult.job.failureReason, /过期|过期时间无效/);
  assert.equal(invalidExpiryWrites.size, 0);
});

function createConsentFixture() {
  const consents = new Map([
    ['consent-media-a1', { consentId: 'consent-media-a1', familyId: 'family-a', studentId: 'student-a1', userId: 'u-parent-a', consentType: 'media', policyVersion: 'v1', granted: true, grantedAt: NOW.toISOString(), revokedAt: null }],
    ['consent-model-a2', { consentId: 'consent-model-a2', familyId: 'family-a', studentId: 'student-a2', userId: 'u-parent-a', consentType: 'model', policyVersion: 'v1', granted: true, grantedAt: NOW.toISOString(), revokedAt: null }],
    ['consent-model-family', { consentId: 'consent-model-family', familyId: 'family-a', studentId: null, userId: 'u-admin-a', consentType: 'model', policyVersion: 'v1', granted: true, grantedAt: NOW.toISOString(), revokedAt: null }],
    ['consent-media-b1', { consentId: 'consent-media-b1', familyId: 'family-b', studentId: 'student-b1', userId: 'u-admin-b', consentType: 'media', policyVersion: 'v1', granted: true, grantedAt: NOW.toISOString(), revokedAt: null }],
  ]);
  const deletionTargets = new Map([
    ['consent-media-a1', [{ familyId: 'family-a', targetType: 'asset', targetId: 'asset-a' }]],
    ['consent-model-a2', []],
    ['consent-model-family', []],
    ['consent-media-b1', []],
  ]);
  return {
    consents,
    store: {
      async getConsent(familyId, consentId) { const c = consents.get(consentId); return c && c.familyId === familyId ? structuredClone(c) : null; },
      async revokeConsent({ familyId, consentId, revokedBy, revokedAt }) {
        const c = consents.get(consentId);
        if (!c || c.familyId !== familyId) throw new Error('not found');
        const next = { ...c, granted: false, revokedAt };
        consents.set(consentId, next);
        return { consent: structuredClone(next), deletionTargets: structuredClone(deletionTargets.get(consentId) || []) };
      },
    },
  };
}

test('同意撤销：授权/白名单/家庭级仅 admin；触发 follow-up 资产删除并审计；重复撤销幂等', async () => {
  const fixture = createConsentFixture();
  const adapters = createMemoryDeletionAdapters();
  const audit = new MemoryArchiveAuditSink();
  const result = await revokeConsentAndPurge({
    actor: parentA, familyId: 'family-a', consentId: 'consent-media-a1', consentStore: fixture.store, deletionAdapters: adapters, ownership: ownershipResolver(), audit, now: NOW,
  });
  assert.equal(result.alreadyRevoked, false);
  assert.equal(result.consent.revokedAt, NOW.toISOString());
  assert.equal(fixture.consents.get('consent-media-a1').granted, false);
  assert.equal(result.deletionJobs.length, 1);
  assert.equal(result.deletionJobs[0].status, 'completed');
  assert.equal(result.deletionJobs[0].targetType, 'asset');
  assert.equal(adapters.active.objects.has('assets/a/asset-a'), false);
  assert.equal(adapters.active.objects.has('media/a/s1-1'), true, '只清理 consent 指定的资产，不扩大为全学生删除');
  assert.deepEqual(result.errors, []);
  const entries = await audit.list('family-a');
  assert.equal(entries.filter((entry) => entry.action === 'archive.consent.revoked').length, 1);
  assert.equal(entries.filter((entry) => entry.action === 'archive.deletion.completed').length, 1);
  assert.ok(entries.every((entry) => validateArchiveAuditEntry(entry).ok));
  assert.equal(JSON.stringify(entries).includes('assets/a/asset-a'), false, '审计不含资产 key');

  // 重复撤销：幂等，不再产生新删除/审计。
  const auditCount = entries.length;
  const repeated = await revokeConsentAndPurge({ actor: parentA, familyId: 'family-a', consentId: 'consent-media-a1', consentStore: fixture.store, deletionAdapters: adapters, audit, now: new Date(NOW.getTime() + 5000) });
  assert.equal(repeated.alreadyRevoked, true);
  assert.equal(repeated.deletionJobs.length, 0);
  assert.equal((await audit.list('family-a')).length, auditCount);

  // 受限 parent 不能撤销白名单外学生的同意；但可撤销白名单内。
  await assert.rejects(
    revokeConsentAndPurge({ actor: limitedParent, familyId: 'family-a', consentId: 'consent-model-a2', consentStore: fixture.store, deletionAdapters: adapters, audit, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    '受限家长对白名单外已存在 consent 与不存在 consent 必须不可区分',
  );
  await assert.rejects(
    revokeConsentAndPurge({ actor: limitedParent, familyId: 'family-a', consentId: 'consent-does-not-exist', consentStore: fixture.store, deletionAdapters: adapters, audit, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  assert.equal(fixture.consents.get('consent-model-a2').revokedAt, null, '被拒时不得修改 consent');
  // 家庭级 model 同意仅 admin（普通 parent 不行）。
  await assert.rejects(
    revokeConsentAndPurge({ actor: parentA, familyId: 'family-a', consentId: 'consent-model-family', consentStore: fixture.store, deletionAdapters: adapters, audit, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  const adminFamily = await revokeConsentAndPurge({ actor: adminA, familyId: 'family-a', consentId: 'consent-model-family', consentStore: fixture.store, deletionAdapters: adapters, audit, now: NOW });
  assert.equal(adminFamily.consent.revokedAt, NOW.toISOString());
  // 其他家庭管理员不能跨家庭撤销。
  await assert.rejects(
    revokeConsentAndPurge({ actor: adminB, familyId: 'family-a', consentId: 'consent-media-a1', consentStore: fixture.store, deletionAdapters: adapters, audit, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  await assert.rejects(
    revokeConsentAndPurge({ actor: adminB, familyId: 'family-a', consentId: 'consent-does-not-exist', consentStore: fixture.store, deletionAdapters: adapters, audit, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    '跨家庭非成员对存在/不存在 consent 都返回 FORBIDDEN（无 oracle）',
  );
  // 不存在/不属于家庭 → 不泄露存在性。
  await assert.rejects(
    revokeConsentAndPurge({ actor: adminA, familyId: 'family-a', consentId: 'consent-media-b1', consentStore: fixture.store, deletionAdapters: adapters, audit, now: NOW }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );

  // follow-up 删除失败：返回 errors + job failed，但 consent 撤销仍记录；不静默声称清理完成。
  const failFixture = createConsentFixture();
  const failAudit = new MemoryArchiveAuditSink();
  const failAdapters = createMemoryDeletionAdapters({ failObjects: true });
  const failed = await revokeConsentAndPurge({ actor: adminA, familyId: 'family-a', consentId: 'consent-media-a1', consentStore: failFixture.store, deletionAdapters: failAdapters, ownership: ownershipResolver(), audit: failAudit, now: NOW });
  assert.equal(failed.consent.revokedAt, NOW.toISOString());
  assert.equal(failed.deletionJobs[0].status, 'failed');
  assert.equal(failed.errors.length, 1);
  assert.ok((await failAudit.list('family-a')).some((entry) => entry.action === 'archive.deletion.failed'));
  assert.equal((await failAudit.list('family-a')).some((entry) => entry.action === 'archive.deletion.completed'), false);

  // 受限 parent 可撤销白名单内学生 consent；asset 目标自动补 studentId=a1 后通过白名单校验。
  const limitedFixture = createConsentFixture();
  const limitedAdapters = createMemoryDeletionAdapters();
  const limitedAudit = new MemoryArchiveAuditSink();
  const limitedResult = await revokeConsentAndPurge({ actor: limitedParent, familyId: 'family-a', consentId: 'consent-media-a1', consentStore: limitedFixture.store, deletionAdapters: limitedAdapters, ownership: ownershipResolver(), audit: limitedAudit, now: NOW });
  assert.equal(limitedResult.consent.revokedAt, NOW.toISOString());
  assert.equal(limitedResult.deletionJobs[0].status, 'completed');
  assert.equal(limitedAdapters.active.objects.has('assets/a/asset-a'), false);
});
