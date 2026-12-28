# ADR 0095：Memory 召回只在生成层可消费的合格回合发生

- 状态：已采纳（既有默认关闭 Flag 组合内）
- 日期：2026-12-28
- 关联：[Memory 召回门控说明](../architecture/v2.5-phase1-planner-gated-memory-recall.md)

## 背景

`attachMemory` 原来在所有未显式关闭 Memory 的 Tutor 回合召回，而唯一实际使用召回内容的是 `tutorGenerative` 对 `teach + demonstrate|explain` 的改写请求。其他回合召回既无教学收益，也会把与当前学习无关的输入送入记忆查询；语义试点开启时还可能产生外部 embedding 调用。

## 决策

1. 仅在 `context.memory.enabled !== false` 且 `tutorGenerative` Flag 开启且 `isTutorGenerativeEligible(response)` 时调用 `recallSemantic`/`recall`；否则 `requested:false`、`reason:'not_needed_turn'`、空 items、零 providerCalls、清空 `state.memoryIds`，Bundle 不放 Memory。
2. 候选提取独立于召回：只要 Memory 未被本轮显式关闭，仍从结构化 Evidence Proposal 产生候选；不存原话。
3. 扩展只读响应枚举并加面板标签，不新增 Flag/API/DB/Schema/模型调用逻辑。
4. 若未来规则核心也要消费 Memory，须显式扩展 Planner 需要判定，不直接回退为逐回合召回。

## 后果

- 正面：减少无关查询与潜在外部调用，符合最小必要上下文；手动 Memory API 不变。
- 负面：只开 Memory + Tutor、不开生成层时不再通过 Tutor 自动展示召回；这是有意边界。未做真实 Provider/隐私审计/质量评估。回滚关闭生成 flag 或回退提交，无迁移。
