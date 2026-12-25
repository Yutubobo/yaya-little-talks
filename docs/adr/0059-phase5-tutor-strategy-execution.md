# ADR 0059：Phase 5 以独立默认关闭的执行层应用保守策略与难度

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 5 切片 C / Tutor V2 策略执行与自适应难度

## 背景

Phase 5 的只读 `strategyV2` 已能从结构化证据给出错误类型、下一步策略与建议难度，但刻意不改本轮动作、难度、提示或状态。Phase 5 的方向是让规则建议变成可验证的受控执行，同时保留 V1 实时回复、LearningEvidence/Mastery、长期记忆与默认关闭边界；直接让建议自动替换动作或提高难度会把尚未经真实教学验证的启发式写得像掌握结论。

## 决定

1. 新增独立默认关闭开关 `YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED`（`V2_FEATURE_FLAGS.strategyExecution`），且必须同时开启 Tutor V2 与 `YAYA_TUTOR_STRATEGY_V2_ENABLED`；缺少依赖时保持只读建议或完全关闭，不报错到主链路。`/api/config.v2Features` 只读暴露该值，回滚手册/本地预检纳入。
2. 保留 `strategyV2` 作为原建议对象不变；新增纯函数 `planTutorStrategyExecutionV2` 与 `TutorStrategyExecutionV2Info`，在已评估的 V2 规则回合上应用保守补丁并输出 `strategyExecution`（`mode:'executed'`、`changes`、理由、`providerCalls:0`、`notMastery:true`）。
3. 执行约束：难度只允许降低/维持（含既有年龄阶段上限），不因单次独立正确升难度；首次错误/部分/无回应改用更短的 hint 提示并保留同一待答目标；提示后正确只安排一次**仍按 supported 记录**的重试（待答尝试已达 2 后不再安排，避免无限追问），不追认独立正确；连续两轮未正确维持温和收束且清除待答目标；外部资料 `explain` 不重写引用原文。
4. 执行发生在同一 `runTutorV2Turn`、同一进程内存会话内，再计算预算/状态/响应。`evidenceProposal`、`masteryBefore`、检索语义与 `recentEvidenceIds` 不被改写，不新增模型调用、不写 Mastery、不保存儿童原话/转写/音视频。
5. `TutorV2Panel` 仅在收到 `strategyExecution` 时显示执行结果与理由；V1 `/api/talk`、Realtime、`guideProvider`、长期记忆和所有其他 V2 能力边界保持不变。默认关闭时响应与之前逐字段一致。

## 后果

- 好处：建议层可审计地变成实际 V2 回合难度/提示/动作变化，仍可逐条规则回归、解释和回退；没有额外模型成本或新数据持久化，也不改变权威证据。
- 代价/边界：只在 Tutor V2 影子/受控演练回合生效，不是 V1 实时回复、不是跨重启持久化会话；规则阈值和年龄上限仍需真实教材/儿童数据校准。Phase 5 其它能力（多模态活动、歌曲音频播放/跟唱、故事/角色扮演、跟读反馈、新家长报告）尚未完成，不能据此宣称 Phase 5 完成。
