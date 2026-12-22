// Real PostgreSQL 17 end-to-end smoke for cloud archive migrations + app/worker role split.
// Usage (against a disposable local Postgres; creates & drops a scratch database):
//   YAYA_TEST_ADMIN_URL=postgres://postgres:password@127.0.0.1:5432/postgres node scripts/postgres-smoke.mjs
// It applies docs/backend/0001..0009, creates login roles (archive_app / archive_worker), then
// exercises RLS request insert + runArchiveWorkerTick (D-4e/D-4f/g/h) for deletion and export.
import pg from 'pg';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSqlArchiveAuditSink } from '../src/lib/archiveAuditSql.ts';
import { runArchiveWorkerTick } from '../src/lib/archiveWorkerRun.ts';

const { Client } = pg;

const adminUrl = process.env.YAYA_TEST_ADMIN_URL;
if (!adminUrl) {
  console.error('YAYA_TEST_ADMIN_URL is required, e.g. postgres://postgres:pw@127.0.0.1:5432/postgres');
  process.exit(2);
}

const scratchDb = 'yaya_cloud_smoke';
const root = new URL(adminUrl);
const adminHost = root.hostname.replace(/^\[|\]$/g, '');
if (!['127.0.0.1', 'localhost', '::1'].includes(adminHost) && process.env.YAYA_SMOKE_ALLOW_REMOTE !== '1') {
  console.error('postgres-smoke 会修改集群级 archive_app/archive_worker 角色，只允许本机临时 PostgreSQL；');
  console.error('若你明确要在远程测试库运行，请设置 YAYA_SMOKE_ALLOW_REMOTE=1 并确认该库可丢弃。');
  process.exit(2);
}
root.pathname = '/postgres';
const dbUrl = new URL(adminUrl);
dbUrl.pathname = `/${scratchDb}`;
const appUrl = new URL(dbUrl);
appUrl.username = 'archive_app';
appUrl.password = 'local_smoke_app_pw';
const workerUrl = new URL(dbUrl);
workerUrl.username = 'archive_worker';
workerUrl.password = 'local_smoke_worker_pw';

const migrations = [
  '0001_cloud_archive.sql',
  '0002_roles_grants.sql',
  '0003_archive_ownership.sql',
  '0004_ownership_write_guard.sql',
  '0005_export_request_payload_guard.sql',
  '0006_deletion_request_target_guard.sql',
  '0007_worker_claim_lease.sql',
  '0008_worker_retry_backoff.sql',
  '0009_request_row_shape_guard.sql',
];

const rootClient = new Client({ connectionString: root.toString() });
let admin;
let app;
let worker;
let tickNumber = 0;
let hadAppRole = false;
let hadWorkerRole = false;

function deletionAdapters() {
  return {
    async deleteDatabaseRows() { return { deletedRows: 1, objectKeys: [], vectorKeys: [], cacheTags: [] }; },
    async deleteObjects() { return 0; },
    async deleteVectors() { return 0; },
    async invalidateCache() { return 0; },
    async scheduleBackupPurge(_target, days) { return { purgeAfter: new Date(Date.now() + days * 86_400_000).toISOString() }; },
    async verifyCleanup() { return { clean: true, residual: [] }; },
  };
}

function exportDeps() {
  const writes = new Map();
  return {
    writes,
    source: {
      async listStudentIds() { return ['student-a1', 'student-a2']; },
      async collectFamily() { return { settings: { voice: 'Momo' } }; },
      async collectStudent(_familyId, studentId) { return { evidence: [studentId] }; },
    },
    writer: {
      async put(key, body) { writes.set(key, body); return { bytes: new TextEncoder().encode(body).byteLength }; },
    },
  };
}

function step(label) {
  tickNumber += 1;
  console.log(`STEP ${tickNumber}: ${label}`);
}

