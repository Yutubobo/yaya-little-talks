-- D-4b：document/asset 的可选学生归属（D-4a resolver 的真实数据源）。
-- 前置：0001_cloud_archive.sql、0002_roles_grants.sql。
-- 可空：NULL = 家庭级资源（无单一学生归属）；非空必须是同家庭 students 行。
-- 复合 FK 防止把其他家庭的学生 ID 填到本家庭文档/资产；删除学生时只清 student_id，保留 family_id。
-- 可重复执行：使用 IF NOT EXISTS（约束/索引名固定）。

alter table public.textbook_documents add column if not exists student_id text;
create index if not exists textbook_documents_student_idx on public.textbook_documents(family_id, student_id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'textbook_documents_student_fk'
      and conrelid = 'public.textbook_documents'::regclass
  ) then
    alter table public.textbook_documents
      add constraint textbook_documents_student_fk
      foreign key (family_id, student_id)
      references public.students(family_id, student_id)
      on delete set null (student_id);
  end if;
end $$;

alter table public.content_assets add column if not exists student_id text;
create index if not exists content_assets_student_idx on public.content_assets(family_id, student_id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'content_assets_student_fk'
      and conrelid = 'public.content_assets'::regclass
  ) then
    alter table public.content_assets
      add constraint content_assets_student_fk
      foreign key (family_id, student_id)
      references public.students(family_id, student_id)
      on delete set null (student_id);
  end if;
end $$;

-- 现有 RLS 策略不变：textbook_documents/content_assets 仍为家庭级表（成员可读、admin/parent 可写）。
-- 归属列是删除授权的输入（D-4a resolver），不是新的读权限边界；读取控制沿用 family 级策略。
-- 未执行 D-4c 0004 时，0002 的表级 GRANT 自动覆盖新增列；若执行 0004，archive_app 的 student_id
-- INSERT/UPDATE 列权限会被收回，只能经 family_admin RPC 写归属（见 0004）。0004 之后重跑 0002 会恢复表级
-- 权限，必须再执行 0004。无新表/新函数/新序列（0003 本身）。
