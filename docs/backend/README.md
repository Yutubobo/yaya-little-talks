# 云端档案 Schema / 迁移（D-1 设计验证，D-4b 归属列可选迁移）

> 状态：**仅设计验证，未部署**。当前应用仍只用本机 `localStorage`；此目录不包含云账号、密钥或连接串。

## 文件

- `0001_cloud_archive.sql`：PostgreSQL 15+ 基础迁移（29 张表、82 条 RLS 策略、幂等键、追加型 `learning_events`、复合 FK、导出/删除/审计任务表）。
- `0002_roles_grants.sql`：非 owner 应用角色 `archive_app`（nologin）最小授权：DML 但不含 TRUNCATE；`learning_events` 列级 INSERT（不能写 server_seq/received_at）；撤销 PUBLIC 函数执行；不自动创建 BYPASSRLS 维护角色。
- `0003_archive_ownership.sql`：**可选** D-4b 归属迁移：`textbook_documents`/`content_assets` 增加可空 `student_id`、复合 FK `(family_id,student_id) → students on delete set null (student_id)` 与索引；可重复执行；不新增表/策略；不改变 0001 的 29 表/82 策略。
- 设计依据：[ADR 0011](../adr/0011-cloud-archive.md)。
- 契约/本地适配器：`src/lib/archiveContracts.ts`、`src/lib/archiveRepository.ts`。
- D-4a 归属解析强制：[ADR 0014](../adr/0014-archive-target-ownership.md)、`src/lib/archiveOwnership.ts`；D-4b SQL 解析器：[ADR 0015](../adr/0015-archive-ownership-sql.md)、`src/lib/archiveOwnershipSql.ts`。

## 本地验证

`npm test` 中的 `tests/archiveSchema.test.mjs` 使用 devDependency `@electric-sql/pglite`（PostgreSQL WASM，Apache-2.0）实际执行迁移，并验证：

- 29 张 public 表全部启用 RLS；
- 29 张表/82 条策略/复合 FK/关键约束/追加型 learning_events；0002 角色/授权/列级 INSERT/TRUNCATE 拒绝；
- 两个家庭互相不可读、跨家庭 insert 与跨家庭引用被拒；
- parent/child 的 `student_ids` 白名单、child 空白名单 deny-all、member 只读、learning_events 无 UPDATE/DELETE；
- 客户端无 DELETE 策略（不级联清空事实）、export/deletion 不能伪造 completed/requester/manifest、users 不可自建/自改；
- 家庭创建者首次 bootstrap 为 `family_admin`，非创建者不能自封 admin / 插入成员关系；`audit_logs` 仅受控服务角色写入；
- 重复 `eventId` 被主键拒绝。

`tests/archiveOwnershipSql.test.mjs` 另行在 PGlite 上执行 `0001 + 0003 + 0002`，验证：0003 重复执行幂等；跨家庭/不存在学生的 `student_id` 被复合 FK 拒绝；删除学生只清 `student_id` 并保留 `family_id`；SQL 归属解析器对 document/asset 的 a1/a2/null/pending/deleted/未知/跨家庭结果；以及受限 parent 通过 SQL resolver 自报 a1 删 a2 被拒、a1 允许、owner=null 非 admin 统一 INVALID_EVENT、跨家庭在解析前 FORBIDDEN。

PGlite 只是 SQL 语法/RLS 逻辑的本地验证，**不能替代真实托管 Postgres 的权限/连接池/备份/合规验收**。

## 真实部署前（待用户/运维提供）

1. 确认托管 PostgreSQL、私有 S3 兼容对象存储、OIDC 身份服务、区域/预算/合规；密钥只放环境变量/密钥管理。
2. 以迁移 role 在事务中执行 `0001_cloud_archive.sql`，再执行 `0002_roles_grants.sql`；如需真实 DB 归属解析（D-4a/D-4b），执行可选的 `0003_archive_ownership.sql`（不执行则真实 document/asset 无 `student_id`，只能 owner=null → admin/service 清理）。DBA 单独创建带 BYPASSRLS 的 `archive_worker`（仅导出/删除/审计任务使用）；不要用表 owner 作为应用连接角色。
3. 每请求在事务内设置 `SET LOCAL app.user_id = '<已验证 userId>'`；验证连接池下设置不会泄漏到其他请求。
4. 创建应用角色（按 RLS 受限）与维护角色（BYPASSRLS 仅限导出/删除任务，操作写 `audit_logs`）。
5. 按 ADR 0011–0015 实装：真实同步 API/认证、Worker/队列、DB/对象/向量/缓存/备份适配器、SQL 归属 resolver（需执行 0003 并回填/写入 `student_id`）、导出下载/删除/审计；在真实供应商验证 RLS 与级联删除。
6. 专业儿童隐私/法务评审与实际家庭/学生隔离验收完成前，不对外宣称“云档案可用/合规”。

## 明确未做

- 未在真实供应商执行迁移（含 0003），未配置备份/PITR、对象存储、认证、队列；未回填既有 document/asset 的 `student_id`，无写入入口/触发器。
- 已有内存/客户端骨架（D-2 outbox/同步客户端、D-3 编排、D-4a 归属解析、D-4b SQL 解析器），但**无真实远程同步/Worker/API/DB 适配器部署、无 pgvector、无真实云端验收**。
- 未接入当前 App；未改变现有 localStorage/备份行为。
