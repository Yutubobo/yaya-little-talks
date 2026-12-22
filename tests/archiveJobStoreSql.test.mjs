import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { validateArchiveAuditEntry } from '../src/lib/archiveAudit.ts';
import { createSqlArchiveAuditSink } from '../src/lib/archiveAuditSql.ts';
import { createSqlArchiveJobStore } from '../src/lib/archiveJobStoreSql.ts';
import { createDeletionJob, executeDeletionJob } from '../src/lib/archiveDeletion.ts';
import { createExportJob, executeExportJob } from '../src/lib/archiveExport.ts';
import { buildAuditEntry } from '../src/lib/archiveAudit.ts';

const schemaSql = fs.readFileSync('docs/backend/0001_cloud_archive.sql', 'utf8');
const grantsSql = fs.readFileSync('docs/backend/0002_roles_grants.sql', 'utf8');
const exportGuardSql = fs.readFileSync('docs/backend/0005_export_request_payload_guard.sql', 'utf8');
const leaseSql = fs.readFileSync('docs/backend/0007_worker_claim_lease.sql', 'utf8');
const NOW = new Date('2026-12-22T12:00:00.000Z');
const adminA = { userId: 'u-admin-a', memberships: [{ familyId: 'family-a', role: 'family_admin' }] };

async function openDb() {
  const db = await PGlite.create();
  await db.exec(schemaSql);
  await db.exec(grantsSql);
  await db.exec(exportGuardSql);
  await db.exec(leaseSql);
  await db.exec(exportGuardSql); // 幂等
  await db.exec(`
    insert into public.users(user_id, auth_subject, display_name) values
      ('u-admin-a', 'auth-admin-a', 'Admin A'), ('u-parent-limited', 'auth-limited', 'Limited Parent');
    insert into public.families(family_id, name, created_by) values ('family-a', 'Family A', 'u-admin-a');
    insert into public.family_memberships(family_id, user_id, role, student_ids) values
      ('family-a', 'u-admin-a', 'family_admin', '{}'),
      ('family-a', 'u-parent-limited', 'parent', array['student-a1']);
    insert into public.students(student_id, family_id, display_name) values ('student-a1', 'family-a', 'A1');
  `);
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
    async deleteDatabaseRows() { return { deletedRows: 4, objectKeys: [], vectorKeys: [], cacheTags: [] }; },
    async deleteObjects() { return 0; },
    async deleteVectors() { return 0; },
    async invalidateCache() { return 0; },
    async scheduleBackupPurge(_target, days) { return { purgeAfter: new Date(NOW.getTime() + days * 86_400_000).toISOString() }; },
    async verifyCleanup() { return { clean: true, residual: [] }; },
  };
}

