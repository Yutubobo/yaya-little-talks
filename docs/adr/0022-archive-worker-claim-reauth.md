# ADR 0022：D-4i——claim 后按当前 DB 成员关系重新授权（tick 内）

- 状态：Accepted（tick 内 claim→execute 之间重新授权 + PGlite 测试；**无 daemon/真实 Worker/API/部署/UI**）
- 日期：2026-12-22
- 基线：`decd0bc`
- 前置：ADR 0018（D-4e 初始化重授权）、ADR 0021（D-4h tick / 0009）

## 背景

D-4e 只在初始化（create*FromRequest）时按当前成员关系重读/重授权；D-4h 发现：已初始化 failed/running job 到期重领时不查 `family_memberships`，撤销 parent 后仍可能完成（verifier23 S10）。D-4i 在 `runArchiveWorkerTick` 的 **claim 之后、execute 之前**，对本次 claim 的 job 按 DB 当前状态再做一次授权；失败则永久失败（不重试、不执行适配器/写入器）并写 system 审计。

## 决策

1. **删除复核** `reauthorizeDeletionClaim`：
   - `loadArchiveActorForRequest(client, familyId, job.requestedBy)`；无 actor → 拒。
   - **复用 D-4e 的 `assertDeletionTargetBelongsToFamily`（已导出）查 DB 当前同家庭归属**：student 查 `students.family_id`、consent 查 `parental_consents.family_id`、family 要求 targetId=familyId；目标被移出家庭/删除即使请求人白名单仍含旧 ID 也拒（document/asset 由随后 `createDeletionJob` 的 ownership 重验）。
   - 复用 `createDeletionJob({actor, target: job.manifest.target, ownership, deletionJobId: job.deletionJobId, now})`（不传 audit，避免重复 requested；丢弃生成结果）重新走 D-3 的 family/student/consent/ownership 校验。
   - 任意错误 → 拒；**原因不落原始 Error.message**，只映射为安全错误码（`ACTOR_INVALID` / `EXPORT_SCOPE_CHANGED` / `ARCHIVE_INVALID_EVENT` / `ARCHIVE_FORBIDDEN` / `ARCHIVE_INVALID_SCOPE` / `UNEXPECTED`）进入审计 detail；不进入 failureReason。
2. **导出复核** `reauthorizeExportClaim`：
   - 无 actor → 拒；复用 `createExportJob({actor, familyId, exportJobId: job.exportJobId, now})` 重验 actor 导出权限并计算当前 allowed。
   - **白名单单调收紧检查**：若当前 allowed 非 null，则 job.allowed 必须非 null 且 job.allowed ⊆ current.allowed（即 job 不得比当前权限更宽）；job.allowed=null（全量）但当前受限 → 拒；当前 allowed=null（admin）→ 允许任意 job.allowed。允许当前权限放宽/角色升级后继续（job 范围更窄）。
   - 不比较 requestedStudentIds（D-4e 初始化恒 null）；不重写 job.allowed。
3. **复核失败写回**（不调用 execute/adapter/writer）：
   - 构造 failed job：`failureReason='重新授权失败：请求人权限已变更'`（安全常量），deletion manifest.verified=false / 保留原 manifest；`finish*Claim(..., retryable:false)`。
   - **`retryable:false` 使 finish 把 attempts 置为 max_attempts、next_attempt_at=null** → 约定死信（failed + attempts>=max）→ 不可再领；不会消耗多次重试。返回 processed failed + 安全 failureReason；`leaseLost` 仍按 finish 结果。
   - **仅 finish 成功（`finished=true`）时**写 `archive.deletion.failed` / `archive.export.failed` system 审计：`actorType='system'`、`actorUserId=job.requestedBy`、metadata `{deletionJobId/exportJobId, reason:'authorization_changed', retryable:false, attempts(claim 次数), detail(安全错误码)}`；**审计 append 失败被吞掉**（不影响永久失败写回；需监控）；**leaseLost 时不写 system 审计**（DB 仍 running，避免“已失败审计”与行状态矛盾；后续重领再复核）。
   - 复核通过后继续原 D-3 execute → finish；不额外写审计。
