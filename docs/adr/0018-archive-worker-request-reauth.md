# ADR 0018：D-4e——Worker 请求→job 的重新授权与初始化（PGlite 联调）

- 状态：Accepted（请求读取 + DB 成员重新授权 + D-3 job 初始化 + PGlite 测试；**无 claim/lease/队列/真实 Worker/API/部署**）
- 日期：2026-12-22
- 基线：`599bfef`
- 前置：ADR 0013（D-3 job）、ADR 0014/0015/0016（归属解析/加固）、ADR 0017（SQL job store/audit/0005）

## 背景

D-4d 的 SQL 表可存 app 的 queued 请求行（deletion manifest='{}'；export payload='{}'），但 D-3 job 构造需要经过授权与 manifest/payload 初始化。D-1 的 deletion_jobs INSERT 策略对 document/asset 未校验归属（parent 可插入 doc-a2 请求）；export 请求在 0005 前 payload 也不受约束。D-4e 补上 **Worker 从请求行重新按 DB 成员关系授权、初始化 D-3 job** 的逻辑，确保不信任请求 payload、不直接执行请求行字段。

## 决策

1. **请求读取与 0006 目标归属防护**（`archiveWorkerRequests.ts` + 可选 `0006_deletion_request_target_guard.sql`）：
   - `listQueuedDeletionRequests(client,familyId,limit?)`：仅 `status='queued' and manifest='{}'::jsonb`，按 `created_at asc, id asc`，默认 20/最大 100；校验 ID/target 字段。
   - `listQueuedExportRequests`：仅 `status='queued' and payload='{}'::jsonb and storage_key is null and completed_at is null`；不读 payload 授权字段。
   - 仅列出**请求**，不 claim/改状态；排队重试/租约/并发锁未实现。
   - **0006（D-4e 补充）**：0001 的 deletion_jobs INSERT 策略对 family 只查 admin、不查 `target_id=family_id`，consent 无归属校验 → **admin 可插入跨家庭 family 请求、admin/parent 可插入跨家庭 consent 请求**。0006 重建同一 INSERT 策略：family 要求 `target_id=family_id`+admin；consent 要求 `parental_consents` 同家庭存在；student 继续 `can_access_student`；可重复执行、不改变策略数量。Worker 侧仍重新校验（见下），双层防护。
2. **DB 成员重新授权**：`loadArchiveActorForRequest(client,familyId,userId)` 查询 `family_memberships` 中 `status='active'` 行，映射为 `ArchiveActor`（校验 role/student_ids 合法）；非成员/已撤销/无 active → `null`。请求的 `requested_by` 必须在**当前**仍是有效成员；不检查 users 表/认证令牌（Worker 连接与 OIDC 由部署层保证）。
3. **删除请求→job**：`createDeletionJobFromRequest({client,request,actor,ownership?,audit?,now?})`：
   - **先用 client 重读请求行**（按 deletionJobId+familyId）：只接受仍 `status='queued'` 且 `manifest='{}'` 的行；以 DB 行的 family/requested_by/target 为准（传入 request 仅用于定位），已完成/已处理/伪造字段/重放请求被拒（`ARCHIVE_INVALID_EVENT`）——防止拿旧 request 重放把 completed 覆回 queued/重复 requested 审计。
   - `actor` 必须存在且 `actor.userId === DB requested_by`（身份不一致/非成员 → `ARCHIVE_FORBIDDEN`）；空 actor 同拒。
   - **重新校验 target 属于请求家庭**：family `targetId=familyId`；student 查 `students(family_id,student_id)`；consent 查 `parental_consents(family_id,consent_id)`；缺失/跨家庭统一 `ARCHIVE_INVALID_EVENT`（不区分存在性）。document/asset 仍需 D-4a ownership resolver 按真实 DB 归属过白名单/owner=null 仅 admin/service。D-1/0006 允许 parent 插入的 doc-a2 请求在 Worker 侧被拒（测试实证）；即使超级用户写入跨家庭 family/consent/student 请求行，Worker 也拒绝（测试实证）。
   - 重新走 `createDeletionJob`：family/student/consent 沿用 D-3 角色授权；document/asset ownership；复用请求 `deletionJobId`（`createDeletionJob` 新增受控 `deletionJobId` 覆盖，校验 isArchiveId）；**job now 由 Worker 传入 `now`（默认当前时间），不再用客户端可写的 request.createdAt**；请求审计 requested 使用同一 ID/Worker 时间。
   - 被拒请求不写审计、不改请求行（仍 queued）；**没有“拒绝/阻塞”状态回写或失败审计**——需 Worker 调用方处理，未实现。
