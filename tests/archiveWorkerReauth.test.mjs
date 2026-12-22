import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createSqlArchiveAuditSink } from '../src/lib/archiveAuditSql.ts';
import { runArchiveWorkerTick } from '../src/lib/archiveWorkerRun.ts';

const schemaSql = fs.readFileSync('docs/backend/0001_cloud_archive.sql', 'utf8');
const grantsSql = fs.readFileSync('docs/backend/0002_roles_grants.sql', 'utf8');
const exportGuardSql = fs.readFileSync('docs/backend/0005_export_request_payload_guard.sql', 'utf8');
const deletionGuardSql = fs.readFileSync('docs/backend/0006_deletion_request_target_guard.sql', 'utf8');
const leaseSql = fs.readFileSync('docs/backend/0007_worker_claim_lease.sql', 'utf8');
const retrySql = fs.readFileSync('docs/backend/0008_worker_retry_backoff.sql', 'utf8');
const shapeSql = fs.readFileSync('docs/backend/0009_request_row_shape_guard.sql', 'utf8');
const NOW = new Date('2026-12-22T17:00:00.000Z');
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
  await db.exec(shapeSql);
  await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
  return db;
}

async function asUser(db, userId) {
  await db.exec('reset role;');
  await db.query("select set_config('app.user_id', $1, false)", [userId]);
  await db.exec('set role archive_app;');
}

async function revokeLimitedParent(db) {
  await db.exec('reset role;');
  await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
  await db.query("delete from public.family_memberships where family_id = 'family-a' and user_id = 'u-parent-limited'");
  assert.equal((await db.query("select count(*)::int as n from public.family_memberships where family_id = 'family-a' and user_id = 'u-parent-limited'")).rows[0].n, 0);
}

