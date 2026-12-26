# Phase 6 切片 M：本地可观测账本 SQLite 持久化（默认关闭，仅 Node 本地）

> 2026-12-26。**Phase 6 仍未完成。** 本切片新增独立默认关闭开关 `YAYA_OBSERVABILITY_STORE_V2_ENABLED`（`v2Features.observabilityStore`、`V2_FEATURE_FLAGS.observabilityStore`），只把既有内容无关的 Provider Usage 与 serverLatency 账本换成**本机 SQLite** 存储。它让同一 DB 文件的本机 Node 进程共享累计并在重启后保留，仍不是跨主机/分布式聚合、真实账单、真实用户延迟或生产监控。V1 `/api/talk`、Realtime、Tutor V2、Memory、Knowledge、证据/Mastery 与所有其他 V2 默认开关边界未改。

## 范围与实现

- `server/observabilityStore.mjs#createPersistentObservabilityLedgers` 使用 Node 内置 `node:sqlite`（无新依赖），只接受与内存账本相同的 route 白名单：Provider Usage `plan/talk/chat/teaching_choice/vision/tts`，serverLatency `knowledge_search/tutor_v2_turn`；沿用相同的真实 usage 规范化/非负整数校验、真实毫秒与 HTTP 状态校验、knowledge 阶段白名单（缺失不补零/不估算）。
- 默认 DB 路径 `observability/.data/observability.sqlite3`（已 gitignore），可用 `YAYA_OBSERVABILITY_DB_PATH` 覆盖；相对路径按服务进程工作目录解析。flag 关闭时**不创建目录/DB、不导入该模块、不改变现有内存账本与管理员 overview 形状**。打开 flag 且 DB 无法打开时 Node 服务启动失败（避免悄悄假装已持久化）。
- SQLite 表只存：Provider Usage 的 route/时间/六个 token 计数；serverLatency 的 route/时间/毫秒/是否 5xx/knowledge 的五个阶段实数；每路由累计计数与少量 meta（窗口丢弃数、最近时间）。**不存 prompt、回复、原话、转写、图片、音频、查询、引用、用户/会话 ID、密钥或管理员密码。** 不保存 DB 路径到 overview。
- 窗口/累计语义与内存版一致：样本窗口默认保留最近 400 条（最多 5000），`total` 与 `byRoute` 是持久账本的累计值，`window` 是当前有界窗口；`droppedSamples` 是窗口淘汰数。`clear()` 只清对应账本的表，不影响另一账本。实现使用 `journal_mode=WAL`、`busy_timeout=3000` 与 `BEGIN IMMEDIATE` 事务，允许同机多个 Node 进程指向同一 DB 文件；单次写错误不使教学/知识 handler 崩溃，`persistence.writeErrors` 报告本进程当前未成功写入次数。
- 仅当 flag 开启时，`server/index.mjs` 用持久账本替代两个内存账本并继续写入既有管理员鉴权 `/api/admin/overview` 的 `providerUsage`/`serverLatency`。启用后这两个摘要各增只读 `persistence` 对象（`mode:'sqlite_local'`、`durable:true`、`sharedAcrossLocalProcesses:true`、`scope:'local_node_only'`、`writeErrors`、边界说明）；未启用时没有该字段，旧形状/测试不变。serverless 入口不读取/使用该 SQLite store，仍用每 isolate 内存账本（`/api/config.v2Features` 只是共享 flag 快照，服务端部署应以实际入口文档为准）。
- `AdminApp` 既有默认关闭的 `adminObservability` 面板在任一摘要出现 `persistence.mode==='sqlite_local'` 时改显“本地 SQLite 持久化已启用：同机共享同一数据库的 Node 进程聚合、重启不清零；仍非跨主机/云端聚合，不是账单”，并同步表说明；未启用时仍显示原“每进程/isolate 内存、冷启动清零、不跨实例”。面板仍只在管理员登录且 `adminObservability` flag 开启时渲染。
- 回滚：先设 `YAYA_OBSERVABILITY_STORE_V2_ENABLED=0` 并重启；之后 Node 用回内存账本，**已有本机 `observability/.data` 不会被删除**，再次开启可读回原数据。本地回滚演练把该 flag 纳入全开/全关，并给临时服务指定临时 observability DB 路径，核对 flag 关闭期间文件不变。

## 验证

- 新增 `tests/observabilityPersistence.test.mjs` **2/2**：①持久账本接受/拒绝边界、内容无关表检查、窗口淘汰/累计/P50-P95/RAG 阶段、关闭重开保留、两个独立 SQLite 连接共享累计、clear 隔离；②默认关闭 flag 不创建 DB；显式开启后临时 Node 服务写一条 tutor 延迟、管理员 overview 出现持久 persistence，重启同一 DB 后 totals/window/lastAt 仍在，overview 不含测试管理员密码。
- 更新 `tests/v2Contracts.test.mjs` flag 白名单、`tests/v2ReleasePreflight.test.mjs` 与 `scripts/v2ReleasePreflight.mjs` 文档/回滚 marker 清单、`scripts/v2RollbackDrill.mjs`/`tests/v2RollbackDrill.test.mjs` 的临时 DB 路径与不变性检查；`tests/adminObservabilityV2.spec.ts` 新增持久化文案用例。全量结果见 [实施检查点](v2-execution-status.md)。

## 未完成 / 边界

- 只在同机 Node 本地通过共享 SQLite 文件实现多进程累计与重启保留；**不跨主机、不跨 serverless isolate/冷启动、不适用于无持久磁盘环境**；没有加密、备份/恢复 UI、保留期策略/轮转、集中告警或并发压测；单次写失败只计入当前进程 writeErrors，读失败没有降级 UI。
- 仍只是已有真实 token usage/本地 handler 墙钟的观测，不是百炼账单/价格/人民币成本、不是服务端核验的 Realtime/声音实验用量、不是客户端/语音首响应、不是 GPU/显存或生产 SLA；不能写成 Phase 6 完成或真实教学验收。

后续切片 O 的 Realtime 客户端上报汇聚（`realtimeClientUsage`）是**独立 Node 进程内存账本**，不在本 SQLite 持久化范围内，即使 `YAYA_OBSERVABILITY_STORE_V2_ENABLED=1` 也不落盘、不随重启保留；不能用本切片宣称 Realtime 客户端上报已持久化或跨实例。见 [Realtime 客户端 usage 汇聚](v2-realtime-usage-server.md)。
