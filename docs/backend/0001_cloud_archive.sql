-- 芽芽·一起说 — Phase D-1 云端档案基础迁移（设计验证版，尚未在托管 Postgres 部署）
-- 目标：PostgreSQL 15+；所有家庭数据带 family_id，学生数据带 student_id；
--       由已验证会话设置 app.user_id，RLS 作为服务端权限校验之外的第二道防线。
-- 说明：
--   1. 本文件不包含账号/密码、密钥、供应商连接串；认证由 OIDC/托管身份服务适配。
--   2. 不在本迁移启用 pgvector；向量索引另见后续迁移，必须随 source chunk 级联删除/重建。
--   3. 儿童原始音视频、完整对话、PDF 原文不进入这些表；只保存结构化事实、来源定位与必要摘要。
--   4. 服务端使用专用受控角色连接（BYPASSRLS 仅用于维护/导出/删除任务），不要把该角色交给客户端。
--   5. 本迁移已在本地 PGlite（PostgreSQL WASM）验证 SQL 语法与 RLS 启用；未在真实供应商/生产验证。

begin;

create schema if not exists app;

-- 认证适配层：在请求事务开始后由服务端设置 SET LOCAL app.user_id = '<已验证 userId>'。
-- 不信任客户端传入的 familyId/studentId 来决定权限。
create or replace function app.current_user_id()
returns text
language sql
stable
as $$
  select nullif(current_setting('app.user_id', true), '')
$$;

-- ---------------------------------------------------------------------------
-- 身份、家庭、学生与同意
-- ---------------------------------------------------------------------------

