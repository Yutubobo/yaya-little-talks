# ADR 0020：D-4g——失败重试、指数退避与最大尝试（死信边界）

- 状态：Accepted（SQL 迁移 0008 + claim/finish 重试逻辑 + PGlite 测试；**无轮询 daemon/真实 Worker/API/部署/UI**）
- 日期：2026-12-22
- 基线：`75e28d0`
- 前置：ADR 0019（D-4f claim/lease/0007）

## 背景

D-4f 中 failed job 不再可领、lease 过期可重领但没有失败退避或最大尝试；D-4e 请求重授权/初始化、D-4f claim/lease 之后还缺“失败后何时重试、重试多少次、何时放弃（死信）”的持久规则。D-4g 增补 `next_attempt_at`/`max_attempts` 与 finish 失败时的指数退避，让 Worker 可在不丢任务的前提下有界重试。

## 决策

1. **迁移 `0008_worker_retry_backoff.sql`**（必须在 0001+0002+0005+0006+0007 后最后执行；可重复）：
   - 两 job 表加 `next_attempt_at timestamptz`（可空）、`max_attempts integer not null default 5`（CHECK 1..20）；`(status,next_attempt_at,created_at)` 索引。
   - 重建两条 queued INSERT 策略（同 0007 + `next_attempt_at IS NULL AND max_attempts = 5`）→ archive_app 不能自设重试/放大上限；无 UPDATE/DELETE；不新增表/策略数（仍 82）。
   - 顺序：0008 必须最后；**重跑 0005/0006/0007 后必须再跑 0008**（会重建 INSERT 策略并抹掉本防护）；0008 自身幂等。
2. **claim 条件扩展**（`archiveWorkerQueue.ts`）：
   - `attempts < max_attempts` 且以下之一：
     - `status in ('queued','failed')` 且 `next_attempt_at IS NULL OR next_attempt_at <= now`；
     - `status='running'` 且 `lease_expires_at <= now`（租约过期重领）。
   - claim 清 `next_attempt_at`、设 running/claimed/lease、attempts+1。
   - 仍只领已初始化 job（数值 version/schemaVersion + steps/数组类型）。
   - **达到/超过 max_attempts 的 failed 是死信**：不再可领（无独立 dead_letter 状态，约定 `status='failed' AND attempts >= max_attempts`）；**running 且 attempts>=max 的过期任务也不会被再 claim（可能停留 running；需运维处理，未实现自动死信）**。
3. **finish 失败退避**（finishDeletionClaim/finishExportClaim）：
   - `failed` 且 `attempts < max_attempts`：`next_attempt_at = now + min(300s, 2^(attempts-1) × 1s)`（首次失败 1s → 2s → 4s … 封顶 300s；attempts 为当前已领取次数）；`completed` 或死信 → `next_attempt_at=NULL`。
   - 仍要求 workerId+attempts+running+lease 未过期；守卫不通过 false、不写退避。
   - finish 只写 job 行；`failure_reason` 存 D-3 安全摘要；不写审计（调用方另写）。
4. **流程**：queued 初始化 job → claim（attempt1）→ execute failed → finish failed（写 next_attempt_at/attempts）→ 退避未到期 claim=null → 到期 claim（attempt2，其他/原 worker 均可）→ execute success → finish completed（next=null）。每次失败 attempts 已由 claim 递增并保留；`max_attempts` 默认 5，可运维/迁移改（1..20；app 不能改）。
5. **不做/边界**：
   - 无轮询 daemon/定时器/真实 Worker/API/部署/UI；无自动 requeue API（failed 到期由 claim 直接领取）；无死信表/告警/人工重放 UI；无独立 dead_letter/blocked 状态。
   - 无事务包裹 claim→execute→finish；**租约不停止旧 worker 外部副作用**（同 ADR 0019；重试时适配器必须幂等）。无 jitter；退避公式固定。`next_attempt_at` 基于调用方 Worker `now`（时钟偏差风险，同 D-4f；生产宜 DB 时间/NTP）。
   - running 过期且 attempts>=max 不会自动转 failed/死信（无“租约到期清理器”）；会停留 running（文档/后续 Worker 清理）。
   - D-4g 只覆盖 failed 重试；success 仍不可重放；无“重试成功前不重复外部副作用”保证；无 attempts 历史/指标。
   - app 请求仍 max_attempts=5 默认、not configurable；Operator 可通过受控角色调整 max_attempts；无 API/UI。
   - 0008 不改变 0005/0006/0007 之前的语义；D-4f/D-4g 测试均加载 0008（claim/finish SQL 依赖 0008；D-4f 的“failed 不可重领”仅在未加载 0008 时成立）；D-4g/D-4f 测试用 superuser 为 Worker；未做真实 Postgres/云验收。

## 回滚

停止 Worker 后恢复 0007 INSERT 策略；删除 0008 的 retry 索引/CHECK 与 `next_attempt_at`/`max_attempts` 列；删除 D-4g 测试/文档。回滚会丢失重试时间/上限（failed 不再可领）。claim/finish 中引用 0008 列的 SQL 也需同步回退到 D-4f。

## 验证

- `tests/archiveWorkerRetry.test.mjs` 2 项（PGlite：0001+0002+seed+0005+0006+0007+0008×2；superuser 为 Worker）：
  1. 删除：app 不能设 max_attempts=20/next_attempt_at；初始化 job 首次 failed → finish → `next_attempt_at=finish now+1s`（attempts=1）；退避中 claim null；到期等号重领 attempts=2、next 清空；成功 finish → completed/attempts2/next null；max_attempts=2 的 job 二次 failed → attempts2/next null → 不再可领（死信）。
  2. 导出：app 不能设 max_attempts；首次 failed → 退避 1s → 到期重领 attempts2 → 成功 completed（storage_key 写入、next null）；max_attempts=1 首次 failed 即死信（next null、不再可领）。
- Node 458（456+2）；build 主 JS 约 708KB（新模块不进入 App bundle）；独立复核后补。
