# Phase 6 切片 K：Realtime `response.done.response.usage` 浏览器本地只读捕获（默认关闭）

> 2026-12-26。**不是服务端 Provider Usage 账本、不是真实账单或完整会话用量。** 新增默认关闭开关 `YAYA_REALTIME_USAGE_V2_ENABLED`（`v2Features.realtimeUsage`）；只在 Realtime `response.done` 事件确实带有 provider token usage 时，由浏览器本地规范化 token 计数并保存在本机 localStorage（最多 100 条、按 responseId 去重）；不上传、不新增接口、不调用模型、不估算、不记录任何原文/音频。它补的是客户端可观察的 Realtime usage 缺口，不能替代服务端跨实例计量或真实账单。

## 范围与实现

- `src/hooks/useRealtimeTutor.ts` 的 `response.done` 分支读取 `response.usage`（兼容顶层 `message.usage`），调用可选回调 `onRealtimeUsage(responseId, usage)`；不阻塞/不改变回复、播放、证据、会话结束或 V1 `/api/talk` 逻辑。只有 `config.v2Features.realtimeUsage===true` 时 `App` 才调用本地记录；默认关闭不写 localStorage、不发请求。
- `shared/realtimeUsageV2.ts#normalizeRealtimeUsage / extractRealtimeResponseUsage`：接受 OpenAI Realtime 风格的 `input_tokens/output_tokens/total_tokens` 及 `input_token_details/output_token_details`（cached/text/audio/reasoning）；要求非负安全整数、total ≥ prompt+completion；缺失、负数、小数、字符串、非法 total 或只有时长/字符字段返回 `null`，不估算。仅输出固定 token 计数与 `source:'realtime_response_usage'`，忽略任何 transcript/audio/文本字段。
- `src/lib/realtimeUsage.ts`：保存到 `yaya-realtime-usage-v1`，字段仅 token 计数、`at` 与有界 `responseId`；最多 100 条，同一 responseId 不重复写；损坏 JSON 返回空；`clearRealtimeUsageRecords` 可清空。不新增服务端路由/数据库/依赖/模型调用，不上传；`clearAllAppStorage` 的 `yaya-` 前缀会清掉它（既有“清空全部本机数据”）。
- `AdminApp` 在既有的 `adminObservability` 面板中，若同时开启 `realtimeUsage`，显示“Realtime 本机捕获（浏览器本地）”汇总（calls、输入/输出/总 tokens、缓存、音频输入/输出）与清空按钮，并固定说明“缺失不记、不估算、不上传、不验证、不跨浏览器/设备、不是账单，也不代表完整会话用量”。两个 flag 都默认关闭；不新增鉴权/接口，只有管理员登录后的调试台可见。

## 边界与未做

- 这是**单浏览器本地**捕获：不跨设备/实例、换浏览器/无痕/清站点数据会丢、每个 response.done 是否带 usage 取决于供应商；不验证客户端上报、不写 server `providerUsage`、不与百炼账单对账；不是每会话/实时音频的完整成本，也不覆盖声音实验/管理台试打。没有真实百炼 Key 的端到端账单/真实设备/CI 验收。
- 没有新增音频/原话/转写/提示词存储或上传；仅 token 数、时间和随机 responseId；不写 LearningEvidence/Mastery；V1 `/api/talk`、Realtime 实际回复、知识库、长期记忆与既有默认关闭边界不变。

## 验证

- 新增 `tests/realtimeUsageV2.test.mjs` **2/2**：Realtime usage 规范化/非法不记/无内容字段；100 条有界、responseId 去重、汇总、损坏 JSON 与清空；存储不含 transcript/文本/音频。
- 新增 `tests/realtimeUsageV2Ui.spec.ts` **2/2**：默认关闭时 `response.done.response.usage` 不写 localStorage；开启后真实事件 token 计数只记一条、不含原话/音频、重复 responseId 及缺失 usage 不增加记录。`tests/adminObservabilityV2.spec.ts` 增本机汇总展示断言。全量结果见 [实施检查点](v2-execution-status.md)、[ADR 0072](../adr/0072-phase6-local-realtime-usage-capture.md)。

后续切片 O：上列“浏览器本地捕获”仍是默认行为；新增独立默认关闭的 `YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED`（需同时开启本切片 capture）后，仅 Node 本地会把本地新增样本的规范化 9 个 token 计数字段 POST 到 `/api/realtime/usage`，在管理员 overview 以独立、**未核验客户端自报**的 `realtimeClientUsage` 展示；它不是服务端核验、不是账单、不含 responseId/原文/音频/转写，也不写 SQLite。未同时开启 reporting 时仍不上传。见 [Realtime 客户端 usage 汇聚](v2-realtime-usage-server.md) 与 [ADR 0076](../adr/0076-phase6-realtime-client-usage-aggregation.md)。
