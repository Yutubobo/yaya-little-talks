# ADR 0089：V2.5 Phase 6 Tutor V2 内容无关 Trace 关联 ID（无新 flag）

> 状态：已采纳（2026-12-27）。范围：Tutor V2 服务响应中的只读派生 `traceV2`；无新 flag/env/路由/schema/依赖/模型调用。

## 背景

V2.5 §13 要求关联 request→session→turn→plan→retrieval→model→evaluation→evidence 并脱敏 learner。当前分散字段缺少统一稳定关联，不利于定位与回归；完整 Trace 平台/成本/时延系统仍未建设。本轮补最小、低成本、确定性的内容无关 ID 链。

## 决策

1. 新增 `shared/tutorTraceV2.ts` 纯函数 `buildTutorTraceV2`：从已校验 turnId/sessionId/strategyId/evidenceProposal.id/generationV2/evaluationV2/contextBundleV2 派生稳定 ID；`policyVersion:'yaya-tutor-trace-v2-v1'`。
2. `learnerRef` 为 FNV-1a 双 32-bit 16 hex 展示伪名，明确非认证凭据；不包含 raw learnerId、raw child input、prompt、音频、片段/记忆正文、密钥。`containsRawInput:false`。modelCallIds 只在真实 providerCalls>0 时输出；retrievalId 仅在尝试检索时输出；evaluationId 仅在 evaluationV2 存在时输出；requestId 默认 turnId。
3. 服务在生成/评估/Context Bundle 完成后附 `traceV2`，位于完成回合响应中；不新增存储/外部导出/下游调用/代价。既有响应字段保持。
4. 新增 2 个测试（纯 Builder；真实服务一致性与无敏感原文），更新说明/ADR 0089/README/检查点/预检文档清单。无新 flag/env/迁移。

## 未采用替代方案

- 直接存原始 learnerId 或输入到 trace：隐私与最小化原则；不采用。
- 引入 OpenTelemetry/外部追踪后端/UI：当前本地默认关闭试点且无远程运维，新增依赖/存储/配置超出本轮；不采用。
- 独立 HTTP requestId 中间件/网关：会改变请求路径/错误边界，且本轮无需；先以 turnId 派生 requestId，后续独立切片再接。

## 后果与边界

- 排查与测试可从一个响应直接定位 plan/retrieval/model/evaluation/evidence，无额外模型调用或敏感内容；适合离线回归与本地诊断。
- 不是完整 Trace/监控：无时序、成本聚合、导出、采样、告警、GPU/语音/客户端、真实 Provider 或 CI 生产验收；FNV 伪名不是强匿名化；requestId 不是独立网关关联。仍非 Phase 6/V2.5 完成。
- 回滚：无 flag/schema/数据，关闭既有 Tutor V2 并重启或回退提交；已完成响应中的可选 traceV2 被旧代码忽略，不改 Evidence/FSRS/Memory。
