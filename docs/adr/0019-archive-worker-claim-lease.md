# ADR 0019：D-4f——Worker claim / lease / 续租 / 完成守卫（PGlite 联调）

- 状态：Accepted（SQL 迁移 0007 + claim/lease 逻辑 + PGlite 测试；**无轮询队列/定时 Worker/真实部署/API/UI**）
- 后续：D-4g（ADR 0020，0008）扩展 claim 可领到期 failed、失败指数退避与 max_attempts 死信；**D-4f 的 claim/finish SQL 现已引用 0008 的 next_attempt_at/max_attempts 列，因此 0008 是 claim/finish 的必需迁移（0007 单独不够）；D-4f 测试已加载 0008**。0008 之后 0005/0006/0007/0008 须按顺序重跑 0007/0008。
- 日期：2026-12-22
- 基线：`b6a0b3e`
- 前置：ADR 0017（SQL job store/0005）、ADR 0018（D-4e 请求重授权/0006）

## 背景

D-4e 能按 DB 成员关系把请求重授权并初始化 D-3 job，但 `list` 后多个 Worker 仍可重复处理，且没有租约/防迟到写回。D-4f 在 `deletion_jobs`/`export_jobs` 上增加 claim/lease 字段与原子领取、续租、完成守卫，让 Worker 可以互斥领取、过期重领，并阻止旧租约 worker 覆盖新 claim 的结果。

## 决策

1. **迁移 `0007_worker_claim_lease.sql`**（在 0001+0002+0005+0006 之后；可重复执行）：
   - 两表各加 `claimed_by text`、`claimed_at timestamptz`、`lease_expires_at timestamptz`、`attempts integer not null default 0` + `attempts>=0` CHECK + `(status,lease_expires_at,created_at)` 索引。
   - 重建两条 queued 请求 INSERT 策略（同 0005/0006 约束 + `claimed_by/claimed_at/lease_expires_at IS NULL AND attempts=0`）→ archive_app 不能伪造 claim/lease；无 UPDATE/DELETE 策略不变；不新增表/策略数量（仍 82）；不创建 Worker 角色。
   - 未执行 0007 时 claim 函数与 `store.save*Job`（引用 claimed_by 守卫）缺列报错；未执行 0008 时 claim/finish 缺 next_attempt_at/max_attempts 报错。D-1 基础测试不执行 0007/0008；D-4d/D-4e 测试加载 0007；D-4f/D-4g 测试加载 0007+0008。
   - **顺序/重跑**：0007 必须在 0005/0006 之后执行；**重跑 0005 或 0006 会重建同两条 INSERT 策略并抹掉 claim 字段条件（app 可重新伪造 claimed_by/attempts），必须再跑一次 0007**（0007 幂等）。与 0004 后重跑 0002 的警告同理。
2. **原子 claim**（`archiveWorkerQueue.ts`）：
   - `claimDeletionJob(client,{workerId,now?,leaseMs?,familyId?})` / `claimExportJob`：单条 `UPDATE ... WHERE id = (SELECT ... WHERE status='queued' OR (status='running' AND lease_expires_at <= now) AND <已初始化> ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING ...`。
   - **只 claim 已初始化 job**：deletion `manifest->'version' = '1'::jsonb` 且 `jsonb_typeof(manifest->'steps')='array'`；export `payload->'schemaVersion'='1'::jsonb` 且 requested/allowed 键的 JSON 类型为 `null`/`array`。空请求（manifest/payload='{}'）及字符串 version `"1"`/缺 steps 的坏行不会被 claim；完整 manifest/payload 校验仍由 SQL store map + D-3 execute 兜底（少数缺 target 等坏行可能在 claim 后读失败，成为 running 直到 lease 到期；app 不能写非空 manifest/payload，Worker 不应制造坏行）。
   - 领取设 `status='running'`、`claimed_by`、`claimed_at`、`lease_expires_at=now+leaseMs`、`attempts=attempts+1`；返回 `{job,workerId,claimedAt,leaseExpiresAt,attempts}`（job 经 SQL store 映射）。
   - `workerId` 需 isArchiveId；`familyId` 可选限定；lease 默认 60s、限制 1s–1h；`now` 由 Worker 传入（默认当前时间）。
3. **续租** `renewDeletionClaim` / `renewExportClaim`：`attempts` 必填正整数；仅 `claimed_by=workerId AND status='running' AND attempts=expected` 时更新 `lease_expires_at`；返回新 lease/attempts 或 null（租约丢失）。不改变 status/claimed_by。
4. **完成守卫** `finishDeletionClaim` / `finishExportClaim`：
   - 只接受 D-3 `completed/failed` job；`UPDATE ... WHERE id=jobId AND claimed_by=workerId AND attempts=expected AND status='running' AND lease_expires_at > now RETURNING id`；返回 boolean（0 行 → false，调用方不得认为写回成功）。**lease 已过期即使尚未被重领也 finish=false**（需先 renew 再 finish；renew 若租约未被重领且 attempts 匹配可延长）。
   - 写回 status、manifest/payload、failure_reason/storage_key、completed_at、expires_at；清空 `lease_expires_at`；保留 `claimed_by` 作为最后执行者痕迹。
   - 租约过期被其他 worker 重领后 attempts 增大：旧 worker 的 finish 必失败（测试实证）；同 workerId 重领也靠 attempts 区分。
