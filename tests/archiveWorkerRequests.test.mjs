import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { ArchiveAccessError } from '../src/lib/archiveContracts.ts';
import { createSqlArchiveAuditSink } from '../src/lib/archiveAuditSql.ts';
import { createSqlArchiveJobStore } from '../src/lib/archiveJobStoreSql.ts';
import { createSqlArchiveOwnershipResolver } from '../src/lib/archiveOwnershipSql.ts';
import {
  createDeletionJobFromRequest,
  createExportJobFromRequest,
  listQueuedDeletionRequests,
  listQueuedExportRequests,
  loadArchiveActorForRequest,
} from '../src/lib/archiveWorkerRequests.ts';
import { executeDeletionJob } from '../src/lib/archiveDeletion.ts';
import { executeExportJob } from '../src/lib/archiveExport.ts';

const schemaSql = fs.readFileSync('docs/backend/0001_cloud_archive.sql', 'utf8');
const grantsSql = fs.readFileSync('docs/backend/0002_roles_grants.sql', 'utf8');
const ownershipSql = fs.readFileSync('docs/backend/0003_archive_ownership.sql', 'utf8');
const guardSql = fs.readFileSync('docs/backend/0004_ownership_write_guard.sql', 'utf8');
const exportGuardSql = fs.readFileSync('docs/backend/0005_export_request_payload_guard.sql', 'utf8');
const deletionGuardSql = fs.readFileSync('docs/backend/0006_deletion_request_target_guard.sql', 'utf8');
const leaseSql = fs.readFileSync('docs/backend/0007_worker_claim_lease.sql', 'utf8');
const NOW = new Date('2026-12-22T13:00:00.000Z');

async function openDb() {
  const db = await PGlite.create();
  await db.exec(schemaSql);
  await db.exec(grantsSql);
  await db.exec(ownershipSql);
  await db.exec(`
    insert into public.users(user_id, auth_subject, display_name) values
      ('u-admin-a', 'auth-admin-a', 'Admin A'), ('u-parent-limited', 'auth-limited', 'Limited Parent'),
      ('u-parent-a', 'auth-parent-a', 'Parent A'), ('u-admin-b', 'auth-admin-b', 'Admin B');
    insert into public.families(family_id, name, created_by) values ('family-a', 'Family A', 'u-admin-a'), ('family-b', 'Family B', 'u-admin-b');
    insert into public.family_memberships(family_id, user_id, role, student_ids) values
      ('family-a', 'u-admin-a', 'family_admin', '{}'),
      ('family-a', 'u-parent-limited', 'parent', array['student-a1']),
      ('family-a', 'u-parent-a', 'parent', '{}'),
      ('family-b', 'u-admin-b', 'family_admin', '{}');
    insert into public.students(student_id, family_id, display_name) values
      ('student-a1', 'family-a', 'A1'), ('student-a2', 'family-a', 'A2'), ('student-b1', 'family-b', 'B1');
    insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash, student_id, status) values
      ('doc-a1', 'family-a', 'Doc A1', 'pdf_text', 'sha256:a1', 'student-a1', 'published'),
      ('doc-a2', 'family-a', 'Doc A2', 'pdf_text', 'sha256:a2', 'student-a2', 'published');
    insert into public.content_assets(asset_id, family_id, document_id, storage_key, mime_type, byte_size, sha256, status, student_id) values
      ('asset-a2', 'family-a', 'doc-a2', 'objects/a2', 'application/pdf', 10, 'sha256:a2', 'active', 'student-a2');
    insert into public.parental_consents(consent_id, family_id, student_id, user_id, consent_type, policy_version, granted, granted_at) values
      ('consent-a1', 'family-a', 'student-a1', 'u-parent-a', 'media', 'v1', true, now()),
      ('consent-b1', 'family-b', 'student-b1', 'u-admin-b', 'media', 'v1', true, now());
  `);
  await db.exec(guardSql);
  await db.exec(exportGuardSql);
  await db.exec(deletionGuardSql);
  await db.exec(leaseSql);
  await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
  return db;
}

async function asUser(db, userId) {
  await db.exec('reset role;');
  await db.query("select set_config('app.user_id', $1, false)", [userId]);
  await db.exec('set role archive_app;');
}

