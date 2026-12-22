# ADR 0016：D-4c——归属写入加固：收回 student_id 列权限 + 仅 family_admin RPC

- 状态：Accepted（可选 SQL 迁移 + PGlite 权限/对抗测试；**无真实云 DB/API/Worker/UI 部署**）
- 日期：2026-12-22
- 基线：`74105e3`
- 前置：ADR 0014（D-4a 归属解析强制）、ADR 0015（D-4b 0003 归属列/SQL resolver）

## 背景

D-4b 的 `verifier17` 实测指出：0003 只加列/FK，`archive_app` 的 family_admin/parent 仍可经既有 `family_parent_insert`/`family_parent_update` 直接写 `student_id`。**受限 parent 可先把 a2 资源的 `student_id` 改成白名单 a1，再经 `createDeletionJob` 的 resolver 校验删除 a2 资源**，绕过 D-4a 白名单。D-4b 已披露此缺口为 D-4 API 前必须解决。D-4c 以**列级权限 + 受控 SECURITY DEFINER RPC**关闭该绕过（对 `archive_app` 生效）。

## 决策

1. **可选迁移 `docs/backend/0004_ownership_write_guard.sql`**（在 0002 + 0003 之后执行；可重复执行）：
   - 对 `archive_app`：`revoke insert, update on public.textbook_documents / public.content_assets`，再按列授予 **除 `student_id` 外**的 INSERT 列（document 8 列/asset 11 列），以及**不含归属/关联/文件定位列**的 UPDATE 列：
     - document UPDATE：title, source_type, content_hash, status, created_at, deleted_at（收回 document_id, family_id, student_id）；
     - asset UPDATE：mime_type, byte_size, sha256, encryption_key_ref, status, created_at, deleted_at（收回 asset_id, family_id, document_id, storage_key, student_id）。
   - **为什么还收回关联/定位列**：verifier18 指出，若 parent 能把 a2 的 asset 的 `document_id` 改挂到白名单 a1 的 document，再删除该文档，未来 Worker 的 `on delete cascade`/对象清理可能连带删除 a2 资源（D-4c 首版只收 student_id 时该路径存在；当前无 Worker 未端到端可利用，但已在本版关闭 UPDATE 路径；INSERT 仍可按 FK 设 document_id，归属 student_id 必须为 NULL→仅 admin RPC 设归属）。
   - 结果：`archive_app`（含 admin/parent）**不能直接 INSERT/UPDATE `student_id`**，也不能 UPDATE 关联/定位列；title/status/created_at/deleted_at 等普通列仍可按 RLS 写；SELECT 仍按 RLS。RLS 策略/29 表/82 策略不变。
   - 未来给这两表加列时必须同时补列级 GRANT（否则 archive_app 无该列 INSERT/UPDATE 权限）；本轮已在 backend README 提示。
2. **唯一归属写入入口 RPC**：`app.set_archive_target_student(p_family_id, p_target_type, p_target_id, p_student_id)`：
   - `SECURITY DEFINER`、`search_path=public,pg_temp`；revoke PUBLIC execute，grant 给 archive_app。
   - target type 仅 `document`/`asset`（内部常量映射表/主键列，`format %I`，值全参数化）；其他 → `22023`。
   - **仅 `family_admin` 可调用**（`app.has_family_role(p_family_id,array['family_admin'])`；否则 `42501`，跨家庭 admin 同样被拒）。parent（含受限 parent）不能改归属。
   - `p_student_id` 非空必须是同家庭学生（否则 `23503`；复合 FK 再兜底）；空串/首尾空白 → `22023`（不依赖可能存在的畸形 `''` 学生行）；`NULL` 表示改回家庭级。
   - 目标不在该家庭/不存在 → `P0002`（不区分）；`family_admin` 可管理全家庭学生（不做 parent 白名单）。
   - 只更新 `student_id` 一列；目标是 `SECURITY DEFINER` 所以不受列级 grant 限制，但仍受 FK/输入校验。
   - 真实部署仍需认证层保证 `app.current_user_id()` 来自可信 OIDC、每事务 `SET LOCAL`；RPC 不替代认证。
