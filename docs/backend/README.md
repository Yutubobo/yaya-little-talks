# 云端档案 Schema / 迁移（Phase D-1 设计验证）

> 状态：**仅设计验证，未部署**。当前应用仍只用本机 `localStorage`；此目录不包含云账号、密钥或连接串。

## 文件

- `0001_cloud_archive.sql`：PostgreSQL 15+ 基础迁移（29 张表、82 条 RLS 策略、幂等键、追加型 `learning_events`、复合 FK、导出/删除/审计任务表）。
- `0002_roles_grants.sql`：非 owner 应用角色 `archive_app`（nologin）最小授权：DML 但不含 TRUNCATE；`learning_events` 列级 INSERT（不能写 server_seq/received_at）；撤销 PUBLIC 函数执行；不自动创建 BYPASSRLS 维护角色。
- 设计依据：[ADR 0011](../adr/0011-cloud-archive.md)。
- 契约/本地适配器：`src/lib/archiveContracts.ts`、`src/lib/archiveRepository.ts`。

## 本地验证

`npm test` 中的 `tests/archiveSchema.test.mjs` 使用 devDependency `@electric-sql/pglite`（PostgreSQL WASM，Apache-2.0）实际执行迁移，并验证：

- 29 张 public 表全部启用 RLS；
- 29 张表/82 条策略/复合 FK/关键约束/追加型 learning_events；0002 角色/授权/列级 INSERT/TRUNCATE 拒绝；
- 两个家庭互相不可读、跨家庭 insert 与跨家庭引用被拒；
- parent/child 的 `student_ids` 白名单、child 空白名单 deny-all、member 只读、learning_events 无 UPDATE/DELETE；
- 客户端无 DELETE 策略（不级联清空事实）、export/deletion 不能伪造 completed/requester/manifest、users 不可自建/自改；
- 家庭创建者首次 bootstrap 为 `family_admin`，非创建者不能自封 admin / 插入成员关系；`audit_logs` 仅受控服务角色写入；
- 重复 `eventId` 被主键拒绝。

PGlite 只是 SQL 语法/RLS 逻辑的本地验证，**不能替代真实托管 Postgres 的权限/连接池/备份/合规验收**。

## 真实部署前（待用户/运维提供）

1. 确认托管 PostgreSQL、私有 S3 兼容对象存储、OIDC 身份服务、区域/预算/合规；密钥只放环境变量/密钥管理。
2. 以迁移 role 在事务中执行 `0001_cloud_archive.sql`，再执行 `0002_roles_grants.sql`；DBA 单独创建带 BYPASSRLS 的 `archive_worker`（仅导出/删除/审计任务使用）；不要用表 owner 作为应用连接角色。
3. 每请求在事务内设置 `SET LOCAL app.user_id = '<已验证 userId>'`；验证连接池下设置不会泄漏到其他请求。
4. 创建应用角色（按 RLS 受限）与维护角色（BYPASSRLS 仅限导出/删除任务，操作写 `audit_logs`）。
5. 按 ADR 0011 D-2/D-3 实现 RemoteRepository、feature flag、IndexedDB outbox、同步 API、导出/删除 Worker，并在真实供应商验证 RLS 与级联删除。
6. 专业儿童隐私/法务评审与实际家庭/学生隔离验收完成前，不对外宣称“云档案可用/合规”。

## 明确未做

- 未在真实供应商执行迁移，未配置备份/PITR、对象存储、认证、队列。
- 未实现 RemoteRepository、同步/outbox/feature flag、导出/删除/撤销/审计 Worker、pgvector。
- 未接入当前 App；未改变现有 localStorage/备份行为。