4. **导出请求→job**：`createExportJobFromRequest({client,request,actor,audit?,now?})`：
   - **先重读请求行**，只接受 queued+空 payload+storage_key/completed_at 为空；以 DB 行为准；已完成/重放/非空 payload 请求被拒。
   - 同上身份/actor 校验（按 DB requested_by）；不读取 payload 的 `allowedStudentIds/requestedStudentIds`（0005 后请求 payload 仅 `{}`）；`createExportJob` 按 actor 当前 `student_ids` 重新计算 `allowedStudentIds`（受限 parent 只有 a1，admin null=全部）；`requestedStudentIds=null`。
   - 复用 `exportJobId`；**job now/expiry 由 Worker `now`（默认当前时间）决定**：expiresAt=now+7 天，**不使用客户端可写的 request.createdAt/expires_at**——即使 parent 把 created_at 写成未来，也不能拉长导出有效期；请求审计同 ID/Worker 时间。
   - 导出源 `listStudentIds` 可含未允许学生，但 `executeExportJob` 只收集 selected=allowedList（测试源列 a1/a2 仍只导出 a1）。
   - **请求不能指定学生子集**（payload 必须为空）；未来若要支持，需要受控请求 schema + Worker 校验，不能直接信任客户端 payload。
5. **不做/边界**：
   - 无 claim/lease/乐观锁/事务；`list` 后多个 Worker 可同时处理同一请求；每个 Worker create 时会重读行（仍是 queued），但两者仍可同时通过并执行（**重复处理仍可能**，需后续 claim）；执行前请求行仍 queued；`save*Job` 更新会覆盖请求行；若 Worker **在首次 `save*Job` 前**崩溃请求仍 queued 可被重试（无租约）；首次 save 后 status 可能仍 queued 但 manifest/payload 已非空，list/重读会拒绝，**当前无 claim/lease 路径恢复已初始化的 queued job**（需后续实现）。
   - 无队列轮询/定时器/重试/死信/退避；无 blocked/expired 状态转换；无 Worker 角色/真实部署/API/UI；`archive_worker` 权限模板在 backend README（未在非 owner 角色实测）。
   - 请求在 Worker 处理前可能被撤销成员/权限变更；本模块在 create 时重读请求行/当前成员关系；但读取与执行/保存之间仍有 TOCTOU 窗口（无锁定），高安全部署需事务/SERIALIZABLE 或 claim 时复核。
   - 导出 job 的 expiry 按 Worker now+7 天，不受请求 created_at 影响；请求本身 createdAt 只作请求时间/排序；旧请求不会因 created_at 过期而自动失效（Worker 按 now 重新计时），是否设置请求最大等待时间未实现。
   - 复用请求 ID 的覆盖选项是受控 API（任何调用 D-3 的受控代码可传）；不验证 ID 是否已存在；无审计/授权在 create 层之外。
   - 0006 为可选迁移（需在 0001 后；重建同一策略）；未执行 0006 时跨家庭 family/consent 请求仍可被 app 插入，但 D-4e Worker 重校验仍拒绝；不改变 0001 其它策略/表；D-4e 测试用 superuser 为 Worker；未做真实 Postgres/Worker/云验收。
   - `listQueued*` 遇坏行/非法字段整批抛错（fail-closed），可能阻塞该家庭 Worker 列举；未实现跳过/请求专用读取；`limit` 默认 20/最大 100，无分页游标；超过 limit 的请求需后续轮次处理。

## 回滚

新增 `archiveWorkerRequests.ts`、可选 `0006_deletion_request_target_guard.sql` 与 2 项测试/文档；未被 App import/未自动接入。若已执行 0006：需恢复 0001 原 `deletion_jobs_parent_request_insert` 策略（去掉 `target_id=family_id` 与 consent exists 条件）或按 0006 注释重建旧策略。`archiveDeletion.validateTarget` 的 `family targetId=familyId` 收紧不依赖 DB，可保留；若回滚它需同步调整 D-3/D-4e 调用/测试。`createDeletionJob`/`createExportJob` 的可选 ID 覆盖默认不传时行为不变；可一并移除选项（但 Worker 请求 ID 复用会失败）。无表/数据变化。

## 验证

- `tests/archiveWorkerRequests.test.mjs` 2 项（PGlite：0001+0002+0003+seed+0004+0005+0006+0007；superuser 为 Worker、archive_app 为请求方；0007 供 store save 守卫）：
  1. 删除：limited parent 插入 student-a1 请求（允许）与 doc-a2 请求（D-1/0006 仍允许 parent document 请求）；admin 插入跨家庭 family/consent 请求被 0006 RLS 拒；list 只返回 queued 空 manifest 请求；load actor 当前 parent 白名单；student-a1 请求→D-3 job（同 ID、Worker now）→执行完成→store 保存→审计 requested/completed 同 ID；**已完成请求重放被拒且不重复审计**；doc-a2 请求因 ownership 重授权拒、保持 queued/无审计；actor 不一致/空 `FORBIDDEN`；doc 无 ownership resolver 拒；**超级用户写入的跨家庭 family/consent/student 请求行→Worker 重新校验全部 `ARCHIVE_INVALID_EVENT`、行保持 queued、无审计**。
  2. 导出：limited parent/admin 空 payload 请求；list 顺序；limited allowed=['student-a1']（重算）、admin null；执行 limited 源列 a1/a2 仅导出 a1；save/get 保持 allowed/studentCount；审计 requested/completed 同 ID、无正文；actor 不一致/空 `FORBIDDEN`；已完成重放拒；撤销 membership 后 load=null、新 queued 请求不能初始化。
- Node 454（452+2）；build 主 JS 约 708KB（新模块不进入 App bundle）；独立复核后补。
