import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createSqlArchiveJobStore } from '../src/lib/archiveJobStoreSql.ts';
import {
  createDeletionJobFromRequest,
  createExportJobFromRequest,
  listQueuedDeletionRequests,
  listQueuedExportRequests,
  loadArchiveActorForRequest,
} from '../src/lib/archiveWorkerRequests.ts';
import {
  claimDeletionJob,
  claimExportJob,
  finishDeletionClaim,
  finishExportClaim,
} from '../src/lib/archiveWorkerQueue.ts';
import { executeDeletionJob } from '../src/lib/archiveDeletion.ts';
import { executeExportJob } from '../src/lib/archiveExport.ts';

const schemaSql = fs.readFileSync('docs/backend/0001_cloud_archive.sql', 'utf8');
const grantsSql = fs.readFileSync('docs/backend/0002_roles_grants.sql', 'utf8');
const exportGuardSql = fs.readFileSync('docs/backend/0005_export_request_payload_guard.sql', 'utf8');
const deletionGuardSql = fs.readFileSync('docs/backend/0006_deletion_request_target_guard.sql', 'utf8');
const leaseSql = fs.readFileSync('docs/backend/0007_worker_claim_lease.sql', 'utf8');
const retrySql = fs.readFileSync('docs/backend/0008_worker_retry_backoff.sql', 'utf8');
const NOW = new Date('2026-12-22T15:00:00.000Z');
const at = (ms) => new Date(NOW.getTime() + ms);

async function openDb() {
  const db = await PGlite.create();
  await db.exec(schemaSql);
  await db.exec(grantsSql);
  await db.exec(`
    insert into public.users(user_id, auth_subject, display_name) values
      ('u-admin-a', 'auth-admin-a', 'Admin A'), ('u-parent-limited', 'auth-limited', 'Limited Parent'),
      ('u-admin-b', 'auth-admin-b', 'Admin B');
    insert into public.families(family_id, name, created_by) values ('family-a', 'Family A', 'u-admin-a'), ('family-b', 'Family B', 'u-admin-b');
    insert into public.family_memberships(family_id, user_id, role, student_ids) values
      ('family-a', 'u-admin-a', 'family_admin', '{}'),
      ('family-a', 'u-parent-limited', 'parent', array['student-a1']),
      ('family-b', 'u-admin-b', 'family_admin', '{}');
    insert into public.students(student_id, family_id, display_name) values
      ('student-a1', 'family-a', 'A1'), ('student-a2', 'family-a', 'A2'), ('student-b1', 'family-b', 'B1');
  `);
  await db.exec(exportGuardSql);
  await db.exec(deletionGuardSql);
  await db.exec(leaseSql);
  await db.exec(retrySql);
  await db.exec(retrySql);
  await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
  return db;
}

async function asUser(db, userId) {
  await db.exec('reset role;');
  await db.query("select set_config('app.user_id', $1, false)", [userId]);
  await db.exec('set role archive_app;');
}

function deletionAdapters(fail = false) {
  return {
    async deleteDatabaseRows() {
      if (fail) throw new Error('db delete failed');
      return { deletedRows: 2, objectKeys: [], vectorKeys: [], cacheTags: [] };
    },
    async deleteObjects() { return 0; },
    async deleteVectors() { return 0; },
    async invalidateCache() { return 0; },
    async scheduleBackupPurge(_target, days) { return { purgeAfter: new Date(NOW.getTime() + days * 86_400_000).toISOString() }; },
    async verifyCleanup() { return { clean: true, residual: [] }; },
  };
}

async function prepareDeletionRequest(db, id) {
  await asUser(db, 'u-parent-limited');
  await db.query(
    `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
     values ($1, 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $2)`,
    [id, NOW.toISOString()],
  );
  await db.exec('reset role;');
  await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
  const request = (await listQueuedDeletionRequests(db, 'family-a')).find((item) => item.deletionJobId === id);
  const actor = await loadArchiveActorForRequest(db, 'family-a', 'u-parent-limited');
  const job = await createDeletionJobFromRequest({ client: db, request, actor, now: NOW });
  await createSqlArchiveJobStore(db).saveDeletionJob(job);
  return job;
}

