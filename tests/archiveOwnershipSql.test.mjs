import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { ArchiveAccessError } from '../src/lib/archiveContracts.ts';
import { createDeletionJob } from '../src/lib/archiveDeletion.ts';
import { createSqlArchiveOwnershipResolver } from '../src/lib/archiveOwnershipSql.ts';

const schemaSql = fs.readFileSync('docs/backend/0001_cloud_archive.sql', 'utf8');
const grantsSql = fs.readFileSync('docs/backend/0002_roles_grants.sql', 'utf8');
const ownershipSql = fs.readFileSync('docs/backend/0003_archive_ownership.sql', 'utf8');
const NOW = new Date('2026-12-22T10:00:00.000Z');
const limitedParent = { userId: 'u-parent-limited', memberships: [{ familyId: 'family-a', role: 'parent', studentIds: ['student-a1'] }] };
const adminA = { userId: 'u-admin-a', memberships: [{ familyId: 'family-a', role: 'family_admin' }] };
const adminB = { userId: 'u-admin-b', memberships: [{ familyId: 'family-b', role: 'family_admin' }] };

async function openDb({ seed = true } = {}) {
  const db = await PGlite.create();
  await db.exec(schemaSql);
  await db.exec(ownershipSql);
  await db.exec(ownershipSql); // 幂等：第二次执行不报错
  if (seed) {
    await db.exec(`
      insert into public.users(user_id, auth_subject, display_name) values
        ('u-admin-a', 'auth-admin-a', 'Admin A'), ('u-parent-limited', 'auth-limited', 'Limited Parent'), ('u-admin-b', 'auth-admin-b', 'Admin B');
      insert into public.families(family_id, name, created_by) values
        ('family-a', 'Family A', 'u-admin-a'), ('family-b', 'Family B', 'u-admin-b');
      insert into public.family_memberships(family_id, user_id, role, student_ids) values
        ('family-a', 'u-admin-a', 'family_admin', '{}'),
        ('family-a', 'u-parent-limited', 'parent', array['student-a1']),
        ('family-b', 'u-admin-b', 'family_admin', '{}');
      insert into public.students(student_id, family_id, display_name) values
        ('student-a1', 'family-a', 'A1'), ('student-a2', 'family-a', 'A2'), ('student-b1', 'family-b', 'B1');
      insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash, student_id, status) values
        ('doc-a1', 'family-a', 'Doc A1', 'pdf_text', 'sha256:a1', 'student-a1', 'published'),
        ('doc-a2', 'family-a', 'Doc A2', 'pdf_text', 'sha256:a2', 'student-a2', 'published'),
        ('doc-family', 'family-a', 'Doc Family', 'pdf_text', 'sha256:f', null, 'published'),
        ('doc-deleted', 'family-a', 'Doc Deleted', 'pdf_text', 'sha256:del', 'student-a1', 'deleted'),
        ('doc-b1', 'family-b', 'Doc B1', 'pdf_text', 'sha256:b1', 'student-b1', 'published');
      insert into public.content_assets(asset_id, family_id, document_id, storage_key, mime_type, byte_size, sha256, status, student_id, deleted_at) values
        ('asset-a1', 'family-a', 'doc-a1', 'objects/a1', 'application/pdf', 10, 'sha256:a1', 'active', 'student-a1', null),
        ('asset-a2', 'family-a', 'doc-a2', 'objects/a2', 'application/pdf', 10, 'sha256:a2', 'active', 'student-a2', null),
        ('asset-family', 'family-a', 'doc-family', 'objects/f', 'application/pdf', 10, 'sha256:f', 'active', null, null),
        ('asset-pending', 'family-a', 'doc-a1', 'objects/p', 'application/pdf', 10, 'sha256:p', 'pending_delete', 'student-a1', null),
        ('asset-deleted', 'family-a', 'doc-a1', 'objects/del', 'application/pdf', 10, 'sha256:del', 'deleted', 'student-a1', now()),
        ('asset-b1', 'family-b', 'doc-b1', 'objects/b1', 'application/pdf', 10, 'sha256:b1', 'active', 'student-b1', null);
      insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash, student_id, status, deleted_at) values
        ('doc-softdel', 'family-a', 'Doc Soft Deleted', 'pdf_text', 'sha256:soft', 'student-a1', 'published', now());
      insert into public.content_assets(asset_id, family_id, document_id, storage_key, mime_type, byte_size, sha256, status, student_id, deleted_at) values
        ('asset-softdel', 'family-a', 'doc-a1', 'objects/soft', 'application/pdf', 10, 'sha256:soft', 'active', 'student-a1', now());
      insert into public.import_jobs(import_job_id, family_id, document_id, status, file_name, content_hash) values
        ('job-a2', 'family-a', 'doc-a2', 'imported', 'a2.pdf', 'sha256:a2');
    `);
  }
  await db.exec(grantsSql);
  await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
  return db;
}

