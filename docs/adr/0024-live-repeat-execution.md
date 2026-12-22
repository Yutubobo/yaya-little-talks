# ADR 0024：A-2b-4c——实时课 `repeat_same_prompt` 真实执行（按建议重说上一次句卡）

- 状态：Accepted（App live 交互 + 现有 rule replan/usage；Playwright 测试）
- 日期：2026-12-22
- 基线：`2888aa0`
- 前置：ADR 0023（家长跳过）、A-2a/A-2b-2 重规划建议与 usage 预算；此前 `live` 只显示建议，未真实执行任何策略（`repeat_same_prompt` 也没有记录 usage/自动执行）。

## 背景

`evaluateSessionReplan` 在 live 连续沉默/talk 失败且轻量预算可用时给出 `change_strategy` / `repeat_same_prompt` 建议，但“实时课仍只显示建议、不执行”，家长只能自行再点或再说。A-2b-4c 增加一个**需家长明确点击**的“按建议重说上一次句卡”按钮：通过现有实时朗读通道真实重说同一句，记录 `repeat_same_prompt` usage 预算与 live exposure，但不产生独立掌握/完成/新决策。

## 决策

1. **`useRealtimeTutor.speakText` 扩展**（`RealtimeSpeechOptions`）：仍接受旧的 `learningCardId: string`，也可传 `{ learningCardId?, sentenceId?, translation? }`；透传 runtime 的同名 playback options，使 `onAssistantDone` 带 `sentenceId` → App `lastPlayedSentence`（ref+state）更新并走既有 `finishSentenceExposure`（curriculum exposure + live exposure evidence）。
2. **App 状态/入口**：
   - 新状态 `lastPlayedSentence`（live 每次 Assistant playback 带 sentenceId 时更新；`startLive` 重置）与 `liveRepeatDecisionId`（新决策 `recordTeachingDecision` 清 null）。
   - 仅当 **当前 active decision 是 live**（`activeDecisionRef.current.kind==='live_dialogue'`）+ `realtime.active` + `replanAdvice.strategyId==='repeat_same_prompt'` + **`advice.activityKey === active.activityKey === liveActivityRef.current.key`** + `lastPlayedSentence` 存在 + `liveRepeatDecisionId===null` 时，在 `下一步策略建议` 区域显示按钮 **“按建议重说上一次句卡”**（含 `只重听「<en>」这一句…` 说明）。**进入导学/绘本时 realtime 仍 active（loop 仅 paused），但 active decision 已变；必须靠 active.kind/activityKey 作用域隐藏按钮，不能拿旧 live 句卡执行 guided 的 repeat_same_prompt 建议**。
   - 该资格判定抽为 `src/lib/liveRepeat.ts` 的纯函数 `canRepeatLiveSentence`，渲染（`liveRepeatReady`）与 `repeatSuggestedSentence` 共用；Node 单测 `tests/liveRepeatPolicy.test.mjs` 覆盖 guided/绘本/无 active/activityKey 不一致/非 repeat 策略/已用等拒绝分支（A-2b-4d 回归加固）。
   - `repeatSuggestedSentence`：
     1. 再校验 active.kind==='live_dialogue'、active.activityKey===liveActivityRef.key===advice.activityKey、未用过；guard ref 防双击。
     2. 调 `realtime.speakText(last.en, { sentenceId: last.id, translation: last.zh })` 真实重说；返回 false → toast，**不消耗 usage、不隐藏按钮**。
     3. 成功后 `recordReplanUsage({strategyId:'repeat_same_prompt', activityKey, decisionId: activeDecision.id, selection:{mode:'rule-only',candidateIds:['c1'],chosenCandidateId:'c1'}})` → 写 `yaya-replan-usage-v1`；`setLiveRepeatDecisionId(active.id)` 隐藏按钮。
   - 同一 decision **最多一次**（即使策略 maxRepeats >1）；新 decision 会清 `liveRepeatDecisionId`/guard，但 **usage 是 30 分钟全局窗口**：若本窗口已用过 `repeat_same_prompt`，新 live 的建议会因预算耗尽变 pause，需待预算窗口过期/策略可用时按钮才会重新出现（不是新活动立即重置预算）。重说走同一实时朗读通道（`conversation.item.create` + `response.create`，由 runtime 逐字朗读），完成后按 `sentenceId` 记录 exposure；`outcome`/decision 不新增、不完成、不宣布掌握。
