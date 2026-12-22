import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createSqlArchiveJobStore } from '../src/lib/archiveJobStoreSql.ts';
import { createSqlArchiveAuditSink } from '../src/lib/archiveAuditSql.ts';
import { runArchiveWorkerTick } from '../src/lib/archiveWorkerRun.ts';

const schemaSql = fs.readFileSync('docs/backend/0001_cloud_archive.sql', 'utf8');
const grantsSql = fs.readFileSync('docs/backend/0002_roles_grants.sql', 'utf8');
const exportGuardSql = fs.readFileSync('docs/backend/0005_export_request_payload_guard.sql', 'utf8');
const deletionGuardSql = fs.readFileSync('docs/backend/0006_deletion_request_target_guard.sql', 'utf8');
const leaseSql = fs.readFileSync('docs/backend/0007_worker_claim_lease.sql', 'utf8');
const retrySql = fs.readFileSync('docs/backend/0008_worker_retry_backoff.sql', 'utf8');
const shapeSql = fs.readFileSync('docs/backend/0009_request_row_shape_guard.sql', 'utf8');
const NOW = new Date('2026-12-22T16:00:00.000Z');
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
    insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash) values
      ('doc-a2', 'family-a', 'Doc A2', 'pdf_text', 'sha256:a2');
  `);
  await db.exec(exportGuardSql);
  await db.exec(deletionGuardSql);
  await db.exec(leaseSql);
  await db.exec(retrySql);
  await db.exec(shapeSql);
  await db.exec(shapeSql);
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

test('D-4h Worker tick：初始化 deletion 请求→claim→execute→finish→审计；第二次 tick 无工作；初始化错误不阻塞', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    const store = createSqlArchiveJobStore(db);
    await asUser(db, 'u-parent-limited');
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-run-a1', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [NOW.toISOString()],
    );
    // 没有 ownership resolver 时，doc 请求在初始化阶段被拒（错误收集），但不阻塞 a1 请求。
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-run-doc-a2', 'family-a', 'u-parent-limited', 'document', 'doc-a2', 'queued', '{}'::jsonb, $1)`,
      [NOW.toISOString()],
    );
    // 0009：app 不能用畸形 ID/无限时间行毒化整族 list/tick。
    await assert.rejects(
      db.query(`insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest) values ('bad id!', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb)`),
      /check constraint|violates/i,
    );
    await assert.rejects(
      db.query(`insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at) values ('del-bad-time', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, 'infinity'::timestamptz)`),
      /check constraint|violates/i,
    );
    await assert.rejects(
      db.query(`insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at) values ('del-bad-year', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, '280000-01-01T00:00:00Z'::timestamptz)`),
      /check constraint|violates/i,
    );
    await assert.rejects(
      db.query(`insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest) values ('del-bad-target', 'family-a', 'u-parent-limited', 'document', 'bad doc!', 'queued', '{}'::jsonb)`),
      /check constraint|violates/i,
    );
    await assert.rejects(
      db.query(`insert into public.export_jobs(export_job_id, family_id, requested_by) values ('bad exp!', 'family-a', 'u-parent-limited')`),
      /check constraint|violates/i,
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    // maxInitialize:0：不初始化、不处理任何请求（此前 bug 会回退默认 20）。
    const zero = await runArchiveWorkerTick({
      client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: deletionAdapters(), audit, now: NOW, maxInitialize: 0,
    });
    assert.deepEqual(zero, { initialized: { deletion: 0, export: 0, errors: [] }, processed: null });

    const first = await runArchiveWorkerTick({
      client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: deletionAdapters(), audit, now: NOW, leaseMs: 30_000,
    });
    assert.equal(first.initialized.deletion, 1);
    assert.equal(first.initialized.export, 0);
    assert.equal(first.initialized.errors.length, 1);
    assert.equal(first.initialized.errors[0].jobId, 'del-run-doc-a2');
    assert.match(first.initialized.errors[0].message, /ownership|归属解析器/);
    assert.deepEqual(first.processed, { kind: 'deletion', jobId: 'del-run-a1', status: 'completed', attempts: 1, leaseLost: false });
    const loaded = await store.getDeletionJob('del-run-a1');
    assert.equal(loaded.status, 'completed');
    assert.equal(loaded.manifest.verified, true);
    const entries = await audit.list('family-a');
    assert.deepEqual(entries.map((entry) => entry.action).sort(), ['archive.deletion.completed', 'archive.deletion.requested']);
    assert.equal(entries[0].actorUserId, 'u-parent-limited');
    // 无 ownership 的 doc 请求保持 queued，不产生审计/状态回写。
    const docRow = await db.query("select status, manifest::text as manifest from public.deletion_jobs where deletion_job_id = 'del-run-doc-a2'");
    assert.equal(docRow.rows[0].status, 'queued');
    assert.equal(docRow.rows[0].manifest, '{}');

    // 第二次 tick：无待初始化（errors 中同一请求可重试）且无可 claim job → processed null，不重复审计/处理。
    const second = await runArchiveWorkerTick({
      client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: deletionAdapters(), audit, now: at(1_000),
    });
    assert.equal(second.processed, null);
    assert.equal(second.initialized.deletion, 0);
    assert.equal(second.initialized.errors.length, 1);
    assert.equal((await audit.list('family-a')).length, 2);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4h Worker tick 导出：失败→退避→tick 空转→到期重领成功；初始化错误不阻塞；审计 requested/failed/completed', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    const store = createSqlArchiveJobStore(db);
    await asUser(db, 'u-parent-limited');
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by, created_at) values ('exp-run-limited', 'family-a', 'u-parent-limited', $1)", [NOW.toISOString()]);
    // doc 请求（无 ownership）会初始化失败但不应阻塞同 tick 的导出。
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-run-doc-a2', 'family-a', 'u-parent-limited', 'document', 'doc-a2', 'queued', '{}'::jsonb, $1)`,
      [NOW.toISOString()],
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    let failWrites = true;
    const writes = new Map();
    const source = {
      async listStudentIds() { return ['student-a1', 'student-a2']; },
      async collectFamily() { return { settings: { voice: 'Momo' } }; },
      async collectStudent(_familyId, studentId) { return { evidence: [studentId] }; },
    };
    const writer = {
      async put(key, body) {
        if (failWrites) throw new Error('bucket unavailable');
        writes.set(key, body);
        return { bytes: new TextEncoder().encode(body).byteLength };
      },
    };
    const common = { client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: deletionAdapters(), exportSource: source, exportWriter: writer, audit, leaseMs: 30_000 };

    const first = await runArchiveWorkerTick({ ...common, now: NOW });
    assert.equal(first.initialized.export, 1);
    assert.equal(first.initialized.errors.length, 1);
    assert.equal(first.initialized.errors[0].kind, 'deletion');
    assert.deepEqual(first.processed, { kind: 'export', jobId: 'exp-run-limited', status: 'failed', attempts: 1, leaseLost: false, failureReason: '导出失败（源或写入器异常）' });
    let row = await db.query("select status, attempts, next_attempt_at from public.export_jobs where export_job_id = 'exp-run-limited'");
    assert.equal(row.rows[0].status, 'failed');
    assert.equal(new Date(row.rows[0].next_attempt_at).toISOString(), at(1_000).toISOString());
    let entries = await audit.list('family-a');
    assert.deepEqual(entries.map((entry) => entry.action).sort(), ['archive.export.failed', 'archive.export.requested']);

    // 退避中 tick：初始化的 doc 错误仍在、无 claim → processed null；不新增审计/不改变 job。
    const early = await runArchiveWorkerTick({ ...common, now: at(500) });
    assert.equal(early.processed, null);
    assert.equal(early.initialized.errors.length, 1);
    assert.equal((await audit.list('family-a')).length, 2);

    failWrites = false;
    const retried = await runArchiveWorkerTick({ ...common, now: at(1_000) });
    assert.deepEqual(retried.processed, { kind: 'export', jobId: 'exp-run-limited', status: 'completed', attempts: 2, leaseLost: false });
    const loaded = await store.getExportJob('exp-run-limited');
    assert.equal(loaded.status, 'completed');
    assert.equal(loaded.manifest.studentCount, 1);
    assert.deepEqual(loaded.allowedStudentIds, ['student-a1']);
    assert.ok(writes.has(loaded.storageKey));
    assert.equal(JSON.parse(writes.get(loaded.storageKey)).students[0].studentId, 'student-a1');
    row = await db.query("select status, attempts, next_attempt_at from public.export_jobs where export_job_id = 'exp-run-limited'");
    assert.equal(row.rows[0].status, 'completed');
    assert.equal(row.rows[0].attempts, 2);
    assert.equal(row.rows[0].next_attempt_at, null);
    entries = await audit.list('family-a');
    assert.deepEqual(entries.map((entry) => entry.action).sort(), ['archive.export.completed', 'archive.export.failed', 'archive.export.requested']);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4k tick 初始化上限按成功数：前 10 条无 ownership 的 doc 失败不占槽，后续合法 student 请求仍被初始化并完成', async () => {
  const db = await openDb();
  try {
    const audit = createSqlArchiveAuditSink(db);
    await asUser(db, 'u-parent-limited');
    for (let index = 1; index <= 10; index += 1) {
      const id = `del-a-doc-${String(index).padStart(2, '0')}`;
      await db.query(
        `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
         values ($1, 'family-a', 'u-parent-limited', 'document', 'doc-a2', 'queued', '{}'::jsonb, $2)`,
        [id, NOW.toISOString()],
      );
    }
    await db.query(
      `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
       values ('del-z-good', 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $1)`,
      [NOW.toISOString()],
    );
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    const tick = await runArchiveWorkerTick({
      client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: deletionAdapters(), audit, now: NOW, leaseMs: 30_000,
    });
    assert.equal(tick.initialized.deletion, 1, '成功初始化数=1（不是前 10 条错误占满）');
    assert.equal(tick.initialized.errors.length, 10, '前 10 条 doc 无 ownership 错误仍逐条收集');
    assert.equal(tick.initialized.errors[0].jobId, 'del-a-doc-01');
    assert.deepEqual(tick.processed, { kind: 'deletion', jobId: 'del-z-good', status: 'completed', attempts: 1, leaseLost: false });

    const good = await db.query("select status from public.deletion_jobs where deletion_job_id = 'del-z-good'");
    assert.equal(good.rows[0].status, 'completed');
    const docs = await db.query("select count(*)::int as n from public.deletion_jobs where deletion_job_id like 'del-a-doc-%' and status = 'queued' and manifest = '{}'::jsonb");
    assert.equal(docs.rows[0].n, 10, '失败的 doc 请求保持 queued/空 manifest，未产生审计/状态回写');
    assert.equal((await audit.list('family-a')).filter((entry) => entry.action === 'archive.deletion.requested').length, 1, '只有 del-z-good 被初始化并写 requested 审计');
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});