async function asUser(db, userId) {
  await db.exec('reset role;');
  await db.query("select set_config('app.user_id', $1, false)", [userId]);
  await db.exec('set role archive_app;');
}

test('0003 归属迁移：可选 student_id 列/复合 FK 防跨家庭/删除学生只清 student_id/重复执行幂等', async () => {
  const db = await openDb();
  try {
    const cols = await db.query("select table_name, column_name from information_schema.columns where table_schema='public' and column_name='student_id' and table_name in ('textbook_documents','content_assets')");
    assert.deepEqual(cols.rows.map((row) => row.table_name).sort(), ['content_assets', 'textbook_documents']);

    // 非同家庭 student_id 被复合 FK 拒绝（即使 family_id 自身合法）。
    await assert.rejects(
      db.exec("insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash, student_id) values ('doc-bad', 'family-a', 'Bad', 'pdf_text', 'sha256:bad', 'student-b1')"),
      /foreign key|violates/i,
    );
    await assert.rejects(
      db.exec("insert into public.content_assets(asset_id, family_id, document_id, storage_key, mime_type, byte_size, sha256, student_id) values ('asset-bad', 'family-a', 'doc-a1', 'objects/bad', 'application/pdf', 1, 'sha256:bad', 'student-b1')"),
      /foreign key|violates/i,
    );
    // 不存在的 student_id 同样拒绝。
    await assert.rejects(
      db.exec("insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash, student_id) values ('doc-bad2', 'family-a', 'Bad2', 'pdf_text', 'sha256:bad2', 'student-ghost')"),
      /foreign key|violates/i,
    );
    // UPDATE 也不能把归属改到其他家庭/不存在学生。
    await assert.rejects(
      db.exec("update public.textbook_documents set student_id = 'student-b1' where document_id = 'doc-a1'"),
      /foreign key|violates/i,
    );
    await assert.rejects(
      db.exec("update public.content_assets set student_id = 'student-ghost' where asset_id = 'asset-a1'"),
      /foreign key|violates/i,
    );

    // 删除学生：只把关联文档/资产的 student_id 清空并保留 family_id（不级联删内容，也不误清 family）。
    await db.exec("delete from public.students where student_id = 'student-a2'");
    const docs = await db.query("select family_id, student_id from public.textbook_documents where document_id = 'doc-a2'");
    assert.equal(docs.rows[0].family_id, 'family-a');
    assert.equal(docs.rows[0].student_id, null);
    const assets = await db.query("select family_id, student_id from public.content_assets where asset_id = 'asset-a2'");
    assert.equal(assets.rows[0].family_id, 'family-a');
    assert.equal(assets.rows[0].student_id, null);
    // 其他学生归属不受影响。
    const other = await db.query("select student_id from public.textbook_documents where document_id = 'doc-a1'");
    assert.equal(other.rows[0].student_id, 'student-a1');
    // import_jobs 仍保留 family_id/document_id（不受 student_id 清空影响）。
    const importJob = await db.query("select family_id, document_id from public.import_jobs where import_job_id = 'job-a2'");
    assert.deepEqual(importJob.rows[0], { family_id: 'family-a', document_id: 'doc-a2' });
  } finally {
    await db.close();
  }
});

