# ADR 0099：Trace 保留真实检索 generation/服务耗时与只读评估 verdict

- 状态：已采纳（默认关闭 Tutor V2 的 additive 只读字段）
- 日期：2026-12-29
- 关联：[检索来源代与 Trace 说明](../architecture/v2.5-phase6-retrieval-provenance-trace.md)

## 背景

既有 trace 的 retrievalId 是 turnId 派生 ID，不能冒充真实知识 generation；决策只保留本地包装耗时；AnswerEvaluation 也没有进入 trace。方案 Phase 6 希望可追溯真实链路，而 Knowledge 服务已经返回 generationId 与 latencyMs。

## 决策

1. 只在成功且字段合法的检索响应中保留 `generationId`（≤160、无控制字符）与 `serviceLatencyMs`（有限 0–600000）到 `TutorV2RetrievalInfo`；不推断、不估算。
2. 在只读 `traceV2` 增 `retrievalGenerationId`、`retrievalServiceLatencyMs`、`answerEvaluationVerdict`；既有 IDs/providerCalls/无原话边界不变。
3. 面板显示已有真实字段；无新 Flag/API/DB/schema/模型调用。按用户优先级测试后置，只做 tsc 与真实核心冒烟。

## 后果

- 正面：真实检索代与来源耗时可直接审计，评估 verdict 可关联到回合，同时保持无内容泄漏。
- 负面：仅为服务自报可观测字段，不是完整追踪/账单/质量证明；未加正式自动化。回滚关 Tutor 或回退提交，无迁移。
