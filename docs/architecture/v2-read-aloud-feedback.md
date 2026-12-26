# Phase 5 切片 H：跟读文字反馈（只做文字重合提示，不是发音评分，默认关闭）

> 2026-12-26。**Phase 5 仍未整体完成。** 新增独立默认关闭开关 `YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED`（`v2Features.readAloudFeedback`），须同时开启 `YAYA_TUTOR_V2_ENABLED`。只在 Tutor V2 的 `voice_transcript`（实时转写）repeat 作答回合附加结构化 `readAloudV2` 文字反馈卡；不做发音/声学评估、不保存音频或原话、不调用模型、不改证据/动作/难度或写 Mastery。

## 规则与边界

- [`shared/readAloudFeedbackV2.ts#deriveReadAloudFeedbackV2`](../../shared/readAloudFeedbackV2.ts) 是纯函数：仅当 `inputType==='voice_transcript'`、`evidenceType==='repeat'` 且本轮已有 `attempt` `outcome` 为 `correct|partial|incorrect` 时返回 `readAloudV2`：
  - `correct` → `match:'target_heard'`、label `转写包含目标文字`，说明只代表文字重合，不是发音/音素/声调评分，不等于掌握；
  - `partial` → `match:'partial_heard'`、label `转写只匹配部分目标`，说明可能说对一部分或受识别影响，不当作说错；
  - `incorrect` → `match:'not_matched'`、label `本轮转写未匹配目标`，说明可能是未说/声音小/识别偏差，不当作说错或不会。
- 输出固定 `policyVersion:'yaya-read-aloud-feedback-v2-rules-v1'`、`mode:'text_match_only'`、`pronunciationScored:false`、`audioStored:false`、`transcriptEchoed:false`、`providerCalls:0`、`notMastery:true`；不包含本轮原话、转写、音频或模型响应正文。
- 仅附加可选字段：`evidenceProposal`、`action`、`responseText`、`difficulty`、`state` 与原有 `why` 不变（测试通过去掉 `readAloudV2` 后逐字段比较）。文字输入、视觉选择 `activity_choice`、recall 练习/复习、chat/teach/曝光均不附加；`voice_transcript` 的非 repeat 证据（如 choice/recall）也不附加。
- 默认关闭时响应/UI 与旧版一致；仅开启 `readAloudFeedback` 而未开 Tutor 仍 `503 tutor_disabled`。无新路由/依赖/模型调用/持久化；V1 `/api/talk`、Realtime 实际回复、长期记忆/知识库/LearningEvidence/Mastery 未改。

## 家长面板展示

`TutorV2Panel` 仅在 `turn.readAloudV2` 存在时显示 `tutor-v2-read-aloud` 只读卡：“跟读文字反馈（不是发音评分）”、label、message，以及“仅根据语音转写与目标文字重合：不评分发音/音素/声调，不回显或保存原始转写/音频，不写 LearningEvidence/Mastery，不调用模型（provider 调用 0）”。文字练习/非 voice 回合不显示；不新增请求、音频元素或音频播放。

## 验证

- 新增 `tests/readAloudFeedbackV2.test.mjs` **3/3**：三种文字匹配反馈/不可评测条件返回 null/边界字段；默认关闭/依赖 Tutor/去掉反馈字段后核心逐字段一致；correct/incorrect voice/typed/视觉/recall/chat 分支、无原话/音频字段与隐私边界。
- `tests/tutorV2Ui.spec.ts` **7/7**：既有实时转写 shadow 用例新增 `tutor-v2-read-aloud` 文案/边界断言，并在文字输入后确认该卡消失；其余面板回归通过。全量结果见 [实施检查点](v2-execution-status.md)、[ADR 0069](../adr/0069-phase5-read-aloud-feedback.md)。

## 仍未做

- 没有真实发音/声学/音素/声调评分、录音回放或专业评估；文字重合不能证明发音正确或掌握，仍可能受 ASR 误识别影响。没有真实儿童/家长验收，也不是完整多模态或 Phase 5 完成；真实音频/歌曲播放/跟唱与真实图像多模态仍待做。