3. **闭合效果**：受限 parent 直接 UPDATE/INSERT student_id 被权限拒绝；调用 RPC 被 `42501`；resolver 仍返回 DB 真实归属 a2 → `createDeletionJob` 拒绝。admin 通过 RPC 把归属改到 a1 是受控管理动作，之后 resolver 随 DB 变化（符合预期）；asset 与 document 的归属独立，不能因改 document 而删 asset-a2。
4. **不做/边界**：
   - 无真实云 DB/连接池/API/Worker/UI；0004 是可选迁移（既有 0001/0002/0003 测试不默认执行；新 D-4c 测试执行 0001→0002→0003→0004+seed）。
   - `service`/BYPASSRLS 维护角色仍可直接写 `student_id`（受 FK 限制）；其可信性依赖 Worker/job 与运维流程，未在本迁移限制。
   - `family_admin` 仍可把任意同家庭资源归属改到任意同家庭学生；这是管理员权限，非越权。parent 不能改归属，也没有“parent 上传并设置归属”的 RPC/API；真实导入流程须由 admin/service 在写入时通过 RPC/直接角色设置归属（未实现）。
   - 不能保证 asset 与所属 document 的归属一致；无触发器/业务校验（ADR 0015 已披露）。
   - 0004 只限制 `archive_app` 的 DML 权限；DDL/owner/迁移角色不受影响；无审计/变更历史/审批/两步验证。
   - 如果 `0004` 先于 `0003` 或之后新增列：列级 grant 需同步维护；本文档要求顺序 0001→0002→0003→0004（0002 角色必须存在；0003 列先存在）。
   - **重跑 0002 的风险**：0002 的 `grant select, insert, update, delete on all tables ... to archive_app` 会恢复两表表级 INSERT/UPDATE，从而重新暴露 `student_id` 直接写（绕过 0004 列限制）。0002 未被修改为检测 0004；部署必须按顺序执行一次 0002→0003→0004，**若在 0004 之后重跑 0002 必须再执行 0004**（0004 幂等）。本轮未把 0002 改成条件授权以避免改动 D-1 基础模板；这是运维流程约束。
   - **执行角色**：0004 必须以表 owner/迁移 role 执行（`SECURITY DEFINER` 函数 owner 需有 UPDATE 两表并绕 RLS 的权限、能 `create or replace function`/`revoke`/`grant`）；若用权限不足的角色执行会失败或留下不可用 RPC。真实部署仍应由 DBA/迁移角色执行，不要让 archive_app 拥有 DDL/owner 权限。
   - **只关归属/关联/定位列**：0004 不改变既有家庭级 RLS 写边界；parent 仍可经 `family_parent_update` 改非受保护列（document 的 title/source_type/content_hash/status/created_at/deleted_at；asset 的 mime_type/byte_size/sha256/encryption_key_ref/status/created_at/deleted_at），包括把 status/deleted_at 改成软删除——这是 D-1 既有“家长可管理教材/资产”的边界，不是本轮新增回归。**真实 Worker 不得把家长可改的 status/deleted_at 当作已审批删除的充分条件**；物理删除仍须走可信 deletion_jobs/Worker 与所有权校验。0004 阻止借改归属或改挂文档绕过删除白名单；仍不能宣称“家长删除边界已完整”（如家长 soft-delete 的影响、未来其他列/触发器仍需 D-4 评估）。
   - 未做真实 Postgres 角色/连接池/认证验收；PGlite 本地验证。

## 回滚

回滚 0004：`drop function app.set_archive_target_student(text,text,text,text)` 并恢复 0002 的表级 insert/update grant（会重新暴露 parent 写 student_id 的 0003 缺口）；仅回滚 RPC 保留列级限制也可，但归属将无人可写（除非 service/owner）。无数据迁移/无表变更。

## 验证

- `tests/archiveOwnershipGuard.test.mjs` 2 项（PGlite：0001→0002→0003→seed→0004×2）：
  1. 列级权限：archive_app（parent 与 admin）直接 UPDATE/INSERT student_id 均 permission denied；普通列 title/status 可写；不带 student_id 的插入成功；`has_column_privilege` 断言 student_id INSERT/UPDATE=false、SELECT=true、title/status 可写；RPC EXECUTE 授予 archive_app；RPC 仅 admin 可调用；admin RPC 可设同家庭学生/NULL；未知学生/跨家庭学生/不存在目标/非法 target type/跨家庭 admin 分别拒绝；adminB 看不到 family-a 行。
  2. 绕过闭合：limited parent 直接写 a2 asset/doc 与调用 RPC 均失败；resolver 仍返 a2；自报 a1/无声明 createDeletionJob 均 `ARCHIVE_INVALID_EVENT`；admin RPC 把 doc-a2 改归 a1 后 resolver 跟随、asset-a2 仍 a2 被拒。
- Node 450（448+2）；build 主 JS 约 708KB（SQL/测试不进入 App bundle）。独立复核（`verifier18`）**无阻断、可提交**：0004 后 archive_app（parent/admin）直写 student_id 的 UPDATE 单列/多列/row 语法/子查询/CTE/UPDATE FROM/INSERT/INSERT…SELECT/无列清单/ON CONFLICT DO UPDATE/MERGE 等全部 42501；普通列/不带 student_id 插入仍成功；RLS 29 表/82 策略、learning_events 列级 INSERT 未变；RPC `prosecdef=true`、search_path 固定、owner=迁移 role、proacl 仅 owner+archive_app（带 schema usage 的 outsider 实调 function 级 42501）、仅 family_admin、parent/member/child/service/无 app.user_id/跨家庭均 42501、学生/目标/P0002 无 oracle、注入无副作用；重跑 0002 会恢复表级 grant 并重开（已披露，必须再跑 0004）。复核后已补：**UPDATE 同时收回 document_id/family_id/asset_id/storage_key**（关闭“parent 把 a2 asset 改挂 a1 document 再借级联删”的路径；INSERT 仍可设关联但归属必须 NULL）、空串 student id 显式 22023、测试锁定 ON CONFLICT/CTE/关联列 UPDATE/PUBLIC execute（outsider 带 schema usage）、文档写明 parent 仍可改 title/status/deleted_at 等非保护列及 Worker 不得据软删状态直接物理删除。