test('D-4k tick 成功数达 maxInitialize 即停：maxInitialize=2 只初始化前 2 条，第 3 条留待下次 tick', async () => {
  const db = await openDb();
  try {
    await asUser(db, 'u-parent-limited');
    for (let index = 1; index <= 3; index += 1) {
      await db.query(
        `insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, created_at)
         values ($1, 'family-a', 'u-parent-limited', 'student', 'student-a1', 'queued', '{}'::jsonb, $2)`,
        [`del-cap-0${index}`, NOW.toISOString()],
      );
    }
    await db.exec('reset role;');
    await db.exec("select set_config('app.user_id', 'u-admin-a', false)");

    const first = await runArchiveWorkerTick({
      client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: deletionAdapters(), now: NOW, leaseMs: 30_000, maxInitialize: 2,
    });
    assert.equal(first.initialized.deletion, 2, '成功数达到 maxInitialize=2 即停，不初始化第 3 条');
    assert.equal(first.initialized.errors.length, 0);
    assert.equal(first.processed.jobId, 'del-cap-01');
    assert.equal(first.processed.status, 'completed');
    const rows = (await db.query("select deletion_job_id, status, manifest->>'version' as version from public.deletion_jobs where deletion_job_id like 'del-cap-%' order by deletion_job_id")).rows;
    assert.deepEqual(rows.map((row) => [row.deletion_job_id, row.status, row.version]), [
      ['del-cap-01', 'completed', '1'],
      ['del-cap-02', 'queued', '1'],
      ['del-cap-03', 'queued', null],
    ]);

    // 第二次 tick 才初始化第 3 条，并 claim 已初始化但尚未处理的第 2 条。
    const second = await runArchiveWorkerTick({
      client: db, workerId: 'worker-1', familyId: 'family-a', deletionAdapters: deletionAdapters(), now: at(1_000), leaseMs: 30_000,
    });
    assert.equal(second.initialized.deletion, 1);
    assert.equal(second.processed.jobId, 'del-cap-02');
    assert.equal(second.processed.status, 'completed');
    const after = (await db.query("select deletion_job_id, status, manifest->>'version' as version from public.deletion_jobs where deletion_job_id like 'del-cap-%' order by deletion_job_id")).rows;
    assert.deepEqual(after.map((row) => [row.deletion_job_id, row.status, row.version]), [
      ['del-cap-01', 'completed', '1'],
      ['del-cap-02', 'completed', '1'],
      ['del-cap-03', 'queued', '1'],
    ]);
    await db.exec('reset role;');
  } finally {
    await db.exec('reset role;');
    await db.close();
  }
});
