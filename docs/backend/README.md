# 云端档案 Schema / 迁移（D-1 设计验证，D-4b 归属列可选迁移）

> 状态：**仅设计验证，未部署**。当前应用仍只用本机 `localStorage`；此目录不包含云账号、密钥或连接串。

## 文件

- `0001_cloud_archive.sql`：PostgreSQL 15+ 基础迁移（29 张表、82 条 RLS 策略、幂等键、追加型 `learning_events`、复合 FK、导出/删除/审计任务表）。
- `0002_roles_grants.sql`：非 owner 应用角色 `archive_app`（nologin）最小授权：DML 但不含 TRUNCATE；`learning_events` 列级 INSERT（不能写 server_seq/received_at）；撤销 PUBLIC 函数执行；不自动创建 BYPASSRLS 维护角色。
- `0003_archive_ownership.sql`：**可选** D-4b 归属迁移：`textbook_documents`/`content_assets` 增加可空 `student_id`、复合 FK `(family_id,student_id) → students on delete set null (student_id)` 与索引；可重复执行；不新增表/策略；不改变 0001 的 29 表/82 策略。
- `0004_ownership_write_guard.sql`：**可选但建议** D-4c 归属写入加固：收回 `archive_app` 对两表 `student_id` 的 INSERT/UPDATE 列权限（其他列保留）；新增仅 `family_admin` 可调用的 SECURITY DEFINER RPC `app.set_archive_target_student(family,target_type,target_id,student_id)`；关闭“受限 parent 改归属后绕过删除白名单”的缺口；可重复执行；需在 0002 + 0003 之后执行。
- `0005_export_request_payload_guard.sql`：**可选** D-4d 导出请求防护：重建 `export_jobs_parent_request_insert` 策略，要求 archive_app INSERT 请求 `payload='{}'::jsonb`，防止 parent 伪造 `allowedStudentIds`；Worker 用受控角色初始化受控 payload（`schemaVersion:1`）；可重复执行；需在 0001 后执行。
- `0006_deletion_request_target_guard.sql`：**可选** D-4e 删除请求目标归属防护：重建 `deletion_jobs_parent_request_insert` 策略——family 要求 `target_id=family_id`+admin；consent 要求同家庭 `parental_consents` 存在；student 继续 `can_access_student`；可重复执行；需在 0001 后执行；Worker 仍会重新校验。
- `0007_worker_claim_lease.sql`：**可选** D-4f Worker claim/lease：两 job 表加 `claimed_by/claimed_at/lease_expires_at/attempts`（attempts>=0 CHECK、claim 索引）；重建 queued 请求 INSERT 策略要求 claim 字段为空/attempts=0（app 不能伪造）；可重复执行；需在 0001+0002+0005+0006 后执行；未执行时 claim 函数缺列报错。
- `0008_worker_retry_backoff.sql`：**可选（D-4f/D-4g 重试链路需）**：两 job 表加 `next_attempt_at`/`max_attempts`（默认5，CHECK 1..20）+ retry 索引；重建 queued INSERT 策略要求 next 空/max=5（app 不能伪造/放大重试）；可重复；**须最后执行；重跑 0005/0006/0007 后须再跑 0008**。
- `0009_request_row_shape_guard.sql`：**可选**：deletion/export job ID 与 deletion target_id 格式 CHECK、created_at 2000–2100 区间 CHECK（拒 ±infinity/极端年份）；防 app 畸形行毒化整族 list/tick；可重复；需在 0001 后；已有非法行会致迁移失败。
- 设计依据：[ADR 0011](../adr/0011-cloud-archive.md)。
- 契约/本地适配器：`src/lib/archiveContracts.ts`、`src/lib/archiveRepository.ts`。
- D-4a 归属解析强制：[ADR 0014](../adr/0014-archive-target-ownership.md)、`src/lib/archiveOwnership.ts`；D-4b SQL 解析器：[ADR 0015](../adr/0015-archive-ownership-sql.md)、`src/lib/archiveOwnershipSql.ts`；D-4c 归属写入加固：[ADR 0016](../adr/0016-archive-ownership-write-guard.md)、`0004_ownership_write_guard.sql`。
- D-4d SQL 审计/job store 适配器：[ADR 0017](../adr/0017-archive-job-store-sql.md)、`src/lib/archiveAuditSql.ts`、`src/lib/archiveJobStoreSql.ts`（未自动接入 Worker/编排）。
- D-4e Worker 请求→job 重新授权：[ADR 0018](../adr/0018-archive-worker-request-reauth.md)、`src/lib/archiveWorkerRequests.ts`（未接 claim/lease/队列/真实 Worker）。
- D-4f Worker claim/lease/续租/完成守卫：[ADR 0019](../adr/0019-archive-worker-claim-lease.md)、`src/lib/archiveWorkerQueue.ts`（仅 PGlite 顺序联调；无轮询/daemon/真实 Worker）。
- D-4g 失败重试/退避/死信：[ADR 0020](../adr/0020-archive-worker-retry-backoff.md)、`tests/archiveWorkerRetry.test.mjs`、`0008_worker_retry_backoff.sql`（claim/finish 在 `archiveWorkerQueue.ts` 内；无 daemon/真实 Worker）。
- D-4h 单次 Worker tick：[ADR 0021](../adr/0021-archive-worker-tick.md)、`src/lib/archiveWorkerRun.ts`、`tests/archiveWorkerRun.test.mjs`（调用方调度；无 daemon/真实 Worker）。
- D-4i claim 后重新授权：[ADR 0022](../adr/0022-archive-worker-claim-reauth.md)、`tests/archiveWorkerReauth.test.mjs`（在 `archiveWorkerRun.ts` tick 内；直接 claim→execute 不经过；`finish*Claim` 新增 retryable 参数）。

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

