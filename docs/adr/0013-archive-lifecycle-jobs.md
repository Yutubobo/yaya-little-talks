# ADR 0013：Phase D-3——导出/删除/同意撤销任务编排与只追加审计（本地适配器）

- 状态：Accepted（纯任务编排 + 内存适配器测试；**无真实 DB/对象存储/向量/缓存/备份连接、无后台 Worker、未接入 App**）
- 日期：2026-12-22
- 基线：`39a01f7`
- 前置：ADR 0011（Schema/RLS）、ADR 0012（同步/outbox）

## 背景

D-1/D-2 有 Schema、RLS、Repository 契约、离线 outbox 与客户端同步骨架。D-3 需要把“导出、删除、撤销授权、审计”做成可执行、可恢复、可验证的任务编排，而不是只在文档里承诺。真实云端 Worker/对象存储/向量索引/备份仍依赖账号与部署；本轮以可注入适配器 + 内存测试替身验证状态机与安全边界，不伪造云已完成。

## 决策

### 1. 只追加审计（`archiveAudit.ts`）

- `ArchiveAuditEntry {auditId,schemaVersion,familyId,actorUserId,actorType,action,targetType?,targetId?,metadata,createdAt}`；`validateArchiveAuditEntry` 校验 ID/时间/actor/action/metadata 对象与大小。
- `ArchiveAuditSink {append(entry), list(familyId)}`；`MemoryArchiveAuditSink` 只追加、重复 auditId 拒绝、list 返回副本，无更新/删除 API。生产应写 `audit_logs`（仅受控服务角色 INSERT、管理员/家长 SELECT）。
- 审计不记录原始媒体、导出正文、对象 key 列表、token/密钥；只记录 job ID、数量/计数、checksum、错误码等安全摘要。**残留明细只写 `manifest.residual`，审计只写 `residualCount`**；adapter 的原始错误只写 manifest 对应步骤的 `error`，`failureReason` 与审计只写“步骤 X 失败/清理校验失败”等固定摘要（外部错误可能夹带对象 key/正文，禁止回显到审计）。

### 2. 删除任务状态机（`archiveDeletion.ts`）

- `ArchiveDeletionJob`：`queued → running → completed | failed`，失败可再次执行恢复；`completed` 直接幂等返回（不重复删除/审计）。
- `manifest` 固定五步：
  1. `database_rows`：删除目标 DB 行，并返回该目标关联的 `objectKeys/vectorKeys/cacheTags`（存入 manifest.collected 以支持恢复）。
  2. `object_storage`：只删上一步列出的对象 key；记录 deletedCount。
  3. `vector_index`：删除对应向量 key。
  4. `cache`：失效对应 cache tags。
  5. `backup_retention`：按 `retentionDays` 调度备份清除（步骤 `scheduled` + `backupPurgeAfter`；**不是立即物理删除**，需保留期到期）。
- `verifyCleanup(target)` 必须返回 clean=true 才 `completed` + `verified:true`；残留则 `failed`、记录 `residual`，绝不标 completed。DB 删除失败/对象/向量/缓存失败/备份调度失败都 `failed`、写 `failure_reason` 与审计；已完成步骤不重跑（重试从失败步骤继续）。
- 审计动作：`archive.deletion.requested`（创建时）、`archive.deletion.failed`、`archive.deletion.completed`（含 deletedRows/deletedObjects/deletedVectors/invalidatedCache/backupPurgeAfter/verified）；不写对象 key 列表。
- 授权（创建任务时）：需 `delete` 能力（admin/parent/service；member/child 拒）；`family` target 仅 `family_admin`/service；`student` target 还必须通过 `can_access_student`（受限 parent 不能删白名单外学生）；**`consent` target 仅 `family_admin`/service（不得用通用删除旁路撤销入口的 manage_consent/白名单/revokedAt/follow-up）**；**`document`/`asset` 自 D-4a 起必须经 `ArchiveOwnershipResolver` 解析真实归属（见 ADR 0014）：解析学生非空需过 `can_access_student`，owner=null 仅 admin/service，声明与实际不符/缺 resolver 拒绝**；跨家庭 actor 被拒；`executeDeletionJob` 校验 job 与 manifest 一致性、五步集合/状态/attempts 完整性后才产生副作用。execute 假定 job 来自可信存储/Worker，不重新认证 actor（生产 Worker 必须从 DB 读取经审批 job，不能接受客户端伪造 job）。
- **安全前提（D-4a 起已由编排层强制；D-4b 已提供可选 0003 + SQL resolver，未部署/未接 API）**：`document`/`asset` 删除现在必须传 `ArchiveOwnershipResolver`（见 ADR 0014）；无 resolver 即使 admin 也拒绝；声明 `studentId` 必须等于服务端解析归属，受限 parent 只能删解析归属在白名单内的资源，无归属（`studentId:null`）仅 admin/service；直接调用 `authorizeDeletion` 不再接受 document/asset。**D-4b 的可选 `0003_archive_ownership.sql` 为 textbook_documents/content_assets 增补 `student_id` 列与 SQL 解析器（ADR 0015，PGlite 本地验证）**；未执行迁移/未回填/未接 API/Worker 前，真实文档/资产仍只能 admin/service 删除或由测试 resolver 验证，不能声称真实云归属查询已上线。
- 已知边界：对象 key 集来自 DB 行返回；**对象存储中未被 DB 引用的孤儿对象需 Worker 额外按家庭/学生前缀枚举**（未实现）；`verifyCleanup` 由适配器实现（生产需扫描对象/向量/缓存而非信任计数）；残留后重跑会跳过已完成步骤并再次校验，若适配器未修复残留则持续 failed，需人工/新任务处理。

