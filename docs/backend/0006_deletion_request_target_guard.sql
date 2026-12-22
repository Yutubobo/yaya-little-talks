-- D-4e 补充：删除请求行的 target 必须属于请求家庭（家庭/学生/同意）。
-- 背景：0001 的 deletion_jobs_parent_request_insert 对 target_type='family' 只查 admin 角色、不查 target_id=family_id；
--       target_type='consent' 无任何归属校验：admin 可插入跨家庭 family 请求，admin/parent 可插入 consent-b1 等跨家庭目标请求。
--       Worker 的 D-4e 重新授权同样会重新校验；本迁移先在 RLS 侧拒绝，形成双层。
-- 前置：0001（deletion_jobs + parental_consents 表/策略）；建议在 0002 之后执行；可重复执行。
-- document/asset 的归属由 D-4a/D-4b ownership 处理（D-1 RLS 允许 parent 创建 doc 请求，Worker 必查）。

drop policy if exists deletion_jobs_parent_request_insert on public.deletion_jobs;
create policy deletion_jobs_parent_request_insert on public.deletion_jobs for insert
  with check (
    app.has_family_role(family_id, array['family_admin', 'parent'])
    and requested_by = app.current_user_id()
    and status = 'queued'
    and manifest = '{}'::jsonb
    and failure_reason is null
    and completed_at is null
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

-- 说明：consent 仍只有 admin/service 可由 D-3/D-4e 授权删除（通用删除 target 不走撤销入口）；
-- 本策略只拒绝“目标不存在/跨家庭”的请求；不会让 parent 获得 consent 删除权限。
-- 回滚：恢复 0001 原 deletion_jobs_parent_request_insert 定义（去掉 target_id=family_id 和 consent exists 条件）。
