-- 芽芽·一起说 — Phase D-1 应用角色与最小授权模板（与 0001 配套；未在真实供应商执行）
-- 运行前提：由迁移 owner / DBA 执行；不要用表 owner 连接运行应用。
-- 说明：
--   * archive_app 是 RLS 受限的非 owner 应用角色（nologin；登录由服务端连接池/认证层承担）。
--   * 维护/导出/删除 Worker 角色（如 archive_worker）需由 DBA 单独创建并授予 BYPASSRLS，
--     只允许受控任务使用，不在本模板自动创建（避免误给应用连接 BYPASSRLS）。
--   * 不授予 TRUNCATE（TRUNCATE 不受 RLS 约束）；不授予创建表/模式权限。
--   * learning_events 使用列级 INSERT：阻止应用伪造 server_seq/received_at（identity 仍默认分配）。
--   * 本模板不包含账号密码/连接串；真实部署需按供应商角色/连接池再验证。

begin;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'archive_app') then
    create role archive_app nologin nosuperuser nocreatedb nocreaterole noinherit;
  end if;
end $$;

grant usage on schema public to archive_app;
grant usage on schema app to archive_app;

grant select, insert, update, delete on all tables in schema public to archive_app;
revoke truncate on all tables in schema public from archive_app;
grant usage, select on all sequences in schema public to archive_app;

-- 只允许调用受控 RLS 辅助函数；不默认暴露给 PUBLIC。
revoke execute on all functions in schema app from public;
grant execute on all functions in schema app to archive_app;

-- 追加型事件的列级 INSERT：不得指定 server_seq（identity）/received_at。
revoke insert on public.learning_events from archive_app;
grant insert (family_id, student_id, event_id, device_id, kind, occurred_at, schema_version, payload)
  on public.learning_events to archive_app;

-- 未来新增表不要自动授权；每个新表都需人工评审 RLS/GRANT 后追加。

commit;
