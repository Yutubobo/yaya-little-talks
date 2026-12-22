import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const SQL_PATH = 'docs/backend/0001_cloud_archive.sql';
const sql = fs.readFileSync(SQL_PATH, 'utf8');
const grantsSql = fs.readFileSync('docs/backend/0002_roles_grants.sql', 'utf8');

async function openArchiveDb() {
  const db = await PGlite.create();
  await db.exec(sql);
  return db;
}

test('云端档案迁移 SQL 在 PGlite 实际执行：29 表全部 RLS、关键实体/约束/追加型 learning_events', async () => {
  const db = await openArchiveDb();
  try {
    const tables = await db.query("select tablename from pg_tables where schemaname = 'public' order by tablename");
    const names = tables.rows.map((row) => row.tablename);
    for (const name of [
      'users', 'families', 'family_memberships', 'students', 'parental_consents', 'privacy_preferences',
      'learning_events', 'knowledge_state_snapshots', 'classroom_progress', 'lesson_plan_runs', 'lesson_plan_step_runs',
      'teaching_decisions', 'decision_outcomes', 'sessions', 'courses', 'course_revisions',
      'textbook_documents', 'import_jobs', 'content_chunks', 'content_assets',
      'agent_runs', 'model_call_logs', 'evaluation_results', 'sync_devices', 'sync_cursors', 'idempotency_keys',
      'export_jobs', 'deletion_jobs', 'audit_logs',
    ]) assert.ok(names.includes(name), `缺少表 ${name}`);
    assert.equal(names.length, 29);

    const rls = await db.query(`
      select count(*)::int as total,
             count(*) filter (where c.relrowsecurity)::int as enabled
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
    `);
    assert.equal(rls.rows[0].total, 29);
    assert.equal(rls.rows[0].enabled, 29, '每张 public 表都必须启用 RLS');

    const policies = await db.query("select count(*)::int as count from pg_policies where schemaname = 'public'");
    assert.equal(policies.rows[0].count, 82, '29 表应共有 82 条 RLS 策略（含成员读/管理写/追加限制）');
    const eventPolicies = await db.query("select policyname, cmd from pg_policies where tablename = 'learning_events' order by policyname");
    assert.deepEqual(eventPolicies.rows.map((row) => row.cmd).sort(), ['INSERT', 'SELECT'], 'learning_events 只能是追加型：无 UPDATE/DELETE 策略');

    // 所有业务表（除身份 users）必须带 family_id；所有学生级表必须带 student_id。
    const cols = await db.query("select table_name, column_name from information_schema.columns where table_schema = 'public'");
    const byTable = new Map();
    for (const row of cols.rows) {
      if (!byTable.has(row.table_name)) byTable.set(row.table_name, new Set());
      byTable.get(row.table_name).add(row.column_name);
    }
    for (const name of names) {
      if (name !== 'users') assert.ok(byTable.get(name).has('family_id'), `${name} 缺 family_id`);
    }
    for (const name of ['learning_events', 'students', 'knowledge_state_snapshots', 'classroom_progress', 'lesson_plan_runs', 'lesson_plan_step_runs',
      'teaching_decisions', 'decision_outcomes', 'sessions', 'agent_runs', 'model_call_logs', 'evaluation_results', 'sync_cursors']) {
      if (name === 'students') continue; // students 以 student_id 为主键
      assert.ok(byTable.get(name).has('student_id'), `${name} 缺 student_id`);
    }
    // 幂等键与同步游标/服务端序号存在。
    assert.ok(byTable.get('idempotency_keys').has('idempotency_key'));
    assert.ok(byTable.get('learning_events').has('server_seq'));
    assert.ok(byTable.get('sync_cursors').has('last_server_seq'));
    assert.ok(byTable.get('deletion_jobs').has('manifest'));
    // 文件只保存私有对象存储 key，不保存二进制/密钥明文。
    assert.ok(byTable.get('content_assets').has('storage_key'));
    assert.ok(byTable.get('content_assets').has('encryption_key_ref'));
    assert.equal(byTable.get('content_assets').has('file_bytes'), false);

    // 重复 eventId 被数据库主键拒绝（幂等基础）。
    await db.exec(`
      insert into public.users(user_id, auth_subject, display_name) values ('u-seed', 'auth-seed', 'seed');
      insert into public.families(family_id, name, created_by) values ('f-seed', 'Seed', 'u-seed');
      insert into public.students(student_id, family_id, display_name) values ('s-seed', 'f-seed', 'Seed child');
      insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version, payload)
        values ('f-seed', 's-seed', 'evt-dup-1', 'exposure', now(), 1, '{}'::jsonb);
    `);
    await assert.rejects(
      db.exec(`insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version)
        values ('f-seed', 's-seed', 'evt-dup-1', 'exposure', now(), 1);`),
      /duplicate key|unique/i,
    );
    // 只允许同时存在一个 eventId；server_seq 由数据库 identity 分配。
    const seq = await db.query("select server_seq::text as seq from public.learning_events where event_id = 'evt-dup-1'");
    assert.match(seq.rows[0].seq, /^\d+$/);
  } finally {
    await db.close();
  }
});

