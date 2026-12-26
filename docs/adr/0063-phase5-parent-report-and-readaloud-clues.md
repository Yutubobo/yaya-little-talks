# ADR 0063：Phase 5 家长报告 V2 只复用既有证据展示诚实的文字线索

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 5 切片 F / 家长报告与跟读文字线索

## 背景

Phase 5 需要跟读反馈与家长学习报告，但当前没有真实发音评分/声学模型，也不应保存儿童原始音频或每句转写。已有 `LearningReport`/`EvidenceSummary` 已经提供保守规则状态、证据引用及 `speech_target` 文本重合计数；需要在不新增数据采集/模型/接口的前提下，给家长一个更易读的只读摘要，同时明确“文字重合≠发音评估≠掌握”。

## 决定

1. 新增独立默认关闭开关 `YAYA_PARENT_REPORT_V2_ENABLED`（`V2_FEATURE_FLAGS.parentReport`、`v2Features.parentReport`）；只控制家长设置中的只读面板，不要求 Tutor V2，不改 V1 `/api/talk`/Realtime 或任何服务端路由，预检/回滚手册纳入。
2. 新增 `src/lib/parentReportV2.ts#buildParentReportV2`：纯函数，输入既有 `LearningReport` 与 `EvidenceSummary`，输出有界、确定性的 `yaya-parent-report-v2` 摘要（period/statusCounts、readAloud 计数与解释、expressionClues≤5、reviewFocus≤3、nextStep 首项、parentTips≤6、evidenceIds≤80、caveats、`readOnly:true`、`writesMastery:false`、`providerCalls:0`）。不修改输入、不采集原话/音频/转写、不调用模型。
3. `readAloud` 只复述既有 `speech_target` 三分类计次并明确“不是发音/音素/声调评估”；无样本时留白且不贴“不会说”标签；其他语音不当说错、包含目标文字不等于掌握；“表达线索”仅显示既有 `productionEvidenceCount` 的成功文字重合线索。
4. 新增 `ParentReportV2Panel`，仅在 `config.v2Features.parentReport` 为真时挂载在 `SettingsSheet` 既有学习报告后；不发额外网络请求、不申请媒体权限。V1 报告、证据账本、FSRS/Mastery、长期记忆与知识库完全分开。

## 后果

- 好处：家长能看懂已有口语文字线索与下一步，同时不引入伪发音评分、不增加儿童隐私采集或 Token 成本；关闭即回到原页面，纯函数可单测/回放。
- 限制：没有声学/音素评估、原始录音回放、逐句发音反馈或真实家长验证；仍受既有证据上限与规则阈值限制，不能替代专业评估。真实多媒体/歌曲播放/跨设备同步等仍待做，不是 Phase 5 完成。