3. **建议/预算**：使用后 `recentReplanRepeatCounts` 立即计入 1 → 下一次 `evaluateSessionReplan` 重算；若沉默预算耗尽会转为 pause/silence_budget_exhausted（按钮消失）。不改 `sessionReplan`/策略注册表/候选规则。
4. **不做/边界**：
   - **仅 live 的 `repeat_same_prompt`**；`shorten_sentence`、二选一、家长协助等 planned 策略仍不执行；live pause/其他建议仍只显示；导学/绘本执行路径不变。
   - **作用域**：导学/绘本打开时 live 连接仍 active（`setLoopPaused(true)`），旧 live 的 lastPlayedSentence/connection 仍在；此时 guided 的 `repeat_same_prompt` 建议**不得**显示 live 按钮或执行旧 live 句卡（verifier28 阻断已修）；导学关闭后 active decision 清空，按钮也随之隐藏。新一轮 live/新决策重新可用。
   - **每 decision 仅一次**（非 `maxRepeats` 次），避免按钮变成无限重播；无“重播历史/手动再听”入口；不新增手动重说 API。**usage 预算 30 分钟全局**：新 decision 清内存 state/guard，但不会清预算；窗口内已用过 repeat_same_prompt 时新 live 建议可能直接 pause，按钮不出现。
   - 重说是通过 runtime `speakText` 发送英文文本让实时模型逐字朗读（不是本地 PCM/原音频回放）；依赖模型逐字朗读行为；不保证音色/节奏与原句完全一致。
   - 没有 `sentenceId` 的 response（如开场/非计划内容）不会产生按钮；重说后 `lastPlayedSentence` 更新为重说的那句。
   - `liveRepeatDecisionId` 仅内存状态（刷新丢失）；usage 已写 localStorage，故刷新后按钮也不会因 usage 预算而乱用（本次实现不依赖刷新）；刷新/结束会结束会话。
   - 不新增 outcome/decision/evidence 类型；重说只加 exposure（听过），不算独立理解/掌握；不改变完成标准/课堂进度。
   - 失败路径：speakText 返回 false → 不消耗预算；`recordReplanUsage` 返回 null（store 损坏）时本次语音已发出但无 usage，会隐藏按钮；无服务端审计。
   - 仍无真实百炼/真机验证；测试使用 mock `/api/talk` + 假时钟 + 真实 App 状态。

## 回滚

移除按钮/`repeatSuggestedSentence`/`liveRepeatDecisionId`/`lastPlayedSentence` state、`RealtimeSpeechOptions` 扩展（可保留旧 `speakText(text, learningCardId)`）、相关 CSS 与 `tests/liveRepeat.spec.ts`。保留 `sessionReplan`/usage 规则；live 回到“只显示建议”。无迁移/后端变更。

## 验证

- `tests/liveRepeat.spec.ts` 1 项 Playwright（102 项 UI）：假时钟 + mock `/api/plan`/`/api/talk`（两句；第 3 次 talk 换第二句）→ 开场 talk → 等待 4s recast（silences1）→ 等 response.create 后回包 → 再等 4s（silences2）→ 等 response.create 后回包 → 建议 `repeat_same_prompt`/按钮可见（只重听第二句）→ 点击 → 实时事件新增最后一句 `conversation.item.create`（重说真实发出）→ 按钮消失 → usage 有 repeat_same_prompt+decisionId+activityKey → 完成重说 response 后 live exposure 增加且 `targetId=第二句` → outcome 仍未完成/同一 decision → 不再显示按钮。
- Node 467（D-4i +1 EXPORT_SCOPE_CHANGED + liveRepeatPolicy +1；D-4h 2 + D-4k 2）；build 主 JS 约 711.91KB；全 UI 102（101+1）。独立复核 verifier28 发现阻断：**引导/绘本激活后 realtime 仍 active，guided 的 repeat_same_prompt 建议会显示 live 按钮并重说旧 live 句卡（预算/证据串活动）** → 已要求按钮渲染与 handler 同时满足 `activeDecisionRef.kind==='live_dialogue'`、`active.activityKey===liveActivityRef.key===advice.activityKey`、live repeat 未用，并抽 `canRepeatLiveSentence` 纯守卫+单测；构建后 liveRepeat 用例通过。