### 3. 导出任务（`archiveExport.ts`）

- `createExportJob({actor,familyId,studentIds?,now?,expiresInDays?,audit?})`：要求 `export` 能力；`allowedExportStudentIds` 取导出角色（admin/parent/service）membership 的 `student_ids` 并集——任一空/缺省表示全部；受限 parent 只能导出白名单学生；显式请求白名单外学生抛 `ARCHIVE_FORBIDDEN`；member/child/跨家庭被拒；无效 actor/空 null 不抛 TypeError 而返回拒绝。
- `executeExportJob`：**过期任务（now > expiresAt 或 expiresAt 无法解析）直接 failed、不写对象**；只从 source 收集 `allowedList`（受限时为白名单）中选定的学生；`requestedStudentIds=null` 导出所有允许学生；不传/空请求不扩大权限。递归 `scanForeignFamily` 检查 payload 内不允许出现其他 `familyId/family_id`；命中则 failed、**不写对象**（fail-closed）。source 白名单学生不在 source/白名单不一致 fail-closed；source/writer 的原始异常仅记录安全摘要（不回显正文/对象 key 到审计或 failureReason）。
- payload：`{schemaVersion,exportedAt,familyId,requestedBy,familyData,students,scope}`；生成 `checksum=fnv1a(body)`、UTF-8 bytes、studentCount、expiresAt（默认 7 天，可配 1–90）；storage key `exports/<family>/<exportJobId>.json`；writer 失败 → failed，不 completed；**writer 返回的 `bytes` 必须等于正文 UTF-8 字节数，否则 failed（不 completed）**；不提供 bytes 时以本地计算为准（未回读内容/未做服务端校验）。
- 审计：`archive.export.requested`、`.completed`（bytes/checksum/studentCount/storageKey/expiresAt）、`.failed`（reason）；不写导出正文；已完成重跑幂等不重复写/审计。
- 已知边界：payload 中的 `familyData`/student data 来自注入 source；`scanForeignFamily` 只能发现显式 familyId/family_id 字段，无法证明任意嵌套内容不含其他家庭信息；真实导出必须由服务端按已验证 scope 查询 RLS 数据。无实际签名 URL 下载/过期对象删除（writer/Worker 未实现）。

### 4. 同意撤销（`archiveRevocation.ts`）

- `ArchiveConsentStore`：`getConsent(familyId,consentId)` + `revokeConsent({familyId,consentId,revokedBy,revokedAt}) → {consent,deletionTargets}`。
- 授权：**先做家庭级 `manage_consent` 资格校验（非成员/无资格直接 FORBIDDEN，不读取记录）**；学生级 consent 需 `manage_consent` 且 actor 能访问该学生（student_ids 白名单），白名单外已存在记录与不存在记录统一返回 `ARCHIVE_INVALID_EVENT`（防存在性 oracle）；家庭级（studentId=null，如 model/research）仅 `family_admin`/service；跨家庭存在/不存在都 FORBIDDEN（不泄露其他家庭存在性）。
- 流程：读取 consent → 授权 → 已撤销则幂等返回（alreadyRevoked=true，无新删除/审计）→ 调 store 撤销（revokedAt 生效）→ 审计 `archive.consent.revoked` → 对 store 给出的 `deletionTargets` 创建并执行删除任务（只接受同 family；调用 createDeletionJob 的授权；失败记入 `errors`；跨家庭 target 拒绝并审计 `archive.consent.followup_failed`）。
- **consent 撤销与清理不是同一原子事务**：撤销成功但 follow-up 删除失败时返回 errors + failed deletion job，不会伪装清理完成；当前重复调用因 `revokedAt` 已存在直接返回 `alreadyRevoked`，**不会自动重试 failed deletion job**，需 Worker/运维重新执行该任务（D-3 实装队列时补自动重试/待处理清理查询）。这是已知边界。
- 只清理 store 指定的 target（例如 media consent → asset），不擅自扩大为整学生删除。
- `revokeConsentAndPurge` 返回的 `auditEntries` 只收集自身审计；follow-up 删除的 requested/failed/completed 已写入同一 audit sink，但未合并进返回的 `auditEntries`（可通过 sink.list 查询）——已知边界。

