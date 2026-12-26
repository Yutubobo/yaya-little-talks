# Phase 5 结构化视觉选项活动（Tutor V2，默认关闭）

> 2026-12-25（后续补齐自绘 SVG 图像，见 [视觉活动自绘图像](v2-visual-activity-art.md)）。**Phase 5 仍未整体完成**。本切片是多模态活动的第一个最小实现：提供“文字 + 安全 emoji（部分词条另带项目自绘本地 SVG）”的三选一视觉活动，不获取/保存儿童图片或音频，不播放歌曲，不调用视觉/语音/生成模型。新增独立默认关闭开关 `YAYA_ACTIVITY_V2_ENABLED`（`v2Features.activity`），且必须开启 `YAYA_TUTOR_V2_ENABLED`。

## 范围与开关

- `YAYA_ACTIVITY_V2_ENABLED=1/true`（`V2_FEATURE_FLAGS.activity`、`/api/config.v2Features.activity`），默认 `false`；仅开启活动开关而 Tutor 未开仍是 `503 tutor_disabled`。
- 不新增路由、npm 依赖、模型调用、持久化或外部媒体；沿用既有 `POST /api/teaching/turn` 与进程内存会话。只有 Tutor V2 + activity flag 同时开启时，回合才可能附加可选 `activityV2`。
- 现有 V1 图标映射抽到 [`shared/emojiMap.ts`](../../shared/emojiMap.ts) 并由 [`src/lib/emojiMap.ts`](../../src/lib/emojiMap.ts) 原路径 re-export（既有测试与点图游戏不变）。没有新增图片/音频 URL 或外部资源。

## 服务端生成（规则，零模型）

[`shared/visualActivityV2.ts`](../../shared/visualActivityV2.ts#buildVisualActivityV2) 仅消费已校验的 `context.concepts` 与 `targetConceptId`、内部 `turnId`，生成：

```jsonc
{
  "policyVersion": "yaya-tutor-visual-activity-v2-rules-v1",
  "activityId": "visual-choice:turn-...:word:apple",
  "kind": "visual_choice",
  "modality": "text+emoji+image",
  "prompt": "Find the apple!",
  "targetConceptId": "word:apple",
  "options": [
    { "optionId": "option-1", "conceptId": "word:banana", "label": "Banana", "visual": "🍌", "imagePath": "/activity-v2/banana.svg" },
    { "optionId": "option-2", "conceptId": "word:apple", "label": "Apple", "visual": "🍎", "imagePath": "/activity-v2/apple.svg" },
    { "optionId": "option-3", "conceptId": "word:cat", "label": "Cat", "visual": "🐱", "imagePath": "/activity-v2/cat.svg" }
  ],
  "audioAsset": null,
  "providerCalls": 0,
  "notMastery": true
}
```

- 仅在 `pendingNext.expectedEvidenceType === 'repeat'`、目标是 `word:` 且存在可回答待答状态时尝试附加；**`recall` / practice / review / 句子 / 闲聊 / 待答已清空时不附加**，避免把“点图识别”当作独立回忆证据。
- 目标必须能在安全 emoji 表中找到（按 `word:` 后缀，如 apple → 🍎；towel 等无合适 emoji 词不出现），且至少还有 2 个不同、适龄上下文中的 word 干扰项；不足 3 个候选、非数组/未知/错误 kind、缺目标即返回 `null` fail-closed。选项顺序由 `turnId + target` 的稳定哈希决定，重试不总是同一排列；所有字段来自校验后的概念元数据与静态 emoji 表，不含儿童原文或外部 URL。
- **不改核心回合**：回复文本、action、difficulty、证据提案、检索、状态与理由保持原规则；响应只多可选 `activityV2`。`providerCalls:0`、`notMastery:true`，不写 LearningEvidence/Mastery，不新增模型调用。

## `activity_choice` 输入与证据边界

- `TutorV2InputType` 增 `activity_choice`（请求仍只有 `{ type, text }`，UI 发送被点选的英文 label）；无 pending 的 `activity_choice` 只走澄清，不启动教学/检索/活动。
- 有 pending 时仍用既有 `evaluateAnswer` 做确定性词面评估，但视觉点选产生**独立于口语重复的 `choice` 尝试证据**：
  - `kind:'attempt'`、`evidenceType:'choice'`；命中时 `countsAsCorrectEvidence:true`，但 `independent:false`、`supported:true`、`confidence:0.45`（低于口语 repeat 的 0.55/0.72），所以不能追认为独立口语重复或掌握；
  - 未命中与既有错误尝试相同，只记 attempt，不写掌握；
  - 点选后仍只是 `evidenceProposal`，是否落账/如何派生仍由既有客户端证据适配与 LearningEvidence/FSRS 规则决定；V2 影子不会自动写。
- 既有策略执行的支持性重试通过 `state.pending.supportedRetryUsed` 显式标记限制为一次（比仅看 attempts 更可靠，可覆盖“首次点选即 supported”路径）；再次提示后正确不再循环重试。`pending` 只保存结构化目标/次数/支持重试标记，不保存选择文本或儿童原话。
- V1 `/api/talk`、Realtime 实际回复、`guideProvider`、知识库/长期记忆边界未改；活动只在家长设置的 Tutor V2 演练面板中渲染。

## UI 与可验证性

`TutorV2Panel` 只在收到 `activityV2` 时显示“视觉选择活动（文字 + emoji）”：prompt、三个 emoji+label 按钮及“不按独立口语重复计、不写 LearningEvidence/Mastery、无音频/模型调用”的边界说明。点击按钮经 App 发 `activity_choice` 到同一 Tutor V2 会话；`inputType` 显示“视觉选择”，不会伪装成语音转写。没有 activity 字段（默认关闭或条件不满足）时界面不出现该区。

- 新增 `tests/visualActivityV2.test.mjs` **6/6**：安全三选一/失败关闭/无外部 URL；默认关闭且不改变核心字段；choice 证据不标独立、点选路径支持重试不循环；只在 word repeat pending 附加、不用于 recall/句子/闲聊；无原始输入/无音频资产/无 pending 的 choice 只澄清；后续新增 7 张项目自绘本地 SVG 允许列表/文件/无脚本/无外链校验与路径断言。
- `TutorV2Panel` Playwright 用例新增“视觉选择发送独立 `activity_choice` 输入且仍显示支持性证据”；具体结果汇总见 [实施检查点](v2-execution-status.md)。

## 仍未做（不要写成 Phase 5 完成）

- 不是完整多模态：没有儿童上传/摄像头图像理解、真实音频/发音评分、歌曲播放/伴奏/演唱或新家长报告；仅有少量静态本地自绘 SVG 与 emoji UI 图标，不是教学图片素材平台。故事/角色扮演、家长文字摘要/跟读文字反馈等已由后续独立切片补齐，但仍非真实发音评分或 Phase 5 完成。
- 未做真实教材/儿童效果评估、跨重启会话持久化、多用户强隔离；所有测试为工程规则/合成烟测。普通 TTS 不能被当作唱歌或发音评估。
