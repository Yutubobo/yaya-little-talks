# ADR 0086：V2.5 Phase 4 模型 Evaluator feedbackAction/errorType 确定性教学动作映射（默认关闭）

> 状态：已采纳（2026-12-27）。范围：仅既有默认关闭的模型兜底 Evaluator 被应用时的反馈层；无新 flag/路由/迁移/依赖/模型调用。

## 背景

ADR 0084 的模型 Evaluator 只消费 verdict，`feedbackAction` 与 `errorType` 仅记录；V2.5 §10 需要按错因调整下一步教学动作（提示、示范、降低难度、拆解、复习）。如继续忽略这两字段，模型复核无法影响教学策略；把自由文本输出直接用又违反规则优先、安全校验和成本约束。

## 决策

1. 仅当 `evaluationV2.applied===true` 且 outcome 为 `incorrect`/`partial` 时，按固定枚举 `feedbackAction` 映射到 `answer-evaluator-{demonstrate,simplify,hint,retry,review}`；未知/`praise` 不覆盖规则分支，仅记录。
2. 复用既有 `buildScaffoldStep` 处理 `simplify`（可产生小块 `terms` 并更新 pending 可接受词）；`demonstrate/hint/retry/review` 使用固定双语模板；`errorType` 的 7 类映射到固定错因反馈句（misconception/recall_failure/procedure_error/language_confusion/pronunciation/incomplete/off_topic）。
3. 不修改 evidenceProposal outcome/独立/支持标志，不写 mastery；`attempts` 仍按原规则分支增加，pending 保留；模型 correct 仍 supported 非独立。后置 `strategyV2/strategyExecution` 可选层不变。
4. 仅 model-applied 时生效；fallback/low_confidence/not_configured/取消/超时等 metadata 永不被用于动作改写。无新模型调用/费用；不新增 UI、flag、schema。
5. 新增 2 项核心测试，更新说明/ADR 0086、README、检查点、预检清单。

## 未被采用的替代方案

- 让模型直接输出下一动作或长反馈并据此执行：放开输出面/注入面，难验证且可能越过规则；不采用。
- 只记 errorType 不做动作映射：错因分类没有教学闭环；不采用。
- 为每个 feedbackAction 建 flag：只会在既有 evaluator 默认关闭试点内膨胀组合；不采用，回滚用 evaluator flag 或代码提交即可。
- 把 `praise` 强行用于错误答案：语义不一致；不采用，保持规则分支。

## 后果与边界

- 模型复核的错因/建议现在能影响下一教学动作（示范/拆步/提示/重试/复习及对应文案），仍只产生规则证据提案；无额外模型调用。
- 反馈是确定性模板而非自适应生成，效果未用真实儿童/教师数据校准；错误类型可能误判，`review` 不清 pending 是保守语义；完整教学动作准确率、真实教材/Provider/设备验收仍未完成，不宣称 Phase 4/V2.5 完成。
- 回滚设 `YAYA_TUTOR_EVALUATOR_V2_ENABLED=0` 并重启或回退提交；无数据迁移/删除；关闭 Tutor flag 回 V1。