create table public.users (
  user_id text primary key check (length(user_id) between 1 and 128),
  auth_subject text not null unique,
  display_name text not null default '',
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.families (
  family_id text primary key,
  name text not null check (length(name) between 1 and 100),
  created_by text not null references public.users(user_id),
  status text not null default 'active' check (status in ('active', 'deleting', 'deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.family_memberships (
  family_id text not null references public.families(family_id) on delete cascade,
  user_id text not null references public.users(user_id) on delete cascade,
  role text not null check (role in ('family_admin', 'parent', 'member', 'child', 'service')),
  -- 可选学生白名单；空数组表示按角色访问家庭内全部学生。child 必须显式限定。
  student_ids text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'invited', 'revoked')),
  created_at timestamptz not null default now(),
  primary key (family_id, user_id)
);

create index family_memberships_user_idx on public.family_memberships(user_id) where status = 'active';

create table public.students (
  student_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  display_name text not null check (length(display_name) between 1 and 100),
  age_months integer check (age_months between 0 and 216),
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (family_id, student_id)
);

create index students_family_idx on public.students(family_id);

create table public.parental_consents (
  consent_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text,
  user_id text not null references public.users(user_id),
  consent_type text not null check (consent_type in ('terms', 'privacy', 'media', 'model', 'research')),
  policy_version text not null,
  granted boolean not null,
  granted_at timestamptz,
  revoked_at timestamptz,
  evidence_ref text,
  created_at timestamptz not null default now(),
  check ((granted and granted_at is not null) or (not granted and revoked_at is not null)),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create index parental_consents_scope_idx on public.parental_consents(family_id, student_id, consent_type);

create table public.privacy_preferences (
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (family_id, student_id),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- 学习事实（追加型）与派生状态
-- ---------------------------------------------------------------------------

create table public.learning_events (
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  event_id text not null check (length(event_id) between 1 and 128),
  device_id text,
  kind text not null check (length(kind) between 1 and 80),
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  schema_version integer not null check (schema_version >= 1),
  payload jsonb not null default '{}'::jsonb,
  -- 服务端单调序号，用作增量同步游标。
  server_seq bigint generated always as identity unique,
  primary key (family_id, student_id, event_id),
  check (octet_length(payload::text) <= 30000)
);

create index learning_events_student_seq_idx on public.learning_events(family_id, student_id, server_seq);
create index learning_events_student_occurred_idx on public.learning_events(family_id, student_id, occurred_at);

-- 由 learning_events + policy version 派生的可重建快照；不可作为事实来源覆盖事件。
create table public.knowledge_state_snapshots (
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  concept_id text not null,
  policy_version text not null,
  mastery_estimate numeric(5,4) check (mastery_estimate between 0 and 1),
  confidence numeric(5,4) check (confidence between 0 and 1),
  status text,
  evidence_count integer not null default 0 check (evidence_count >= 0),
  payload jsonb not null default '{}'::jsonb,
  derived_from_seq bigint,
  updated_at timestamptz not null default now(),
  primary key (family_id, student_id, concept_id, policy_version),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create table public.classroom_progress (
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  course_id text not null,
  course_revision integer not null check (course_revision >= 1),
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (family_id, student_id, course_id, course_revision),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create table public.lesson_plan_runs (
  run_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  plan_id text not null,
  course_id text not null,
  course_revision integer not null check (course_revision >= 1),
  status text not null check (status in ('active', 'completed', 'interrupted', 'abandoned')),
  started_at timestamptz not null,
  ended_at timestamptz,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (family_id, student_id, run_id),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create index lesson_plan_runs_student_idx on public.lesson_plan_runs(family_id, student_id, started_at desc);

create table public.lesson_plan_step_runs (
  step_run_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  run_id text not null,
  step_order integer not null check (step_order >= 1),
  activity_key text not null,
  status text not null,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (run_id, step_order),
  foreign key (family_id, student_id, run_id) references public.lesson_plan_runs(family_id, student_id, run_id) on delete cascade,
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create table public.teaching_decisions (
  decision_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  activity_key text,
  action text,
  recorded_at timestamptz not null,
  payload jsonb not null default '{}'::jsonb,
  unique (family_id, student_id, decision_id),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create index teaching_decisions_student_idx on public.teaching_decisions(family_id, student_id, recorded_at desc);

create table public.decision_outcomes (
  outcome_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  decision_id text not null,
  outcome text not null,
  recorded_at timestamptz not null,
  payload jsonb not null default '{}'::jsonb,
  foreign key (family_id, student_id, decision_id) references public.teaching_decisions(family_id, student_id, decision_id) on delete cascade,
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create table public.sessions (
  session_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  started_at timestamptz not null,
  ended_at timestamptz,
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- 教材/课程来源（D-1 仅设计；上传/解析/审核/索引服务待 C-3）
-- ---------------------------------------------------------------------------

create table public.courses (
  course_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  status text not null default 'draft' check (status in ('draft', 'published', 'archived', 'deleted')),
  created_by text not null references public.users(user_id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (family_id, course_id)
);

create table public.course_revisions (
  course_id text not null,
  revision integer not null check (revision >= 1),
  family_id text not null references public.families(family_id) on delete cascade,
  package jsonb not null,
  content_hash text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (course_id, revision),
  foreign key (family_id, course_id) references public.courses(family_id, course_id) on delete cascade
);

create table public.textbook_documents (
  document_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  title text not null,
  source_type text not null check (source_type in ('pdf_text', 'txt', 'markdown', 'docx', 'epub', 'ocr')),
  content_hash text not null,
  status text not null default 'draft' check (status in ('draft', 'review', 'published', 'rejected', 'deleted')),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (family_id, document_id)
);

create index textbook_documents_family_idx on public.textbook_documents(family_id, created_at desc);

create table public.import_jobs (
  import_job_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  document_id text,
  status text not null check (status in ('queued', 'extracting', 'extracted', 'rejected', 'imported', 'failed')),
  file_name text not null,
  file_size bigint check (file_size >= 0),
  content_hash text not null,
  page_count integer check (page_count >= 0),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- PostgreSQL 15+ 列级 SET NULL：只清 document_id，保留 NOT NULL 的 family_id。
  foreign key (family_id, document_id) references public.textbook_documents(family_id, document_id) on delete set null (document_id)
);

create index import_jobs_family_idx on public.import_jobs(family_id, created_at desc);

create table public.content_chunks (
  chunk_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  document_id text not null,
  page integer check (page >= 1),
  line_start integer check (line_start >= 1),
  line_end integer check (line_end >= line_start),
  char_start integer check (char_start >= 0),
  char_end integer check (char_end >= char_start),
  text_hash text not null,
  text_content text,
  created_at timestamptz not null default now(),
  foreign key (family_id, document_id) references public.textbook_documents(family_id, document_id) on delete cascade
);

create index content_chunks_document_idx on public.content_chunks(document_id, page);

-- 原件/衍生文件只允许私有对象存储 key；不直接存二进制。
create table public.content_assets (
  asset_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  document_id text,
  storage_key text not null unique,
  mime_type text not null,
  byte_size bigint not null check (byte_size >= 0),
  sha256 text not null,
  encryption_key_ref text,
  status text not null default 'active' check (status in ('active', 'pending_delete', 'deleted')),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (family_id, document_id) references public.textbook_documents(family_id, document_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Agent/模型/评测（不存原始媒体；只存受控输出/预算/延迟/版本）
-- ---------------------------------------------------------------------------

create table public.agent_runs (
  agent_run_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  agent text not null,
  status text not null,
  model_version text,
  prompt_version text,
  input_hash text,
  source_refs jsonb not null default '[]'::jsonb,
  confidence numeric(5,4),
  duration_ms integer check (duration_ms >= 0),
  payload jsonb not null default '{}'::jsonb,
  started_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create index agent_runs_student_idx on public.agent_runs(family_id, student_id, created_at desc);

create table public.model_call_logs (
  call_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  provider text not null,
  model text not null,
  prompt_version text,
  status text not null,
  prompt_tokens integer check (prompt_tokens >= 0),
  completion_tokens integer check (completion_tokens >= 0),
  latency_ms integer check (latency_ms >= 0),
  estimated_cost_micros bigint check (estimated_cost_micros >= 0),
  -- 不记录完整 prompt/儿童原文；只允许脱敏摘要/哈希/错误码。
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

create table public.evaluation_results (
  evaluation_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  dataset_version text not null,
  agent text not null,
  model_version text not null,
  passed boolean not null,
  score numeric(6,4),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- 同步：设备、游标、幂等回执
-- ---------------------------------------------------------------------------

create table public.sync_devices (
  family_id text not null references public.families(family_id) on delete cascade,
  device_id text not null,
  label text,
  app_version text,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (family_id, device_id)
);

create table public.sync_cursors (
  family_id text not null references public.families(family_id) on delete cascade,
  student_id text not null references public.students(student_id) on delete cascade,
  device_id text not null,
  last_server_seq bigint not null default 0 check (last_server_seq >= 0),
  updated_at timestamptz not null default now(),
  primary key (family_id, student_id, device_id),
  foreign key (family_id, student_id) references public.students(family_id, student_id) on delete cascade,
  foreign key (family_id, device_id) references public.sync_devices(family_id, device_id) on delete cascade
);

-- 同一批/请求重复提交时返回相同回执；按 family_id + scope + key 唯一。
create table public.idempotency_keys (
  family_id text not null references public.families(family_id) on delete cascade,
  scope text not null,
  idempotency_key text not null,
  request_hash text not null,
  response jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  primary key (family_id, scope, idempotency_key)
);

-- ---------------------------------------------------------------------------
-- 导出、删除、审计（供后续 Worker 执行；D-1 只建 Schema）
-- ---------------------------------------------------------------------------

create table public.export_jobs (
  export_job_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  requested_by text not null references public.users(user_id),
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed', 'expired')),
  format text not null default 'json' check (format in ('json')),
  storage_key text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz
);

create table public.deletion_jobs (
  deletion_job_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  requested_by text not null references public.users(user_id),
  target_type text not null check (target_type in ('student', 'family', 'document', 'asset', 'consent')),
  target_id text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'blocked', 'completed', 'failed')),
  -- 覆盖数据库行、对象存储 key、向量索引、缓存、备份保留策略的执行清单/回执。
  manifest jsonb not null default '{}'::jsonb,
  failure_reason text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create index deletion_jobs_family_idx on public.deletion_jobs(family_id, created_at desc);

create table public.audit_logs (
  audit_id text primary key,
  family_id text not null references public.families(family_id) on delete cascade,
  actor_user_id text,
  actor_type text not null default 'user' check (actor_type in ('user', 'service', 'system')),
  action text not null,
  target_type text,
  target_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index audit_logs_family_idx on public.audit_logs(family_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 权限辅助函数（SECURITY DEFINER，避免策略递归；search_path 固定）
-- ---------------------------------------------------------------------------

create or replace function app.is_family_member(target_family_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.family_memberships m
    where m.family_id = target_family_id
      and m.user_id = app.current_user_id()
      and m.status = 'active'
  )
$$;

create or replace function app.has_family_role(target_family_id text, allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.family_memberships m
    where m.family_id = target_family_id
      and m.user_id = app.current_user_id()
      and m.status = 'active'
      and m.role = any(allowed_roles)
  )
$$;

create or replace function app.can_access_student(target_family_id text, target_student_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.family_memberships m
    where m.family_id = target_family_id
      and m.user_id = app.current_user_id()
      and m.status = 'active'
      and (
        (m.role = 'child' and cardinality(m.student_ids) > 0 and target_student_id = any(m.student_ids))
        or (m.role <> 'child' and (cardinality(m.student_ids) = 0 or target_student_id = any(m.student_ids)))
      )
      and exists (
        select 1 from public.students s
        where s.student_id = target_student_id and s.family_id = target_family_id
          and (s.status = 'active' or m.role <> 'child')
      )
  )
$$;

create or replace function app.is_family_creator(target_family_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.families f
    where f.family_id = target_family_id and f.created_by = app.current_user_id()
  )
$$;

create or replace function app.family_has_no_members(target_family_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select not exists (
    select 1 from public.family_memberships m where m.family_id = target_family_id
  )
$$;

-- ---------------------------------------------------------------------------
-- 启用 RLS + 策略
-- ---------------------------------------------------------------------------

alter table public.users enable row level security;
-- 用户行由可信认证适配/服务角色在登录引导时写入；普通客户端只可读自己的行。
-- 不给 INSERT/UPDATE 策略，避免客户端修改 auth_subject/status 冒充他人。
create policy users_self_read on public.users for select
  using (user_id = app.current_user_id());

alter table public.families enable row level security;
create policy families_member_read on public.families for select
  using (app.is_family_member(family_id));
create policy families_creator_insert on public.families for insert
  with check (created_by = app.current_user_id());
create policy families_admin_update on public.families for update
  using (app.has_family_role(family_id, array['family_admin']))
  with check (app.has_family_role(family_id, array['family_admin']));

alter table public.family_memberships enable row level security;
create policy memberships_member_read on public.family_memberships for select
  using (user_id = app.current_user_id() or app.is_family_member(family_id));
create policy memberships_admin_insert on public.family_memberships for insert
  with check (app.has_family_role(family_id, array['family_admin']));
create policy memberships_admin_update on public.family_memberships for update
  using (app.has_family_role(family_id, array['family_admin']))
  with check (app.has_family_role(family_id, array['family_admin']));
create policy memberships_admin_delete on public.family_memberships for delete
  using (app.has_family_role(family_id, array['family_admin']));
-- 首次引导：家庭创建者可在家庭尚无任何成员时把自己设为 family_admin（此后只能由管理员管理）。
create policy memberships_creator_bootstrap on public.family_memberships for insert
  with check (
    user_id = app.current_user_id()
    and role = 'family_admin'
    and status = 'active'
    and app.is_family_creator(family_id)
    and app.family_has_no_members(family_id)
  );

alter table public.students enable row level security;
create policy students_member_read on public.students for select
  using (app.can_access_student(family_id, student_id));
create policy students_parent_insert on public.students for insert
  with check (app.has_family_role(family_id, array['family_admin', 'parent']));
create policy students_parent_update on public.students for update
  using (app.has_family_role(family_id, array['family_admin', 'parent']) and app.can_access_student(family_id, student_id))
  with check (app.has_family_role(family_id, array['family_admin', 'parent']) and app.can_access_student(family_id, student_id));
-- 不给客户端 DELETE 策略：删除学生/其数据必须走 deletion_jobs 与受控维护角色。

-- 家庭级表：成员可读，管理员/家长可写。
do $$
declare
  t text;
  family_tables text[] := array[
    'courses', 'course_revisions', 'textbook_documents', 'import_jobs',
    'content_chunks', 'content_assets', 'sync_devices'
  ];
begin
  foreach t in array family_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy family_member_read on public.%I for select using (app.is_family_member(family_id))', t
    );
    execute format(
      'create policy family_parent_insert on public.%I for insert with check (app.has_family_role(family_id, array[''family_admin'', ''parent'']))', t
    );
    execute format(
      'create policy family_parent_update on public.%I for update using (app.has_family_role(family_id, array[''family_admin'', ''parent''])) with check (app.has_family_role(family_id, array[''family_admin'', ''parent'']))', t
    );
  end loop;
end $$;

-- 幂等回执：只允许家庭管理员/家长读取与写入（普通 member/child 不可读）；记录更新由服务端幂等层执行。
do $$
declare
  t text;
  sensitive_family_tables text[] := array['idempotency_keys'];
begin
  foreach t in array sensitive_family_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy parent_read on public.%I for select using (app.has_family_role(family_id, array[''family_admin'', ''parent'']))', t
    );
    execute format(
      'create policy parent_insert on public.%I for insert with check (app.has_family_role(family_id, array[''family_admin'', ''parent'']))', t
    );
    execute format(
      'create policy parent_update on public.%I for update using (app.has_family_role(family_id, array[''family_admin'', ''parent''])) with check (app.has_family_role(family_id, array[''family_admin'', ''parent'']))', t
    );
  end loop;
end $$;

-- 同意记录：管理员/家长，且必须能访问对应学生（student_id 为 NULL 表示家庭级同意）。
alter table public.parental_consents enable row level security;
create policy parental_consents_scoped_read on public.parental_consents for select
  using (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and (student_id is null or app.can_access_student(family_id, student_id))
  );
create policy parental_consents_scoped_insert on public.parental_consents for insert
  with check (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and (student_id is null or app.can_access_student(family_id, student_id))
    and (student_id is not null or app.has_family_role(family_id, array['family_admin']))
  );
create policy parental_consents_scoped_update on public.parental_consents for update
  using (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and (student_id is null or app.can_access_student(family_id, student_id))
  )
  with check (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and (student_id is null or app.can_access_student(family_id, student_id))
    and (student_id is not null or app.has_family_role(family_id, array['family_admin']))
  );

-- 隐私偏好属敏感学生级数据：仅管理员/家长，且受 student_ids 白名单限制；member/child 不可读。
alter table public.privacy_preferences enable row level security;
create policy privacy_preferences_scoped_read on public.privacy_preferences for select
  using (app.has_family_role(family_id, array['family_admin', 'parent']) and app.can_access_student(family_id, student_id));
create policy privacy_preferences_scoped_insert on public.privacy_preferences for insert
  with check (app.has_family_role(family_id, array['family_admin', 'parent']) and app.can_access_student(family_id, student_id));
create policy privacy_preferences_scoped_update on public.privacy_preferences for update
  using (app.has_family_role(family_id, array['family_admin', 'parent']) and app.can_access_student(family_id, student_id))
  with check (app.has_family_role(family_id, array['family_admin', 'parent']) and app.can_access_student(family_id, student_id));

-- 学生级表：按成员的学生白名单可读；管理员/家长可写。
do $$
declare
  t text;
  student_tables text[] := array[
    'knowledge_state_snapshots', 'classroom_progress', 'lesson_plan_runs',
    'lesson_plan_step_runs', 'teaching_decisions', 'decision_outcomes', 'sessions',
    'agent_runs', 'model_call_logs', 'evaluation_results', 'sync_cursors'
  ];
begin
  foreach t in array student_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy student_member_read on public.%I for select using (app.can_access_student(family_id, student_id))', t
    );
    execute format(
      'create policy student_parent_insert on public.%I for insert with check (app.has_family_role(family_id, array[''family_admin'', ''parent'']) and app.can_access_student(family_id, student_id))', t
    );
    execute format(
      'create policy student_parent_update on public.%I for update using (app.has_family_role(family_id, array[''family_admin'', ''parent'']) and app.can_access_student(family_id, student_id)) with check (app.has_family_role(family_id, array[''family_admin'', ''parent'']) and app.can_access_student(family_id, student_id))', t
    );
  end loop;
end $$;

-- learning_events 追加型：成员（含 child，受 student_ids 限定）可读/插入；没有 UPDATE/DELETE 策略。
alter table public.learning_events enable row level security;
create policy learning_events_member_read on public.learning_events for select
  using (app.can_access_student(family_id, student_id));
create policy learning_events_member_insert on public.learning_events for insert
  with check (
    app.can_access_student(family_id, student_id)
    and app.has_family_role(family_id, array['family_admin', 'parent', 'child'])
  );

-- 导出/删除：仅家庭管理员/家长可读或创建请求；客户端无 UPDATE/DELETE 策略，
-- 状态/回执/manifest 只由受控 Worker/服务角色更新；INSERT 必须为 queued 且不能伪造结果字段。
alter table public.export_jobs enable row level security;
create policy export_jobs_parent_read on public.export_jobs for select
  using (app.has_family_role(family_id, array['family_admin', 'parent']));
create policy export_jobs_parent_request_insert on public.export_jobs for insert
  with check (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and requested_by = app.current_user_id()
    and status = 'queued'
    and storage_key is null
    and completed_at is null
  );

alter table public.deletion_jobs enable row level security;
create policy deletion_jobs_parent_read on public.deletion_jobs for select
  using (app.has_family_role(family_id, array['family_admin', 'parent']));
create policy deletion_jobs_parent_request_insert on public.deletion_jobs for insert
  with check (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and requested_by = app.current_user_id()
    and status = 'queued'
    and manifest = '{}'::jsonb
    and failure_reason is null
    and completed_at is null
    and (target_type <> 'student' or app.can_access_student(family_id, target_id))
    and (target_type <> 'family' or app.has_family_role(family_id, array['family_admin']))
  );

alter table public.audit_logs enable row level security;
create policy audit_logs_parent_read on public.audit_logs for select
  using (app.has_family_role(family_id, array['family_admin', 'parent']));
-- audit_logs 只允许受控服务端/维护角色写入（BYPASSRLS 或 SECURITY DEFINER 审计函数）；
-- 不给普通家庭角色 INSERT 策略，避免客户端伪造审计记录。

-- ---------------------------------------------------------------------------
-- 约束说明（应用层与数据库层双检；真实云部署前仍需专业隐私/安全评审）
-- ---------------------------------------------------------------------------
-- * learning_events 仅暴露 SELECT/INSERT 策略；撤销/删除依赖受控 deletion_jobs 与维护角色。
-- * 服务端/Worker 的维护角色可 BYPASSRLS，但必须仅在受控任务中使用并写 audit_logs。
-- * 所有表按 family_id 归属；删除 family 时 FK ON DELETE CASCADE 清理数据库行，
--   对象存储 key/向量索引/缓存仍需 Worker 根据 deletion_jobs.manifest 执行并回执，
--   不可只凭数据库级联就宣称“删除完成”。
-- * 备份/导出文件不得包含未授权家庭的数据；导出下载采用短期签名 URL 且记录 expiry。

commit;
