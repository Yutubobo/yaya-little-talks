# ADR 0061：Phase 5 用默认关闭的原创脚本状态机验证故事/角色扮演

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 5 切片 E / 原创故事与情景角色扮演

## 背景

Phase 5 需要故事与角色扮演，但真实自由生成会增加模型调用、适龄内容和版权风险；当前也没有真实教材/儿童验证。Tutor V2 已有的规则状态机、结构化 action、进程内有界会话和家长面板适合先承载一个可审计、可回退、默认关闭的原创分支剧本切片，并保持 V1 `/api/talk`/Realtime 与证据/Mastery 边界不变。

## 决定

1. 新增独立默认关闭开关 `YAYA_NARRATIVE_V2_ENABLED`（`V2_FEATURE_FLAGS.narrative`、`v2Features.narrative`），必须同时开启 Tutor V2；不新增路由/依赖/模型调用/持久化/媒体。`/api/config` 自动暴露只读 flag，预检/回滚手册同步。
2. 新增 `shared/narrativeV2.ts`：两个项目自编原创短剧本（`story:little-seed` 3 步、`roleplay:bakery` 3 步且有两条点单分支），纯函数、稳定 DAG 深度校验、`detectNarrativeKind`、`startNarrativeV2`、`advanceNarrativeV2`、`getNarrativeV2`。元数据只含 ID/枚举/原创文本/选项，`audioAsset:null`、`providerCalls:0`、`notMastery:true`，不读取也不保存儿童原话/音视频。
3. 新增 `narrative_choice` 输入类型；状态只保存 `{narrativeId, kind, stepId}`。有效选项推进，结束清空并显示结尾；无效选项保留步骤重问且不回显输入；无活动或开关关闭只澄清；无关回合取消叙事指针。故事/角色扮演回合不产生 evidenceProposal/masteryBefore，不检索，不把曝光/选择当掌握。
4. `TutorV2Panel` 仅在响应含 `narrativeV2` 时显示原创故事/角色扮演卡片与选项，点击发送 `narrative_choice` 到同一 V2 会话；仅作为 Tutor V2 影子/演练入口，不改 V1、`guideProvider`、知识库/记忆。

## 后果

- 好处：以零模型成本、零媒体/版权新增面验证“分支选择→下一步→结束”的叙事闭环，状态有界、可解释、可测试、可回滚；默认关闭时原行为完全保留。
- 代价/局限：只有两个固定原创工程脚本，无自由生成、语音表演、动画/音效、故事库/家长编辑、真实教学效果或跨重启持久化；不是完整 Phase 5 多媒态/语言学习平台。
