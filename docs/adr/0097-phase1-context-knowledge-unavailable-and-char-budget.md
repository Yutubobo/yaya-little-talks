# ADR 0097：Context Bundle 显式标记知识不可用并以统一字符预算优先保留引用

- 状态：已采纳（既有默认关闭 Tutor V2 Context Bundle 的 additive 字段/选项）
- 日期：2026-12-29
- 关联：[Context 可用性与预算说明](../architecture/v2.5-phase1-context-availability-budget.md)

## 背景

Context Bundle 已有单项数量/字符上限与粗略 token 估算，但只有原始 retrieval.reason、没有明确的 `knowledgeUnavailable`；也没有统一总字符预算及优先级截断，选项不能直接调小预算验证最小必要上下文。

## 决策

1. 明确派生 `knowledgeUnavailable`（仅服务失败/能力关闭为 true），供生成摘要、trace、面板只读消费；无命中不算不可用。
2. 新增默认 1260 的统一内容字符预算（与现有上限等价，默认兼容）、实际使用字符及 `truncatedByTotalBudget`，builder/service options 可调小，硬上限 4096。
3. Knowledge/引用先于 Memory 分配；最后一条按剩余字符截短但保留完整 citation 元数据；Memory/Knowledge 仍各自独立限额。
4. 生成摘要/提示与 trace 透传可用性，无新 Flag/API/DB/模型调用；测试按用户新优先级后置，只做 tsc + builder 定点冒烟。

## 后果

- 正面：显式降级可审计、上下文预算可调可测、引用稳定性更清晰，默认行为不变。
- 负面：仍只是事后汇总器/字符估算，不是完整 Context Builder；预算默认未校准；正式测试待补。回滚关闭 Tutor flag 或回退提交，无迁移。
