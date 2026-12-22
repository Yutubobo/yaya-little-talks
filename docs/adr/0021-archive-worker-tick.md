# ADR 0021：D-4h——单次 Worker tick 编排（初始化→claim→execute→finish→审计）

- 状态：Accepted（单 tick 编排 + PGlite 联调；**无 daemon/定时器/真实 Worker/API/部署/UI**）
- 日期：2026-12-22
- 基线：`108e29e`
- 前置：ADR 0018（D-4e 请求重授权）、0019（D-4f claim/lease）、0020（D-4g 重试/退避/死信）

## 背景

D-4e/D-4f/D-4g 分别提供请求初始化、claim/lease 与失败重试，但调用方仍要手工按顺序组合 `list requests → loadActor → create*FromRequest → save*Job → claim → execute → finish`，且易漏审计/租约/退避。D-4h 提供**一个可由外部调度器重复调用的 `runArchiveWorkerTick`**，把完整流程串起来，并用 PGlite 端到端验证 deletion/export 成功、失败退避与初始化错误不阻塞。

## 决策

1. **`runArchiveWorkerTick(options)`**（`archiveWorkerRun.ts`）每次 tick：
   - 校验 workerId/familyId/now；要求至少提供 `deletionAdapters` 或 `exportSource+exportWriter`；`maxInitialize` 默认 10（0..50）；**0 时真正跳过两个初始化循环（不 fallback 20）**。
   - **初始化**：每类扫描最多 100 条本家庭 queued deletion/export 请求，**`maxInitialize` 计成功初始化的条数**（成功数达到上限即停，错误不占成功槽）；对每条：`loadArchiveActorForRequest` → `createDeletionJobFromRequest`/`createExportJobFromRequest`（D-4e 重读/重授权/同家庭 target/ownership；`audit` 写 requested）→ `store.save*Job`（写完整 manifest/payload）。**单条失败只收集到 `initialized.errors`（kind/jobId/message），不阻塞其他请求；被拒请求保持 queued，后续 tick 会再次尝试**（无拒绝/阻塞状态/失败审计）。**D-4k 起**前 10 条失败不再占满 maxInitialize 成功槽（例如 10 条无 ownership doc 失败后，第 11 条合法请求仍在本 tick 被初始化并处理）；**仍有 >100 条连续失败时后面请求会被扫描上限挡住**（无游标/轮转/拒绝状态，需清理/提高实现）。
   - **处理一个 job**：deletion 优先（若有 adapters）；claim 一个 `deletion_jobs`（`familyId` 过滤；D-4f/g 条件）→ `executeDeletionJob`（D-3，含 `audit` completed/failed）→ `finishDeletionClaim`。若无 deletion 可领且有 export source/writer，则 claim export → `executeExportJob` → `finishExportClaim`。
   - 返回 `{initialized:{deletion,export,errors}, processed: null | {kind,jobId,status:'completed'|'failed',attempts,leaseLost,failureReason?}}`；`leaseLost=true` 表示 finish 守卫失败（租约过期/被重领），调用方不得认为写回成功。
   - 同一 tick 使用同一 `now`（初始化 job/claim/execute/finish/审计时间）；跨 tick 重试由调度器传新 now。
   - **冻结 now 与 leaseLost**：claim 与 finish 用同一 now，故 lease=now+leaseMs 在 tick 内不会因真实执行耗时超时；`leaseLost=true` 表示 **finish 未成功**（DB finish 0 行——外部重领/租约被改等；或意外异常路径中 finish 抛错）；测试构造 worker-2 到期重领→tick 返回 completed/attempts1/leaseLost:true，DB 仍 running/w2/attempts2，且 completed 审计已写。leaseLost 只表示 DB 写回未成功，不代表审计或外部副作用未发生。
