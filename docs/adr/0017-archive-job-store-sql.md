# ADR 0017：D-4d——SQL 审计 Sink 与 Job Store 映射（PGlite 本地验证）

- 状态：Accepted（SQL 适配器 + PGlite 联调；**无真实 Worker/队列/API/部署，未自动接入 D-3 编排**）
- 日期：2026-12-22
- 基线：`a370d81`
- 前置：ADR 0013（D-3 生命周期/审计）、ADR 0011（D-1 Job/Audit 表与 RLS）

## 背景

D-1 已建 `deletion_jobs` / `export_jobs` / `audit_logs` 表与 RLS（普通家庭角色只可读本家庭 job、INSERT queued 请求；无 UPDATE/DELETE；`audit_logs` 无客户端 INSERT）；D-3 有内存 job/审计。D-4d 新增 **SQL 审计 sink** 与 **job store 映射适配器**，把 D-3 对象落到真实 SQL 行，并用 PGlite 验证 RLS/往返/审计只追加；仍不部署真实 Worker。

## 决策

1. **SQL 审计 Sink（`archiveAuditSql.ts`）**：
   - `createSqlArchiveAuditSink(client)` 实现 `ArchiveAuditSink`；append 前 `validateArchiveAuditEntry`，INSERT `audit_logs`（audit_id/family_id/actor_user_id/actor_type/action/target_type/target_id/metadata jsonb/created_at）；重复 audit_id 由主键拒绝（只追加）。
   - `list(familyId)` 按 `created_at asc, audit_id asc` 读回并映射（jsonb 兼容对象/字符串；timestamp 兼容 Date/ISO）；不存原始媒体/正文/加密密钥；保留 D-3 既有安全摘要（导出 completed 的 metadata 含 `storageKey`，见 ADR 0013；不含导出正文/对象 key 列表）。
   - **权限**：`audit_logs` 无普通家庭角色 INSERT 策略，必须由受控 worker/维护角色（BYPASSRLS 或 SECURITY DEFINER 审计函数）执行；适配器不含认证。archive_app append 实测 RLS 拒绝（家庭角色不能伪造审计）。
2. **SQL Job Store（`archiveJobStoreSql.ts`）**：
   - `ArchiveJobStore`：save/get/list DeletionJob 与 ExportJob；`createSqlArchiveJobStore(client)` 映射 D-3 对象 ↔ SQL 行（PGlite/pg 最小 `ArchiveSqlClient.query`，不 import 驱动）。
   - Deletion：INSERT/ON CONFLICT 更新 `status/manifest/failure_reason/completed_at`；immutable 身份（family/requested_by/target_type/target_id）用 WHERE 保护，不匹配时静默不更新（无错误反馈——调用方须读回校验）；`manifest` 必须是 `version=1` 且含 steps（无效即抛错，不静默回空）；`failure_reason/completed_at` 可空映射。
   - Export：`payload` 保存 `{schemaVersion:1, requestedStudentIds, allowedStudentIds, manifest?, failureReason?}`；映射 `storage_key/format/status/expires_at/completed_at`；仅 `format='json'`；payload.manifest 非对象抛错；**`schemaVersion` 非 1、缺失 requested/allowed 键、requested/allowed 非 null/字符串数组、failureReason 非字符串、expires_at 缺失、D-3 不支持的状态（expired/blocked）都抛错（fail-closed）**——家庭请求行 `payload='{}'` 不能被当作受控 job 直接加载；map 要求显式 requested/allowed 键，缺键不会回退成全量允许。`saveDeletionJob`/`saveExportJob` 也做 manifest 版本/学生数组校验（坏数据不落库）。
   - list 按 `created_at desc, id asc`。
   - **权限/角色**：archive_app 可 `SELECT` 本家庭 job；可 INSERT queued 请求，但 D-1 RLS 对 deletion_jobs 要求 `manifest='{}'`、failure/completed 为空（export_jobs 要求 queued/storage_key/completed 为空）。**完整 manifest/状态更新必须由 Worker/维护角色执行**：store 的 saveDeletionJob 作为 archive_app 插入完整 manifest 实测 42501；UPDATE 无策略 **不能**把 job 改为 running。测试用 superuser（等价 owner/worker 权限）验证往返与审计写入。
   - **0005 导出请求 payload 防护（D-4d 补充）**：0001 的 export_jobs INSERT 策略未限制 `payload`，受限 parent 可写任意 `allowedStudentIds` 等，若 Worker 直接信任会越权导出。新增可选 `0005_export_request_payload_guard.sql`（drop/recreate 同一策略；可重复执行；需在 0001 后）：archive_app INSERT 必须 `payload='{}'::jsonb`；配合 store `schemaVersion=1` 标记，空 payload 请求行 `getExportJob` 失败而不是当作“允许所有学生”的受控 job。**Worker 仍必须先按 requested_by 重新授权/初始化 requested/allowed，不能只凭 payload；D-1 的 app 请求→Worker 流程尚未实现。**
   - **设计边界**：D-1 的 app 请求行（deletion_jobs.manifest='{}' / export_jobs.payload='{}'）不能被 store 直接映射为受控 job（分别因 manifest/schemaVersion/expiry 无效抛错）；**`list*` 是全有或全无**：家庭内任一请求行/坏行都会让整个 list 抛错，Worker 无法列举——需要请求专用读取/跳过机制，当前未实现；当前没有“从请求行创建 D-3 job / Worker 初始化”流程；**Worker 必须重新按 requested_by 授权并初始化 payload/manifest，不能信任 app 请求行/客户端字段**；**未执行 0005 时旧策略仍允许 parent 写任意 export payload，Worker 绝不能信任 payload**；无 claim/lease/乐观锁/并发 worker 互斥；无 job+audit 原子事务（可能 job 更新成功而审计失败/反之）；无自动轮询/队列/重试/死信；未把 store 自动接入 `create/executeDeletionJob`/`create/executeExportJob`（调用方显式 save/load）；无 SQL 实现 `blocked`/`expired` 状态转换（SQL 枚举有，store map 对 expired/blocked 抛错，D-3 对象不产生）；无审计链/防篡改/保留策略（owner/worker 仍可 UPDATE/DELETE audit；只追加仅对 archive_app 由 RLS 强制）；无真实 Worker/API/认证/部署。
   - **manifest 校验精度**：store/map 只做最小校验（`version=1` 且含 steps 数组）；五步完整性、target 一致性与 verify 由 `executeDeletionJob` 兜底；`saveDeletionJob`/`saveExportJob` 校验坏 manifest/学生数组不落库；**immutable 身份 WHERE 不匹配时静默不更新（0 行）**，调用方必须读回校验；`failureReason` 非 string、`expiresAt` 缺失、D-3 不支持状态均在 map 抛错。
   - **D-4f 后 save 守卫**：`saveDeletionJob`/`saveExportJob` 的 ON CONFLICT 更新仅允许 `status='queued' AND claimed_by IS NULL` 的行；已 claim/running/completed 行被迟到 save 时静默不更新（0 行，须用 `finish*Claim` 写回 claim 结果）。仍无行数反馈，调用方须读回。**该 SQL 引用 0007 的 claimed_by 列：未执行 0007 时 store.save*Job 会因缺列失败；D-4d 的 0007 由可选变为 store 写路径的必需迁移（D-4d/D-4e 测试现已加载 0007）。**