test('D-4i 导出 claim 后复核：成员被撤销→不执行写入，永久 failed（attempts=max、next null）并写 system 审计', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    await asUser(db, 'u-parent-limited');
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-reauth-limited', 'family-a', 'u-parent-limited', $1)", [NOW.toISOString()]);
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    const writes = [];
    const source = {
      async listStudentIds() { return ['student-a1', 'student-a2']; },
      async collectFamily() { return { settings: {} }; },
      async collectStudent(_familyId, studentId) { return { evidence: [studentId] }; },
    };
    let fail = true;
    const writer = { async put(key, body) { if (fail) throw new Error('bucket unavailable'); writes.push([key, body]); return { bytes: body.length }; } };
    const common = { client: db, workerId: 'worker-1', familyId: 'family-a', exportSource: source, exportWriter: writer, audit, leaseMs: 30_000 };

    const first = await runArchiveWorkerTick({ ...common, now: NOW });
    assert.equal(first.processed.status, 'failed');
    assert.equal(first.processed.attempts, 1);
    let raw = await db.query("select status, attempts, next_attempt_at from public.export_jobs where export_job_id = 'exp-reauth-limited'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(new Date(raw.rows[0].next_attempt_at).toISOString(), at(1_000).toISOString());

    await revokeLimitedParent(db);
    fail = false;
    const second = await runArchiveWorkerTick({ ...common, now: at(1_000) });
    assert.deepEqual(second.processed, { kind: 'export', jobId: 'exp-reauth-limited', status: 'failed', attempts: 2, leaseLost: false, failureReason: '重新授权失败：请求人权限已变更' });
    raw = await db.query("select status, attempts, next_attempt_at, storage_key, payload->>'failureReason' as failure_reason from public.export_jobs where export_job_id = 'exp-reauth-limited'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(raw.rows[0].attempts, 5, '永久失败把 attempts 置为 max_attempts（死信），不依赖 next null');
    assert.equal(raw.rows[0].next_attempt_at, null);
    assert.equal(raw.rows[0].storage_key, null);
    assert.equal(raw.rows[0].failure_reason, '重新授权失败：请求人权限已变更');
    assert.equal(writes.length, 0, '复核失败后不得调用写入器');

    let entries = await audit.list('family-a');
    assert.equal(entries.length, 3);
    assert.deepEqual(entries.map((entry) => entry.action).sort(), ['archive.export.failed', 'archive.export.failed', 'archive.export.requested']);
    const authEntry = entries.find((entry) => entry.metadata && entry.metadata.reason === 'authorization_changed');
    assert.ok(authEntry);
    assert.equal(authEntry.actorType, 'system');
    assert.equal(authEntry.actorUserId, 'u-parent-limited');
    assert.equal(authEntry.metadata.retryable, false);
    assert.equal(authEntry.metadata.attempts, 2);
    assert.equal(authEntry.metadata.detail, 'ACTOR_INVALID');

    const third = await runArchiveWorkerTick({ ...common, now: at(100_000) });
    assert.equal(third.processed, null, '永久失败的 job 不可再领');
    assert.equal((await audit.list('family-a')).length, 3);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4i 删除 claim 后复核：成员被撤销→不调用适配器，永久 failed 并写 system 审计', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    await asUser(db, 'u-parent-limited');
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-reauth-a1', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [NOW.toISOString()],
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    let adapterCalls = 0;
    const adapters = {
      async deleteDatabaseRows() { adapterCalls += 1; throw new Error('db delete failed'); },
      async deleteObjects() { adapterCalls += 1; return 0; },
      async deleteVectors() { adapterCalls += 1; return 0; },
      async invalidateCache() { adapterCalls += 1; return 0; },
      async scheduleBackupPurge(_target, days) { adapterCalls += 1; return { purgeAfter: at(days * 86_400_000).toISOString() }; },
      async verifyCleanup() { adapterCalls += 1; return { clean: true, residual: [] }; },
    };
    const common = { client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: adapters, audit, leaseMs: 30_000 };

    const first = await runArchiveWorkerTick({ ...common, now: NOW });
    assert.equal(first.processed.status, 'failed');
    assert.equal(first.processed.attempts, 1);
    assert.equal(adapterCalls, 1, '首次执行调用了 deleteDatabaseRows 并失败');
    let raw = await db.query("select status, attempts, next_attempt_at from public.deletion_jobs where deletion_job_id = 'del-reauth-a1'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(new Date(raw.rows[0].next_attempt_at).toISOString(), at(1_000).toISOString());

    await revokeLimitedParent(db);
    const callsBefore = adapterCalls;
    const second = await runArchiveWorkerTick({ ...common, now: at(1_000) });
    assert.deepEqual(second.processed, { kind: 'deletion', jobId: 'del-reauth-a1', status: 'failed', attempts: 2, leaseLost: false, failureReason: '重新授权失败：请求人权限已变更' });
    raw = await db.query("select status, attempts, next_attempt_at, failure_reason, manifest->>'verified' as verified from public.deletion_jobs where deletion_job_id = 'del-reauth-a1'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(raw.rows[0].attempts, 5);
    assert.equal(raw.rows[0].next_attempt_at, null);
    assert.equal(raw.rows[0].failure_reason, '重新授权失败：请求人权限已变更');
    assert.equal(raw.rows[0].verified, 'false');
    assert.equal(adapterCalls, callsBefore, '复核失败后不得调用任何删除适配器');

    const entries = await audit.list('family-a');
    assert.equal(entries.length, 3);
    assert.deepEqual(entries.map((entry) => entry.action).sort(), ['archive.deletion.failed', 'archive.deletion.failed', 'archive.deletion.requested']);
    const authEntry = entries.find((entry) => entry.metadata && entry.metadata.reason === 'authorization_changed');
    assert.ok(authEntry);
    assert.equal(authEntry.actorType, 'system');
    assert.equal(authEntry.actorUserId, 'u-parent-limited');
    assert.equal(authEntry.metadata.retryable, false);
    assert.equal(authEntry.metadata.detail, 'ACTOR_INVALID');

    assert.equal((await runArchiveWorkerTick({ ...common, now: at(100_000) })).processed, null);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4i 删除 claim 后复核：student 目标被移出家庭→即使请求人白名单仍含该 ID 也拒绝执行', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    await asUser(db, 'u-parent-limited');
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-reauth-moved', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [NOW.toISOString()],
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    let adapterCalls = 0;
    const adapters = {
      async deleteDatabaseRows() { adapterCalls += 1; throw new Error('db delete failed'); },
      async deleteObjects() { adapterCalls += 1; return 0; },
      async deleteVectors() { adapterCalls += 1; return 0; },
      async invalidateCache() { adapterCalls += 1; return 0; },
      async scheduleBackupPurge(_target, days) { adapterCalls += 1; return { purgeAfter: at(days * 86_400_000).toISOString() }; },
      async verifyCleanup() { adapterCalls += 1; return { clean: true, residual: [] }; },
    };
    const common = { client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: adapters, audit, leaseMs: 30_000 };
    const first = await runArchiveWorkerTick({ ...common, now: NOW });
    assert.equal(first.processed.status, 'failed');
    assert.equal(adapterCalls, 1);

    // 目标 student 移到 family-b；请求人仍是 family-a parent 且白名单仍写 student-a1（未被同步清理）。
    await db.query("update public.students set family_id = 'family-b' where student_id = 'student-a1'");
    assert.equal((await db.query("select family_id from public.students where student_id = 'student-a1'")).rows[0].family_id, 'family-b');
    const callsBefore = adapterCalls;
    const second = await runArchiveWorkerTick({ ...common, now: at(1_000) });
    assert.deepEqual(second.processed, { kind: 'deletion', jobId: 'del-reauth-moved', status: 'failed', attempts: 2, leaseLost: false, failureReason: '重新授权失败：请求人权限已变更' });
    assert.equal(adapterCalls, callsBefore, 'target 已不在请求家庭时不得调用任何删除适配器');
    const raw = await db.query("select status, attempts, next_attempt_at, failure_reason from public.deletion_jobs where deletion_job_id = 'del-reauth-moved'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(raw.rows[0].attempts, 5);
    assert.equal(raw.rows[0].next_attempt_at, null);
    assert.equal(raw.rows[0].failure_reason, '重新授权失败：请求人权限已变更');

    const entries = await audit.list('family-a');
    assert.equal(entries.length, 3);
    assert.deepEqual(entries.map((entry) => entry.action).sort(), ['archive.deletion.failed', 'archive.deletion.failed', 'archive.deletion.requested']);
    const authEntry = entries.find((entry) => entry.metadata && entry.metadata.reason === 'authorization_changed');
    assert.ok(authEntry);
    assert.equal(authEntry.actorType, 'system');
    assert.equal(authEntry.metadata.detail, 'ARCHIVE_INVALID_EVENT');
    assert.equal((await runArchiveWorkerTick({ ...common, now: at(100_000) })).processed, null);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4i 导出 claim 后复核：可导出白名单收紧→EXPORT_SCOPE_CHANGED，不调用 writer，永久 failed', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    // 初始化时 parent 可导出 a1+a2；之后收紧为仅 a1。
    await db.query("update public.family_memberships set student_ids = array['student-a1', 'student-a2'] where family_id = 'family-a' and user_id = 'u-parent-limited'");
    await asUser(db, 'u-parent-limited');
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-reauth-scope', 'family-a', 'u-parent-limited', $1)", [NOW.toISOString()]);
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    const writes = [];
    const source = {
      async listStudentIds() { return ['student-a1', 'student-a2']; },
      async collectFamily() { return { settings: {} }; },
      async collectStudent(_familyId, studentId) { return { evidence: [studentId] }; },
    };
    const writer = { async put(key, body) { writes.push([key, body]); return { bytes: body.length }; } };
    const common = { client: db, workerId: 'worker-1', familyId: 'family-a', exportSource: source, exportWriter: writer, audit, leaseMs: 30_000 };
    const first = await runArchiveWorkerTick({ ...common, now: NOW });
    assert.equal(first.processed.status, 'completed', '首次允许导出 a1+a2 并通过 writer 写出');
    assert.equal(writes.length, 1);

    // 另建一个在收紧前初始化、但首次执行失败的 job，确保 tick2 是“重领后复核”而非首次初始化。
    await db.query("update public.family_memberships set student_ids = array['student-a1', 'student-a2'] where family_id = 'family-a' and user_id = 'u-parent-limited'");
    await asUser(db, 'u-parent-limited');
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-reauth-scope2', 'family-a', 'u-parent-limited', $1)", [NOW.toISOString()]);
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");
    let fail = true;
    const failWriter = { async put(key, body) { if (fail) throw new Error('bucket unavailable'); writes.push([key, body]); return { bytes: body.length }; } };
    const firstFail = await runArchiveWorkerTick({ ...common, exportWriter: failWriter, now: at(10_000) });
    assert.equal(firstFail.processed.jobId, 'exp-reauth-scope2');
    assert.equal(firstFail.processed.status, 'failed');
    fail = false;

    await db.query("update public.family_memberships set student_ids = array['student-a1'] where family_id = 'family-a' and user_id = 'u-parent-limited'");
    const writesBefore = writes.length;
    const second = await runArchiveWorkerTick({ ...common, exportWriter: failWriter, now: at(11_000) });
    assert.deepEqual(second.processed, { kind: 'export', jobId: 'exp-reauth-scope2', status: 'failed', attempts: 2, leaseLost: false, failureReason: '重新授权失败：请求人权限已变更' });
    assert.equal(writes.length, writesBefore, '白名单收紧后复核失败，不调用 writer');
    const raw = await db.query("select status, attempts, next_attempt_at, storage_key, payload->>'failureReason' as failure_reason from public.export_jobs where export_job_id = 'exp-reauth-scope2'");
    assert.equal(raw.rows[0].status, 'failed');
    assert.equal(raw.rows[0].attempts, 5);
    assert.equal(raw.rows[0].next_attempt_at, null);
    assert.equal(raw.rows[0].storage_key, null);
    assert.equal(raw.rows[0].failure_reason, '重新授权失败：请求人权限已变更');
    const entries = await audit.list('family-a');
    const authEntry = entries.find((entry) => entry.metadata && entry.metadata.reason === 'authorization_changed' && entry.metadata.exportJobId === 'exp-reauth-scope2');
    assert.ok(authEntry);
    assert.equal(authEntry.actorType, 'system');
    assert.equal(authEntry.metadata.detail, 'EXPORT_SCOPE_CHANGED');
    assert.equal(authEntry.metadata.retryable, false);
    assert.equal((await runArchiveWorkerTick({ ...common, now: at(100_000) })).processed, null);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});
