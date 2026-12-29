# ADR 0100：Memory 语义 embedding 的真实用法按独立 route 记入既有 Provider Usage

- 状态：已采纳（既有默认关闭 Memory Semantic 试点内的被动可观测性）
- 日期：2026-12-29
- 关联：[Memory 语义 usage 记账说明](../architecture/v2.5-phase4-memory-semantic-usage-accounting.md)

## 背景

语义召回此前只计 `providerCalls` 次数，没有把上游 embedding 的 token usage 记入 Provider Usage 账本，管理员无法看到该外部调用的真实用量。

## 决策

1. 新增 embedding 专用 usage 规范化：接受 `total_tokens` 与可选一致的 input/prompt tokens；嵌入无输出，completion 缺省为 total-prompt（通常 0），不估算、非法返回 null。
2. `createBailianEmbedder` 增可选 `onUsage` 回调，成功 JSON 响应有合法 usage 才调用，回调错误隔离、向量返回不变。
3. Node 只在语义 embedder configured 时通过回调记入既有账本新路由 `memory_semantic`；无新 Flag/API/DB schema/模型调用；账本只存 token 计数。
4. 按用户优先级测试后置，本轮只做语法检查与真实模块内联冒烟；正式断言待补。

## 后果

- 正面：管理员可见语义召回真实 token 用量，随既有内存/SQLite 账本聚合，不泄漏内容。
- 负面：仅是上游自报 token、非账单/价格；未接 serverless/真实 live；正式测试待补。回滚关闭语义 flag 或回退提交，无迁移。
