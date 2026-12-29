# ADR 0096：独立派生规则优先 AnswerEvaluation，不改权威证据决策

- 状态：已采纳（默认关闭 Tutor V2 回合的可选只读响应）
- 日期：2026-12-29
- 关联：[AnswerEvaluation 合约说明](../architecture/v2.5-phase2c-answer-evaluation-contract.md)

## 背景

方案 §5.1 要求独立答案评估输出，而目前 verdict/source/feedbackAction/是否可入证据散在 evidenceProposal/evaluationV2/strategyId 中。直接重写既有规则决策风险高，因此先加一个从最终规则决策派生的只读统一对象，供调用方、审计和 UI 使用。

## 决策

1. 新增 `shared/tutorAnswerEvaluationV2.ts` 定义 `verdict/errorType/confidence/source/feedbackAction/evidenceEligible/reasonCode` 合约与确定性构建函数。
2. `runTutorV2Turn` 在决策/策略/模型 Evaluator 完成后派生 `answerEvaluationV2`，只挂在真实 attempt 与显式 opt-out 控制回合；不改证据提案、attempts、mastery、providerCalls 或 V1。
3. confidence 仅模型实际应用时取模型评估置信度，确定性规则为 null；ASR confidence 只用于 uncertain，不映射成评估置信度。
4. feedbackAction 从最终 action/strategyId 推导，evidenceEligible 仅非不确定真实 attempt 为真；opt_out/uncertain 不可入证据。
5. 本轮按用户“先开发、测试后置”要求只做类型检查与真实核心函数定点冒烟，未新增/跑全量测试；测试计划写入说明文档。

## 后果

- 正面：统一可读评估对象、明确 opt-out/uncertain 边界，UI 可只读展示，不改变教学与写入语义。
- 负面/待验证：reasonCode 复用 strategyId、feedbackAction 是启发式映射；尚未有正式自动化断言/真实数据校准。回滚关闭既有 Tutor flag 或回退提交，无迁移。