### 5. 不做/未实现

- 无真实 DB 删除事务、无对象存储 SDK/签名 URL/孤儿枚举、无 pgvector/缓存/备份服务、无 Worker/队列/定时重试/死信/审计导出/审计防篡改链/审计保留策略。
- 无 HTTP API/认证/限流；任务不从 SQL `export_jobs/deletion_jobs` 表读取（纯内存 job 对象）；未接入 App/UI；无真实云端/恢复演练/合规验收。
- 无“备份立即物理删除”；保留期策略与备份到期执行仍需真实运维。
- `scanForeignFamily` 只能发现字符串型 `familyId/family_id` 字段（不识别 `{familyId:{...}}`、`familyIds` 数组、大小写变体）；真实导出的隔离必须依赖服务端 RLS/scope 查询，不能只靠扫描。
- `verifyCleanup` 返回畸形/抛错视为 failed；残留失败后，已 done 的步骤不会重删（重试只再次 verify）；需人工清理残留后重试，或基于旧 `manifest.collected` 重放对象/向量/缓存删除。

## 回滚

新增模块/测试/文档均未被 App import，不改变 localStorage/备份/前端 bundle；回滚删除 `archiveAudit.ts`、`archiveDeletion.ts`、`archiveExport.ts`、`archiveRevocation.ts`、测试与 ADR/文档即可；无数据迁移。

## 验证

- `tests/archiveLifecycle.test.mjs` 4 项（内存适配器）：
  1. 删除 manifest 五步、对象删除临时失败→failed→恢复完成、DB 步骤不重跑、备份 scheduled、只删目标学生、verify 残留/DB 失败不 completed、审计无对象 key、completed 重跑幂等。
  2. 跨家庭/受限 parent/非 admin family 删除拒绝；family 删除覆盖 A 全部但 B 的 objects/vectors/cache 保留；残留校验 failed。
  3. 导出完整 payload 只含 family-a 学生、checksum/bytes/expiry、受限 parent 白名单与越权拒绝、跨家庭 familyId 泄漏 fail-closed 不写对象、writer 失败 failed、重跑幂等、审计无正文。
  4. 撤销 media consent → revokedAt + asset 删除 + 审计；重复撤销幂等；受限 parent/家庭级同意/跨家庭拒绝；不存在 consent 不泄露；follow-up 失败返回 errors + failed job，不伪造 completed。
- Node 445（441+4）、Playwright 98（无 UI 改动）、build 主 JS 约 708KB。独立复核（`verifier15`）发现 3 个阻断：① verify 残留/外部错误把原始对象 key/正文写入审计；② 通用删除 target 旁路 consent 撤销授权与学生白名单；③ 撤销先读 consent 再鉴权造成跨家庭存在性 oracle。均已修复并补回归：审计只留 residualCount/固定摘要、residual 明细只留 manifest；consent target 仅 admin/service，document/asset 需 studentId 白名单或 admin/service；撤销先家庭级资格校验，受限家长白名单外/不存在统一 INVALID_EVENT，跨家庭统一 FORBIDDEN；另修：同 now 重试审计 nonce、verify 畸形返回、manifest 步骤完整性、过期导出、writer bytes、actorRoles 校验、无归属 asset/document 限制。**复验确认 3 个阻断关闭、无新阻断**；复验后补：无效 expiresAt 也拒绝、writer bytes 必须与正文一致、`target.studentId` 必须服务端解析的明确安全前提。残留后重试需人工清理、consent 清理非原子、scan 边界、execute 不重新认证 actor 等已披露。
