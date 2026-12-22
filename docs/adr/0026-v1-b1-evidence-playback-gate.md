# ADR 0026：V1.0 B1a 数据正确性——证据保留优先 + 实时播放门控

- 状态：Accepted（V1.0 收尾阶段 B1a）
- 日期：2026-12-22
- 基线：`d6fa133`（V1.0 阶段 A 审计）；相关阻塞：`docs/release/v1.0-blockers.md` P1-1 / P1-2
- 范围：最小侵入修数据正确性；不改教学状态机、不引入新模型/云依赖。

## 背景

V1.0 阶段 A 审计发现两个高优先级数据正确性问题：

1. **证据 600 条截断会抹掉知识状态与 FSRS**：`evidence.ts` 不分类型 `.slice(-600)`；`KnowledgeState`/FSRS 每次从账本现算。大量 exposure 会把 comprehension/selection 等高信息事件挤掉，`likely_mastered` 降回 `introduced`、`nextReviewAt=null`（审计探针复现）。
2. **实时 exposure 未验证播放**：`response.done` 即 `onAssistantDone` → exposure/继续完成活动；但 `audio.play()` 被浏览器自动播放拦截时只弹 toast，仍记 exposure（`useRealtimeTutor.ts:853-880,942-949`；`App.tsx:716-742`）。

## 决策

### 1. 证据截断：核心学习证据优先，低信息信号独立上限

- `MAX_EVIDENCE_EVENTS = 600`（核心学习证据 selection/speech_target 上限）、`MAX_EXPOSURE_EVIDENCE_EVENTS = 200`（曝光上限）、`MAX_VOCALIZATION_EVIDENCE_EVENTS = 100`（发声参与信号上限）**分开计数**；`MAX_TOTAL_EVIDENCE_EVENTS = 900`。新追加的事件一定保留（各取最新），不会出现“返回 event 但账本丢弃”的不一致。
- 新增 `compactEvidenceEvents(events)`：
  - 核心学习证据（selection/speech_target）保留最新最多 600 条；
  - vocalization（只计参与量，不进入 KnowledgeState/FSRS）保留最新最多 100 条；不能挤掉核心学习证据；
  - exposure 保留最新最多 **200** 条；不能挤掉核心学习证据；
  - 按对象集合保留（不是按 ID Set），重复 ID 不会突破上限；输出保持原顺序；
  - 核心学习证据本身超过 600 时只能保留最新 600 条（分页/归档不在 V1.0）；曝光/发声超限丢最旧。
- 三个入口统一走它：`appendEvidence`、`migrateLegacyExposures`、`migrateEvidenceLedger`。
- 效果：追加 exposure 不再挤出 3 条独立理解；`KnowledgeState.evidenceIds`/FSRS 重放保持；`exposure` 只是接触，保留少量最新即可；`classroom` 的 `liveSentenceIds` 独立存于课堂 store，不因曝光证据截断而丢完成口径。
- 代价/说明：家长进度里的“听过/曝光次数”在超过 200 条后只反映最近 200 条曝光（接触量计数，本就不是掌握证据）；vocalization 只留最近 100 条；**若核心学习证据 >600，仍会丢最旧 selection/speech_target**——后续如需长期档案应做分页/归档，不在本轮。**备份校验同步改用 `MAX_TOTAL_EVIDENCE_EVENTS=900`**（否则导出后无法导入；已补 600 selection+200 exposure+100 vocalization 往返测试）。

### 2. 播放门控：被拦截的音频不算“已听”

- `useRealtimeTutor` 新增 `playbackBlockedRef`：
  - `audio.play()` catch → `playbackBlockedRef=true`，`onPlaybackBlocked`；
  - `audio.onplaying` → `playbackBlockedRef=false`，新增可选 `onPlaybackStarted`；
  - `stop()` 清零。
- `App` 新增 `realtimePlaybackBlockedRef`：
  - `onPlaybackBlocked` → true + 提示“**声音未播放，本次不会记为已听。请点一下“听一听”或检查设备静音开关。**”；
  - `onPlaybackStarted` / `realtime.active` 变 false / `realtime.start` 调用前 → false（新 session 不继承旧 blocked）；
  - `onAssistantDone` 若被门控：**不记卡片/句卡 exposure、不设置 `lastPlayedSentence`**（文本消息仍显示、会话回合数仍计）；不自动完成 live 活动（无 exposure 新增 → outcome 仍 interrupted、classroom 不 completed、live repeat 按钮不出现）。
