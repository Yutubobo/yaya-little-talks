-- D-4d 补充：export_jobs 的家庭角色请求行不得带受控 payload（防止 parent 伪造 allowedStudentIds 等）。
-- 前置：0001（export_jobs 表与 policy）；建议在 0002 之后执行；可重复执行。
-- 说明：0001 的 export_jobs_parent_request_insert 只限制 status/requester/storage_key/completed_at，
--       未限制 payload；parent 可写任意 payload，若 Worker 直接信任会越权导出其他学生。
--       本迁移要求 archive_app 的 INSERT 请求 payload = '{}'::jsonb；Worker/维护角色初始化
--       requested/allowed/manifest（0004 的列级权限不涉及 export_jobs；Worker 用受控角色）。
-- 注意：D-4d 的 SQL job store 的 export payload 带 schemaVersion=1，仅 Worker/owner 写入；
--       archive_app 不能插入该 payload（RLS 拒绝），也不能把已有请求 update 成受控 job（无 UPDATE 策略）。

drop policy if exists export_jobs_parent_request_insert on public.export_jobs;
create policy export_jobs_parent_request_insert on public.export_jobs for insert
  with check (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and requested_by = app.current_user_id()
    and status = 'queued'
    and storage_key is null
    and completed_at is null
    and payload = '{}'::jsonb
  );
