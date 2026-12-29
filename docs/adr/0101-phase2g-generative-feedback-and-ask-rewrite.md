# ADR 0101：生成式表达层扩展到提问与纠错反馈，并用 AnswerEvaluation 约束极性

- 状态：已采纳（既有默认关闭 `tutorGenerative` 表达式层内）
- 日期：2026-12-29
- 关联：[生成式提问与纠错反馈说明](../architecture/v2.5-phase2g-generative-feedback-and-asking.md)

## 背景

Context Bundle 与独立 AnswerEvaluation 已稳定；方案 §9 推荐生成层输入 TeachingPlan+ContextBundle+AnswerEvaluation，允许自然语言示范、提问表达。原生成层只适用于 teach demonstrate/explain，无法润色 `teach ask` 或纠错反馈。

## 决策

1. `isTutorGenerativeEligible` 扩展：teach ask；answer 且 verdict=incorrect/partially_correct 且 action=hint/demonstrate/ask。其余不生成。
2. 生成 payload 带 `answerEvaluation` 只读摘要；系统提示保留 verdict/反馈极性。严格 JSON 校验新增 expectedVerdict 门，错误/部分正确禁止相反极性/过度表扬，失败回退规则文案。
3. Memory 召回不改用扩展资格，仍用 `isTutorMemoryRecallEligible` 仅 teach demonstrate/explain，避免扩大上下文暴露；生成层最多一次调用、只改文本/翻译、证据/状态不变。
4. 升 policy/prompt 版本至 v2；无新 Flag/API/DB/模型调用。按用户优先级测试后置，只做 tsc/真实冒烟/原有两个定向测试。

## 后果

- 正面：提问与纠错反馈可用受限自然语言表达，生成输入包含评估结论，极性 gate 提供保守回退。
- 负面/待验证：正则极性 gate 不能覆盖所有语义或语言，正式测试待补；无真实模型质量/儿童效果验收。回滚关闭既有 generative flag 或回退提交，无迁移。
