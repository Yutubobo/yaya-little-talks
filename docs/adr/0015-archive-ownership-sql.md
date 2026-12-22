# ADR 0015：D-4b——SQL 归属列迁移与真实数据库归属解析器（PGlite 验证）

- 状态：Accepted（可选 SQL 迁移 + SQL 解析器 + PGlite 联调；**未部署/未接 API/Worker/UI；无归属回填/写入入口**）
- 日期：2026-12-22
- 基线：`34e11be`
- 前置：ADR 0013（D-3 生命周期）、ADR 0014（D-4a 归属解析强制）

## 背景

D-4a 已把 `document`/`asset` 删除强制要求 `ArchiveOwnershipResolver`，但 D-1 的 `textbook_documents`/`content_assets` 没有 `student_id` 归属列，真实数据库只能返回 owner=null（仅 admin/service 可删），有学生归属的 consent follow-up 也会因 enrichment 不一致失败。D-4b 增补**可选迁移 0003**与**SQL 解析器**，在真实 PGlite 上验证归属来源、跨家庭 FK、RLS 与删除授权联调；仍不部署真实云。

## 决策

1. **可选迁移 `docs/backend/0003_archive_ownership.sql`**（在 0001+0002 之后执行；可重复执行）：
   - `textbook_documents` 与 `content_assets` 各加可空 `student_id text`；`NULL` = 家庭级资源。
   - 复合 FK `(family_id, student_id) → students(family_id, student_id)`，`on delete set null (student_id)`：**拒绝把其他家庭的学生 ID 填到本家庭文档/资产**；删除学生时只清 `student_id`、保留 `family_id`（不级联删内容、不误清家庭）。
   - 各加 `(family_id, student_id)` 索引；不新增表/策略/函数/序列，**RLS 不变**（document/asset 仍为家庭级表：成员可读、admin/parent 可写，0002 的表级 GRANT 自动覆盖新列）。
   - 0003 不改变 29 表/82 条策略；D-1 既有迁移测试仍只跑 0001/0002（通过）。部署时须显式执行 0003。
   - **无归属回填**：既有行的 `student_id` 保持 NULL（家庭级）；无写入入口/触发器/导入流程设置归属；需要 D-4 API/导入服务在创建文档/资产时写入并校验。
2. **SQL 解析器 `archiveOwnershipSql.ts`**：
   - `ArchiveSqlClient.query<T>(text, params?) → {rows}` 最小接口（与 PGlite/pg 结构兼容；不 import 驱动）。
   - `createSqlArchiveOwnershipResolver(client)` 实现 `ArchiveOwnershipResolver`：
     - document：`select family_id, student_id from textbook_documents where family_id=$1 and document_id=$2 and status <> 'deleted' and deleted_at is null`；
     - asset：同表 `content_assets` / `asset_id`；`pending_delete` 仍可解析，`deleted`/`deleted_at` 非空不解析；
     - 行缺失/跨家庭（RLS 隐藏或返回不一致）→ `null`；`student_id NULL` → owner=null；非法 `student_id` → `ARCHIVE_INVALID_EVENT`（不把坏数据当家庭级）；
     - 解析器本身只读；授权仍由 `createDeletionJob` 的 actorCan 与 D-4a 强制完成。
   - 使用 RLS 的 `archive_app` 连接时：受限 parent 可读家庭级文档/资产元数据 → resolver 返回真实归属（如 a2）→ 编排层按 `student_ids` 白名单拒绝；跨家庭被 RLS 隐藏 → null；跨家庭创建任务仍在解析前 `FORBIDDEN`。
   - 若以 BYPASSRLS 服务角色运行，resolver 能读到跨家庭行；仍必须传入目标 familyId 且由编排层做 actor 家庭资格校验（worker 不得绕过 actor 预检）。
3. **联调验证（`tests/archiveOwnershipSql.test.mjs` 2 项，PGlite）**：
   - 迁移 1：列存在、重复执行幂等、复合 FK 拒绝跨家庭/不存在学生、删除学生只清 `student_id` 并保留 `family_id`、其他学生归属不变。
   - 解析器 2：真实 DB 上 document/asset 归属（a1/a2/null/pending/deleted/未知/跨家庭）；受限 parent 通过 SQL resolver 自报 a1 删 a2 asset/document 被拒、a1 允许、owner=null 非 admin 统一 INVALID_EVENT；admin 允许 owner=null；adminB 只解析 family-b 且跨家庭删除在解析前 FORBIDDEN。
4. **不做**：无真实云 DB/连接池/部署、无 API/Worker/队列、无 schema 回填/写入 UI、无 `student_id` 导入校验、无审计/删除适配器 SQL 实现；SQL 解析器只解决归属来源。

## 边界

- 0003 为**可选**迁移；未执行时 D-4a 的 SQL 解析器不能用于真实 DB（列不存在会报错）；仍可用内存 resolver 做测试。
- 现有 `textbook_documents`/`content_assets` 行默认 `student_id NULL` → 仅 admin/service 可删；有学生归属的 consent follow-up 需要先由导入/管理流程写入 `student_id`，否则 enrichment 与 owner=null 冲突仍会失败（errors，不伪造完成）。
- 无归属权限校验写入（**0003 单独执行时**）：任何 `archive_app` 的 family_admin/parent 可按现有 family_parent_insert/update 写 `student_id`（受复合 FK 限制在同家庭）。**后果：受限 parent 可先把 a2 资源的 `student_id` 改成白名单 a1，再经 createDeletionJob 的 resolver 归属校验删除**；RLS/0003 未限制 UPDATE 的 `student_id` 列，也无触发器。**D-4c 的 `0004_ownership_write_guard.sql`（见 ADR 0016）已收回 archive_app 对 student_id 的列级 INSERT/UPDATE，仅 family_admin 经 RPC 可改归属**；0004 是可选迁移，未执行 0004 时该缺口仍在，不能宣称已关闭。真实 API/Worker 写入仍须走 RPC/维护角色并做认证验收。
- RLS 对 document/asset 仍是家庭级可读（child/member 也可读家庭级元数据）；归属列不是新的读边界，不改变 D-1 的隐私模型。
- SQL 解析器未区分任务来源（worker 用 BYPASSRLS 时可解析所有家庭）；依赖 actor 资格与 job 可信存储。
- 无真实数据库/API/Worker 验收；PGlite 仅本地模拟；未跑真实 Postgres 角色/连接池。

## 回滚

0003 为增量可空列/约束/索引；回滚可删除两 FK/索引与 `student_id` 列（会丢失归属信息）。新代码模块未被 App import；可删 `archiveOwnershipSql.ts` 与测试/文档；D-4a 内存解析路径不受影响。

## 验证

- Node 448（446+2）；`tests/archiveOwnershipSql.test.mjs` 2 项 PGlite 实测通过；build 主 JS 约 708KB（SQL 模块不进入 App bundle）。独立复核（`verifier17`）**无阻断、可提交**：实测 0001→0002→0003 重复执行 3 次仍 29 表/82 策略/29 RLS；FK 跨家庭/不存在学生 INSERT/UPDATE 均拒；删学生只清 student_id、family_id/import_jobs 保留；resolver 参数化/软删过滤/RLS 跨家庭/缺列报错；受限 parent 联调全部按预期；parent 改归属后再删的写入授权缺口已披露。复核建议已补：`deleted_at` 非空而 status 非 deleted、未知 id、FK UPDATE、import_jobs 保留、query 异常/畸形归属测试；陈旧“真实 DB resolver 待 D-4”句补 D-4b 续注；ADR/README/ROADMAP 写明 parent 改归属后果与 D-4 API 前置限制。