try {
  step('create scratch database');
  await rootClient.connect();
  await rootClient.query(`drop database if exists ${scratchDb} with (force)`);
  await rootClient.query(`create database ${scratchDb}`);

  admin = new Client({ connectionString: dbUrl.toString() });
  await admin.connect();
  hadAppRole = (await admin.query("select 1 from pg_roles where rolname = 'archive_app'")).rows.length > 0;
  hadWorkerRole = (await admin.query("select 1 from pg_roles where rolname = 'archive_worker'")).rows.length > 0;

  step('apply 0001..0009 in order (real PostgreSQL 17)');
  for (const file of migrations) {
    const sql = fs.readFileSync(path.join('docs', 'backend', file), 'utf8');
    await admin.query(sql);
  }
  const shape = (await admin.query(`
    select (select count(*)::int from pg_tables where schemaname='public') as tables,
           (select count(*)::int from pg_policies where schemaname='public') as policies
  `)).rows[0];
  assert.deepEqual(shape, { tables: 29, policies: 82 });
  console.log('  migrations OK:', JSON.stringify(shape));

  step('bootstrap login roles + archive_worker privileges (DBA step outside migrations)');
  console.log('  note: this modifies cluster-level archive_app/archive_worker roles (loopback-only guard active)');
  await admin.query(`alter role archive_app login password 'local_smoke_app_pw'`);
  await admin.query(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'archive_worker') then
        create role archive_worker login bypassrls nosuperuser nocreatedb nocreaterole;
      end if;
    end $$;
    alter role archive_worker password 'local_smoke_worker_pw';
    grant usage on schema public, app to archive_worker;
    grant select, insert, update, delete on all tables in schema public to archive_worker;
    grant usage, select on all sequences in schema public to archive_worker;
    grant execute on all functions in schema app to archive_worker;
  `);

  step('seed users/families/students as owner');
  await admin.query(`
    insert into public.users(user_id, auth_subject, display_name) values
      ('u-admin-a', 'auth-admin-a', 'Admin A'), ('u-parent-limited', 'auth-limited', 'Limited Parent');
    insert into public.families(family_id, name, created_by) values ('family-a', 'Family A', 'u-admin-a');
    insert into public.family_memberships(family_id, user_id, role, student_ids) values
      ('family-a', 'u-admin-a', 'family_admin', '{}'),
      ('family-a', 'u-parent-limited', 'parent', array['student-a1']);
    insert into public.students(student_id, family_id, display_name) values
      ('student-a1', 'family-a', 'A1'), ('student-a2', 'family-a', 'A2');
  `);

  app = new Client({ connectionString: appUrl.toString() });
  await app.connect();
  await app.query("select set_config('app.user_id', 'u-parent-limited', false)");
  worker = new Client({ connectionString: workerUrl.toString() });
  await worker.connect();
  const audit = createSqlArchiveAuditSink(worker);

  step('archive_app RLS: queue deletion request; reject forged claim; reject direct UPDATE');
  await app.query(`
    insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
    values ('del-pg-a1', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, now())
  `);
  let forgedRejected = false;
  try {
    await app.query(`
      insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, claimed_by)
      values ('del-pg-forged', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, 'worker-1')
    `);
  } catch { forgedRejected = true; }
  assert.equal(forgedRejected, true, '0007/0008/0009 must reject app-inserted claimed_by');
  const updateResult = await app.query("update public.deletion_jobs set status = 'completed' where deletion_job_id = 'del-pg-a1'");
  assert.equal(updateResult.rowCount, 0, 'archive_app has no UPDATE policy on deletion_jobs');

  step('archive_worker tick: initialize request -> claim -> execute -> finish -> audit (real roles)');
  const first = await runArchiveWorkerTick({
    client: worker, workerId: 'worker-1', familyId: 'family-a',
    deletionAdapters: deletionAdapters(), audit, now: new Date(), leaseMs: 30_000,
  });
  assert.equal(first.initialized.deletion, 1);
  assert.equal(first.initialized.errors.length, 0);
  assert.deepEqual(first.processed, { kind: 'deletion', jobId: 'del-pg-a1', status: 'completed', attempts: 1, leaseLost: false });
  const afterDeletion = (await app.query("select status, claimed_by, attempts, lease_expires_at from public.deletion_jobs where deletion_job_id = 'del-pg-a1'")).rows[0];
  assert.equal(afterDeletion.status, 'completed');
  assert.equal(afterDeletion.claimed_by, 'worker-1');
  assert.equal(afterDeletion.attempts, 1);
  assert.equal(afterDeletion.lease_expires_at, null);

  step('archive_app queue export request; archive_worker tick export -> allowed only a1');
  await app.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-pg-limited', 'family-a', 'u-parent-limited', now())");
  const deps = exportDeps();
  const second = await runArchiveWorkerTick({
    client: worker, workerId: 'worker-1', familyId: 'family-a',
    deletionAdapters: deletionAdapters(), exportSource: deps.source, exportWriter: deps.writer,
    audit, now: new Date(), leaseMs: 30_000,
  });
  assert.equal(second.initialized.export, 1);
  assert.deepEqual(second.processed, { kind: 'export', jobId: 'exp-pg-limited', status: 'completed', attempts: 1, leaseLost: false });
  const afterExport = (await app.query("select status, storage_key, attempts from public.export_jobs where export_job_id = 'exp-pg-limited'")).rows[0];
  assert.equal(afterExport.status, 'completed');
  assert.ok(afterExport.storage_key);
  assert.equal(afterExport.attempts, 1);
  const stored = JSON.parse(deps.writes.get(afterExport.storage_key));
  assert.deepEqual(stored.students.map((s) => s.studentId), ['student-a1']);

  step('audit log written via archive_worker and readable by family parent');
  const auditRows = (await app.query("select action from public.audit_logs where family_id = 'family-a' order by created_at, audit_id")).rows.map((r) => r.action);
  assert.ok(auditRows.includes('archive.deletion.requested'));
  assert.ok(auditRows.includes('archive.deletion.completed'));
  assert.ok(auditRows.includes('archive.export.requested'));
  assert.ok(auditRows.includes('archive.export.completed'));

  step('0009 row-shape guard on real PG');
  let badIdRejected = false;
  try {
    await app.query(`
      insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest)
      values ('bad id!', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb)
    `);
  } catch { badIdRejected = true; }
  assert.equal(badIdRejected, true);

  console.log('POSTGRES-SMOKE-PASS');
} catch (error) {
  console.error('POSTGRES-SMOKE-FAIL:', error);
  process.exitCode = 1;
} finally {
  await worker?.end().catch(() => {});
  await app?.end().catch(() => {});
  await admin?.end().catch(() => {});
  try { await rootClient.query(`drop database if exists ${scratchDb} with (force)`); } catch (error) { console.error('cleanup failed', error); }
  // 仅回收本次脚本新建的集群级角色；若运行前已存在，保留原角色（但其密码/属性可能已被本脚本改写）。
  try {
    if (hadWorkerRole === false) await rootClient.query('drop role if exists archive_worker');
    if (hadAppRole === false) await rootClient.query('drop role if exists archive_app');
  } catch (error) {
    console.error('role cleanup warning:', error instanceof Error ? error.message : error);
  }
  if (hadWorkerRole || hadAppRole) {
    console.error('WARN: archive_app/archive_worker already existed before smoke; roles were altered (login/password/grants) and left in place.');
  }
  await rootClient.end().catch(() => {});
}