`tests/archiveOwnershipGuard.test.mjs` 在 PGlite 上执行 `0001 + 0002 + 0003 + seed + 0004×2`，验证：`archive_app`（parent 与 admin）直接 INSERT/UPDATE `student_id`（含 CTE/ON CONFLICT）及改 `document_id`/`storage_key` 被列级权限拒绝、普通列仍可写；`has_column_privilege` 事实；RPC 仅 family_admin 可调用（PUBLIC/outsider 无 execute）、同家庭学生/NULL 可改、空串 22023、未知/跨家庭学生 23503、不存在目标/非法类型/跨家庭 admin 被拒；受限 parent 直接改归属与 RPC 均失败，resolver 仍按 DB a2 拒绝，admin RPC 改归属后 resolver 跟随；无 0004 时 parent 可改归属的缺口在 0004 后关闭；关联/定位列 UPDATE 已收回（防改挂文档借级联删除）。

`tests/archiveJobStoreSql.test.mjs` 在 PGlite 上执行 `0001 + 0002 + 0005 + 0007 + seed`（0007 提供 store save 守卫引用列）：以 superuser 作为 Worker/owner 等价连接验证 `deletion_jobs`/`export_jobs` 的 save/get/list 往返（manifest、storage_key、expiry、completedAt、学生清单）、SQL 审计 requested/completed 落库/重复 ID 拒/无正文；以 `archive_app` 验证家庭角色可读本家庭 job、可 INSERT queued 空 manifest 请求，但完整 manifest save 被 RLS 拒绝、UPDATE 状态不生效、不能伪造审计；0005 后伪造 export payload 被拒、空 payload 请求可插入但 `getExportJob` 因 schemaVersion 缺失 fail-closed。未创建自动 `archive_worker` 角色（D-1 边界不变）。

`tests/archiveWorkerRequests.test.mjs` 在 PGlite 上执行 `0001 + 0002 + 0003 + seed + 0004 + 0005 + 0006 + 0007`（0007 供 store save 守卫）：archive_app（limited parent/admin）插入 deletion/export queued 空请求；0006 拒绝 admin 跨家庭 family/consent 请求；Worker（superuser）列出请求、从 `family_memberships` 读取当前 actor，**重读请求行**、重新校验 target 同家庭、重新授权并初始化 D-3 job（复用请求 ID、Worker now、requested 审计同 ID）；limited parent 的 student-a1 请求完成、其 doc-a2 请求被 D-4a ownership 重授权拒绝且保持 queued；**超级用户写入的跨家庭 family/consent/student 请求行被 Worker 拒绝**；导出按当前成员白名单只导出 a1（源列 a1/a2），admin allowed=null；导出 expiry 用 Worker now（客户端 created_at 不能拉长）；撤销成员/身份不符/已完成重放拒绝。