5. **流程（测试）**：app queued 请求 → D-4e `create*FromRequest`（重读/重授权/Worker now）→ `store.save*Job`（queued+完整 manifest/payload）→ claim → execute → finish。claim 后 job.status=running；续租有效期内他人 claim=null；过期后其他 worker 可重领 attempts+1；迟到 finish=false 且行不变；完成后不可再领。
6. **不做/边界**：
   - 无轮询循环/定时器/队列 daemon/真实 Worker/API/部署/UI；**未加载 0008 时**无自动重试/退避/死信/最大 attempts、failed 不可自动重领；加载 0008 后 D-4g（ADR 0020）使 failed 按退避重领/达 max 死信；queued 空请求不被 claim（需 D-4e 初始化并 save）。
   - **`store.save*Job` 迟到写回防护**：store 的 ON CONFLICT 更新现在仅允许 `status='queued' AND claimed_by IS NULL` 的行（并且 immutable 身份匹配）；已 claim/running/completed 的行被 save 时静默不更新（读回校验）。因此迟到 save 不会把 running 重置 queued；要写回 claim 结果必须用 `finish*Claim` 守卫。落库/0 行静默仍依赖调用方读回校验。
   - **无事务包裹** claim→execute→finish、job→audit、D-4e create→save；崩溃后：claim 后未 finish → 租约到期可重领；save 后未 claim → queued 可 claim；但 D-4e 初始化阶段多 worker 竞争/覆盖仍可能（无原子 claim-request-init）。
   - **租约不停止旧 Worker 的外部副作用**：过期重领后旧 worker 仍可能继续删对象/写存储；finish 守卫只防 DB 覆盖。真实适配器必须幂等/可恢复，且 completed/failed 状态需结合实际副作用核对。
   - claim 的 `FOR UPDATE SKIP LOCKED` 是 PostgreSQL 标准语义，但 PGlite 测试为单连接顺序调用（未并发压测）；未在真实 Postgres 多连接验证。
   - `finish` 不重新校验 job 与行的 target/family/ownership；Worker 应从 claim 返回的 job 执行，不能接受客户端伪造 job。finish 需要 lease 未过期；若租约过期但未被重领，原 worker 可先 `renew`（attempts 匹配）再 finish。
   - `renew` 不强制检查原 lease 尚未过期（若尚未被重领且 attempts 匹配，可在过期后由原 worker 续租）；无最大续租次数/上限；不传/错误 attempts 会抛错或 null。
   - `claimed_by` 无用户 FK/审计；不验证 Worker 身份/认证；`workerId` 只是 isArchiveId 标识。
   - 无 claim 历史表/指标；`attempts` 无限递增；无告警。
   - **时间来源**：所有 lease 时间使用调用方 `now`（默认本机当前时间），跨 Worker 时钟偏差可提前/推后过期判定；生产应使用 DB `now()/clock_timestamp()` 或保证 NTP 同步。PGlite 测试固定 NOW。

## 回滚

停止 Worker 后可回滚 0007：删除索引、恢复 0005/0006 的 INSERT 策略定义、删除 attempts CHECK 与四个 claim 列（会丢失进行中/历史 lease 信息）；删除 `archiveWorkerQueue.ts`/测试/文档。无表结构以外的数据迁移；已保存的 manifest/payload 仍兼容 D-4e/D-4d。

## 验证

- `tests/archiveWorkerQueue.test.mjs` 2 项（PGlite：0001+0002+seed+0005+0006+0007×2+0008；superuser 为 Worker，archive_app 为请求方；D-4d/D-4e 测试加载 0007）：
  1. 删除：app 不能插入带 claimed_by/attempts 的请求；空请求不 claim；familyId 不匹配不 claim；D-4e 初始化/save 后 claim w1 → running/attempts1/lease；**迟到 store.save queued 不重置 running**；有效期他人 claim null；非持有者/错 attempts renew null、缺 attempts 抛错；续租后 lease 到 90s、60.001s 仍 null；execute→finish 错 worker false、对 worker true；completed 不可再领；第二 job 到期等号重领 w2 attempts2，w1 迟到 finish false 行仍 running w2，w2 finish true；第三 job lease 过期未重领 finish false，需重领/续租；字符串 version "1" 坏行不被 claim；claimed_by/attempts/lease 断言。
  2. 导出：app 不能插入 claimed_by；空请求不 claim；初始化/save 后 claim/renew/execute/finish；**迟到 store.save queued 不重置 running**；错 worker/错 attempts/缺 attempts 续租守卫；错 worker finish false、对 worker true；storage_key/payload/studentCount/allowed 保留；completed 不可再领；到期等号重领 attempts2、迟到 w1 finish false、w2 finish true。
- Node 456（454+2）；build 主 JS 约 708KB（新模块不进入 App bundle）；独立复核后补。
