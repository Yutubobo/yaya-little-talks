# ADR 0076：Phase 6 Realtime 客户端 usage 的可选 Node 本地未核验汇聚

> 状态：已采纳（2026-12-26）。范围：Phase 6；默认关闭。

## 背景

Realtime 的 `response.done.response.usage` 已在浏览器本地只读捕获（ADR 0072），但管理员只能看到当前浏览器 localStorage 汇总，不能在同一 Node 服务的 overview 看到多个浏览器上报的样本。该数据来自客户端，服务端无法确认其真实性；若把它并入已验证的 `providerUsage`、写成真实账单或声称它来自供应商日志，会误导成本和发布判断。本轮目标是补一个**默认关闭、可选、明确未核验**的本地汇聚和观测入口，不依赖经核验音频素材或外部授权。

## 决策

1. 新增独立默认关闭 flag `YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED`（`v2Features.realtimeUsageReporting`）。它必须与 `YAYA_REALTIME_USAGE_V2_ENABLED` 同时开启才在 Node 创建独立内存账本、注册 `POST /api/realtime/usage` 并在管理员 overview 返回 `realtimeClientUsage`；只开它保持 404。客户端只有本地新增记录成功后才上报一次，失败静默且不重试。
2. 上报只允许规范化的 9 个 token 计数字段（prompt/completion/total/cached/reasoning/textInput/audioInput/textOutput/audioOutput）；服务端严格白名单、非负整数/total 校验，拒绝未知/内容/ID/来源声称字段。响应只返回 accepted，不回显数据；不保存客户端时间、responseId、提示词、原话、转写、音频或用户/会话 ID。
3. 新账本与 `providerUsage` 完全分离（`source:'realtime_client_reported_usage'`、`reportedBy:'browser_client'`、`verified:false`、`serverVerified:false`、`estimated:false`、`billable:false`）；有界 Node 进程内存窗口，不写现有 SQLite 可观测库，不跨实例、不跨主机。管理员 UI 单列“未核验”表并明确可能重复/遗漏/伪造，不并入 Provider Usage、不是账单。
4. 延续既有同源、可选 APP_PASSPHRASE、Node 120/min 限流和 4KB body 上限；不新增模型调用、外部媒体、依赖、serverless 路由、数据库表或 V1 链路改动。回滚只需把两个 Realtime flags 设为 0 并重启，路由/overview 字段消失，内存数据随进程清理，不触碰现有数据。

## 后果与边界

- 观测价值：同一 Node 进程的管理员可看到客户端上报的 Realtime token 计数，补足“仅单浏览器本地”的可见性；但仍不能代表真实账单、完整会话用量或服务端核验。
- 安全/隐私：入库字段固定为计数和服务端接收时间；错误/恶意请求不会扩大 schema；但同源客户端仍可提交伪造数据，未核验标记必须保留。仅 Node 本地内存，不跨实例、不持久化、不覆盖 serverless、GPU/显存、语音首响应或真实延迟/告警。
- 以后若要让供应商/代理端直接计量 Realtime 或引入服务端账单对账，应另立切片和真实证据，不得把本 ADR 的客户端自报改写为已核验。测试与实现说明见 [Realtime 客户端 usage 汇聚](../architecture/v2-realtime-usage-server.md)。