`tests/archiveWorkerQueue.test.mjs` 在 PGlite 上执行 `0001 + 0002 + seed + 0005 + 0006 + 0007×2 + 0008`（0008 供 claim/finish 的 next_attempt_at/max_attempts）：archive_app 不能插入带 claimed_by/attempts 的请求；D-4e 初始化/save 后 claim（queued 已初始化或 running lease 过期）、familyId 过滤、续租（worker+attempts）、execute 后 finish 守卫（错 worker/旧 attempts false）；PGlite 实测有效期他人 claim null、续租后过期前 null、过期重领 attempts=2、迟到 w1 写回 false 且行仍 w2 running、w2 写回 true、completed 不可再领；导出写回保留 storage_key/payload/allowed/studentCount。

`tests/archiveWorkerRetry.test.mjs` 在 PGlite 上执行 `0001 + 0002 + seed + 0005 + 0006 + 0007 + 0008×2`：app 不能设 max_attempts/next_attempt_at；删除/导出首次 failed → finish 写 `next_attempt_at=finish now+1s`；退避未到期 claim null；到期等号重领 attempts=2 并清 next；成功 finish completed/next null；`max_attempts=2/1` 的 job 达上限后 next null、不再可领（死信）；导出成功写 storage_key/payload 保留。

`tests/archiveWorkerRun.test.mjs` 在 PGlite 上执行 `0001 + 0002 + seed + 0005 + 0006 + 0007 + 0008 + 0009×2`：0009 拒坏 job ID/target_id/±infinity/280000 年；maxInitialize:0 不初始化/不处理；一次 tick 初始化 queued 请求（D-4e 重读/重授权→D-3 job→save）→ claim→execute→finish→审计；无 ownership 的 doc 请求初始化错误不阻塞其他请求且保持 queued；删除 tick 成功、第二 tick 空转；导出 tick 失败→退避→空转→到期重领成功（attempts2、输出仅 a1、审计 requested+failed+completed、storage/payload 保留）。

`tests/archiveWorkerReauth.test.mjs` 在 PGlite 上执行 `0001 + 0002 + seed + 0005 + 0006 + 0007 + 0008 + 0009`（3 项）：导出/删除 tick1 失败→撤销 limited parent membership→tick2 到期重领→复核失败不调用 writer/adapters、写永久 failed（attempts=max_attempts、next null、安全 failureReason、storage null/verified false）+ system failed 审计（authorization_changed/retryable false/attempts2/detail）；tick3 不再可领；审计 requested+2 failed；第 3 项：student 目标移出 family（白名单仍含旧 ID）→ `assertDeletionTargetBelongsToFamily` DB 归属复核拒、无 adapter、system 审计 detail 含删除目标不存在或无权访问；leaseLost 仅 finish 成功才写 system 审计。

PGlite 只是 SQL 语法/RLS 逻辑的本地验证，**不能替代真实托管 Postgres 的权限/连接池/备份/合规验收**。

## 真实部署前（待用户/运维提供）

