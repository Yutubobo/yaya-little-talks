-- 校验迁移形态（期望 29 表 / 82 策略）与角色是否就绪。
\set ON_ERROR_STOP on
do $$
declare
  table_count int;
  policy_count int;
begin
  select count(*) into table_count from pg_tables where schemaname = 'public';
  select count(*) into policy_count from pg_policies where schemaname = 'public';
  if table_count <> 29 then raise exception 'expected 29 public tables, got %', table_count; end if;
  if policy_count <> 82 then raise exception 'expected 82 policies, got %', policy_count; end if;
  if not exists (select 1 from pg_roles where rolname = 'archive_app' and rolcanlogin) then
    raise exception 'archive_app missing or not login (run bootstrap-roles.sh)';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'archive_worker' and rolcanlogin and rolbypassrls) then
    raise exception 'archive_worker missing/login/bypassrls (run bootstrap-roles.sh)';
  end if;
  if exists (select 1 from pg_roles where rolname = 'archive_app' and (rolsuper or rolbypassrls)) then
    raise exception 'archive_app must not be superuser or bypassrls';
  end if;
  if exists (select 1 from pg_roles where rolname = 'archive_worker' and rolsuper) then
    raise exception 'archive_worker must not be superuser';
  end if;
end $$;

select
  (select count(*) from pg_tables where schemaname = 'public') as tables,
  (select count(*) from pg_policies where schemaname = 'public') as policies,
  (select count(*) from pg_roles where rolname in ('archive_app', 'archive_worker') and rolcanlogin) as login_roles;
select 'VERIFY-OK' as result;