test('D-4d 删除 job SQL 往返 + 审计落库：queued→completed、manifest/审计可读、重复审计拒绝；archive_app 不能 UPDATE job / 写审计', async () => {
  const db = await openDb();
  try {
    const store = createSqlArchiveJobStore(db);
    const audit = createSqlArchiveAuditSink(db);
    const target = { familyId: 'family-a', targetType: 'student', targetId: 'student-a1' };
    const job = await createDeletionJob({ actor: adminA, target, now: NOW, audit });
    await store.saveDeletionJob(job);
    const queued = await store.getDeletionJob(job.deletionJobId);
    assert.equal(queued.status, 'queued');
    assert.equal(queued.familyId, 'family-a');
    assert.equal(queued.requestedBy, 'u-admin-a');
    assert.equal(queued.createdAt, NOW.toISOString());
    assert.deepEqual(queued.manifest, job.manifest);
    assert.equal(queued.completedAt, undefined);
    assert.equal((await store.listDeletionJobs('family-a')).length, 1);
    assert.equal(await store.getDeletionJob('del-unknown'), null);
    const requestedAudit = await audit.list('family-a');
    assert.equal(requestedAudit.length, 1);
    assert.equal(requestedAudit[0].action, 'archive.deletion.requested');
    assert.ok(validateArchiveAuditEntry(requestedAudit[0]).ok);

    const executed = await executeDeletionJob(job, { adapters: deletionAdapters(), audit, now: new Date(NOW.getTime() + 1000) });
    assert.equal(executed.job.status, 'completed');
    await store.saveDeletionJob(executed.job);
    const loaded = await store.getDeletionJob(job.deletionJobId);
    assert.equal(loaded.status, 'completed');
    assert.equal(loaded.completedAt, new Date(NOW.getTime() + 1000).toISOString());
    assert.equal(loaded.manifest.verified, true);
    assert.equal(loaded.manifest.backupPurgeAfter, new Date(NOW.getTime() + 30 * 86_400_000).toISOString());
    const entries = await audit.list('family-a');
    assert.deepEqual(entries.map((entry) => entry.action), ['archive.deletion.requested', 'archive.deletion.completed']);
    assert.ok(entries.every((entry) => validateArchiveAuditEntry(entry).ok));
    assert.equal(entries[1].metadata.deletedRows, 4);
    assert.equal(entries[1].createdAt, new Date(NOW.getTime() + 1000).toISOString());
    // 只追加：重复 audit_id 被主键拒绝。
    await assert.rejects(audit.append(entries[0]), /duplicate key|unique/i);

    // RLS：archive_app（admin/parent）可读本家庭 job、可 INSERT queued 请求（D-1 要求 manifest='{}'），
    // 但不能通过 store 写完整 manifest / UPDATE 状态 / 写审计——这些必须由受控 Worker 角色完成。
    await asUser(db, 'u-admin-a');
    assert.equal((await store.listDeletionJobs('family-a'))[0].status, 'completed');
    const appJob = await createDeletionJob({ actor: adminA, target, now: new Date(NOW.getTime() + 5000) });
    await assert.rejects(store.saveDeletionJob(appJob), /row-level security|violates|permission denied/i, '完整 manifest 不能由 family 角色插入');
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-request-1', 'family-a', 'u-admin-a', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [new Date(NOW.getTime() + 5000).toISOString()],
    );
    const requestRow = await db.query("select status, manifest::text as manifest from public.deletion_jobs where deletion_job_id = 'del-request-1'");
    assert.equal(requestRow.rows[0].status, 'queued');
    assert.equal(requestRow.rows[0].manifest, '{}');
    // app 请求行 manifest='{}' 不能被当成受控 job 加载（get/list 均 fail-closed）。
    await assert.rejects(store.getDeletionJob('del-request-1'), /manifest/);
    await assert.rejects(store.listDeletionJobs('family-a'), /manifest/);
    // save 前校验 manifest：坏版本不得落库。
    await assert.rejects(store.saveDeletionJob({ ...job, manifest: { ...job.manifest, version: 2 } }), /manifest 无效/);
    try {
      await store.saveDeletionJob({ ...loaded, status: 'running' });
    } catch {
      // RLS 无 UPDATE 策略：可能报错或 0 行；两种都不改变状态。
    }
    assert.equal((await db.query('select status from public.deletion_jobs where deletion_job_id = $1', [job.deletionJobId])).rows[0].status, 'completed', 'archive_app 不能把 job 改成 running（RLS 无 UPDATE 策略）');
    await assert.rejects(
      audit.append(buildAuditEntry({ familyId: 'family-a', actorUserId: 'u-admin-a', action: 'archive.forged', now: NOW })),
      /row-level security|violates|permission denied/i,
    );
    assert.equal((await audit.list('family-a')).length, 2, '家庭角色不能伪造审计');
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4d 导出 job SQL 往返：请求/允许学生、storage_key、payload 清单、过期时间与审计持久化', async () => {
  const db = await openDb();
  try {
    const store = createSqlArchiveJobStore(db);
    const audit = createSqlArchiveAuditSink(db);
    const writes = new Map();
    const source = {
      async listStudentIds() { return ['student-a1']; },
      async collectFamily() { return { settings: { voice: 'Momo' } }; },
      async collectStudent(_familyId, studentId) { return { evidence: [studentId] }; },
    };
    const writer = { async put(key, body) { writes.set(key, body); return { bytes: new TextEncoder().encode(body).byteLength }; } };
    const job = await createExportJob({ actor: adminA, familyId: 'family-a', now: NOW, audit });
    await store.saveExportJob(job);
    const queued = await store.getExportJob(job.exportJobId);
    assert.equal(queued.status, 'queued');
    assert.equal(queued.format, 'json');
    assert.equal(queued.requestedStudentIds, null);
    assert.equal(queued.allowedStudentIds, null);
    assert.equal(queued.expiresAt, job.expiresAt);
    assert.equal(queued.completedAt, undefined);
    assert.equal((await store.listExportJobs('family-a')).length, 1);
    assert.equal(await store.getExportJob('exp-unknown'), null);

    const executedAt = new Date(NOW.getTime() + 1000);
    const executed = await executeExportJob(job, { source, writer, audit, now: executedAt });
    assert.equal(executed.job.status, 'completed');
    await store.saveExportJob(executed.job);
    const loaded = await store.getExportJob(job.exportJobId);
    assert.equal(loaded.status, 'completed');
    assert.equal(loaded.storageKey, executed.job.storageKey);
    assert.equal(loaded.manifest.checksum, executed.job.manifest.checksum);
    assert.equal(loaded.manifest.studentCount, 1);
    assert.equal(loaded.completedAt, executedAt.toISOString());
    assert.ok(writes.has(loaded.storageKey));
    const entries = await audit.list('family-a');
    assert.deepEqual(entries.map((entry) => entry.action), ['archive.export.requested', 'archive.export.completed']);
    assert.ok(entries.every((entry) => validateArchiveAuditEntry(entry).ok));
    assert.equal(entries[1].metadata.studentCount, 1);
    assert.equal(JSON.stringify(entries).includes('Momo'), false, '审计不含导出正文');

    // 受限 parent 的 job 映射：requested/allowed 学生保留并回读。
    const limited = { userId: 'u-parent-limited', memberships: [{ familyId: 'family-a', role: 'parent', studentIds: ['student-a1'] }] };
    const limitedJob = await createExportJob({ actor: limited, familyId: 'family-a', now: new Date(NOW.getTime() + 1000) });
    await store.saveExportJob(limitedJob);
    const limitedLoaded = await store.getExportJob(limitedJob.exportJobId);
    assert.deepEqual(limitedLoaded.allowedStudentIds, ['student-a1']);
    assert.equal(limitedLoaded.requestedStudentIds, null);

    // RLS：家庭角色只能 INSERT 空 payload 的 queued 导出请求；伪造 allowedStudentIds 的 payload 被拒；
    // 空 payload 请求行不能被 job store 当成受控 job 直接加载（fail-closed，Worker 必须先初始化）。
    await asUser(db, 'u-admin-a');
    await assert.rejects(
      db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, payload) values ('exp-forged', 'family-a', 'u-admin-a', '{\"allowedStudentIds\":[\"student-a2\"]}'::jsonb)"),
      /row-level security|violates/i,
    );
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by) values ('exp-request-1', 'family-a', 'u-admin-a')");
    const requestPayload = await db.query("select payload::text as payload from public.export_jobs where export_job_id = 'exp-request-1'");
    assert.equal(requestPayload.rows[0].payload, '{}');
    await assert.rejects(store.getExportJob('exp-request-1'), /不是受控 job store payload|expires_at 缺失/);
    // archive_app 不能通过 store 写入带受控 payload 的 export job（0005 拒绝非空 payload）。
    const appExportJob = await createExportJob({ actor: adminA, familyId: 'family-a', now: new Date(NOW.getTime() + 2000) });
    await assert.rejects(store.saveExportJob(appExportJob), /row-level security|violates|permission denied/i);

    // 坏 payload 字段/状态/expiry：映射层 fail-closed（不把缺失字段当全量允许）。
    const stubStore = (row) => createSqlArchiveJobStore({ async query() { return { rows: [row] }; } });
    const baseExportRow = {
      export_job_id: 'exp-bad', family_id: 'family-a', requested_by: 'u-admin-a', status: 'completed', format: 'json',
      storage_key: 'exports/family-a/exp-bad.json', payload: { schemaVersion: 1, requestedStudentIds: null, allowedStudentIds: null },
      created_at: NOW.toISOString(), completed_at: NOW.toISOString(), expires_at: new Date(NOW.getTime() + 7 * 86_400_000).toISOString(),
    };
    await assert.rejects(stubStore({ ...baseExportRow, payload: { schemaVersion: 1, requestedStudentIds: null } }).getExportJob('exp-bad'), /缺少 requestedStudentIds/);
    await assert.rejects(stubStore({ ...baseExportRow, payload: { ...baseExportRow.payload, allowedStudentIds: 'student-a1' } }).getExportJob('exp-bad'), /必须为 null 或字符串数组/);
    await assert.rejects(stubStore({ ...baseExportRow, expires_at: null }).getExportJob('exp-bad'), /expires_at 缺失/);
    await assert.rejects(stubStore({ ...baseExportRow, status: 'expired' }).getExportJob('exp-bad'), /不受 D-3 映射支持/);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});
