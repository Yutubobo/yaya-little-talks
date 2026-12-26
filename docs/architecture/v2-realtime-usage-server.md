# Phase 6 切片 O：Realtime 客户端 usage 的 Node 本地可选汇聚（未核验）

> 2026-12-26。**这是客户端自报的可选汇聚，不是服务端向供应商核验的用量，不是账单，也不是完整会话用量。** 新增独立默认关闭开关 `YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED`（`v2Features.realtimeUsageReporting`）；仅 Node 本地，且必须同时开启 `YAYA_REALTIME_USAGE_V2_ENABLED`。没有新增模型调用、外部媒体、依赖、数据库表或 serverless 路由。V1 `/api/talk`、Realtime 实际回复、证据/FSRS/Mastery、长期记忆、知识库与家长备份边界未改。

## 范围与实现

- `shared/featureFlags.mjs` 增 `realtimeUsageReporting: YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED`（默认 false）；`/api/config.v2Features` 按既有机制只读暴露。Node `server/index.mjs` 只有在 **capture + reporting 两个 flag 都开启** 时创建独立的 `server/realtimeClientUsageLedger.mjs` 内存账本并注册 `POST /api/realtime/usage`；只开 reporting 时路由仍为 404，只开 capture 时仍是原有本机捕获，不上报。
- `shared/realtimeUsageV2.ts#buildRealtimeUsageReport` 把供应商 `response.usage` 规约成固定的 9 个 token 计数字段；`validateRealtimeUsageReport` 在服务端只接受同一组 camelCase 字段，遇到未知/原文/音频/responseId/source/verified 等额外字段 fail-closed 返回 `null`。`src/lib/realtimeUsageReporting.ts` 只发送 `{ usage: 这 9 个字段 }`，不发送 `responseId`、`at`、`source`、原话、转写、音频或提示词。
- `App` 仅在 `config.v2Features.realtimeUsage` 为真时保持既有 `recordRealtimeUsage`；**只有本次本地记录是新增样本（返回 true）且 `realtimeUsageReporting` 为真** 才异步 `void reportRealtimeUsage(usage)`。重复 `response.done`（同 responseId 本地去重）、缺失/非法 usage、仅开 reporting 时都不上报；上报失败（网络异常或非 2xx）被吞掉，不重试、不阻塞回复/播放/证据/会话流程，也不清空本地样本。
- `POST /api/realtime/usage`：Node Express 既有同源守卫 + 可选 `APP_PASSPHRASE`（`X-App-Passphrase`）+ 120/min per-IP 限流 + 4KB JSON body 上限；只接受顶层仅有 `usage` 的对象，`usage` 必须是上述固定字段且 token 计数通过非负安全整数/`total >= prompt + completion` 校验；失败返回 400/401/403/413，不产生记录。成功返回 202 `{ accepted: true }`，不回显 token 或任何内容。服务端使用**接收时间**，不接收客户端时间。
- 独立 `createRealtimeClientUsageLedger()`：有界内存窗口（默认 400、上限 5000），累计 `calls/promptTokens/completionTokens/totalTokens/cachedPromptTokens/reasoningTokens/textInputTokens/audioInputTokens/textOutputTokens/audioOutputTokens`；摘要固定 `source:'realtime_client_reported_usage'`、`reportedBy:'browser_client'`、`verified:false`、`serverVerified:false`、`estimated:false`、`billable:false`，附清晰 `note`。只保存规范化计数与服务端时间，不保存任何原始字段。`clear()` 可清空。
- 仅 Node 的需管理员鉴权 `/api/admin/overview` 在两个 flag 都开启时增加独立顶层 `realtimeClientUsage` 摘要；它**不并入** `providerUsage`，不改变 `providerUsage`/`serverLatency` 的结构或统计，也不会因为 `YAYA_OBSERVABILITY_STORE_V2_ENABLED` 写入 SQLite（该持久化仍只覆盖 Provider Usage/serverLatency）。
- 管理员观测面板（既有 `adminObservability` 打开且 overview 有 `realtimeClientUsage` 时）增加“Realtime 客户端上报汇聚（未核验）”独立表，显示 calls/输入/输出/总/缓存/推理/音频输入/输出与窗口/最后服务端接收时间；固定说明客户端自报、未向供应商核验、可能重复/遗漏/伪造、缺失不估算、不并入 Provider Usage、不是账单或完整会话用量、不随本机可观测 SQLite 持久化。无样本显示空态；本机捕获区在存在服务端汇总时提示新样本会上报未核验副本，否则仍说明不上传。

## 验证

- `tests/realtimeUsageServerAggregation.test.mjs` **4/4**：上报构造只含固定 9 字段并拒绝 transcript/responseId/source/estimates；账本窗口/累计/清空/未核验标记/无内容；客户端 helper 只发送规范计数、非法不发送、网络/非 2xx 失败不抛错；Node 默认关闭、reporting 单独开仍 404；两 flag 开启后校验同源/口令/400/413，管理员未登录 401，登录后 `realtimeClientUsage` 为 `verified:false`/`serverVerified:false`/`billable:false` 且与 `providerUsage` 分离、原文/ID/管理员密码/APP 口令不入库或响应。
- `tests/realtimeUsageV2Ui.spec.ts` **4/4**：既有默认关闭与本地捕获保持；两 flag 开启后一次新增样本恰上报一次，载荷仅 9 个 token 字段，无 responseId/原文/音频，重复 responseId 与缺失 usage 不重复上报；上报 500 不影响本地记录/页面。`tests/adminObservabilityV2.spec.ts` **4/4**：新增未核验服务端汇总表与文案用例，既有本地汇总/SQLite 持久化文案回归。
- 预检与回滚：新 flag 纳入默认关闭检查与回滚手册 marker，新文档/ADR 纳入预检清单；本地回滚演练新增“全开时 POST 上报 202 / 全关重启后 404”检查（共 21 项）。
- 全量数字见 [实施检查点](v2-execution-status.md)。所有验证是 fake/本机工程测试，未使用真实百炼 Key 做 Realtime 端到端、未核对真实账单。

## 边界（不得写成已完成）

- 客户端上报**未核验**：任何能访问同源应用（及必要时 APP_PASSPHRASE）的客户端都可伪造，服务器无法确认事件来自供应商、真实会话或唯一用户；可能重复/遗漏/伪造，不是真实账单或完整会话成本，也不替代服务端向供应商核验 Realtime usage。
- 仅 Node 本地每进程内存：不跨进程/实例、冷启动清零，不随 `observabilityStore` 写 SQLite，无跨主机/分布式聚合；serverless 入口未实现该路由/汇总（仍沿用浏览器本地捕获边界）。无新增真实 Realtime 调用/音频播放/语音首响应/GPU/显存/生产监控或告警。
- 不新增原始音频、转写、提示词、responseId、用户/会话 ID 存储；不复用本机 localStorage 的 `responseId` 上报；不修改 Tutor V2、证据/FSRS/Mastery、长期记忆、知识库、歌曲或 V1 备份。
