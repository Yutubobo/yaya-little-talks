# ADR 0023：A-2b-4——家长跳过当前活动（live / 导学小课堂 / 绘本引导共读）

- 状态：Accepted（App live / 导学小课堂 / 绘本引导共读 交互 + 现有 rule replan；Playwright 测试）
- 日期：2026-12-22
- 基线：`8907ef2`（live 版）；本片扩展导学/绘本引导共读
- 关联：方案“家长始终可以暂停、结束、跳过、纠正或调整学习目标”“家长手动暂停/跳过：立即服从并记录原因”；`sessionReplan.ts` 已有 `parentSkipped` 规则，D-4i 之前未接真实事件。

## 背景

`evaluateSessionReplan` 已实现 `parentSkipped` → `pause` / `pause_and_resume` / `parent_skip`（不把跳过当证据、不自动推进），但 `App` 只有暂停按钮：`SessionSignals` 没有 `parentSkipped`，实时课堂无法表达“家长跳过当前活动”。本片把该信号接入真实 UI 与 outcome：先覆盖实时课堂（A-2b-4a），再扩到导学小课堂与绘本引导共读（A-2b-4b）；自由翻读/听词点图/演示仍无跳过。

## 决策

1. `SessionSignals` 增加 `parentSkipped: boolean`；`noSessionSignals()` 默认 false；新决策/新活动/切模式/清空等既有 `setSessionSignals(noSessionSignals())` 自动清零。
2. 实时课堂（`starting || realtime.active`）在“结束”旁新增 **“跳过当前活动”** 按钮（`aria-label="跳过当前活动"`，`SkipForward` 图标，class `stop-button skip-button`）：
   - `skipLiveLesson`：设 `parentPaused=false, parentSkipped=true`、`parentSkipRef.current=true` → flush assistant → cancel pending identification → `realtime.stop()` → `stopSpeech()`；连接完成前（`!realtime.active`）也兜底 `settleActiveDecision('interrupted', '家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容')`。
   - 已 active：realtime 结束 effect 读取 **`parentSkipRef`**（不把 `parentSkipped` 放进 effect 依赖，防“跳过→立即再开始 live”时新 decision 在 starting 阶段因信号清零被误结算为 interrupted），即使全部句卡已播放也 **不标 completed**，回写 `interrupted` 且 `resultSummary='家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容'`；`planRef` / 当前 decision 保留；effect 用后清 ref。`recordTeachingDecision`（新 live/新活动）与 `pauseLiveLesson` 也清 ref/信号。
   - `pauseLiveLesson`（结束）清 `parentSkipped`（保持原 parentPaused/networkError 语义）；跳过清 `parentPaused`，确保重规划优先读 `parent_skip` 而非 `parent_pause`。
3. 会话内重规划：App `evaluateSessionReplan` 输入新增 `parentSkipped: sessionSignals.parentSkipped === true && effectiveStatus !== 'completed'`；建议显示 `data-action='pause'`、`data-strategy='pause_and_resume'`、rationale “家长已跳过当前活动：不把跳过当作学习证据，也不自动推进新内容，等待下一次规则重算。”
4. **不自动推进/不新增决策/不自动开始新活动**；跳过本身不新增 evidence；之前已产生的 evidence 仍保留在 outcome.evidenceIds/evidenceCountDelta 中（跳过不把它们抹掉，也不把“跳过”当掌握）；等待家长决定（可再次开始或切换活动）。
5. 测试：`tests/decisionOutcome.spec.ts` 新增 1 项 Playwright：startRealtime→跳按钮→按钮消失/开始按钮可见→outcome interrupted（同 decision/planRef）→resultSummary 精确包含跳过原因→跳过前后 evidence 条数不变→建议 pause/pause_and_resume/家长已跳过/不把跳过当作学习证据/等待下一次规则重算→decision 条数不增加（不自动推进）；**随后再点“开始和芽芽对话”→发 session.created/updated→“我在听”可见→新 decision 无 outcome（starting 不提前 interrupted）、无 parent_skip 文案→正常“结束”仍按暂停语义 interrupted/家长已暂停**（verifier25 阻断回归）。
6. **导学/绘本引导共读（A-2b-4b）**：
   - `GuidedLesson` 新增 `onSkip?`：模板顶部（`phase !== 'finished'`）显示“跳过当前活动”按钮（`aria-label` 同 live）；`App.skipGuidedLesson`：`parentSkipRef=false`、`parentSkipped=true/parentPaused=false`、`cancelPendingIdentification`、`stopSpeech`、`settleActiveDecision('interrupted', PARENT_SKIP_SUMMARY)`、关闭导学/清 `guidedReplanStrategy`、`realtime.setLoopPaused(false)`。不调用 `onComplete`、不推进课堂进度/新决策。
   - `GuidedBookReader` 新增 `onSkip?`；`BookReader` 新增 `onGuidedSkip?` 并**只透传给 `GuidedBookReader`**（FreeBookReader 不传）；`App.skipBookReading` **不再依赖 App 侧 `bookSession.mode`**（自由翻读→顶栏“引导共读”是 BookReader 内部 `setMode`，App 的 mode 仍可能是 free；依赖它会让该路径跳过失效——verifier26 阻断回归）：设 parentSkipped 信号、`stopSpeech`、settle interrupted、关闭 `bookSession`、`realtime.setLoopPaused(false)`。引导共读 `phase !== 'finished' && phase !== 'wrapping'` 才显示跳过；自由翻读无跳过按钮，仍走普通退出（且不在 decision 链内）。
   - 共用 `PARENT_SKIP_SUMMARY` 常量；按钮样式 `.guided-lesson-skip/.book-reader-skip`（≤560px 隐文字仍保留 aria-label）；跳过只关闭当前活动，不自动打开/推进下一活动，等待家长决定。
   - 测试再增 2 项 Playwright：导学点击跳过→lesson 关闭→outcome interrupted 同 id/planRef→精确跳过文案→决策数不变→建议 pause/pause_and_resume/家长跳过；绘本引导共读点击跳过→reader 关闭→同断言；随后打开自由翻读→“跳过当前活动”按钮 count 0（自由翻读无跳过）；**再在自由翻读顶栏点“引导共读”→跳过→reader 关闭/新 decision interrupted 同 id/精确跳过文案/parent_skip 建议**（verifier26 阻断回归）。