3. **不做**：无真实云连接/Worker 角色创建/队列/HTTP API/UI/App 接入；不新增 D-1 表/列，不改 0001/0002/0003/0004；**0005 是新增可选迁移，重建 export_jobs 的同一 INSERT 策略（策略数仍 82），不是修改 0001**；不自动运行 D-3 流程；不把 PGlite 验证说成真实 Postgres/云验收。

## 回滚

新增 `archiveAuditSql.ts`、`archiveJobStoreSql.ts` 与测试/文档；未被 App import，不改现有行为；删除即可。若已执行 0005：需恢复 0001 原 `export_jobs_parent_request_insert` 定义（去掉 `payload='{}'::jsonb` 条件）或按 0005 注释重建旧策略；无表/数据变化。

## 验证

- `tests/archiveJobStoreSql.test.mjs` 2 项（PGlite：0001+0002+0005+0007+seed，superuser 为 worker 等价、archive_app 为普通家庭角色；0007 提供 claimed_by 列供 store save 守卫引用）：
  1. 删除 job：queued 保存→get/list 往返（manifest 深等、createdAt/completedAt、未知 null）；执行→save completed→get 验证 verified/backupPurgeAfter；SQL audit requested/completed 落库、校验、无 key、重复 audit_id 拒绝；archive_app 可读、完整 manifest save 被 RLS 拒、可 INSERT queued 空 manifest 请求、UPDATE 状态不生效、伪造审计被拒（仍 2 条）。
  2. 导出 job：queued 往返；执行→completed（storage_key/checksum/studentCount/completedAt/expiresAt）；writer 有对象；SQL audit requested/completed（顺序、无正文）；受限 parent requested/allowed 学生映射回读；archive_app 伪造 payload 被 0005 RLS 拒、空 payload queued 请求允许但 `getExportJob` 因 schemaVersion 缺失 fail-closed。
- Node 452（450+2）；build 主 JS 约 708KB（SQL 适配器不进入 App bundle）。独立复核（`verifier19`）**无阻断、安全项通过**：0005 真实 RLS 下伪造 payload（含 INSERT SELECT/ON CONFLICT/CTE）全部拒绝且幂等、0004 不冲突；archive_app 不能 UPDATE/DELETE job、不能写/改/删审计、跨家庭读空；app 请求行 get/list fail-closed；upsert 跨家庭/不同 requester/target 静默不更新；Worker 信 payload 越权风险已披露、新模块未进 bundle。复核建议已补：ADR 0017 的 0005/回滚措辞与“审计不含对象 key”精度；backend README 补 `archive_worker` 角色 grants 模板与 ADR 0011–0017；映射层进一步 fail-closed（缺 requested/allowed 键、非字符串数组、failureReason 非 string、expires_at 缺失、expired/blocked 状态、坏 manifest save 校验），并补 0005×2、app 请求行 get/list、app saveExportJob、坏 payload stub 测试。