1. 确认托管 PostgreSQL、私有 S3 兼容对象存储、OIDC 身份服务、区域/预算/合规；密钥只放环境变量/密钥管理。
2. 以迁移 role 在事务中执行 `0001_cloud_archive.sql`，再执行 `0002_roles_grants.sql`；如需真实 DB 归属解析（D-4a/D-4b），执行可选的 `0003_archive_ownership.sql`（不执行则真实 document/asset 无 `student_id`，只能 owner=null → admin/service 清理）；若要关闭 parent 改归属绕过，再执行可选的 `0004_ownership_write_guard.sql`（顺序 0001→0002→0003→0004；0004 需 0002 的 archive_app 角色；可重复执行；之后新增这些表的列要补列级 GRANT；**若在 0004 后重跑 0002，表级 grant 会恢复并重新暴露 student_id 直接写，必须再执行一次 0004**）；D-4d 的导出请求 payload 防护 `0005_export_request_payload_guard.sql` 为可选（在 0001/0002 后执行；可重复；**未执行 0005 时旧策略仍允许 parent 写任意 export payload，Worker 绝不能信任 payload**）；D-4e 的删除请求目标防护 `0006_deletion_request_target_guard.sql` 为可选（在 0001 后执行；可重复；未执行时跨家庭 family/consent 请求仍可被 app 插入，但 Worker 重校验仍拒绝）；D-4f 的 claim/lease 迁移 `0007_worker_claim_lease.sql` 为可选（在 0001+0002+0005+0006 后执行；可重复；未执行时 claim 函数缺列报错；app 请求 INSERT 不能伪造 claim 字段；**重跑 0005 或 0006 后必须再跑 0007，否则 claim 伪造防护被抹掉**）；D-4g 的 `0008_worker_retry_backoff.sql` 为可选（须最后执行；可重复；**重跑 0005/0006/0007 后须再跑 0008**；未执行时 claim/finish 缺 next_attempt_at/max_attempts 列报错）。DBA 单独创建带 BYPASSRLS 的 `archive_worker`（仅导出/删除/审计任务使用）；**BYPASSRLS 不等于表权限**：还需 `grant usage on schema public, app to archive_worker; grant select, insert, update, delete on all tables in schema public to archive_worker; grant usage, select on all sequences in schema public to archive_worker; grant execute on all functions in schema app to archive_worker;`（或按表最小授权）；本仓库测试以 superuser 等价 worker 权限，**未证明非 owner archive_worker 授权模板**。不要用表 owner 作为应用连接角色。
3. 每请求在事务内设置 `SET LOCAL app.user_id = '<已验证 userId>'`；验证连接池下设置不会泄漏到其他请求。
4. 创建应用角色（按 RLS 受限）与维护角色（BYPASSRLS 仅限导出/删除任务，操作写 `audit_logs`）。
5. 按 ADR 0011–0017 实装：真实同步 API/认证、Worker/队列、DB/对象/向量/缓存/备份适配器、SQL 归属 resolver（需执行 0003 并回填/写入 `student_id`；归属写入须走 family_admin RPC/维护角色，需执行 0004）、D-4d SQL 审计/job store 适配器（执行 0005 防伪造导出请求 payload；Worker 按 requested_by 重新授权并初始化 requested/allowed/manifest）、导出下载/删除/审计；在真实供应商验证 RLS 与级联删除。
6. 专业儿童隐私/法务评审与实际家庭/学生隔离验收完成前，不对外宣称“云档案可用/合规”。

## 明确未做

- 未在真实供应商执行迁移（含 0003/0004/0005/0006/0007/0008/0009），未配置备份/PITR、对象存储、认证、队列；未回填既有 document/asset 的 `student_id`，无写入 UI/导入校验；0004 RPC 已本地 PGlite 验证但未接 API/认证层；D-4d 只有显式 SQL 适配器，无 Worker/队列/自动持久化接线，无 `archive_worker` 角色自动创建；D-4e 只有请求→job 重授权/重读逻辑；D-4f 只有 claim/lease/续租/finish 守卫；D-4g 只有重试/退避/死信边界；D-4h 只有单次 tick 编排；D-4i 只在 tick 内 claim 后复核（直接 claim→execute 不经过；复核→execute TOCTOU），无 daemon/定时器/调度器/并发池/真实 Worker/事务，租约不停止旧 Worker 外部副作用，测试以 superuser 为 Worker。
- 已有内存/客户端骨架（D-2 outbox/同步客户端、D-3 编排、D-4a 归属解析、D-4b SQL 解析器），但**无真实远程同步/Worker/API/DB 适配器部署、无 pgvector、无真实云端验收**。
- 未接入当前 App；未改变现有 localStorage/备份行为。
