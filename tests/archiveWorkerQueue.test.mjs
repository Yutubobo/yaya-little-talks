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
  renewDeletionClaim,
  renewExportClaim,
} from '../src/lib/archiveWorkerQueue.ts';
import { executeDeletionJob } from '../src/lib/archiveDeletion.ts';
import { executeExportJob } from '../src/lib/archiveExport.ts';

const schemaSql = fs.readFileSync('docs/backend/0001_cloud_archive.sql', 'utf8');
const grantsSql = fs.readFileSync('docs/backend/0002_roles_grants.sql', 'utf8');
const exportGuardSql = fs.readFileSync('docs/backend/0005_export_request_payload_guard.sql', 'utf8');
const deletionGuardSql = fs.readFileSync('docs/backend/0006_deletion_request_target_guard.sql', 'utf8');
const leaseSql = fs.readFileSync('docs/backend/0007_worker_claim_lease.sql', 'utf8');
const retrySql = fs.readFileSync('docs/backend/0008_worker_retry_backoff.sql', 'utf8');
const NOW = new Date('2026-12-22T14:00:00.000Z');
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
  await db.exec(leaseSql); // 幂等
  await db.exec(retrySql); // D-4g：claim/finish SQL 引用 next_attempt_at/max_attempts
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
    async deleteDatabaseRows() { return { deletedRows: 3, objectKeys: [], vectorKeys: [], cacheTags: [] }; },
    async deleteObjects() { return 0; },
    async deleteVectors() { return 0; },
    async invalidateCache() { return 0; },
    async scheduleBackupPurge(_target, days) { return { purgeAfter: new Date(NOW.getTime() + days * 86_400_000).toISOString() }; },
    async verifyCleanup() { return { clean: true, residual: [] }; },
  };
}