2. **审计**：requested 来自 D-4e create（带 audit）；completed/failed 来自 D-3 execute（带 audit）；SQL audit sink 写入 `audit_logs`。**每个失败尝试各有一条 failed 审计；retry 成功再写 completed**（同一 job ID，auditId nonce 唯一；`list` 顺序按时间/ID，不保证 requested 在 failed 前当同 now）。意外异常路径写安全摘要 failureReason 但**不补审计**（见边界）。
3. **错误/异常**：初始化错误逐条捕获（含 ownership 缺失、成员撤销、跨家庭 target、无权限）；claim 后 execute 的预期失败由 D-3 返回 failed job（含 failure_reason 安全摘要）并审计；**意外异常**捕获后以 `failureReason='Worker 执行异常'` 尝试 `finish*Claim`（仍受租约/attempts 守卫），返回 failed + 错误摘要，不写审计。finish 0 行 → `leaseLost:true`。
4. **不做/边界**：
   - **无 daemon/定时器/while(true)/sleep/信号处理/优雅停机/并发 Worker 池/真实 Worker/API/部署/UI**；调用方（测试/未来 scheduler）自行循环调用 tick；无 family 发现（必须传 familyId）；deletion 优先可能导致导出饥饿；每 tick 只处理一个 job。
   - 无事务包裹初始化/claim/execute/finish/audit：可能部分写（如 create 的 requested 审计写入后 save 失败 → 下次 tick 再 create 可能再写 requested；execute 审计后 finish 失败 → 结果未提交/租约到期重试；异常路径无审计）。租约不停止外部副作用；适配器必须幂等（同 D-4f/g）。
   - 无 claim/lease 调度器；retry 时间由 next_attempt_at 控制但 tick 不会 sleep 等到期（未到期返回 processed null）；无死信表/告警/人工重放；`maxInitialize` 每类最多**成功初始化** 10 条，超出下次 tick；初始化错误列表不持久化/无告警；**前 100 条内错误不占成功槽（D-4k），但前 100 条均失败（≥100 条连续失败）仍可能挡住后面请求**（无游标/轮转；initialized.errors 每类最多100、两类合计最多200）；**app 可造的畸形 job/target ID 或极端 created_at 会使 list/tick 抛错** → D-4h 追加可选 `0009_request_row_shape_guard.sql`（CHECK：deletion/export job ID 与 deletion target_id 符合 `^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$`，created_at 限定 `2000-01-01 ≤ t < 2100-01-01`——同时拒 ±infinity 与超出 JS Date 范围的极端年份；可重复；需在 0001 后；已有非法行会致迁移失败）；未执行 0009 时该 DoS 面仍在（文档/后续 API 前置）。
   - 意外异常后 finish failed 会消耗一次 attempt 并写 next_attempt_at（D-4g）；若 lease 已过期则 leaseLost；无人工介入入口。
   - **已初始化 job 的到期重领在 D-4h 时不再复核成员关系/权限**（后续 D-4i/ADR 0022 已为 `runArchiveWorkerTick` 的 claim→execute 增加复核；**直接 claim→execute 的原语调用方仍不经过复核**）：D-4e 只在初始化（create*FromRequest）时按当前 membership 重读/重授权；claim 重领按已保存 job/lease/attempts，不查 family_memberships。若 export tick1 失败后撤销 parent 成员关系，D-4h 的 tick2 仍可被重领并完成（allowed 保持初始化时结果）。初始化错误/意外路径 failureReason 为截断的原始 Error.message（仅返回调用方、不持久化，可能含 DB/适配器消息；v0 无脱敏保证）。
   - 同刻审计顺序不保证（created_at 相同按 auditId）；`leaseLost` 仅代表 DB finish 失败，不代表外部副作用未发生。
   - 时间/时钟、Worker 认证、superuser 测试、真实 Postgres 并发/多连接、云验收均未做（同 D-4f/g）。

## 回滚

新增 `archiveWorkerRun.ts`/测试/文档；未被 App import/未自动运行；删除代码即可。**D-4h 追加了可选迁移 `0009_request_row_shape_guard.sql`（仅 CHECK 约束，不改表列/策略）**：回滚 0009 需 `alter table ... drop constraint`（5 个：deletion_jobs_id_format_check、deletion_jobs_target_id_format_check、deletion_jobs_created_at_range_check、export_jobs_id_format_check、export_jobs_created_at_range_check），会重新允许 app 畸形行毒化 list/tick；已有非法行会致 0009 失败。其余仍依赖 D-4e..D-4g 的 0007/0008 与 store 守卫；回滚后手动调用各模块仍可用。

## 验证

- `tests/archiveWorkerRun.test.mjs` 4 项（PGlite：0001+0002+seed+0005+0006+0007+0008+0009×2；superuser Worker、archive_app 请求方）：
  1. 删除：0009 拒畸形 job ID/target_id、`infinity`/280000 年 created_at、export 坏 ID；app 插入 student-a1 请求（合法）+ doc-a2 请求（无 ownership）；**maxInitialize:0 → 不初始化/不处理（{0,0,[]}/null）**；正常 tick → initialized.deletion=1、errors 含 doc-a2 ownership 拒绝、processed deletion completed attempts1 leaseLost false；审计 requested+completed（sort 断言）；job 完成/verified；doc 请求保持 queued/{}、无审计；第二 tick → processed null、无新增审计，doc 错误仍在。
  2. 导出：app 插入 export + doc-a2；tick1 writer 失败 → initialized.export=1、errors 含 doc-a2、processed export failed attempts1 failureReason 安全摘要；next_attempt_at=+1s、审计 requested+failed；tick2 at+500ms → processed null、审计不增；tick3 at+1s writer 成功 → processed export completed attempts2 leaseLost false；store completed/studentCount1/allowed a1/storage_key/输出仅 a1；审计 requested+failed+completed（sort）；raw attempts2/next null。
- **D-4k 第 3 项测试**：10 条 doc（无 ownership）排前 + 1 条合法 student-a1 → tick 默认 maxInitialize=10：errors=10、initialized.deletion=1、processed del-z-good completed；10 条 doc 保持 queued/空 manifest、只有 good 写 requested 审计。修复前（列表 limit=maxInitialize=10）good 会被饿死。
- **D-4k 第 4 项测试**：maxInitialize=2 + 3 条合法 student 请求 → 只初始化前 2 条（cap-01 completed、cap-02 queued 已初始化、cap-03 queued 空 manifest）；下次 tick 才初始化 cap-03 并完成 cap-02（锁“成功数达上限即停”）。
- Node 465（D-4h 2 + D-4k 2）/当前；build 主 JS 约 711.36KB（新模块不进入 App bundle）。独立复核（`verifier23`）阻断：maxInitialize:0 未生效（fallback 20）→ 已修为跳过初始化并测试；0009 残余极端有限 created_at（280000 年）可毒化 → 已改区间 CHECK（2000–2100）并测试极端年份/target_id；同时披露头部初始化错误饿死后续请求、冻结 now 下 tick 内不会因执行耗时 leaseLost（只有 DB finish 0 行；不表示审计/外部副作用未发生）；复核无新阻断。
