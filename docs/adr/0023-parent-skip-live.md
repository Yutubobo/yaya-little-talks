# ADR 0023：A-2b-4a——家长跳过实时活动（parentSkipped 信号接线）

- 状态：Accepted（App live 交互 + 现有 rule replan；Playwright 测试）
- 日期：2026-12-22
- 基线：`293f629`
- 关联：方案“家长始终可以暂停、结束、跳过、纠正或调整学习目标”“家长手动暂停/跳过：立即服从并记录原因”；`sessionReplan.ts` 已有 `parentSkipped` 规则，D-4i 之前未接真实事件。

## 背景

`evaluateSessionReplan` 已实现 `parentSkipped` → `pause` / `pause_and_resume` / `parent_skip`（不把跳过当证据、不自动推进），但 `App` 只有暂停按钮：`SessionSignals` 没有 `parentSkipped`，实时课堂无法表达“家长跳过当前活动”。本片把该信号接入真实 UI 与 outcome，仅覆盖实时课堂。

## 决策

1. `SessionSignals` 增加 `parentSkipped: boolean`；`noSessionSignals()` 默认 false；新决策/新活动/切模式/清空等既有 `setSessionSignals(noSessionSignals())` 自动清零。
2. 实时课堂（`starting || realtime.active`）在“结束”旁新增 **“跳过当前活动”** 按钮（`aria-label="跳过当前活动"`，`SkipForward` 图标，class `stop-button skip-button`）：
   - `skipLiveLesson`：设 `parentPaused=false, parentSkipped=true`、`parentSkipRef.current=true` → flush assistant → cancel pending identification → `realtime.stop()` → `stopSpeech()`；连接完成前（`!realtime.active`）也兜底 `settleActiveDecision('interrupted', '家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容')`。
   - 已 active：realtime 结束 effect 读取 **`parentSkipRef`**（不把 `parentSkipped` 放进 effect 依赖，防“跳过→立即再开始 live”时新 decision 在 starting 阶段因信号清零被误结算为 interrupted），即使全部句卡已播放也 **不标 completed**，回写 `interrupted` 且 `resultSummary='家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容'`；`planRef` / 当前 decision 保留；effect 用后清 ref。`recordTeachingDecision`（新 live/新活动）与 `pauseLiveLesson` 也清 ref/信号。
   - `pauseLiveLesson`（结束）清 `parentSkipped`（保持原 parentPaused/networkError 语义）；跳过清 `parentPaused`，确保重规划优先读 `parent_skip` 而非 `parent_pause`。
3. 会话内重规划：App `evaluateSessionReplan` 输入新增 `parentSkipped: sessionSignals.parentSkipped === true && effectiveStatus !== 'completed'`；建议显示 `data-action='pause'`、`data-strategy='pause_and_resume'`、rationale “家长已跳过当前活动：不把跳过当作学习证据，也不自动推进新内容，等待下一次规则重算。”
4. **不自动推进/不新增决策/不自动开始新活动**；跳过本身不新增 evidence；之前已产生的 evidence 仍保留在 outcome.evidenceIds/evidenceCountDelta 中（跳过不把它们抹掉，也不把“跳过”当掌握）；等待家长决定（可再次开始或切换活动）。
5. 测试：`tests/decisionOutcome.spec.ts` 新增 1 项 Playwright：startRealtime→跳按钮→按钮消失/开始按钮可见→outcome interrupted（同 decision/planRef）→resultSummary 精确包含跳过原因→跳过前后 evidence 条数不变→建议 pause/pause_and_resume/家长已跳过/不把跳过当作学习证据/等待下一次规则重算→decision 条数不增加（不自动推进）；**随后再点“开始和芽芽对话”→发 session.created/updated→“我在听”可见→新 decision 无 outcome（starting 不提前 interrupted）、无 parent_skip 文案→正常“结束”仍按暂停语义 interrupted/家长已暂停**（verifier25 阻断回归）。

## 不做/边界

- **仅 live 实时课堂**：导学小课堂/绘本共读退出仍是 interrupted（`closeGuidedLesson`/`closeBook` 的既有原因），未接 parentSkipped/无“跳过当前活动”按钮；听词点图/演示/自由翻读无跳过；暂停也只是 live 结束（无强制锁开始/暂停锁）。
- 无“纠正/调整学习目标”专用入口；无统一 Agent replan/`/api/teaching/replan`；无 live repeat 执行；不改变 `sessionReplan` 规则/策略注册。
- 跳过时已存在的 live 证据仍计入 outcome（不是“跳过会删除证据”）；不宣布掌握；下次新活动按既有规则重算（新决策会清信号）。
- 跳过只结束实时课堂，不关闭导学/绘本/点图（那些界面无此按钮）；连接中跳过/无 live activeDecision 可写时（含 live 被导学替换后）只停连接、不写 outcome，信号保留到下个新决策清零。
- 不持久化“跳过原因”独立事件，只存 outcome.resultSummary 与建议信号；无分析报表；无多设备同步；无后端/API。

## 回滚

移除 `skipLiveLesson`、`parentSkipped` 信号/按钮/重规划输入/effect 分支；删除该 Playwright 用例；`sessionReplan` 原 `parentSkipped` 规则可保留（无副作用）。回滚后 live 仍可暂停/结束，但不能跳过。

## 验证

- `tests/decisionOutcome.spec.ts` 新用例（Playwright，1.4s 本机，含跳过→重启）；全 UI 99 项（98+1）。
- Node 463 不变；build 主 JS 约 **709.07KB**（约 +0.91KB，SkipForward/信号/按钮）；CI 见提交后 run。
