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
const guardSql = fs.readFileSync('docs/backend/0004_ownership_write_guard.sql', 'utf8');
const NOW = new Date('2026-12-22T11:00:00.000Z');
const limitedParent = { userId: 'u-parent-limited', memberships: [{ familyId: 'family-a', role: 'parent', studentIds: ['student-a1'] }] };
const adminA = { userId: 'u-admin-a', memberships: [{ familyId: 'family-a', role: 'family_admin' }] };
const adminB = { userId: 'u-admin-b', memberships: [{ familyId: 'family-b', role: 'family_admin' }] };

async function openDb() {
  const db = await PGlite.create();
  await db.exec(schemaSql);
  await db.exec(grantsSql);
  await db.exec(ownershipSql);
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
      ('doc-b1', 'family-b', 'Doc B1', 'pdf_text', 'sha256:b1', 'student-b1', 'published');
    insert into public.content_assets(asset_id, family_id, document_id, storage_key, mime_type, byte_size, sha256, status, student_id) values
      ('asset-a1', 'family-a', 'doc-a1', 'objects/a1', 'application/pdf', 10, 'sha256:a1', 'active', 'student-a1'),
      ('asset-a2', 'family-a', 'doc-a2', 'objects/a2', 'application/pdf', 10, 'sha256:a2', 'active', 'student-a2'),
      ('asset-family', 'family-a', 'doc-family', 'objects/f', 'application/pdf', 10, 'sha256:f', 'active', null),
      ('asset-b1', 'family-b', 'doc-b1', 'objects/b1', 'application/pdf', 10, 'sha256:b1', 'active', 'student-b1');
  `);
  await db.exec(guardSql);
  await db.exec(guardSql); // 幂等
  await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
  return db;
}

async function asUser(db, userId) {
  await db.exec('reset role;');
  await db.query("select set_config('app.user_id', $1, false)", [userId]);
  await db.exec('set role archive_app;');
}

test('0004 列级权限：archive_app 不能直接写 student_id（INSERT/UPDATE），其他列仍可写；RPC 仅 family_admin 可调用', async () => {
  const db = await openDb();
  try {
    await asUser(db, 'u-parent-limited');
    // 直接改 student_id（UPDATE）被列级权限拒绝——即使行是 RLS 允许更新的家庭文档。
    await assert.rejects(
      db.exec("update public.textbook_documents set student_id = 'student-a1' where document_id = 'doc-a2'"),
      /permission denied|insufficient privilege/i,
    );
    await assert.rejects(
      db.exec("update public.content_assets set student_id = 'student-a1' where asset_id = 'asset-a2'"),
      /permission denied|insufficient privilege/i,
    );
    // 绕过变体：CTE 子查询 UPDATE、ON CONFLICT DO UPDATE 同样不能写 student_id。
    await assert.rejects(
      db.exec("with candidate as (select 'student-a1'::text as sid) update public.textbook_documents set student_id = (select sid from candidate) where document_id = 'doc-a2'"),
      /permission denied|insufficient privilege/i,
    );
    await assert.rejects(
      db.exec("insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash) values ('doc-a2', 'family-a', 'Conflict', 'pdf_text', 'sha256:c') on conflict (document_id) do update set student_id = 'student-a1'"),
      /permission denied|insufficient privilege/i,
    );
    // 关联/文件定位列不能由 archive_app 改：防止把 a2 的 asset 改挂到 a1 的 document 后借级联删除。
    await assert.rejects(
      db.exec("update public.content_assets set document_id = 'doc-a1' where asset_id = 'asset-a2'"),
      /permission denied|insufficient privilege/i,
    );
    await assert.rejects(
      db.exec("update public.content_assets set storage_key = 'objects/steal' where asset_id = 'asset-a2'"),
      /permission denied|insufficient privilege/i,
    );
    await assert.rejects(
      db.exec("update public.textbook_documents set document_id = 'doc-steal' where document_id = 'doc-a2'"),
      /permission denied|insufficient privilege/i,
    );
    assert.equal((await db.query("select student_id from public.textbook_documents where document_id = 'doc-a2'")).rows[0].student_id, 'student-a2');
    assert.equal((await db.query("select document_id from public.content_assets where asset_id = 'asset-a2'")).rows[0].document_id, 'doc-a2');
    // INSERT 带 student_id 也被拒绝；不带 student_id 的普通插入仍允许（parent 可导入/写其他列）。
    await assert.rejects(
      db.exec("insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash, student_id) values ('doc-illegal', 'family-a', 'Illegal', 'pdf_text', 'sha256:x', 'student-a1')"),
      /permission denied|insufficient privilege/i,
    );
    await db.exec("insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash) values ('doc-parent-new', 'family-a', 'Parent New', 'pdf_text', 'sha256:new')");
    // 其他列（title/status）仍可更新（不改变既有 parent 写权限）。
    await db.exec("update public.textbook_documents set title = 'Doc A2 renamed' where document_id = 'doc-a2'");
    assert.equal((await db.query("select title from public.textbook_documents where document_id = 'doc-a2'")).rows[0].title, 'Doc A2 renamed');
    // 受限 parent 不能通过 RPC 改归属（仅 family_admin）。
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a2', 'student-a1']),
      /only family_admin/i,
    );
    // 被拒后归属仍是 a2。
    assert.equal((await db.query("select student_id from public.textbook_documents where document_id = 'doc-a2'")).rows[0].student_id, 'student-a2');

    // 权限事实：列级 student_id INSERT/UPDATE 对 archive_app=false；普通列/SELECT 仍 true。
    await db.exec('reset role;');
    const privilege = async (table, column, privilegeType) => (await db.query(
      'select has_column_privilege($1,$2,$3,$4) as allowed', ['archive_app', `public.${table}`, column, privilegeType],
    )).rows[0].allowed;
    assert.equal(await privilege('textbook_documents', 'student_id', 'INSERT'), false);
    assert.equal(await privilege('textbook_documents', 'student_id', 'UPDATE'), false);
    assert.equal(await privilege('textbook_documents', 'title', 'UPDATE'), true);
    assert.equal(await privilege('textbook_documents', 'document_id', 'UPDATE'), false);
    assert.equal(await privilege('textbook_documents', 'family_id', 'UPDATE'), false);
    assert.equal(await privilege('textbook_documents', 'document_id', 'INSERT'), true);
    assert.equal(await privilege('textbook_documents', 'student_id', 'SELECT'), true);
    assert.equal(await privilege('content_assets', 'student_id', 'INSERT'), false);
    assert.equal(await privilege('content_assets', 'student_id', 'UPDATE'), false);
    assert.equal(await privilege('content_assets', 'status', 'UPDATE'), true);
    assert.equal(await privilege('content_assets', 'document_id', 'UPDATE'), false);
    assert.equal(await privilege('content_assets', 'storage_key', 'UPDATE'), false);
    assert.equal(await privilege('content_assets', 'family_id', 'UPDATE'), false);
    assert.equal(await privilege('content_assets', 'document_id', 'INSERT'), true);
    const fnPrivilege = await db.query("select has_function_privilege('archive_app', 'app.set_archive_target_student(text,text,text,text)', 'EXECUTE') as allowed");
    assert.equal(fnPrivilege.rows[0].allowed, true);
    // PUBLIC/无授权角色不能执行 RPC（不能借函数绕过列权限）。
    await db.exec('create role outsider_guard nologin nosuperuser;');
    await db.exec('grant usage on schema app to outsider_guard;');
    await db.exec('set role outsider_guard;');
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a2', 'student-a1']),
      /permission denied for function|permission denied/i,
    );
    await db.exec('reset role;');

    // admin 也不能直接写 student_id（必须走 RPC）；普通插入仍可。
    await asUser(db, 'u-admin-a');
    await assert.rejects(
      db.exec("update public.textbook_documents set student_id = 'student-a1' where document_id = 'doc-a2'"),
      /permission denied|insufficient privilege/i,
    );
    await assert.rejects(
      db.exec("insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash, student_id) values ('doc-admin-illegal', 'family-a', 'Illegal', 'pdf_text', 'sha256:y', 'student-a1')"),
      /permission denied|insufficient privilege/i,
    );
    // RPC 正常路径：admin 同家庭学生/NULL/错误输入。
    await db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a2', 'student-a1']);
    assert.equal((await db.query("select student_id from public.textbook_documents where document_id = 'doc-a2'")).rows[0].student_id, 'student-a1');
    await db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'asset', 'asset-a2', null]);
    assert.equal((await db.query("select student_id from public.content_assets where asset_id = 'asset-a2'")).rows[0].student_id, null);
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a1', 'student-ghost']),
      /student not found in family/i,
    );
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a1', 'student-b1']),
      /student not found in family/i,
    );
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a1', '']),
      /invalid student id/i,
    );
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-ghost', 'student-a1']),
      /archive target not found/i,
    );
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'family', 'family-a', null]),
      /unsupported archive target type/i,
    );
    // 跨家庭 admin：同家庭 role 校验先拒绝。
    await asUser(db, 'u-admin-b');
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a2', 'student-a1']),
      /only family_admin/i,
    );
    assert.equal((await db.query("select student_id from public.textbook_documents where document_id = 'doc-a2'")).rows[0], undefined, 'adminB 看不到 family-a 文档（RLS）');
    await asUser(db, 'u-admin-a');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('0004 关闭 parent 改归属绕过：limited parent 直接写/RPC 均失败，resolver 仍按 DB a2 拒绝；admin RPC 改归属后 resolver 跟随', async () => {
  const db = await openDb();
  try {
    const resolver = createSqlArchiveOwnershipResolver(db);
    const target = { familyId: 'family-a', targetType: 'document', targetId: 'doc-a2' };
    await asUser(db, 'u-parent-limited');
    await assert.rejects(
      db.exec("update public.textbook_documents set student_id = 'student-a1' where document_id = 'doc-a2'"),
      /permission denied|insufficient privilege/i,
    );
    await assert.rejects(
      db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a2', 'student-a1']),
      /only family_admin/i,
    );
    assert.equal((await resolver.resolve(target)).studentId, 'student-a2', '被拒后修复前的绕过不可达');
    await assert.rejects(
      createDeletionJob({ actor: limitedParent, target: { ...target, studentId: 'student-a1' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    await assert.rejects(
      createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2', studentId: 'student-a1' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    // 直接写 asset 归属同样不行（RPC 只 admin）。
    await assert.rejects(
      db.exec("update public.content_assets set student_id = 'student-a1' where asset_id = 'asset-a2'"),
      /permission denied|insufficient privilege/i,
    );

    // admin 通过 RPC 把 doc-a2 改归 a1：这是受控管理动作；resolver 随 DB 更新，受限 parent 此时才可按 a1 删除。
    await asUser(db, 'u-admin-a');
    await db.query("select app.set_archive_target_student($1,$2,$3,$4)", ['family-a', 'document', 'doc-a2', 'student-a1']);
    assert.equal((await resolver.resolve(target)).studentId, 'student-a1');
    assert.equal((await resolver.resolve({ familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2' })).studentId, 'student-a2');
    await asUser(db, 'u-parent-limited');
    const afterAdminReassign = await createDeletionJob({ actor: limitedParent, target: { ...target, studentId: 'student-a1' }, ownership: resolver, now: NOW });
    assert.equal(afterAdminReassign.manifest.target.studentId, 'student-a1');
    // 但 asset-a2 归属仍是 a2 → 仍拒绝。
    await assert.rejects(
      createDeletionJob({ actor: limitedParent, target: { familyId: 'family-a', targetType: 'asset', targetId: 'asset-a2' }, ownership: resolver, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    await asUser(db, 'u-admin-a');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});