test('RLS 真实隔离：两个家庭互相不可读，student_ids 白名单限制 child，learning_events 只能追加', async () => {
  const db = await openArchiveDb();
  try {
    await db.exec(`
      insert into public.users(user_id, auth_subject, display_name) values
        ('u-admin-a', 'auth-a', 'Admin A'), ('u-parent-a', 'auth-pa', 'Parent A'), ('u-child-a', 'auth-ca', 'Child A'),
        ('u-member-a', 'auth-ma', 'Member A'), ('u-admin-b', 'auth-b', 'Admin B'), ('u-bootstrap', 'auth-boot', 'Bootstrap'),
        ('u-parent-limited', 'auth-pl', 'Limited Parent'), ('u-child-empty', 'auth-ce', 'Child Empty');
      insert into public.families(family_id, name, created_by) values ('family-a', 'A', 'u-admin-a'), ('family-b', 'B', 'u-admin-b');
      insert into public.family_memberships(family_id, user_id, role, student_ids) values
        ('family-a', 'u-admin-a', 'family_admin', '{}'),
        ('family-a', 'u-parent-a', 'parent', '{}'),
        ('family-a', 'u-child-a', 'child', array['student-a1']),
        ('family-a', 'u-parent-limited', 'parent', array['student-a1']),
        ('family-a', 'u-child-empty', 'child', '{}'),
        ('family-a', 'u-member-a', 'member', '{}'),
        ('family-b', 'u-admin-b', 'family_admin', '{}');
      insert into public.students(student_id, family_id, display_name) values
        ('student-a1', 'family-a', 'A1'), ('student-a2', 'family-a', 'A2'), ('student-b1', 'family-b', 'B1');
      insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version, payload) values
        ('family-a', 'student-a1', 'evt-a1', 'exposure', now(), 1, '{"n":1}'::jsonb),
        ('family-a', 'student-a2', 'evt-a2', 'exposure', now(), 1, '{"n":2}'::jsonb),
        ('family-b', 'student-b1', 'evt-b1', 'exposure', now(), 1, '{"n":3}'::jsonb);
      insert into public.privacy_preferences(family_id, student_id, settings) values
        ('family-a', 'student-a1', '{"media":false}'::jsonb), ('family-a', 'student-a2', '{"media":false}'::jsonb),
        ('family-b', 'student-b1', '{"media":true}'::jsonb);
      insert into public.classroom_progress(family_id, student_id, course_id, course_revision) values
        ('family-a', 'student-a1', 'course-a', 1), ('family-a', 'student-a2', 'course-a', 1), ('family-b', 'student-b1', 'course-b', 1);
      insert into public.parental_consents(consent_id, family_id, student_id, user_id, consent_type, policy_version, granted, granted_at) values
        ('consent-a1', 'family-a', 'student-a1', 'u-parent-a', 'privacy', 'v1', true, now()),
        ('consent-a2', 'family-a', 'student-a2', 'u-parent-a', 'privacy', 'v1', true, now());
      insert into public.courses(course_id, family_id, title, created_by) values ('course-a', 'family-a', 'Course A', 'u-admin-a');
      insert into public.course_revisions(course_id, revision, family_id, package) values ('course-a', 1, 'family-a', '{}'::jsonb);
      insert into public.textbook_documents(document_id, family_id, title, source_type, content_hash) values ('doc-a', 'family-a', 'Doc A', 'pdf_text', 'sha256:x');
      insert into public.import_jobs(import_job_id, family_id, document_id, status, file_name, content_hash)
        values ('job-a', 'family-a', 'doc-a', 'imported', 'doc.pdf', 'sha256:x');
      insert into public.content_chunks(chunk_id, family_id, document_id, text_hash) values ('chunk-a', 'family-a', 'doc-a', 'fnv1a-1');
      insert into public.lesson_plan_runs(run_id, family_id, student_id, plan_id, course_id, course_revision, status, started_at) values
        ('run-a1', 'family-a', 'student-a1', 'plan-a', 'course-a', 1, 'active', now());
      insert into public.teaching_decisions(decision_id, family_id, student_id, recorded_at) values
        ('decision-a1', 'family-a', 'student-a1', now());
    `);

    await db.exec(grantsSql);
    const asUser = async (userId) => {
      await db.exec('reset role;');
      await db.query("select set_config('app.user_id', $1, false)", [userId]);
      await db.exec('set role archive_app;');
    };
    const count = async (table) => (await db.query(`select count(*)::int as c from public.${table}`)).rows[0].c;

    // 家庭 B 管理员不能读任何家庭 A 的家庭/学生/学习事实/隐私偏好，也不能跨家庭插入。
    await asUser('u-admin-b');
    await assert.rejects(
      db.query("insert into public.users(user_id, auth_subject, display_name) values ('u-forged', 'auth-forged', 'Forged')"),
      /row-level security|violates/i,
      '普通客户端不能自行创建用户/伪造 auth_subject',
    );
    assert.equal((await db.query("update public.users set display_name = 'hacked' where user_id = 'u-admin-b' returning user_id")).rows.length, 0, '普通客户端不能改 users 行');
    assert.equal(await count('families'), 1);
    assert.equal(await count('students'), 1);
    assert.equal(await count('learning_events'), 1);
    assert.equal(await count('privacy_preferences'), 1);
    assert.equal((await db.query("select family_id from public.students")).rows[0].family_id, 'family-b');
    await assert.rejects(
      db.query(`insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version)
        values ('family-a', 'student-a1', 'evt-forged', 'exposure', now(), 1)`),
      /row-level security|violates/i,
    );

    // 家庭 A 家长可读家庭内两个学生；child 只能读白名单内 student-a1，看不到 student-a2。
    await asUser('u-parent-a');
    assert.equal(await count('students'), 2);
    assert.equal(await count('learning_events'), 2);
    assert.equal(await count('privacy_preferences'), 2, '家长只能看到本家庭的隐私偏好');
    await asUser('u-child-a');
    assert.equal(await count('students'), 1);
    assert.equal(await count('learning_events'), 1);
    assert.equal((await db.query('select student_id from public.students')).rows[0].student_id, 'student-a1');
    // child 可追加自己学生的 learning_event；不能给白名单外学生追加。
    await db.query(`insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version, payload)
      values ('family-a', 'student-a1', 'evt-child-1', 'selection', now(), 1, '{"ok":true}'::jsonb)`);
    await assert.rejects(
      db.query(`insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version)
        values ('family-a', 'student-a2', 'evt-child-2', 'selection', now(), 1)`),
      /row-level security|violates/i,
    );
    // learning_events 无 UPDATE/DELETE 策略：追加型事实不可由客户端改写/删除。
    const updated = await db.query("update public.learning_events set kind = 'tampered' where event_id = 'evt-a1' returning event_id");
    assert.equal(updated.rows.length, 0);
    const deleted = await db.query("delete from public.learning_events where event_id = 'evt-a1' returning event_id");
    assert.equal(deleted.rows.length, 0);
    await asUser('u-parent-a');
    const after = await db.query("select kind from public.learning_events where event_id = 'evt-a1'");
    assert.equal(after.rows[0].kind, 'exposure');

    // 普通 member 只读：可读家庭内学生/学习事件，但看不到同意/隐私偏好，也不能追加事件。
    await asUser('u-member-a');
    assert.equal(await count('students'), 2);
    assert.equal(await count('learning_events'), 3, 'child 刚追加的事件 member 可读');
    assert.equal(await count('privacy_preferences'), 0, 'member 不可读隐私偏好');
    await assert.rejects(
      db.query(`insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version)
        values ('family-a', 'student-a1', 'evt-member-denied', 'exposure', now(), 1)`),
      /row-level security|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.family_memberships(family_id, user_id, role) values ('family-a', 'u-admin-b', 'parent')"),
      /row-level security|violates/i,
      'member 不能自行插入其他家庭的成员关系',
    );
    await assert.rejects(
      db.query("insert into public.audit_logs(audit_id, family_id, action) values ('audit-forged', 'family-a', 'forged')"),
      /row-level security|violates/i,
      '普通家长角色不能直接伪造审计日志（只由受控服务角色/审计函数写入）',
    );

    // B. 客户端无 DELETE 策略：不能绕过 deletion_jobs 硬删学生/课程/教材，也不能级联清空追加事实。
    await asUser('u-parent-a');
    assert.equal((await db.query("delete from public.students where student_id = 'student-a2' returning student_id")).rows.length, 0);
    assert.equal((await db.query("delete from public.courses where course_id = 'course-a' returning course_id")).rows.length, 0);
    assert.equal((await db.query("delete from public.textbook_documents where document_id = 'doc-a' returning document_id")).rows.length, 0);
    assert.equal((await db.query("delete from public.content_chunks where chunk_id = 'chunk-a' returning chunk_id")).rows.length, 0);
    assert.equal(await count('students'), 2, '删除学生被拒后仍应保留');
    assert.equal(await count('learning_events'), 3, '追加事实证明不能被 DELETE students 级联清空');
    assert.equal(await count('courses'), 1);
    assert.equal(await count('textbook_documents'), 1);
    // 授权模板：应用角色无 TRUNCATE（不受 RLS 约束），也不能显式写 server_seq。
    await assert.rejects(db.query('truncate public.learning_events'), /permission denied|没有权限|必须拥有/i);
    await assert.rejects(
      db.query(`insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version, server_seq)
        values ('family-a', 'student-a1', 'evt-seq-forged', 'exposure', now(), 1, 999999)`),
      /permission denied|cannot insert a non-DEFAULT|没有权限|必须拥有/i,
    );
    // 归档/恢复：家长可归档并可恢复，归档后仍能看/管理（不被自己的 active 过滤锁死）。
    assert.equal((await db.query("update public.students set status = 'archived' where student_id = 'student-a2' returning student_id")).rows.length, 1);
    assert.equal(await count('students'), 2);
    assert.equal(await count('learning_events'), 3);
    assert.equal(await count('classroom_progress'), 2);
    assert.equal(await count('privacy_preferences'), 2);
    assert.equal((await db.query("update public.students set display_name = 'A2 archived' where student_id = 'student-a2' returning student_id")).rows.length, 1);
    assert.equal((await db.query("update public.students set status = 'active' where student_id = 'student-a2' returning student_id")).rows.length, 1);

    // A. 导出/删除任务只能以 queued + 当前用户 + 空结果字段创建；不能直接伪造 completed/manifest/requested_by。
    await assert.rejects(
      db.query(`insert into public.export_jobs(export_job_id, family_id, requested_by, status, storage_key, completed_at)
        values ('exp-forged', 'family-a', 'u-admin-b', 'completed', 's3://fake', now())`),
      /row-level security|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.export_jobs(export_job_id, family_id, requested_by) values ('exp-wrong-requester', 'family-a', 'u-admin-b')"),
      /row-level security|violates/i,
    );
    await db.query("insert into public.export_jobs(export_job_id, family_id, requested_by) values ('exp-queued', 'family-a', 'u-parent-a')");
    assert.equal((await db.query("update public.export_jobs set status = 'completed' where export_job_id = 'exp-queued' returning export_job_id")).rows.length, 0);
    await assert.rejects(
      db.query(`insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, completed_at)
        values ('del-forged', 'family-a', 'u-admin-b', 'student', 'student-a1', 'completed', '{}'::jsonb, now())`),
      /row-level security|violates/i,
    );
    await assert.rejects(
      db.query(`insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id, manifest)
        values ('del-manifest', 'family-a', 'u-parent-a', 'student', 'student-a1', '{"forged":true}'::jsonb)`),
      /row-level security|violates/i,
    );
    await db.query(`insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id)
      values ('del-queued', 'family-a', 'u-parent-a', 'student', 'student-a1')`);

    // C. parent 的 student_ids 白名单必须限制 students/classroom/privacy/consent 的读与写。
    await asUser('u-parent-limited');
    assert.equal(await count('students'), 1);
    assert.equal(await count('learning_events'), 2, 'limited parent 只看白名单学生的 2 条事件');
    assert.equal(await count('classroom_progress'), 1);
    assert.equal(await count('privacy_preferences'), 1);
    assert.equal(await count('parental_consents'), 1);
    assert.equal((await db.query("update public.students set display_name = 'x' where student_id = 'student-a2' returning student_id")).rows.length, 0);
    assert.equal((await db.query("update public.classroom_progress set payload = '{\"x\":1}'::jsonb where student_id = 'student-a2' returning student_id")).rows.length, 0);
    await assert.rejects(
      db.query("insert into public.classroom_progress(family_id, student_id, course_id, course_revision) values ('family-a', 'student-a2', 'course-a', 1)"),
      /row-level security|violates/i,
    );
    assert.equal((await db.query("delete from public.students where student_id = 'student-a1' returning student_id")).rows.length, 0);
    // 白名单家长的删除请求也不能针对白名单外学生；家庭级同意仅 admin 可创建。
    await assert.rejects(
      db.query("insert into public.deletion_jobs(deletion_job_id, family_id, requested_by, target_type, target_id) values ('del-limited-a2', 'family-a', 'u-parent-limited', 'student', 'student-a2')"),
      /row-level security|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.parental_consents(consent_id, family_id, student_id, user_id, consent_type, policy_version, granted, granted_at) values ('consent-limited-model', 'family-a', null, 'u-parent-limited', 'model', 'v1', true, now())"),
      /row-level security|violates/i,
    );
    // child 未显式配置 student_ids（'{}'）必须 deny-all，不能读全家庭学生。
    await asUser('u-child-empty');
    assert.equal(await count('students'), 0);
    assert.equal(await count('learning_events'), 0);
    assert.equal(await count('privacy_preferences'), 0);
    await assert.rejects(
      db.query("insert into public.learning_events(family_id, student_id, event_id, kind, occurred_at, schema_version) values ('family-a', 'student-a1', 'evt-empty-child', 'exposure', now(), 1)"),
      /row-level security|violates/i,
    );

    // D. 跨家庭引用/唯一键投毒：复合 FK 拒绝 B 家庭引用 A 家庭的学生/课程/文档/run/decision。
    await asUser('u-admin-b');
    await assert.rejects(
      db.query("insert into public.classroom_progress(family_id, student_id, course_id, course_revision) values ('family-b', 'student-a1', 'course-a', 1)"),
      /row-level security|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.course_revisions(course_id, revision, family_id, package) values ('course-a', 99, 'family-b', '{}'::jsonb)"),
      /foreign key|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.content_chunks(chunk_id, family_id, document_id, text_hash) values ('chunk-b', 'family-b', 'doc-a', 'fnv1a-x')"),
      /foreign key|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.lesson_plan_step_runs(step_run_id, family_id, student_id, run_id, step_order, activity_key, status) values ('step-b', 'family-b', 'student-b1', 'run-a1', 1, 'a', 'ready')"),
      /foreign key|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.decision_outcomes(outcome_id, family_id, student_id, decision_id, outcome, recorded_at) values ('out-b', 'family-b', 'student-b1', 'decision-a1', 'completed', now())"),
      /foreign key|violates/i,
    );
    await assert.rejects(
      db.query("insert into public.parental_consents(consent_id, family_id, student_id, user_id, consent_type, policy_version, granted, granted_at) values ('consent-b', 'family-b', 'student-a1', 'u-admin-b', 'privacy', 'v1', true, now())"),
      /row-level security|foreign key|violates/i,
    );

    // 首次引导：新用户可创建家庭并在空家庭中把自己设为 family_admin；此后无法在他人家庭自封管理员。
    await asUser('u-bootstrap');
    await db.query("insert into public.families(family_id, name, created_by) values ('family-new', 'New', 'u-bootstrap')");
    await db.query("insert into public.family_memberships(family_id, user_id, role) values ('family-new', 'u-bootstrap', 'family_admin')");
    assert.equal(await count('families'), 1);
    await assert.rejects(
      db.query("insert into public.family_memberships(family_id, user_id, role) values ('family-a', 'u-bootstrap', 'family_admin')"),
      /row-level security|violates/i,
      '非创建者不能在别的已有家庭自封 admin',
    );

    // 维护角色删除带 import_job 的文档：复合 FK 必须只清 document_id、不清 NOT NULL family_id。
    await db.exec('reset role;');
    await db.query("delete from public.textbook_documents where document_id = 'doc-a'");
    const orphanJob = await db.query("select family_id, document_id from public.import_jobs where import_job_id = 'job-a'");
    assert.equal(orphanJob.rows.length, 1);
    assert.equal(orphanJob.rows[0].family_id, 'family-a');
    assert.equal(orphanJob.rows[0].document_id, null);
  } finally {
    await db.close();
  }
});
