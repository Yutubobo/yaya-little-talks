-- D-4g：失败重试/指数退避/最大尝试（死信边界）。
-- 前置：0001+0002+0005+0006+0007；必须最后执行；可重复执行。
-- 说明：
--   * next_attempt_at：仅 failed 且 attempts<max_attempts 时由 finish 设置；到期后 claim 可重领；
--   * max_attempts：默认 5（1..20）；attempts>=max_attempts 的 failed 为死信（不再可领；无独立 dead_letter 状态）；
--   * archive_app 的 queued 请求 INSERT 必须 next_attempt_at IS NULL AND max_attempts=5（不能伪造/放大重试）；
--   * 重跑 0005/0006/0007 会重建 INSERT 策略并抹掉本防护，必须再跑 0008（三者同理）。
--   * 无真实 Worker/daemon/队列；不新增表/策略数量（仍 82）。

alter table public.deletion_jobs add column if not exists next_attempt_at timestamptz;
alter table public.deletion_jobs add column if not exists max_attempts integer not null default 5;
alter table public.export_jobs add column if not exists next_attempt_at timestamptz;
alter table public.export_jobs add column if not exists max_attempts integer not null default 5;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'deletion_jobs_max_attempts_check' and conrelid = 'public.deletion_jobs'::regclass) then
    alter table public.deletion_jobs add constraint deletion_jobs_max_attempts_check check (max_attempts between 1 and 20);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'export_jobs_max_attempts_check' and conrelid = 'public.export_jobs'::regclass) then
    alter table public.export_jobs add constraint export_jobs_max_attempts_check check (max_attempts between 1 and 20);
  end if;
end $$;

create index if not exists deletion_jobs_retry_idx on public.deletion_jobs(status, next_attempt_at, created_at);
create index if not exists export_jobs_retry_idx on public.export_jobs(status, next_attempt_at, created_at);

-- 重建 export 请求 INSERT 策略（同 0007 + next_attempt_at/max_attempts 约束）。
drop policy if exists export_jobs_parent_request_insert on public.export_jobs;
create policy export_jobs_parent_request_insert on public.export_jobs for insert
  with check (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and requested_by = app.current_user_id()
    and status = 'queued'
    and storage_key is null
    and completed_at is null
    and payload = '{}'::jsonb
    and claimed_by is null
    and claimed_at is null
    and lease_expires_at is null
    and attempts = 0
    and next_attempt_at is null
    and max_attempts = 5
  );

-- 重建 deletion 请求 INSERT 策略（同 0007 + next_attempt_at/max_attempts 约束）。
drop policy if exists deletion_jobs_parent_request_insert on public.deletion_jobs;
create policy deletion_jobs_parent_request_insert on public.deletion_jobs for insert
  with check (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and requested_by = app.current_user_id()
    and status = 'queued'
    and manifest = '{}'::jsonb
    and failure_reason is null
    and completed_at is null
    and claimed_by is null
    and claimed_at is null
    and lease_expires_at is null
    and attempts = 0
    and next_attempt_at is null
    and max_attempts = 5
    and (target_type <> 'student' or app.can_access_student(family_id, target_id))
    and (target_type <> 'family' or (target_id = family_id and app.has_family_role(family_id, array['family_admin'])))
    and (
      target_type <> 'consent'
      or exists (
        select 1 from public.parental_consents c
        where c.family_id = deletion_jobs.family_id and c.consent_id = deletion_jobs.target_id
      )
    )
  );

-- 回滚：停止 Worker 后恢复 0007 策略；删除 retry 索引/CHECK/max_attempts/next_attempt_at 列。