4. **finish 新参数** `retryable?: boolean`（默认 true；**运行时若传入非布尔且非 undefined 则抛 `ARCHIVE_INVALID_SCOPE`**）：仅 `retryable:false` 时 failed 的 attempts 置 max_attempts；其它路径与 D-4g 一致（attempts<max → 指数退避）。
5. **不做/边界**：
   - **只在 `runArchiveWorkerTick` 中做**；直接调用 `claim*Job` → `execute*Job` 的调用方（或 D-4f/g 原语）不经过 D-4i；D-4e 初始化仍先行；没有 API 层强制。
   - **TOCTOU**：复核与 execute 之间成员关系仍可能再变；复核只在 claim 时一次，execute 期间不重复。撤销后已 claim 且复核通过的任务仍会完成。
   - 无事务包裹复核+execute+finish+审计；审计 append 失败仍永久失败但无审计记录；若 finish 失败（leaseLost）则 attempts 未置 max、不写 system 审计，后续重领会再次复核。
   - 永久失败“消耗剩余 attempts”会覆盖 attempts 计数（claim 返回/审计 metadata 保留本次 attempts；DB attempts=max_attempts）；无 attempts 历史/独立 dead_letter 状态/告警。
   - 未实现 claim 时复核 renewal/replay 的其他策略（如允许 admin 显式重试永久失败、人工重放）；无 UI；superuser Worker；无真实 Postgres/云验收。
   - 仍无 daemon/调度器；tick 每次需重新 load actor/create 校验，成本增加；`create*Job` 产生的临时 job 不落库、无审计。

## 回滚

删除 `archiveWorkerReauth.test.mjs`、本 ADR；`archiveWorkerRun.ts` 移除 reauthorize 调用与 import；`finish*Claim` 可保留 `retryable` 默认参数（向后兼容）或移除。无迁移；D-4f/g 原语与更早调用方不受影响；回滚后恢复 S10（撤销后 re-claim 可完成）。

## 验证

- `tests/archiveWorkerReauth.test.mjs` 4 项（PGlite：0001+0002+seed+0005+0006+0007+0008+0009；superuser Worker）：
  1. 导出：limited parent 请求 → tick1 writer 失败（attempts1/next+1s/审计 requested+failed）→ 撤销 membership → tick2 到期 claim attempts2 → 复核失败：不调用 writer（writes 0）、不写 storage；processed failed attempts2/leaseLost false/failureReason 安全；DB failed/attempts5=max/next null/payload.failureReason 安全；审计 3 条（requested + 2 failed，含 system/actorUserId/reason authorization_changed/retryable false/attempts2/detail='ACTOR_INVALID'）；tick3 不再可领。
  2. 删除：student-a1 请求 → tick1 adapter 失败（adapterCalls=1）→ 撤销 → tick2 复核失败：不再调用任何 adapter（calls 不变）、DB failed/attempts5/next null/verified false；审计 3 条含 system authorization_changed；tick3 null。
  3. 删除目标移出家庭：student-a1 请求 → tick1 adapter 失败 → superuser 将 student-a1 的 family_id 改为 family-b（请求人白名单仍含 a1）→ tick2 复核先查 DB 归属失败：不再调用 adapter、DB failed/attempts5/next null；system 审计 detail='ARCHIVE_INVALID_EVENT'；tick3 null。
  4. 导出白名单收紧（A-2b-4d）：初始 parent 可导出 a1+a2 的 job 首次成功写出；另建 job 在 [a1,a2] 时初始化并首次 writer 失败；superuser 收紧 student_ids 为 [a1] 后 tick2 重领 → 复核拒、不调用 writer、DB failed/attempts5/next null/storage null、system 审计 detail='EXPORT_SCOPE_CHANGED'；tick3 null。
- Node 467（含本文件 4 项）；build 主 JS 约 711.91KB（新逻辑不进入 App bundle）；复核中 verifier24 发现 student/consent 目标归属未在复核时重查 → 已复用 `assertDeletionTargetBelongsToFamily` 并补第 3 项测试。**D-4j 安全收尾**：审计 detail 改安全错误码（不再存原始 Error.message）；finish `retryable` 非布尔抛错；D-4f 测试加错类型断言；`archiveWorkerQueue` 补 export `retryable:0` 拒绝。