test('D-4g 删除失败重试：finish failed 写指数退避 next_attempt_at；到期重领；成功清空；max_attempts 达上限后死信不可领', async () => {
  const db = await openDb();
  try {
    const store = createSqlArchiveJobStore(db);
    await asUser(db, 'u-parent-limited');
    // 0008：app 不能自设 max_attempts/next_attempt_at 放大重试。
    await assert.rejects(
      db.query("insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, max_attempts) values ('del-too-many', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, 20)"),
      /row-level security|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, next_attempt_at) values ('del-scheduled', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, now())"),
      /row-level security|violates/i,
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    await prepareDeletionRequest(db, 'del-retry-1');
    const c1 = await claimDeletionJob(db, { workerId: 'worker-1', now: NOW, leaseMs: 30_000 });
    assert.equal(c1.attempts, 1);
    const failed1 = await executeDeletionJob(c1.job, { adapters: deletionAdapters(true), now: at(1_000) });
    assert.equal(failed1.job.status, 'failed');
    assert.equal(await finishDeletionClaim(db, { job: failed1.job, workerId: 'worker-1', attempts: 1, now: at(1_000) }), true);
    let raw = await db.query("select status, attempts, next_attempt_at, failure_reason, claimed_by from public.deletion_jobs where deletion_job_id = 'del-retry-1'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(raw.rows[0].attempts, 1);
    assert.equal(raw.rows[0].failure_reason, '步骤 database_rows 失败');
    assert.equal(new Date(raw.rows[0].next_attempt_at).toISOString(), at(2_000).toISOString(), '首次失败退避 1s（finish now + 1s）');
    assert.equal(await claimDeletionJob(db, { workerId: 'worker-2', now: at(1_500) }), null, '退避未到期不重领');
    const c2 = await claimDeletionJob(db, { workerId: 'worker-2', now: at(2_000), leaseMs: 30_000 });
    assert.ok(c2, 'next_attempt_at 到期等号可重领');
    assert.equal(c2.attempts, 2);
    assert.equal(c2.workerId, 'worker-2');
    raw = await db.query("select status, attempts, next_attempt_at, claimed_by from public.deletion_jobs where deletion_job_id = 'del-retry-1'");
    assert.equal(raw.rows[0].status, 'running');
    assert.equal(raw.rows[0].next_attempt_at, null);
    const success = await executeDeletionJob(c2.job, { adapters: deletionAdapters(false), now: at(3_000) });
    assert.equal(success.job.status, 'completed');
    assert.equal(await finishDeletionClaim(db, { job: success.job, workerId: 'worker-2', attempts: 2, now: at(3_000) }), true);
    raw = await db.query("select status, attempts, next_attempt_at from public.deletion_jobs where deletion_job_id = 'del-retry-1'");
    assert.equal(raw.rows[0].status, 'completed');
    assert.equal(raw.rows[0].attempts, 2);
    assert.equal(raw.rows[0].next_attempt_at, null);
    assert.equal((await store.getDeletionJob('del-retry-1')).status, 'completed');

    // 死信：max_attempts=2；两次 failed 后 attempts=2 → next_attempt_at null，不再可领（failed + attempts>=max）。
    await prepareDeletionRequest(db, 'del-retry-dead');
    await db.query("update public.deletion_jobs set max_attempts = 2 where deletion_job_id = 'del-retry-dead'");
    const d1 = await claimDeletionJob(db, { workerId: 'worker-1', now: at(10_000), leaseMs: 30_000 });
    assert.equal(d1.attempts, 1);
    const df1 = await executeDeletionJob(d1.job, { adapters: deletionAdapters(true), now: at(11_000) });
    assert.equal(await finishDeletionClaim(db, { job: df1.job, workerId: 'worker-1', attempts: 1, now: at(11_000) }), true);
    raw = await db.query("select status, attempts, next_attempt_at from public.deletion_jobs where deletion_job_id = 'del-retry-dead'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(new Date(raw.rows[0].next_attempt_at).toISOString(), at(12_000).toISOString(), '第二次失败退避 2s');
    const d2 = await claimDeletionJob(db, { workerId: 'worker-2', now: at(12_000), leaseMs: 30_000 });
    assert.equal(d2.attempts, 2);
    const df2 = await executeDeletionJob(d2.job, { adapters: deletionAdapters(true), now: at(13_000) });
    assert.equal(await finishDeletionClaim(db, { job: df2.job, workerId: 'worker-2', attempts: 2, now: at(13_000) }), true);
    raw = await db.query("select status, attempts, next_attempt_at from public.deletion_jobs where deletion_job_id = 'del-retry-dead'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(raw.rows[0].attempts, 2);
    assert.equal(raw.rows[0].next_attempt_at, null, '达到 max_attempts 后不再安排重试（死信）');
    assert.equal(await claimDeletionJob(db, { workerId: 'worker-3', now: at(1_000_000) }), null, '死信不再可领');
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4g 导出失败重试：退避/到期重领/成功；max_attempts=1 直接死信；app 不能伪造 max_attempts', async () => {
  const db = await openDb();
  try {
    const store = createSqlArchiveJobStore(db);
    await asUser(db, 'u-parent-limited');
    await assert.rejects(
      db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, max_attempts) values ('exp-forged-max', 'family-a', 'u-parent-limited', 20)"),
      /row-level security|violates/i,
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    async function prepare(id) {
      await asUser(db, 'u-parent-limited');
      await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ($1, 'family-a', 'u-parent-limited', $2)", [id, NOW.toISOString()]);
      await db.exec('reset role;');
      await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
      const request = (await listQueuedExportRequests(db, 'family-a')).find((item) => item.exportJobId === id);
      const actor = await loadArchiveActorForRequest(db, 'family-a', 'u-parent-limited');
      const job = await createExportJobFromRequest({ client: db, request, actor, now: NOW });
      await store.saveExportJob(job);
      return job;
    }
    const writes = new Map();
    const source = {
      async listStudentIds() { return ['student-a1', 'student-a2']; },
      async collectFamily() { return { settings: { voice: 'Momo' } }; },
      async collectStudent(_familyId, studentId) { return { evidence: [studentId] }; },
    };
    const failingWriter = { async put() { throw new Error('bucket unavailable'); } };
    const goodWriter = { async put(key, body) { writes.set(key, body); return { bytes: new TextEncoder().encode(body).byteLength }; } };

    await prepare('exp-retry-1');
    const c1 = await claimExportJob(db, { workerId: 'worker-1', now: NOW, leaseMs: 30_000 });
    const f1 = await executeExportJob(c1.job, { source, writer: failingWriter, now: at(1_000) });
    assert.equal(f1.job.status, 'failed');
    assert.equal(await finishExportClaim(db, { job: f1.job, workerId: 'worker-1', attempts: 1, now: at(1_000) }), true);
    let raw = await db.query("select status, attempts, next_attempt_at, storage_key from public.export_jobs where export_job_id = 'exp-retry-1'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(new Date(raw.rows[0].next_attempt_at).toISOString(), at(2_000).toISOString());
    assert.equal(raw.rows[0].storage_key, null);
    assert.equal(await claimExportJob(db, { workerId: 'worker-2', now: at(1_500) }), null);
    const c2 = await claimExportJob(db, { workerId: 'worker-2', now: at(2_000), leaseMs: 30_000 });
    assert.equal(c2.attempts, 2);
    const s2 = await executeExportJob(c2.job, { source, writer: goodWriter, now: at(3_000) });
    assert.equal(s2.job.status, 'completed');
    assert.equal(await finishExportClaim(db, { job: s2.job, workerId: 'worker-2', attempts: 2, now: at(3_000) }), true);
    raw = await db.query("select status, attempts, next_attempt_at, storage_key from public.export_jobs where export_job_id = 'exp-retry-1'");
    assert.equal(raw.rows[0].status, 'completed');
    assert.equal(raw.rows[0].attempts, 2);
    assert.equal(raw.rows[0].next_attempt_at, null);
    assert.ok(raw.rows[0].storage_key);
    assert.equal((await store.getExportJob('exp-retry-1')).status, 'completed');

    // max_attempts=1：第一次失败即死信（next_attempt_at null / 不再可领）。
    await prepare('exp-retry-dead');
    await db.query("update public.export_jobs set max_attempts = 1 where export_job_id = 'exp-retry-dead'");
    const d1 = await claimExportJob(db, { workerId: 'worker-1', now: at(10_000), leaseMs: 30_000 });
    assert.equal(d1.attempts, 1);
    const df = await executeExportJob(d1.job, { source, writer: failingWriter, now: at(11_000) });
    assert.equal(df.job.status, 'failed');
    assert.equal(await finishExportClaim(db, { job: df.job, workerId: 'worker-1', attempts: 1, now: at(11_000) }), true);
    raw = await db.query("select status, attempts, next_attempt_at from public.export_jobs where export_job_id = 'exp-retry-dead'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(raw.rows[0].attempts, 1);
    assert.equal(raw.rows[0].next_attempt_at, null);
    assert.equal(await claimExportJob(db, { workerId: 'worker-2', now: at(1_000_000) }), null);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});
