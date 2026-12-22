-- D-4h：请求行形状防护（job/target ID 格式与 created_at 合理区间），防止 app 用畸形行毒化整族 list/tick。
-- 前置：0001；建议在 0008 之后执行；可重复执行；不新增表/策略数量。
-- 必须在 0008 之后：本迁移只加 CHECK（不重建 INSERT 策略），所以不会被 0005–0008 重跑抹掉；
-- 但若重跑 0008 不会移除 CHECK；无需重跑 0009（若先 0009 后 0008 也没关系）。若已有非法 ID/时间行，迁移会失败，需先清理。

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'deletion_jobs_id_format_check' and conrelid = 'public.deletion_jobs'::regclass) then
    alter table public.deletion_jobs add constraint deletion_jobs_id_format_check
      check (deletion_job_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'deletion_jobs_target_id_format_check' and conrelid = 'public.deletion_jobs'::regclass) then
    alter table public.deletion_jobs add constraint deletion_jobs_target_id_format_check
      check (target_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'deletion_jobs_created_at_range_check' and conrelid = 'public.deletion_jobs'::regclass) then
    alter table public.deletion_jobs add constraint deletion_jobs_created_at_range_check
      check (created_at >= '2000-01-01T00:00:00Z'::timestamptz and created_at < '2100-01-01T00:00:00Z'::timestamptz);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'export_jobs_id_format_check' and conrelid = 'public.export_jobs'::regclass) then
    alter table public.export_jobs add constraint export_jobs_id_format_check
      check (export_job_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'export_jobs_created_at_range_check' and conrelid = 'public.export_jobs'::regclass) then
    alter table public.export_jobs add constraint export_jobs_created_at_range_check
      check (created_at >= '2000-01-01T00:00:00Z'::timestamptz and created_at < '2100-01-01T00:00:00Z'::timestamptz);
  end if;
end $$;

-- 说明：约束 job/target ID 与 created_at 合理区间（2000–2100，同时排除 ±infinity 与超出 JS Date 范围的极端年份）；
--       family_id/requested_by 由 FK 保证存在（未加强格式）；
-- target_type 由 CHECK；export 无 target_id。应用层仍用 isArchiveId 二次校验。
-- 回滚：drop constraints（会重新允许畸形 app 行毒化 list/tick）。
