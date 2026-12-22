-- D-4f：Worker claim/lease 字段与请求 INSERT 策略加固。
-- 前置：0001（job 表/策略）、0005（export 请求 payload='{}'）、0006（deletion target 归属）；
--       建议在 0002 之后、0005/0006 之后执行；可重复执行。
-- 说明：
--   * claimed_by/claimed_at/lease_expires_at/attempts 由受控 Worker 角色通过 claim 函数写入；
--   * archive_app 的 queued 请求 INSERT 必须这些字段为空/attempts=0（防止客户端伪造 lease/claimed）；
--   * 不新增表/策略数量（drop/recreate 两条 INSERT 策略）；无 UPDATE/DELETE 客户端策略不变。
--   * 无真实 Worker；本迁移不创建 archive_worker 角色。
--   * 顺序：必须在 0005/0006 之后；若之后重跑 0005 或 0006（会重建 INSERT 策略并去掉 claim 条件），
--     必须再执行 0007（幂等），否则 archive_app 可重新伪造 claimed_by/attempts。

alter table public.deletion_jobs add column if not exists claimed_by text;
alter table public.deletion_jobs add column if not exists claimed_at timestamptz;
alter table public.deletion_jobs add column if not exists lease_expires_at timestamptz;
alter table public.deletion_jobs add column if not exists attempts integer not null default 0;

alter table public.export_jobs add column if not exists claimed_by text;
alter table public.export_jobs add column if not exists claimed_at timestamptz;
alter table public.export_jobs add column if not exists lease_expires_at timestamptz;
alter table public.export_jobs add column if not exists attempts integer not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'deletion_jobs_attempts_check' and conrelid = 'public.deletion_jobs'::regclass) then
    alter table public.deletion_jobs add constraint deletion_jobs_attempts_check check (attempts >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'export_jobs_attempts_check' and conrelid = 'public.export_jobs'::regclass) then
    alter table public.export_jobs add constraint export_jobs_attempts_check check (attempts >= 0);
  end if;
end $$;

create index if not exists deletion_jobs_claim_idx on public.deletion_jobs(status, lease_expires_at, created_at);
create index if not exists export_jobs_claim_idx on public.export_jobs(status, lease_expires_at, created_at);

-- 重建 export_jobs 请求 INSERT 策略（同 0005 + claim 字段必须为空/0）。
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
  );

-- 重建 deletion_jobs 请求 INSERT 策略（同 0006 + claim 字段必须为空/0）。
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

-- 回滚（会重新打开 claim 字段伪造/依赖旧策略）：
--   drop index if exists deletion_jobs_claim_idx; drop index if exists export_jobs_claim_idx;
--   恢复 0005/0006 的 INSERT 策略定义；
--   alter table ... drop constraint ...; alter table ... drop column claimed_by, claimed_at, lease_expires_at, attempts;
-- 注意：删列会丢失正在进行/历史 lease 信息；回滚前先停止 Worker。