- 未改变：`response.done` 仍是回合完成信号；TTS/非实时朗读、导学/绘本/点读曝光不在本门控内（它们各有播放回调/用户点击路径）；真实“听到”仍不是声学验证。
- **残余竞态（已披露）**：若 `response.done` 早于 `audio.play()` 拒绝（真实 ontrack 通常早于首响应，但不保证），该次 exposure 仍可能已记；门控不是“播放完成后才记 exposure”的严格因果。若浏览器 `autoplay` 属性在无手势时仍播放，`onplaying` 会解除门控；以实际 `play()` 拒绝/`onplaying` 为准，真机需验收。

## 测试

- `tests/learningEvidence.test.mjs` 新增：3 条独立理解（2 活动/2 天）→ `likely_mastered` + `nextReviewAt`；追加 800 条 exposure → 总≤900、exposure≤200、3 条 selection 保留、状态仍 `likely_mastered`、`nextReviewAt`/`masteryEstimate` 不变；`migrateEvidenceLedger(JSON.stringify(ledger))` 后事件 ID 与状态不变。另 700 条 vocalization → 仍保留 3 selection、vocalization≤100、状态/FSRS 不变。
- 新 `tests/v1PlaybackGate.spec.ts`（Playwright）：fake realtime + 真实 AudioContext 音频轨触发 `ontrack`；去掉 `autoplay` 属性并让 `HTMLAudioElement.play()` reject → 提示出现；完成 `/api/talk` 句卡的 `response.done` 后**等待 250ms 落盘**再断言 **live exposure=0**、最新 decision 无 outcome、classroom 非 completed、无“按建议重说”按钮；第二次沉默后策略建议为 `repeat_same_prompt` 但**仍无重说按钮**；随后派发 `playing` 解除门控，下一次 response 正常 exposure=1；结束课堂 → outcome interrupted、classroom 非 completed。
- `tests/backup.test.mjs` 新增 900 条（600 selection+200 exposure+100 vocalization）导出/导入往返。
- 回归：Node **470** pass / UI 103 pass（3.3m）；build 主 JS **712,445 B（712.45KB，index-D5xW9eKF.js）**。
- 未做/未验：真实浏览器自动播放策略、真实设备静音/耳机/音量、实际“听到”证明；P1-3/4/5/6 仍待后续阶段。

## 边界与回滚

- 不是“播放完成 = 理解”；exposure 仍只代表接触。播放成功（`play()` resolve / `onplaying`）仍不测量声音是否可闻、是否被系统静音。
- 若浏览器 `autoplay` 属性在没有用户手势下仍自动播放，可能触发 `onplaying` 使门控解除；以实际 `play()` 成功/`onplaying` 为准，真机需验收。
- 回滚：恢复 `evidence.ts` 三处 `.slice(-MAX_EVIDENCE_EVENTS)` 与删除 `MAX_EXPOSURE_EVIDENCE_EVENTS/MAX_VOCALIZATION_EVIDENCE_EVENTS/compactEvidenceEvents`；**同时回退 `backup.ts`/`backup.test.mjs` 的 `MAX_TOTAL_EVIDENCE_EVENTS` 依赖与 900 往返测试**（否则编译失败/校验不合）；回退 `App.tsx`/`useRealtimeTutor.ts`/`learningEvidence.test.mjs`/`v1PlaybackGate.spec.ts` 的本 ADR 增量。旧账本已压缩不可逆（exposure/vocalization 只是低信息信号，核心学习证据优先保留）。
- 旧备份/旧账本载入会自动按新保留策略压缩；不会补回此前已丢失的高信息事件。

## 未解决（后续 B1b）

- P1-3 清空只清物品卡/无全量删除；P1-4 全播完后跳过 classroom 已 completed；P1-5 保存失败静默/旧备份部分合并/导入时 UI 残留；P1-6 AssessmentResult/LearningReport/家长目标；P2 启动/交互/隐私文案；C Agent 规范化；E 安全；D/F 验收与发布文档。