test('SQL 归属解析器 + PGlite RLS 联调：真实 student_id 解析/软删排除/跨家庭不泄漏/删除编排白名单强制', async () => {
  const db = await openDb();
  try {
    const resolver = createSqlArchiveOwnershipResolver(db);
    const target = (targetType, targetId) => ({ familyId: 'family-a', targetType, targetId });

    // 受限 parent（RLS 家庭级允许读文档/资产元数据）：resolver 返回真实归属，供编排层做白名单校验。
    await asUser(db, 'u-parent-limited');
    assert.equal((await resolver.resolve(target('document', 'doc-a1'))).studentId, 'student-a1');
    assert.equal((await resolver.resolve(target('document', 'doc-a2'))).studentId, 'student-a2');
    assert.equal((await resolver.resolve(target('document', 'doc-family'))).studentId, null);
    assert.equal((await resolver.resolve(target('document', 'doc-deleted'))), null, '已删除文档不解析');
    assert.equal((await resolver.resolve(target('document', 'doc-softdel'))), null, 'deleted_at 非空（即使 status=published）不解析');
    assert.equal((await resolver.resolve(target('asset', 'asset-a1'))).studentId, 'student-a1');
    assert.equal((await resolver.resolve(target('asset', 'asset-a2'))).studentId, 'student-a2');
    assert.equal((await resolver.resolve(target('asset', 'asset-family'))).studentId, null);
    assert.equal((await resolver.resolve(target('asset', 'asset-pending'))).studentId, 'student-a1', 'pending_delete 仍可被删除流程解析');
    assert.equal((await resolver.resolve(target('asset', 'asset-deleted'))), null, '已删除资产不解析');
    assert.equal((await resolver.resolve(target('asset', 'asset-softdel'))), null, 'deleted_at 非空（即使 status=active）不解析');
    assert.equal(await resolver.resolve(target('document', 'doc-unknown')), null);
    assert.equal(await resolver.resolve(target('asset', 'asset-unknown')), null);
    assert.equal((await resolver.resolve(target('asset', 'asset-b1'))), null, '跨家庭行被 RLS 隐藏（不泄漏）');

    // 真实 DB 归属 + 删除编排：自报 a1 不能删 a2 的文档/资产；白名单内 a1 允许；家庭级/owner=null 非 admin 统一 INVALID_EVENT。
    await assert.rejects(
      createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2', studentId: 'student-a1' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    await assert.rejects(
      createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'document', targetId: 'doc-a2' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    await assert.rejects(
      createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-family' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    const allowedAsset = await createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a1' }, ownership: resolver, now: NOW });
    assert.equal(allowedAsset.manifest.target.studentId, 'student-a1');
    const allowedDoc = await createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'document', targetId: 'doc-a1' }, ownership: resolver, now: NOW });
    assert.equal(allowedDoc.manifest.target.studentId, 'student-a1');
    // 已删除/未知目标：不存在或无权访问。
    await assert.rejects(
      createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'document', targetId: 'doc-deleted' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    await assert.rejects(
      createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-unknown' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );

    await asUser(db, 'u-admin-a');
    assert.equal((await resolver.resolve(target('asset', 'asset-a1'))).studentId, 'student-a1');
    const adminFamilyAsset = await createDeletionJob({ actor: adminA, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-family' }, ownership: resolver, now: NOW });
    assert.equal(adminFamilyAsset.manifest.target.studentId, undefined);
    // 跨家庭：adminA 解析 family-b 文档被 RLS 隐藏 → null；创建删除任务在解析前已 FORBIDDEN。
    assert.equal(await resolver.resolve({ familyId: 'family-b', targetType: 'document', targetId: 'doc-b1' }), null);
    await assert.rejects(
      createDeletionJob({ actor: adminA, target: { familyId: 'family-b', targetType: 'document', targetId: 'doc-b1' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    );

    await asUser(db, 'u-admin-b');
    assert.equal((await resolver.resolve({ familyId: 'family-b', targetType: 'document', targetId: 'doc-b1' })).studentId, 'student-b1');
    assert.equal((await resolver.resolve({ familyId: 'family-b', targetType: 'asset', targetId: 'asset-b1' })).studentId, 'student-b1');
    const allowedB = await createDeletionJob({ actor: adminB, target: { familyId: 'family-b', targetType: 'document', targetId: 'doc-b1' }, ownership: resolver, now: NOW });
    assert.equal(allowedB.manifest.target.studentId, 'student-b1');
    assert.equal(await resolver.resolve(target('document', 'doc-a1')), null, '家庭 B 看不到家庭 A 文档');
    await asUser(db, 'u-admin-a');

    // query 异常上抛；畸形归属值不得当 owner=null。
    const throwingResolver = createSqlArchiveOwnershipResolver({ async query() { throw new Error('db unavailable'); } });
    await assert.rejects(throwingResolver.resolve(target('asset', 'asset-a1')), /db unavailable/);
    for (const bad of [undefined, 123, '', 'bad id']) {
      const malformedResolver = createSqlArchiveOwnershipResolver({ async query() { return { rows: [{ family_id: 'family-a', student_id: bad }] }; } });
      await assert.rejects(
        malformedResolver.resolve(target('asset', 'asset-a1')),
        (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
        `student_id=${String(bad)} 应判归属无效`,
      );
    }
    const mismatchedFamilyResolver = createSqlArchiveOwnershipResolver({ async query() { return { rows: [{ family_id: 'family-b', student_id: 'student-b1' }] }; } });
    assert.equal(await mismatchedFamilyResolver.resolve(target('asset', 'asset-a1')), null);
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});
