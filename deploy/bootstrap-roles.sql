-- 在 0001..0009 迁移之后执行（psql -v app_password=... -v worker_password=...）。
-- 0002 创建 archive_app 为 NOLOGIN；本脚本为本地单机部署把它设为可登录应用账号，
-- 并创建 DBA 手工维护的 archive_worker（BYPASSRLS，只允许受控 Worker 使用）。
-- 注意：密码通过 psql 变量传入，不写入仓库；服务端连接请使用 TLS/私网并限制来源。
\set ON_ERROR_STOP on

alter role archive_app login password :'app_password';

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'archive_worker') then
    create role archive_worker login bypassrls nosuperuser nocreatedb nocreaterole;
  end if;
end $$;

alter role archive_worker login bypassrls password :'worker_password';

grant usage on schema public, app to archive_worker;
grant select, insert, update, delete on all tables in schema public to archive_worker;
grant usage, select on all sequences in schema public to archive_worker;
grant execute on all functions in schema app to archive_worker;

-- 应用角色保持最小授权（0002/0004 已收回敏感列/表写权限，请勿重跑 0002 后忘记重跑 0004）。
-- 业务代码使用 archive_app 连接；只有受控导出/删除 Worker 使用 archive_worker 连接。
