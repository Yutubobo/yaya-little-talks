# Phase 5 家长报告 2.0：跟读文字线索（只读派生，默认关闭）

> 2026-12-26。**Phase 5 仍未整体完成**。本切片新增独立默认关闭开关 `YAYA_PARENT_REPORT_V2_ENABLED`（`v2Features.parentReport`），只在家长设置里展示一个**只读派生**的家长摘要：它复用既有 `LearningReport` 与 `EvidenceSummary`，把已有的 `speech_target` 文字重合计数解释成“跟读文字线索”，不读取/保存原始音频或转写、不调用模型、不新增接口/存储，也不写 LearningEvidence/FSRS/Mastery。

## 开关与边界

- `YAYA_PARENT_REPORT_V2_ENABLED=1/true`（`V2_FEATURE_FLAGS.parentReport`、`/api/config.v2Features.parentReport`），默认 `false`。关闭时不渲染面板，也不发额外请求；不要求 Tutor V2 同时开启（它只读 V1/V2 已有学习证据，不参与教学回合）。
- 只消费既有 `LearningReport`（`src/lib/learningReport.ts`）与 `EvidenceSummary`（`src/lib/evidence.ts`）；没有新模型调用（`providerCalls:0`）、没有新数据采集/上传/接口、没有新依赖/持久化。
- **跟读文字线索不是发音评估**：仅使用既有 `speech_target` 三分类（`target_phrase_heard` 包含目标文字、`partial_target` 部分匹配、`other_speech` 其他语音）的计次；不存原话/转写/音频，不评分音素/声调/发音准确度，不把文字重合当掌握，也不将“其他语音”当说错。

## 规则摘要（纯函数）

[`src/lib/parentReportV2.ts#buildParentReportV2`](../../src/lib/parentReportV2.ts) 输出 `schemaVersion:'yaya-parent-report-v2'`、`policyVersion:'yaya-parent-report-v2-rules-v1'`、`readOnly:true`、`writesMastery:false`、`providerCalls:0`：

- **period/statusCounts**：从既有报告复制本机统计（最近 N 天活动/会话/曝光/发声/独立理解命中）与保守知识状态计数；不改原报告/证据（测试用深比较确认）。
- **readAloud**：`samples`、`targetPhraseHeard`、`partialTarget`、`otherSpeech`、`hasClues`、`summary`、`caveat`。无样本时明确“没有记录不等于不会说”；有样本时逐项解释“包含目标文字/部分匹配/其他语音”，并声明“不等于发音标准或已经掌握”。
- **expressionClues**：仅取既有报告中 `productionEvidenceCount > 0` 的概念（最多 5 个），显示状态、成功文字重合表达线索数、理解/总证据数、证据 ID；明确“仅作线索，不代表发音标准或已掌握”。
- **reviewFocus**：既有 `reviews` 前 3 条（是否到期、证据数量）；**nextStep**：既有 `nextSteps[0]`（不自动执行）；**parentTips**：根据有无线索、是否部分匹配/其他语音、是否到期、是否有下一步生成最多 6 条温和建议，包含“不要求重复或跟读/不强迫”“不贴会说或不会说标签”；**evidenceIds** 去重最多 80 条，**caveats** 说明只读/无模型/无发音评估/不诊断。
- 输出不包含原始转写、原话、音频、视频、`masteryEstimate` 新写入或儿童身份字段。

## 家长面板

`ParentReportV2Panel`（仅在 `config.v2Features.parentReport` 为真时挂载于 `SettingsSheet` 的学习报告区之后）显示“跟读文字线索（不是发音评分）”计数、解释与边界、表达线索、复习关注、建议下一步、家长可以怎么做、证据依据与策略/只读/无模型边界。它不申请麦克风/摄像头，不发 Memory/Knowledge/Tutor 请求；关闭时与 V1 页面一致。

## 验证

- 新增 `tests/parentReportV2.test.mjs` **3/3**：既有三类转写计数的诚实解释、不写掌握/不改输入/无原始字段；无样本时不评判；复习关注/下一步有界与只读字段。
- 新增 `tests/parentReportV2Ui.spec.ts` **3/3**：默认关闭隐藏且无新请求；开启且有证据时展示 3 次文字线索、不是发音评分、表达线索、只读/`writesMastery:false`/`providerCalls:0`；空证据显示非评判留白。
- 具体全量 Node/Playwright 汇总见 [实施检查点](v2-execution-status.md)、[ADR 0063](../adr/0063-phase5-parent-report-and-readaloud-clues.md)。

## 仍未做

- 没有真实发音/声学/音素评分、录音回放或逐句发音反馈，也没有真实家长/儿童验收；报告仍由本机有限证据规则派生，不是诊断/能力标签。
- 真实音频/歌曲播放、跟唱、自由故事/角色扮演生成、图像多模态和跨设备报告同步仍未完成；V1 报告、学习证据/Mastery 与所有默认关闭边界未改。