## 不做/边界

- **live + 导学小课堂 + 绘本引导共读**：自由翻读/听词点图/演示无跳过；导学/绘本普通退出（X/完成）仍是既有原因，不写 parentSkipped；`phase==='finished'`/wrapping 时隐藏跳过；**且本 decision 一旦产生终态 outcome（`outcomeSettled`，含“再练一次/再读一次”重启后）也隐藏跳过**——避免 outcome 仍 completed/incomplete 却再标 parent_skip 的口径冲突（incomplete→interrupted 不被允许；skip 仅适用于尚无终态的活动）；无 live repeat、无暂停锁定（暂停也只是 live 结束）。
- 无“纠正/调整学习目标”专用入口；无统一 Agent replan/`/api/teaching/replan`；无 live repeat 执行；不改变 `sessionReplan` 规则/策略注册。
- 跳过时已存在的 live 证据仍计入 outcome（不是“跳过会删除证据”）；不宣布掌握；下次新活动按既有规则重算（新决策会清信号）。
- 跳过 live 只结束实时课堂、不关闭导学/绘本/点图；导学/绘本的跳过会关闭当前导学/引导共读（自由翻读/点图/演示无此按钮）；连接中跳过/无 live activeDecision 可写时（含 live 被导学替换后）只停连接、不写 outcome，信号保留到下个新决策清零。
- 不持久化“跳过原因”独立事件，只存 outcome.resultSummary 与建议信号；无分析报表；无多设备同步；无后端/API。

## 回滚

移除 `skipLiveLesson`/`skipGuidedLesson`/`skipBookReading`、`parentSkipped` 信号/按钮/重规划输入/effect 分支、组件 `onSkip`/`onGuidedSkip` 与样式、`outcomeSettled` 隐藏逻辑；删除 3 个 Playwright 用例；`sessionReplan` 原 `parentSkipped` 规则可保留（无副作用）。回滚后 live 仍可暂停/结束，但不能跳过；导学/绘本仍只能退出/完成。

## 验证

- `tests/decisionOutcome.spec.ts` 3 个家长跳过用例（live 含跳过→重启/evidence 不变；导学；绘本引导共读+自由翻读无跳过）；全 UI 当时 **101** 项（98+3；当前树 102）。**A-2b-4d 加固**：`decisionOutcome` 在“再练一次”后、`guidedReading` 在“再读一次”后显式断言“跳过当前活动”按钮 count=0，锁住 outcomeSettled 隐藏。
- 当时 Node 463、build 主 JS 约 **709.92KB**（live 版 709.07 → 导学/绘本按钮/CSS 后 709.88 → 去掉 skipBookReading mode 守卫后 709.85 → outcomeSettled 后 709.92）；当前树 Node 467、UI 102、build 约 711.91KB；CI 见提交后 run。
