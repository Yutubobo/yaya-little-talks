# ADR 0003：Phase A-2b 第一片——可视化示范真实执行与策略预算

- 状态：Accepted（只实现支持的第一批策略；模型选择/实时执行留待下一片）
- 日期：2026-12-21
- 基线：`696645e`
- 依据：v2.0 架构方案第 5.2–5.5 节

## 背景

ADR 0002 的策略注册表和重规划引擎只给只读建议。要让“连续未达标 → 给出可视化示范”从建议变成真实教学动作，同时落实 `maxRepeats`，需要：

1. 在执行入口只对匹配的活动/结果应用策略；
2. 让导学组件真的有“示范预览”阶段且不产生理解证据；
3. 记录策略已使用次数，避免无限重试。

## 决策

1. **执行仅限已支持、已匹配的导学策略。** `openGuidedLesson` 在选择活动后读取当前 `replanAdvice`：仅当 `action=change_strategy`、`activityKey` 与新决策活动一致、且 `strategyId` 是 `show_visual_example` 或 `repeat_same_prompt` 时才应用；否则正常开始。
2. **`show_visual_example` 有真实预览阶段。** `GuidedLesson` 新增 `replanStrategyId` 与 `example` 阶段：展示本课目标词的 emoji/英文/示范句，孩子/家长点“看好了，开始练习”后才开始听辨。预览本身不调用 `onEvidence`、不写入曝光/理解/掌握证据；只有实际提示播放与点选继续走原证据通道。
3. **策略使用持久化。** 新 `src/lib/sessionReplanUsage.ts` / `yaya-replan-usage-v1`：只记录 `supported` 策略；按 `decisionId+strategyId+activityKey` 幂等；最多 60 条；30 分钟窗口内按 `strategyId` 计数。`recentReplanRepeatCounts` 作为 `evaluateSessionReplan.repeatCounts` 输入，`maxRepeats` 用完后自动落到 fallback（`show_visual_example` → `repeat_same_prompt` → 暂停）。
4. **`repeat_same_prompt` 的导学执行**是正常的再次导学（没有额外预览）；仍记录 usage，避免超过预算后继续重复。live 上的策略应用/预览不在本片。
5. 新 usage 键纳入备份可选字段 `replanUsage` 的校验、导出、事务式导入；坏策略/坏日期条目使备份校验失败并保持原数据；旧备份无该字段兼容。
6. 预览可随时退出，不产生完成/掌握；导学原有“再练一次”仍沿用当前组件轮次，不重开 run。

## 已知边界

- 本片只执行 guided 的 `show_visual_example`/`repeat_same_prompt`；live 仍只显示建议，`pause_and_resume` 仍靠家长决定，不强制锁定开始按钮。
- 模型尚未在重规划候选中选择：`modelSelectable` 仍为后续接口；没有新的 `/api/teaching/replan` 端点与服务端候选重验。
- 家长暂停/跳过/网络失败事件、`repeatCounts` 在 App 的完整接线仍部分（repeatCounts 已接 usage；parent/network 还没接）。
- usage 窗口是全局最近 30 分钟（不按每个孩子/活动分开）；当前单设备单家庭模型，Phase D 再按家庭/学生作用域收窄。
- usage 的 30 分钟窗口在已有状态刷新/再次进入时重算；若空闲跨过窗口且没有 focus/visibility 等刷新，首次点击可能沿用旧预算，下一次渲染自愈（不会绕过证据/安全边界）。
- 组件内“再练一次”不重开 decision、不追加 usage，因此不受策略预算约束；预算只约束“再次进入导学”的路径。
- 预览只显示本课目标词，不改课程顺序/难度；它不改变独立理解证据标准。

## 回滚

新增 `yaya-replan-usage-v1` 为可选键；回滚代码后不会被读取，旧备份不带字段仍可导入。`replanStrategyId`、预览阶段均为组件可选参数，删除不影响原导学行为。回滚无需删除用户数据。

## 验证

- `tests/sessionReplanUsage.test.mjs` 4 项（supported/幂等/校验、窗口/边界、60 条/清洗、load/save/损坏）。
- 浏览器新增：未达标后再次进入导学出现“先看示范”、不直接出现可点选目标、示范本身不产生 outcome；usage 记录 strategy/decision/activity；点击“看好了，开始练习”后才正常听辨。
- 备份含 replanUsage 的往返与坏策略拒绝；Node 全量 407、Playwright 89、build；独立复核后提交。
