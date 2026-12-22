-- D-4c：归属写入加固（接在 0002 + 0003 之后；可重复执行）。
-- 背景：0003 的 student_id 可被 archive_app 的 family_parent_insert/update 直接写入；
--       受限 parent 可先把 a2 资源的归属改成白名单 a1，再经 createDeletionJob 删除。
-- 决策：收回 archive_app 对 document/asset 的 student_id 列 INSERT/UPDATE 权限；
--       归属只能由 family_admin 通过受控 RPC app.set_archive_target_student(...) 修改。
--       parent 仍可写其他列（标题/状态等）；归属变更走 RPC；service/BYPASSRLS 维护角色可按运维策略直接写。

-- 1) 收回表级 INSERT/UPDATE，再按列授权（不含 student_id）。
--    UPDATE 另外收回关联/文件定位列（document_id/family_id/asset_id/document_id/storage_key）：
--    防止 parent 把 a2 的 asset 改挂到白名单 a1 的 document，再删除该文档时由 FK/Worker 级联误删 a2 资源。
--    INSERT 仍允许这些列（创建时归属 student_id 必须为 NULL，随后仅 admin RPC 可设归属）。
revoke insert, update on public.textbook_documents from archive_app;
grant insert (document_id, family_id, title, source_type, content_hash, status, created_at, deleted_at)
  on public.textbook_documents to archive_app;
grant update (title, source_type, content_hash, status, created_at, deleted_at)
  on public.textbook_documents to archive_app;

revoke insert, update on public.content_assets from archive_app;
grant insert (asset_id, family_id, document_id, storage_key, mime_type, byte_size, sha256, encryption_key_ref, status, created_at, deleted_at)
  on public.content_assets to archive_app;
grant update (mime_type, byte_size, sha256, encryption_key_ref, status, created_at, deleted_at)
  on public.content_assets to archive_app;

-- 2) 唯一归属写入入口：仅 family_admin；p_student_id=NULL 表示改为家庭级。
--    - 验证 target type（白名单映射表/主键列，%I 仅来自内部常量）；
--    - 同家庭学生由复合 FK 再兜底；
--    - 目标不存在/跨家庭/不在 caller 家庭 → 同一 P0002（不泄露跨家庭存在性）。
create or replace function app.set_archive_target_student(
  p_family_id text,
  p_target_type text,
  p_target_id text,
  p_student_id text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_table text;
  v_id_col text;
  v_count integer;
begin
  if p_target_type = 'document' then
    v_table := 'textbook_documents';
    v_id_col := 'document_id';
  elsif p_target_type = 'asset' then
    v_table := 'content_assets';
    v_id_col := 'asset_id';
  else
    raise exception 'unsupported archive target type' using errcode = '22023';
  end if;

  if not app.has_family_role(p_family_id, array['family_admin']) then
    raise exception 'only family_admin can set archive ownership' using errcode = '42501';
  end if;

  if p_student_id is not null and (p_student_id = '' or p_student_id <> btrim(p_student_id, E' \t\n\r\f\v')) then
    raise exception 'invalid student id' using errcode = '22023';
  end if;

  if p_student_id is not null and not exists (
    select 1 from public.students s
    where s.family_id = p_family_id and s.student_id = p_student_id
  ) then
    raise exception 'student not found in family' using errcode = '23503';
  end if;

  execute format(
    'update public.%I set student_id = $1 where family_id = $2 and %I = $3',
    v_table, v_id_col
  ) using p_student_id, p_family_id, p_target_id;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'archive target not found' using errcode = 'P0002';
  end if;
end $$;

revoke execute on function app.set_archive_target_student(text, text, text, text) from public;
grant execute on function app.set_archive_target_student(text, text, text, text) to archive_app;

-- 说明：RPC 不检查 parent/child 白名单，因为只有 family_admin 可调用；family_admin 可管理全家庭。
-- 真实部署仍需在服务端认证层确认 app.current_user_id() 来自可信 OIDC，并在连接池事务内 SET LOCAL。
-- 回滚：drop function app.set_archive_target_student(...); 重新授予 0002 的表级 insert/update（会重新暴露 0003 归属写入）。
