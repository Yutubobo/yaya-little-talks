# ADR 0069：Phase 5 跟读反馈仅做保守的语音转写文字重合提示

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 5 切片 H / Tutor V2 跟读文字反馈

## 背景

已有家长报告 2.0 能汇总 `speech_target` 文字线索，但 Tutor V2 的实时转写 repeat 作答回合本身没有单独、可解释的跟读反馈卡。当前没有真实发音/声学模型，且不能保存儿童语音或每句转写；直接把文字命中称为“发音正确”或写入 Mastery 会误导家长、污染证据边界。

## 决定

1. 新增独立默认关闭开关 `YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED`（`V2_FEATURE_FLAGS.readAloudFeedback`、`v2Features.readAloudFeedback`），须同时开启 Tutor V2；关闭/仅开本开关未开 Tutor 的行为与既有默认/503 边界一致。预检/回滚手册纳入。
2. 新增纯函数 `shared/readAloudFeedbackV2.ts#deriveReadAloudFeedbackV2`：只对 `inputType:'voice_transcript'` 且 `evidenceType:'repeat'` 的既有 attempt 生成 `readAloudV2`（target_heard / partial_heard / not_matched），文案明确文字重合不是发音/音素/声调评分、不等于掌握，缺失/其他语音/非命中不应当作说错或不会。固定 `pronunciationScored:false`、`audioStored:false`、`transcriptEchoed:false`、`providerCalls:0`、`notMastery:true`，不包含原话/音频。
3. `runTutorV2Turn` 在既有证据/核心结果确定后仅附加可选 `readAloudV2`，不改 action/responseText/difficulty/evidenceProposal/state/why；文字输入、activity_choice、recall、chat/teach/曝光不附加。`TutorV2Panel` 仅在字段存在时显示只读反馈卡与边界，不新增请求/媒体/模型/存储；V1 `/api/talk`/Realtime 与知识库/长期记忆/Mastery 边界不变。

## 后果

- 好处：实时转写 repeat 尝试有即时、可解释且不冒称发音评估的反馈；与家长报告口径一致，默认关闭、无额外模型成本、可回滚。
- 限制：只是 ASR 文字重合计次，不能评估发音、声调或流利度，可能受识别误差影响；不是真实跟读评分/多模态活动或 Phase 5 完成，仍需真实教材/用户与专业语音评估。