function deletionAdapters() {
  return {
    async deleteDatabaseRows() { return { deletedRows: 2, objectKeys: [], vectorKeys: [], cacheTags: [] }; },
    async deleteObjects() { return 0; },
    async deleteVectors() { return 0; },
    async invalidateCache() { return 0; },
    async scheduleBackupPurge(_target, days) { return { purgeAfter: new Date(NOW.getTime() + days * 86_400_000).toISOString() }; },
    async verifyCleanup() { return { clean: true, residual: [] }; },
  };
}

test('D-4e 删除请求→job：按 DB 成员关系重新授权；limited parent 的 student-a1 请求完成；其 doc-a2 请求被 worker 拒', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    const store = createSqlArchiveJobStore(db);
    const ownership = createSqlArchiveOwnershipResolver(db);
    const createdAt = NOW.toISOString();

    await asUser(db, 'u-parent-limited');
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-req-a1', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [createdAt],
    );
    // D-1 RLS 不检查 document 归属：parent 可以插入 doc-a2 请求；Worker 必须重新授权拒绝。
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-req-doc-a2', 'family-a', 'u-parent-limited', 'document', 'doc-a2', 'queued', '{}'::jsonb, $1)`,
      [createdAt],
    );
    await assert.rejects(
      db.query("insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest) values ('del-req-a2', 'family-a', 'u-parent-limited', 'student', 'student-a2', 'queued', '{}'::jsonb)"),
      /row-level security|violates/i,
      'student target 的 RLS 白名单仍生效',
    );
    // 0006 RLS：admin 也不能创建跨家庭 family/consent 请求。
    await asUser(db, 'u-admin-a');
    await assert.rejects(
      db.query("insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest) values ('del-req-family-b', 'family-a', 'u-admin-a', 'family', 'family-b', 'queued', '{}'::jsonb)"),
      /row-level security|violates/i,
      'family targetId 必须等于 familyId',
    );
    await assert.rejects(
      db.query("insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest) values ('del-req-consent-b1', 'family-a', 'u-admin-a', 'consent', 'consent-b1', 'queued', '{}'::jsonb)"),
      /row-level security|violates/i,
      'consent 必须属于请求家庭',
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    const requests = await listQueuedDeletionRequests(db, 'family-a');
    assert.deepEqual(requests.map((request) => request.deletionJobId), ['del-req-a1', 'del-req-doc-a2']);
    assert.equal(requests[0].requestedBy, 'u-parent-limited');
    assert.equal(requests[0].createdAt, createdAt);
    assert.equal(requests[1].targetType, 'document');
    const actor = await loadArchiveActorForRequest(db, 'family-a', 'u-parent-limited');
    assert.equal(actor.userId, 'u-parent-limited');
    assert.deepEqual(actor.memberships[0].studentIds, ['student-a1']);
    assert.equal(await loadArchiveActorForRequest(db, 'family-a', 'u-admin-b'), null, '跨家庭非成员');
    assert.equal(await loadArchiveActorForRequest(db, 'family-a', 'u-ghost'), null);

    // 即使绕过 RLS 直接写入跨家庭 family/consent/student 请求行（模拟坏 DB/旧数据），Worker 重新授权仍须拒绝。
    await db.exec(`
      insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at) values
        ('del-cross-family', 'family-a', 'u-admin-a', 'family', 'family-b', 'queued', '{}'::jsonb, '${createdAt}'),
        ('del-cross-consent', 'family-a', 'u-admin-a', 'consent', 'consent-b1', 'queued', '{}'::jsonb, '${createdAt}'),
        ('del-cross-student', 'family-a', 'u-admin-a', 'student', 'student-b1', 'queued', '{}'::jsonb, '${createdAt}');
    `);

    // a1 的学生删除请求：Worker 以 DB actor 重建 D-3 job，复用请求 ID，写 requested 审计，执行并保存。
    const job = await createDeletionJobFromRequest({ client: db, request: requests[0], actor, ownership, audit, now: NOW });
    assert.equal(job.deletionJobId, 'del-req-a1');
    assert.equal(job.requestedBy, 'u-parent-limited');
    assert.equal(job.manifest.target.targetId, 'student-a1');
    assert.equal(job.createdAt, createdAt);
    assert.equal(job.status, 'queued');
    const executed = await executeDeletionJob(job, { adapters: deletionAdapters(), audit, now: new Date(NOW.getTime() + 1000) });
    assert.equal(executed.job.status, 'completed');
    await store.saveDeletionJob(executed.job);
    const loaded = await store.getDeletionJob('del-req-a1');
    assert.equal(loaded.status, 'completed');
    assert.equal(loaded.manifest.verified, true);
    const entries = await audit.list('family-a');
    assert.deepEqual(entries.map((entry) => entry.action), ['archive.deletion.requested', 'archive.deletion.completed']);
    assert.equal(entries[0].targetId, 'student-a1');
    assert.equal(entries[0].actorUserId, 'u-parent-limited');
    // 已完成请求重放：重读 DB 行不再是 queued → 拒绝，不能把 completed 覆回 queued 或重复 requested 审计。
    await assert.rejects(
      createDeletionJobFromRequest({ client: db, request: requests[0], actor, ownership, audit, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    assert.equal((await audit.list('family-a')).length, 2);

    // doc-a2 请求：DB actor 仅为白名单 a1 → createDeletionJob 的 ownership/actorCan 拒绝；请求保持 queued，未完成。
    await assert.rejects(
      createDeletionJobFromRequest({ client: db, request: requests[1], actor, ownership, audit, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    const docRequestRow = await db.query("select status, manifest::text as manifest from public.deletion_jobs where deletion_job_id = 'del-req-doc-a2'");
    assert.equal(docRequestRow.rows[0].status, 'queued');
    assert.equal(docRequestRow.rows[0].manifest, '{}');
    assert.equal((await audit.list('family-a')).length, 2, '被拒请求不产生 requested/completed 审计');

    // 身份不一致/非成员 actor 不能初始化请求。
    const adminActor = await loadArchiveActorForRequest(db, 'family-a', 'u-admin-a');
    await assert.rejects(
      createDeletionJobFromRequest({ client: db, request: requests[1], actor: adminActor, ownership, audit, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    );
    await assert.rejects(
      createDeletionJobFromRequest({ client: db, request: requests[1], actor: null, ownership, audit, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    );
    // 无 ownership resolver 的 document 请求即使请求人 actor 匹配也拒绝（D-4a 强制）。
    await assert.rejects(
      createDeletionJobFromRequest({ client: db, request: requests[1], actor, audit, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    // 跨家庭 target 请求（bad old rows）：admin actor + 全量权限也不能通过；family/consent/student 统一拒绝。
    const crossRequests = (await listQueuedDeletionRequests(db, 'family-a')).filter((request) => request.deletionJobId.startsWith('del-cross-'));
    assert.equal(crossRequests.length, 3);
    for (const crossRequest of crossRequests) {
      await assert.rejects(
        createDeletionJobFromRequest({ client: db, request: crossRequest, actor: adminActor, ownership, audit, now: NOW }),
        (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
        `跨家庭 ${crossRequest.targetType} 请求必须被拒`,
      );
    }
    for (const id of ['del-cross-family', 'del-cross-consent', 'del-cross-student']) {
      const row = await db.query('select status, manifest::text as manifest from public.deletion_jobs where deletion_job_id = $1', [id]);
      assert.equal(row.rows[0].status, 'queued');
      assert.equal(row.rows[0].manifest, '{}');
    }
    assert.equal((await audit.list('family-a')).length, 2, '跨家庭被拒请求不产生审计');
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4e 导出请求→job：重新按当前成员关系计算 allowed（不信任 payload）；limited parent 只导出 a1；撤销成员/身份不符被拒', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    const store = createSqlArchiveJobStore(db);
    const createdAt = NOW.toISOString();
    await asUser(db, 'u-parent-limited');
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-req-limited', 'family-a', 'u-parent-limited', $1)", [createdAt]);
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
    await asUser(db, 'u-admin-a');
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-req-admin', 'family-a', 'u-admin-a', $1)", [createdAt]);
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    const requests = await listQueuedExportRequests(db, 'family-a');
    assert.deepEqual(requests.map((request) => request.exportJobId), ['exp-req-admin', 'exp-req-limited']);
    const limitedActor = await loadArchiveActorForRequest(db, 'family-a', 'u-parent-limited');
    const adminActor = await loadArchiveActorForRequest(db, 'family-a', 'u-admin-a');

    const limitedJob = await createExportJobFromRequest({ client: db, request: requests[1], actor: limitedActor, audit, now: NOW });
    assert.equal(limitedJob.exportJobId, 'exp-req-limited');
    assert.equal(limitedJob.requestedBy, 'u-parent-limited');
    assert.deepEqual(limitedJob.allowedStudentIds, ['student-a1'], 'allowed 由 DB 成员白名单重新计算，不读 payload');
    assert.equal(limitedJob.requestedStudentIds, null);
    assert.equal(limitedJob.createdAt, createdAt);
    assert.equal(limitedJob.expiresAt, new Date(NOW.getTime() + 7 * 86_400_000).toISOString());
    const adminJob = await createExportJobFromRequest({ client: db, request: requests[0], actor: adminActor, now: NOW });
    assert.equal(adminJob.exportJobId, 'exp-req-admin');
    assert.equal(adminJob.allowedStudentIds, null, 'admin 当前无白名单限制 → 全部允许学生');

    // 身份不一致/空 actor：在请求仍 queued 时拒绝（服务端重读请求行、以 DB requested_by 为准）。
    await assert.rejects(
      createExportJobFromRequest({ client: db, request: requests[0], actor: limitedActor, audit, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    );
    await assert.rejects(
      createExportJobFromRequest({ client: db, request: requests[1], actor: adminActor, audit, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    );
    await assert.rejects(
      createExportJobFromRequest({ client: db, request: requests[0], actor: null, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    );

    // 执行 limited job：源列出 a1/a2，但只允许 a1；输出只含 a1 学生。
    const writes = new Map();
    const source = {
      async listStudentIds() { return ['student-a1', 'student-a2']; },
      async collectFamily() { return { settings: { voice: 'Momo' } }; },
      async collectStudent(_familyId, studentId) { return { evidence: [studentId] }; },
    };
    const writer = { async put(key, body) { writes.set(key, body); return { bytes: new TextEncoder().encode(body).byteLength }; } };
    const executed = await executeExportJob(limitedJob, { source, writer, audit, now: new Date(NOW.getTime() + 1000) });
    assert.equal(executed.job.status, 'completed');
    assert.equal(executed.job.manifest.studentCount, 1);
    const payload = JSON.parse(writes.get(executed.job.storageKey));
    assert.deepEqual(payload.students.map((student) => student.studentId), ['student-a1']);
    assert.equal(writes.get(executed.job.storageKey).includes('only-a2'), false);
    await store.saveExportJob(executed.job);
    const loaded = await store.getExportJob('exp-req-limited');
    assert.equal(loaded.status, 'completed');
    assert.deepEqual(loaded.allowedStudentIds, ['student-a1']);
    const entries = await audit.list('family-a');
    assert.deepEqual(entries.map((entry) => entry.action), ['archive.export.requested', 'archive.export.completed']);
    assert.equal(entries[0].actorUserId, 'u-parent-limited');
    assert.equal(JSON.stringify(entries).includes('Momo'), false);

    // 已完成请求重放：重读 DB 行不再是 queued → 拒绝，不能把 completed 覆回 queued。
    await assert.rejects(
      createExportJobFromRequest({ client: db, request: requests[1], actor: limitedActor, audit, now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
    );
    assert.equal((await store.getExportJob('exp-req-limited')).status, 'completed');
    assert.equal((await audit.list('family-a')).length, 2);
    // 先撤销 limited parent 的成员关系（active→revoked），再 load actor → null；新 queued 请求不能初始化。
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-req-limited-2', 'family-a', 'u-parent-limited', $1)", [createdAt]);
    await db.query("update public.family_memberships set status = 'revoked' where family_id = 'family-a' and user_id = 'u-parent-limited'");
    assert.equal(await loadArchiveActorForRequest(db, 'family-a', 'u-parent-limited'), null);
    const afterRevokeRequest = { exportJobId: 'exp-req-limited-2', familyId: 'family-a', requestedBy: 'u-parent-limited', createdAt };
    await assert.rejects(
      createExportJobFromRequest({ client: db, request: afterRevokeRequest, actor: await loadArchiveActorForRequest(db, 'family-a', 'u-parent-limited'), now: NOW }),
      (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
    );
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});