test('D-4f 删除 claim/lease：原子领取/续租/过期重领；旧 attempts 完成写回被拒；app 不能伪造 claim 字段', async () => {
  const db = await openDb();
  try {
    const store = createSqlArchiveJobStore(db);
    const createdAt = NOW.toISOString();
    await asUser(db, 'u-parent-limited');
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-claim-a1', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [createdAt],
    );
    // 0007：app 不能插入带 claimed_by/claimed_at/lease/attempts 的请求行。
    await assert.rejects(
      db.query(
        `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, claimed_by, attempts)
         values ('del-forged-claim', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, 'worker-1', 1)`,
      ),
      /row-level security|violates/i,
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    const requests = await listQueuedDeletionRequests(db, 'family-a');
    assert.deepEqual(requests.map((request) => request.deletionJobId), ['del-claim-a1']);
    const actor = await loadArchiveActorForRequest(db, 'family-a', 'u-parent-limited');
    const job = await createDeletionJobFromRequest({ client: db, request: requests[0], actor, now: NOW });
    let raw;
    assert.equal(await claimDeletionJob(db, { workerId: 'worker-0', now: NOW }), null, '未初始化（空 manifest）请求不可 claim');
    assert.equal(await claimDeletionJob(db, { workerId: 'worker-1', now: NOW, familyId: 'family-b' }), null, 'familyId 过滤不匹配不领');
    await store.saveDeletionJob(job); // queued + 完整 manifest（已初始化）

    const first = await claimDeletionJob(db, { workerId: 'worker-1', now: NOW, leaseMs: 60_000, familyId: 'family-a' });
    assert.equal(first.job.deletionJobId, 'del-claim-a1');
    assert.equal(first.job.status, 'running');
    assert.equal(first.workerId, 'worker-1');
    assert.equal(first.attempts, 1);
    assert.equal(first.claimedAt, NOW.toISOString());
    assert.equal(first.leaseExpiresAt, at(60_000).toISOString());
    // 迟到 store.save*Job 不能把已 claim 的 running 重置 queued（否则可被错误重领）。
    await store.saveDeletionJob({ ...first.job, status: 'queued' });
    raw = await db.query("select status, claimed_by, attempts from public.deletion_jobs where deletion_job_id = 'del-claim-a1'");
    assert.equal(raw.rows[0].status, 'running');
    assert.equal(raw.rows[0].claimed_by, 'worker-1');
    assert.equal(await claimDeletionJob(db, { workerId: 'worker-2', now: at(1_000), leaseMs: 60_000 }), null, '租约有效期内不能重复领取');
    assert.equal(await renewDeletionClaim(db, { deletionJobId: 'del-claim-a1', workerId: 'worker-2', attempts: 1, now: at(2_000) }), null, '非持有者不能续租');
    assert.equal(await renewDeletionClaim(db, { deletionJobId: 'del-claim-a1', workerId: 'worker-1', attempts: 2, now: at(2_000) }), null, '错 attempts 不能续租');
    await assert.rejects(renewDeletionClaim(db, { deletionJobId: 'del-claim-a1', workerId: 'worker-1', now: at(2_000) }), /attempts 无效/);
    const renewed = await renewDeletionClaim(db, { deletionJobId: 'del-claim-a1', workerId: 'worker-1', attempts: 1, now: at(30_000), leaseMs: 60_000 });
    assert.deepEqual(renewed, { leaseExpiresAt: at(90_000).toISOString(), attempts: 1 });
    assert.equal(await claimDeletionJob(db, { workerId: 'worker-2', now: at(60_001), leaseMs: 60_000 }), null, '续租后 lease 到 90s；60.001s 仍有效不能重领');

    const executed = await executeDeletionJob(first.job, { adapters: deletionAdapters(), now: at(40_000) });
    assert.equal(executed.job.status, 'completed');
    await assert.rejects(
      finishDeletionClaim(db, { job: executed.job, workerId: 'worker-1', attempts: 1, now: at(40_000), retryable: 'false' }),
      /retryable 必须为布尔值/,
    );
    const staleWrongWorker = await finishDeletionClaim(db, { job: executed.job, workerId: 'worker-2', attempts: 1, now: at(40_000) });
    assert.equal(staleWrongWorker, false);
    const finished = await finishDeletionClaim(db, { job: executed.job, workerId: 'worker-1', attempts: 1, now: at(40_000) });
    assert.equal(finished, true);
    const loaded = await store.getDeletionJob('del-claim-a1');
    assert.equal(loaded.status, 'completed');
    raw = await db.query("select status, claimed_by, attempts, lease_expires_at, manifest->>'version' as version from public.deletion_jobs where deletion_job_id = 'del-claim-a1'");
    assert.equal(raw.rows[0].status, 'completed');
    assert.equal(raw.rows[0].claimed_by, 'worker-1');
    assert.equal(raw.rows[0].attempts, 1);
    assert.equal(raw.rows[0].lease_expires_at, null);
    assert.equal(raw.rows[0].version, '1');
    assert.equal(await claimDeletionJob(db, { workerId: 'worker-2', now: at(200_000) }), null, 'completed 不可再领');

    // 第二个 job：worker-1 领取后租约过期，worker-2 重领 attempts=2；worker-1 的迟到完成写回必须失败。
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-claim-a2', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [createdAt],
    );
    const req2 = (await listQueuedDeletionRequests(db, 'family-a')).find((request) => request.deletionJobId === 'del-claim-a2');
    const job2 = await createDeletionJobFromRequest({ client: db, request: req2, actor, now: NOW });
    await store.saveDeletionJob(job2);
    const claim1 = await claimDeletionJob(db, { workerId: 'worker-1', now: NOW, leaseMs: 10_000 });
    assert.equal(claim1.attempts, 1);
    const claim2 = await claimDeletionJob(db, { workerId: 'worker-2', now: at(10_000), leaseMs: 30_000 });
    assert.ok(claim2, '租约过期后应可被其他 worker 重领');
    assert.equal(claim2.job.deletionJobId, 'del-claim-a2');
    assert.equal(claim2.workerId, 'worker-2');
    assert.equal(claim2.attempts, 2);
    assert.equal(claim2.leaseExpiresAt, at(40_000).toISOString(), 'lease 到期等号边界可重领');
    // worker-1 的迟到完成写回：attempts=1 已过期（当前 attempts=2）→ false，且不得覆盖行。
    const staleJob = { ...claim1.job, status: 'completed', completedAt: at(11_000).toISOString(), manifest: { ...claim1.job.manifest, verified: true } };
    assert.equal(await finishDeletionClaim(db, { job: staleJob, workerId: 'worker-1', attempts: 1, now: at(11_000) }), false);
    raw = await db.query("select status, claimed_by, attempts from public.deletion_jobs where deletion_job_id = 'del-claim-a2'");
    assert.equal(raw.rows[0].status, 'running');
    assert.equal(raw.rows[0].claimed_by, 'worker-2');
    assert.equal(raw.rows[0].attempts, 2);
    const executed2 = await executeDeletionJob(claim2.job, { adapters: deletionAdapters(), now: at(12_000) });
    assert.equal(await finishDeletionClaim(db, { job: executed2.job, workerId: 'worker-2', attempts: 2, now: at(12_000) }), true);
    raw = await db.query("select status, claimed_by, attempts, lease_expires_at from public.deletion_jobs where deletion_job_id = 'del-claim-a2'");
    assert.equal(raw.rows[0].status, 'completed');
    assert.equal(raw.rows[0].claimed_by, 'worker-2');
    assert.equal(raw.rows[0].attempts, 2);
    assert.equal(raw.rows[0].lease_expires_at, null);
    assert.equal((await store.getDeletionJob('del-claim-a2')).status, 'completed');

    // 第三个 job：lease 过期但尚未被重领时，原 worker 的 finish 也必须失败（严格 lease 未过期条件）。
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-claim-a3', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [createdAt],
    );
    const req3 = (await listQueuedDeletionRequests(db, 'family-a')).find((request) => request.deletionJobId === 'del-claim-a3');
    const job3 = await createDeletionJobFromRequest({ client: db, request: req3, actor, now: NOW });
    await store.saveDeletionJob(job3);
    const claim3a = await claimDeletionJob(db, { workerId: 'worker-1', now: NOW, leaseMs: 2_000 });
    assert.equal(claim3a.attempts, 1);
    const executed3 = await executeDeletionJob(claim3a.job, { adapters: deletionAdapters(), now: at(3_000) });
    assert.equal(await finishDeletionClaim(db, { job: executed3.job, workerId: 'worker-1', attempts: 1, now: at(3_000) }), false, 'lease 已过期（未续租/未重领）finish 也失败');
    raw = await db.query("select status, claimed_by, attempts from public.deletion_jobs where deletion_job_id = 'del-claim-a3'");
    assert.equal(raw.rows[0].status, 'running');
    assert.equal(raw.rows[0].attempts, 1);
    const claim3b = await claimDeletionJob(db, { workerId: 'worker-2', now: at(3_000), leaseMs: 30_000 });
    assert.ok(claim3b);
    assert.equal(claim3b.attempts, 2);
    const executed3b = await executeDeletionJob(claim3b.job, { adapters: deletionAdapters(), now: at(4_000) });
    assert.equal(await finishDeletionClaim(db, { job: executed3b.job, workerId: 'worker-2', attempts: 2, now: at(4_000) }), true);
    assert.equal((await store.getDeletionJob('del-claim-a3')).status, 'completed');

    // 仅数值 version=1 + steps 数组才算已初始化；字符串 version "1" 的坏行不得被 claim 成 running。
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-poison-version', 'family-a', 'u-admin-a', 'student', 'student-a1', 'queued', '{"version":"1","steps":[]}'::jsonb, $1)`,
      [createdAt],
    );
    assert.equal(await claimDeletionJob(db, { workerId: 'worker-1', now: at(50_000) }), null, '字符串 version 的坏行不应被 claim');
    raw = await db.query("select status, attempts from public.deletion_jobs where deletion_job_id = 'del-poison-version'");
    assert.equal(raw.rows[0].status, 'queued');
    assert.equal(raw.rows[0].attempts, 0);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4f 导出 claim/lease：租约/续租/过期重领；迟到写回被拒；app 不能插入 claim 字段；完成写回保留 payload/storage', async () => {
  const db = await openDb();
  try {
    const store = createSqlArchiveJobStore(db);
    const createdAt = NOW.toISOString();
    await asUser(db, 'u-parent-limited');
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-claim-limited', 'family-a', 'u-parent-limited', $1)", [createdAt]);
    await assert.rejects(
      db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, claimed_by) values ('exp-forged-claim', 'family-a', 'u-parent-limited', 'worker-1')"),
      /row-level security|violates/i,
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    const requests = await listQueuedExportRequests(db, 'family-a');
    assert.deepEqual(requests.map((request) => request.exportJobId), ['exp-claim-limited']);
    const actor = await loadArchiveActorForRequest(db, 'family-a', 'u-parent-limited');
    const job = await createExportJobFromRequest({ client: db, request: requests[0], actor, now: NOW });
    assert.deepEqual(job.allowedStudentIds, ['student-a1']);
    assert.equal(await claimExportJob(db, { workerId: 'worker-0', now: NOW }), null, '未初始化（空 payload）请求不可 claim');
    await store.saveExportJob(job); // queued + 受控 payload schemaVersion=1

    const first = await claimExportJob(db, { workerId: 'worker-1', now: NOW, leaseMs: 30_000, familyId: 'family-a' });
    assert.ok(first);
    assert.equal(first.job.exportJobId, 'exp-claim-limited');
    assert.equal(first.job.status, 'running');
    assert.equal(first.workerId, 'worker-1');
    assert.equal(first.attempts, 1);
    assert.equal(first.leaseExpiresAt, at(30_000).toISOString());
    await store.saveExportJob({ ...first.job, status: 'queued' });
    let raw = await db.query("select status, claimed_by, attempts from public.export_jobs where export_job_id = 'exp-claim-limited'");
    assert.equal(raw.rows[0].status, 'running');
    assert.equal(raw.rows[0].claimed_by, 'worker-1');
    assert.equal(await claimExportJob(db, { workerId: 'worker-2', now: at(1_000) }), null);
    assert.equal(await renewExportClaim(db, { exportJobId: 'exp-claim-limited', workerId: 'worker-2', attempts: 1, now: at(2_000) }), null);
    assert.equal(await renewExportClaim(db, { exportJobId: 'exp-claim-limited', workerId: 'worker-1', attempts: 2, now: at(2_000) }), null, '错 attempts 不能续租');
    await assert.rejects(renewExportClaim(db, { exportJobId: 'exp-claim-limited', workerId: 'worker-1', now: at(2_000) }), /attempts 无效/);
    assert.deepEqual(
      await renewExportClaim(db, { exportJobId: 'exp-claim-limited', workerId: 'worker-1', attempts: 1, now: at(10_000), leaseMs: 30_000 }),
      { leaseExpiresAt: at(40_000).toISOString(), attempts: 1 },
    );
    const writes = new Map();
    const source = {
      async listStudentIds() { return ['student-a1', 'student-a2']; },
      async collectFamily() { return { settings: { voice: 'Momo' } }; },
      async collectStudent(_familyId, studentId) { return { evidence: [studentId] }; },
    };
    const writer = { async put(key, body) { writes.set(key, body); return { bytes: new TextEncoder().encode(body).byteLength }; } };
    const executed = await executeExportJob(first.job, { source, writer, now: at(20_000) });
    assert.equal(executed.job.status, 'completed');
    await assert.rejects(
      finishExportClaim(db, { job: executed.job, workerId: 'worker-1', attempts: 1, now: at(20_000), retryable: 0 }),
      /retryable 必须为布尔值/,
    );
    assert.equal(await finishExportClaim(db, { job: executed.job, workerId: 'worker-2', attempts: 1, now: at(20_000) }), false);
    assert.equal(await finishExportClaim(db, { job: executed.job, workerId: 'worker-1', attempts: 1, now: at(20_000) }), true);
    const loaded = await store.getExportJob('exp-claim-limited');
    assert.equal(loaded.status, 'completed');
    assert.equal(loaded.manifest.studentCount, 1);
    assert.deepEqual(loaded.allowedStudentIds, ['student-a1']);
    assert.ok(writes.has(loaded.storageKey));
    raw = await db.query("select status, claimed_by, attempts, lease_expires_at from public.export_jobs where export_job_id = 'exp-claim-limited'");
    assert.equal(raw.rows[0].status, 'completed');
    assert.equal(raw.rows[0].claimed_by, 'worker-1');
    assert.equal(raw.rows[0].attempts, 1);
    assert.equal(raw.rows[0].lease_expires_at, null);
    assert.equal(await claimExportJob(db, { workerId: 'worker-2', now: at(200_000) }), null, 'completed 不可再领');

    // 过期重领：w1 领后 lease 到期，w2 attempts=2；w1 迟到完成写回被拒。
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-claim-limited-2', 'family-a', 'u-parent-limited', $1)", [createdAt]);
    const req2 = (await listQueuedExportRequests(db, 'family-a')).find((request) => request.exportJobId === 'exp-claim-limited-2');
    const job2 = await createExportJobFromRequest({ client: db, request: req2, actor, now: NOW });
    await store.saveExportJob(job2);
    const claim1 = await claimExportJob(db, { workerId: 'worker-1', now: NOW, leaseMs: 5_000 });
    assert.equal(claim1.attempts, 1);
    const claim2 = await claimExportJob(db, { workerId: 'worker-2', now: at(5_000), leaseMs: 30_000 });
    assert.ok(claim2, '租约过期后可重领');
    assert.equal(claim2.job.exportJobId, 'exp-claim-limited-2');
    assert.equal(claim2.workerId, 'worker-2');
    assert.equal(claim2.attempts, 2);
    assert.equal(claim2.leaseExpiresAt, at(35_000).toISOString());
    const staleJob = { ...claim1.job, status: 'completed', completedAt: at(6_000).toISOString() };
    assert.equal(await finishExportClaim(db, { job: staleJob, workerId: 'worker-1', attempts: 1, now: at(6_000) }), false);
    raw = await db.query("select status, claimed_by, attempts from public.export_jobs where export_job_id = 'exp-claim-limited-2'");
    assert.equal(raw.rows[0].status, 'running');
    assert.equal(raw.rows[0].claimed_by, 'worker-2');
    assert.equal(raw.rows[0].attempts, 2);
    const executed2 = await executeExportJob(claim2.job, { source, writer, now: at(7_000) });
    assert.equal(await finishExportClaim(db, { job: executed2.job, workerId: 'worker-2', attempts: 2, now: at(7_000) }), true);
    assert.equal((await store.getExportJob('exp-claim-limited-2')).status, 'completed');
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});
