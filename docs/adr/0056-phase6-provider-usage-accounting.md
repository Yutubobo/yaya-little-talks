# ADR 0056：Phase 6 先以真实 Provider Usage 的本地聚合计量起步

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 6 切片 A / 成本可观测性

## 背景

Phase 3–5 的 `providerCalls`、`estimatedPromptTokens` 和剩余预算都只是本地规则/字符估算，不是供应商账单；现有前端性能面板记录的是耗时/失败，没有真实 Token 用量。没有真实 usage，就不能做成本优化/发布判断，也不能把估算误写成已测成本。直接引入持久化指标库或改变模型调用链会增加风险。

## 决定

1. 新增纯函数 `shared/providerUsage.mjs`：只从上游 OpenAI-compatible 响应中提取实际 usage 字段并验证为非负整数；缺失/非法/估算字段返回 `null`，保留缓存/推理详情（若供应商提供）。
2. `shared/tutorService.mjs` 的四个成功文本模型结果以非 HTTP body 字段 `providerUsage` 附加真实用量，不改变响应 body、校验、回退或发起调用；无 usage 的 fallback/规则路径不伪造记录。
3. `server/providerUsageLedger.mjs` 在 Node 本地进程做有界内存聚合（默认 400 样本窗口、total/byRoute、只存路由与规范化计数、不存 prompt/儿童原话/用户或会话 ID），`server/index.mjs` 在 plan/talk/chat/teaching_choice 成功后记账，且只在需要管理员认证的 `/api/admin/overview` 中附带 `providerUsage`。
4. 本切片不新增 V2 功能开关（被动观测不改变功能默认关闭状态）；不新增模型调用、发送内容或 npm 依赖。

## 后果

- 好处：开始用真实 Provider 返回的 token 计数而非估算；无原始内容留存、内存有界、失败无 usage 不造假；后续能按路由核对成本和做优化前后对比。
- 局限：只覆盖 Node 本地四个文本模型路由；serverless 与 vision/TTS/Realtime 用量、持久化/跨实例聚合、供应商账单对账、价格和延迟/显存指标仍待做，进程重启计数归零。因此不能宣称 Phase 6 或真实成本已验收。

## 后续更新

[ADR 0062](0062-phase6-serverless-provider-usage.md) 已把同一真实 usage 记录接到 serverless `functions/handler.mjs` 的四个文本路由并通过管理员 overview 暴露每进程/isolate 内存汇总；不改变本 ADR 对本地账本边界与局限的判断。vision/TTS/Realtime、跨实例持久化、真实账单/价格和延迟/GPU 仍未完成。
