# Phase 5 原创故事与情景角色扮演（Tutor V2，默认关闭）

> 2026-12-25。**Phase 5 仍未整体完成**。本切片新增独立默认关闭开关 `YAYA_NARRATIVE_V2_ENABLED`（`v2Features.narrative`），且必须开启 `YAYA_TUTOR_V2_ENABLED`；只提供项目自编原创短剧本与结构化分支选择，不调用模型、不检索教材、不播放音频、不保存儿童原话/音视频，也不写 LearningEvidence/Mastery。

## 开关与边界

- `YAYA_NARRATIVE_V2_ENABLED=1/true`（`V2_FEATURE_FLAGS.narrative`、`/api/config.v2Features.narrative`），默认 `false`；仅开 narrative 且 Tutor 未开仍是 `503 tutor_disabled`。
- 不新增路由、npm 依赖、模型调用、持久化或外部媒体；沿用 `POST /api/teaching/turn` 与进程内有界会话。只有 Tutor V2 + narrative 同时开启时才可能附加 `narrativeV2`。
- 两个短剧本为 **项目自编原创工程脚本**（不是外部绘本/商业 IP，也不代表真实课程验收）：
  - 原创故事 `story:little-seed`《The Little Seed》：3 步，浇水/唱歌 → 长出叶子 → 微笑/挥手 → 小花结尾。
  - 情景角色扮演 `roleplay:bakery`《At the Bakery》：3 步，进店点单（苹果/面包两条不同分支）→ 致谢/分享 → 礼貌告别。
- 每个选择带 `choiceId/label/translation`；纯函数 [`shared/narrativeV2.ts`](../../shared/narrativeV2.ts) 校验 DAG 步数/深度、分支引用与完成态，`NARRATIVE_V2_SCRIPTS` 是唯一内容源；文本不包含外部 URL/音频地址。`audioAsset:null`、`providerCalls:0`、`notMastery:true`。

## 状态机与输入

- `detectNarrativeKind(text)` 识别现有闲聊中的故事/角色扮演请求；仅 narrative 开启时才覆盖原模板。角色扮演请求的 `action` 为 `roleplay`，故事为 `story`。
- 响应可选 `narrativeV2`：
  - `policyVersion:'yaya-tutor-narrative-v2-rules-v1'`、`narrativeId`、`kind`、`title`、`stepId`、`stepNumber/totalSteps`、`text/translation`、`choices[]`、`completed`、`audioAsset:null`、`providerCalls:0`、`notMastery:true`。
  - `TutorV2SessionState.narrative` 仅保存 `{ narrativeId, kind, stepId }`（ID/枚举，不保存儿童原话、选择文本、转写或媒体）；完成后/无关新回合清除该指针，进程重启不恢复。
- 新增 `TutorV2InputType` 的 `narrative_choice`，文本是选项 ID（不是自由回答）。有效选项推进到下一个 `nextStepId`，`completed:true` 时清空待推进指针并返回结尾文本；无效选项保留当前步骤并重问，不猜测、不回显原话；没有活动叙事或 narrative 关闭时只走澄清，不启动/推进故事。
- 故事/角色扮演回合不产生 `evidenceProposal`/`masteryBefore`，不把选择或故事曝光当掌握证据；不检索教材；若与其他开关同时开启仍不改变证据语义。V1 `/api/talk`、Realtime、`guideProvider`、知识库/长期记忆边界未改。

## UI 与可验证性

`TutorV2Panel` 仅在收到 `narrativeV2` 时显示“原创故事/情景角色扮演 · 标题”、第 N/M 步、选项按钮与“内置原创分支剧本”边界；按钮经 App 发送 `narrative_choice`（同一 V2 会话），`inputType` 显示“叙事选择”；结尾没有选项时显示结束提示。默认关闭或无 `narrativeV2` 时界面不出现该区。

- 新增 `tests/narrativeV2.test.mjs` **5/5**：原创 DAG/两分支/完成态/无效输入安全；narrative 默认关闭且关闭时保留原 V1/V2 模板、narrative_choice 无活动只澄清；故事完整循环无证据/掌握；角色扮演分支不同且无关回合取消状态；无效选择不回显原始输入或推进。
- `TutorV2Panel` Playwright 新增“原创故事 narrativeV2 选择走同一 V2 会话且不声称掌握”的用例；具体测试汇总见 [实施检查点](v2-execution-status.md)。

## 仍未做

- 不是完整故事生成/角色扮演：没有自由生成、语音表演、配乐/音效、真实图片/动画、跨重启持久化或家长故事库；不能把原创工程脚本当真实课程效果或儿童长期兴趣验证。
- 歌曲音频播放/跟唱、真实跟读发音反馈、新家长报告、真实多模态图像/音频活动仍未完成；本切片不改变 V2 影子定位或 V1 主链路。
