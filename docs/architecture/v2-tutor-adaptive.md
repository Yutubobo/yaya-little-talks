# Phase 5 教学策略执行与自适应难度（Tutor V2 演练回合，默认关闭）

> 2026-12-25。**Phase 5 仍未整体完成**。本切片在既有只读 `strategyV2` 建议之上，增加独立默认关闭的 `YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED`，只在受控 Tutor V2 规则回合内应用保守策略；V1 `/api/talk`、Realtime 实际回复、`guideProvider`、LearningEvidence/Mastery 与长期记忆边界未改。

## 开关与依赖

- `YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED=1/true`（`V2_FEATURE_FLAGS.strategyExecution`，`/api/config.v2Features.strategyExecution`），默认 `false`。
- 必须同时开启 `YAYA_TUTOR_V2_ENABLED` 与 `YAYA_TUTOR_STRATEGY_V2_ENABLED`；缺少任一依赖时不执行、不出现 `strategyExecution`。仅执行开关开、Tutor 未开仍是 `503 tutor_disabled`。
- 沿用既有 `POST /api/teaching/turn`，不新增路由/模型调用/持久化/依赖；只保存有界进程内会话状态（已有 ID/枚举/待答目标/尝试次数），不保存儿童原话、转写或原始音视频。

## 决策与执行

1. 先由 [`deriveTutorStrategyV2`](../../shared/tutorStrategyV2.ts) 按既有规则生成只读 `strategyV2`；它保持原样（`mode:'advisory_shadow'`），不因执行层开启而改写语义。
2. 仅当开关满足时，[`planTutorStrategyExecutionV2`](../../shared/tutorStrategyExecutionV2.ts) 基于该建议与本轮**已经产生**的规则回合，生成本轮补丁 `strategyExecution`（`mode:'executed'`）：
   - **难度只降不升**：把 `difficulty` 置为 `strategyV2.recommendedDifficulty` 与当前难度的较低者（`challenge → normal → easy` 单向）；`state.lastDifficulty` 与本轮 `turn.difficulty` 同步。运行时防御性拒绝任何高于基础的“建议”。
   - **降低支架**（`scaffold_down`）：保留 `hint` 与同一待答目标/尝试证据，改成更短的提示句（部分匹配针对“接近了再听一次”，错误针对“先听再说”）。
   - **无回应等待**（`no_answer_wait`）：保留一次重试目标，改用更短、更慢的等待提示与 `easy` 难度；不把沉默写成说错或掌握。
   - **提示后支持重试**（`supported_retry`）：本轮“提示后正确”的 `evidenceProposal` 原样保留 `supported:true / independent:false / countsAsCorrectEvidence:true`，不追认为独立正确；执行层把本轮反馈从 `encourage` 改为 `hint`，设置 `nextStep:'ask'`，重建同一目标的待答状态（attempts 加一），下一轮即使答对仍是支持性证据，若再错则进入既有温和收束。**支持性重试额度至多一次**（pending attempts 已达 2 后不再安排），下一次提示后正确回到既有 `encourage` 反馈并清空待答目标，避免无限追问。
   - **温和收束**（`gentle_pause`）：保持 `encourage`、清除待答目标、`nextStep:'review'`，用更短暂停文本，不继续加压。
   - **继续曝光 / 维持**（`exposure_continue` / `maintain`）：保持原有动作/证据；当执行后的难度为 `easy` 且是 ConceptGraph 示范时，使用更短的“先听—再说”示范；**外部资料 `explain` 不重写原文/引用**，只应用年龄阶段难度护栏。
   - **独立正确**（`independent_extension` / 适用时 `maintain`）：不自动升难度、不扩展任务，维持本轮动作、反馈文本与证据提案；只允许年龄阶段上限降低难度。
3. 执行完成后再计算 `estimatedPromptTokens`、`state.lastDifficulty`、`response.difficulty/action/responseText/translation/nextStep/expectedEvidence` 与 `decision.why`，并附加：
   - `response.strategyExecution`：`policyVersion:'yaya-tutor-strategy-execution-v2-rules-v1'`、`applied`、`changes[]`（`difficulty/action/template/supported_retry`）、建议/实际难度、原/实际动作、是否安排重试、中文理由、`providerCalls:0`、`notMastery:true`。
4. 证据边界不变：`evidenceProposal`、`masteryBefore`、`decision.retrieval`、`recentEvidenceIds` 的规则语义不被策略执行改写；仍只提案、不自动落账、不写 `mastery/masteryEstimate`。执行层没有新增模型调用，也没有把 `estimatedPromptTokens` 当 Provider Usage。

## UI 与可解释性

`TutorV2Panel` 在收到 `strategyExecution` 时把策略区标题改为“Phase 5 教学策略执行（仅本 V2 演练回合）”，并展示实际难度变化、动作变化、`changes`、是否安排支持性重试与执行层理由；仅收到 `strategyV2` 时仍显示原有只读影子说明。所有执行都只是 V2 影子/文字演练回合的响应，不替换 V1 实时回复，也不自动写 LearningEvidence/Mastery。

## 验证

- 新增 `tests/tutorStrategyExecutionV2.test.mjs` **7/7**：纯规则单向下调/不升难度、降支架与支持性重试、引用原文不被重写、三层开关默认关闭/依赖、完整错误→提示后正确→再错温和收束流程、支持性重试至多一次且连续提示后正确不追认独立、证据提案/Mastery 快照逐字段不变、零 provider 调用与原始输入不进入状态/执行元数据。
- 既有 `tests/tutorStrategyV2.test.mjs`（只读建议形状不变）、`tests/tutorV2.test.mjs`、`tests/tutorV2Evidence.test.mjs` 回归；具体汇总见 [实施检查点](v2-execution-status.md)。

## 仍未做（不要写成 Phase 5 完成）

- 未覆盖多模态活动、合法歌曲音频播放/跟唱（当前仍只是授权元数据台账）、故事/角色扮演结构化活动、跟读发音反馈、新家长学习报告。
- 未做真实教材/儿童教学效果校准；规则、难度阶段上限与支持性重试仍需真实数据评估。没有把 V2 升为实时回复主路径，没有持久化会话/跨重启恢复，也没有多用户强隔离。

## V2.5 更新（2026-12-27）

规则核心已修复连续错误等缺口（见 [规则缺口修复切片](v2.5-phase4-rule-adaptation-gaps.md)）：第二次未正确时默认（只开 `tutor`）保留目标并拆小步骤，而不是清 pending 暂停；但三层策略开关同开时，advisory `repeated_incorrect/gentle_pause` 仍由本题执行层覆盖为 `encourage` + 清 pending + `complete`，属于独立默认关闭的保守路径。策略还新增 `uncertain_transcript/confirm_repeat`：低置信 ASR 只建议澄清确认，不降难度/不判知识错误；执行层对该建议保持原提示，不把 uncertain 变成掌握或答错。既有支持性重试至多一次、提示后独立边界不变。
