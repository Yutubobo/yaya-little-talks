# Phase 5 教学策略最小切片：错误类型与自适应难度建议（只读影子）

> 2026-12-25。**Phase 5 尚未整体完成**；本轮只交付默认关闭、纯规则、可解释的建议层。`YAYA_TUTOR_STRATEGY_V2_ENABLED=1/true` 且 `YAYA_TUTOR_V2_ENABLED` 同时开启时才在 Tutor V2 响应里附加 `strategyV2`；所有 V2 开关默认关闭，V1 `/api/talk` 与 Realtime 实际回复不变。

## 本切片做了什么

- 新增纯函数 [`shared/tutorStrategyV2.ts`](../../shared/tutorStrategyV2.ts)：`deriveTutorStrategyV2(input)` 只消费 Tutor V2 已有的结构化 `evidenceProposal`、本轮 `difficulty`、语言回合类型、年龄阶段（可选）与尝试次数；**不调用模型、不读原始音频/转写、不写 LearningEvidence/Mastery**。
- 输出仍是 `advisory_shadow`（只读建议）：
  - `errorType`：`not_an_answer / exposure_only / correct_independent / correct_supported / partial_response / incorrect_response / no_response / repeated_incorrect`；
  - `nextStrategy`：`maintain / exposure_continue / scaffold_down / supported_retry / no_answer_wait / gentle_pause / independent_extension`；
  - `baseDifficulty`（既有规则难度，原样保留）、`recommendedDifficulty`、`difficultyAdjusted`、中文 `rationale[]`、`providerCalls:0`、`notMastery:true`、`policyVersion:'yaya-tutor-strategy-v2-rules-v1'`。
- **保守规则**：
  - 曝光/示范只标 `exposure_only`，不算答对，不升难度。
  - 首次错/部分匹配/无回应：建议降至 `easy` 支架并给温和重试/等待；连续两轮未正确：建议 `gentle_pause`（与既有核心的温和收束一致）。
  - 提示后正确不视为独立，建议 `easy` 支架后稍后重试；**单次独立正确也不自动升难度**，最多把“可待后续规则再评估拓展”作为建议；不修改既有状态或 Mastery。
  - 年龄阶段采用产品既有 23–25/25–30/30–36 月边界给建议难度设上限（`<25 easy`、`<30 normal`、其余 `challenge`）；这是产品启发式护栏，**不是能力诊断或发育评估**。
- `runTutorV2Turn` 在既有规则结果组装完成后，仅当 `options.strategyV2===true` 才附加 `response.strategyV2`；不会改动 `action`、`responseText`、`translation`、`difficulty`、`evidenceProposal`、`decision`、`state` 或原有 `why`。新增的 `TutorV2TurnResponse.strategyV2` 是可选字段，未开启时响应形状与 Phase 3/4 一致。
- `server/tutorV2Service.mjs` 从独立环境变量读取此开关；`shared/featureFlags.mjs` 的 V2 flags 增 `strategy: YAYA_TUTOR_STRATEGY_V2_ENABLED`（默认 `false`）；仅 strategy 开而 Tutor 未开时仍是 `503 tutor_disabled`。`/api/config` 的 `v2Features.strategy` 只读反映它。
- `TutorV2Panel` 在响应含 `strategyV2` 时显示只读“Phase 5 教学策略建议（只读影子）”：错误类型、建议难度 vs 本轮基础难度、下一步建议、理由与 `providerCalls`；明确标注不改本轮动作/难度/台词、不写掌握。默认关闭或没有该字段时界面不出现此区。

## 重要边界（不要把建议当执行/完成）

- 本轮是**教学策略建议层**，不替换规则核心，也不把 `recommendedDifficulty` 写回 `turn.difficulty` 或 `state.lastDifficulty`；真正的策略执行、自适应难度变更、提示模板切换与动作选择留待后续切片单独评估。`providerCalls=0`，没有新增每轮模型调用；不新增持久化，也不增加原始话术采集。
- 只按既有结构化规则/证据建议，不是已验证的个别化教学效果；年龄阶段上限与错误标签需真实教学/家长标注校准。没有真实儿童数据评测、没有多模态活动、歌曲库/授权记录、故事/角色扮演、跟读发音反馈或新的家长报告；这些仍是 Phase 5 未做项。
- 未改 V1 `/api/talk`、Realtime 主回复、ConceptGraph、LearningEvidence/FSRS 或 V1 本地备份；未改知识库/长期记忆默认关闭边界。

## 验证

- 新增 `tests/tutorStrategyV2.test.mjs` **5/5**：错误类型/建议难度/年龄上限/不自动升难度/无回应与连续失败分支；单独开关默认关闭与 Tutor 关闭 fail-closed；开关开启前后核心 turn（动作、台词、既有难度、证据提案、decision）逐字段一致；建议层不含原始输入且 `providerCalls=0`/`notMastery=true`。
- 既有 `tutorV2` **13/13**、`tutorV2Evidence` **4/4**、`v2Contracts` **5/5** 回归；`tests/tutorV2Ui.spec.ts` **3/3** 回归并新增策略建议面板断言。完整回归统计见 [实施检查点](v2-execution-status.md)。

## 复现/后续

```powershell
$env:YAYA_TUTOR_V2_ENABLED = '1'
$env:YAYA_TUTOR_STRATEGY_V2_ENABLED = '1'
# 通过 POST /api/teaching/turn 走影子/文字演练，或看家长设置的 Tutor V2 面板
```

下一步（未在本次完成）：把建议层接入可验证的策略执行（与规则核心、学习证据、家长可见解释一致），再做多模态活动、合法歌曲库/授权记录、故事/角色扮演与跟读反馈；每片保持默认关闭、规则优先、无未授权音频/歌词与无额外模型调用。

## 后续切片 C（已补，不改变本片只读结论）

独立的默认关闭开关 `YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED` 及执行层已落地，详见 [教学策略执行与自适应难度](v2-tutor-adaptive.md) 与 [ADR 0059](../adr/0059-phase5-tutor-strategy-execution.md)。只有同时开启 Tutor V2、本片的 `strategy` 与执行开关，才会在 V2 演练回合内实际应用保守策略；本片单独开启仍完全只读。Phase 5 其余多模态/歌曲音频/角色扮演/跟读反馈/家长报告仍未完成。
