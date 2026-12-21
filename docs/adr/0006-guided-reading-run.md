# ADR 0006：Phase A-3——绘本引导共读接入 decision → plan → run → outcome → evidence

- 状态：Accepted（覆盖 guided_reading；独立听词点图仍是非课程活动工具）
- 日期：2026-12-21
- 基线：`eba3990`
- 依据：v2.0 架构方案第 5.1、5.3、5.5 节；此前 A-1 只覆盖实时课/听词点图

## 背景

绘本引导共读已有完整 UI、任务状态与 `guided_reading` 证据，但之前只更新课堂进度，没有 TeachingDecision、LessonPlan 步骤、Run 时间线或 outcome，因此家长时间线看不到这条课堂路径。听词点图导学（guided_words）与实时课（live_dialogue）已在 A-1 接入；A-3 把第三种课程活动类型 cover 齐。

## 决策

1. **`preferredActivityKey`**：`TeachingDecisionInput` 新增可选字段；`decideNextTeachingAction` 在时间边界之后、`requestedMode` 池内优先选定该活动。**这是家长选书的显式顺序例外**：若选定活动覆盖待复习/到期概念，改用 `review-needs`/`review-due` 策略并给出对应复习步骤；若其他待复习/到期概念未被选定活动覆盖，计划 completionCriteria 不再写 must-first，而是明确“家长已选定先进行…”并保留未覆盖概念待后续/下一次优先，不视为已复习。无效 key、模式不匹配或不在适龄池 → 回规则顺序；候选仍只在模式池内。`buildLessonPlan` 透传并纳入 planId 指纹，使选定绘本成为计划第 1 步且选书不同不会复用 planId。
2. **进入即建决策**：
   - 从设置打开引导共读：`openBook` 在渲染 GuidedBookReader **之前**调用 `beginGuidedReading`；
   - 自由翻读中点击“引导共读”：`BookReader.onGuidedStart` 在切到 guided 前调用 App `beginGuidedReading`；
   - `beginGuidedReading` 用 `requestedMode: guided_reading` + `preferredActivityKey` 生成 decision 与单次计划，`recordTeachingDecision(..., 'guided_reading')`（rule-only，不调用模型），`rememberLessonPlan`，`beginLessonPlanRunStep`；随后 guided_reading 证据的 `evidenceIdsAtStart` 即已建立，可完整归入 outcome。
3. **退出/切换如实收束**：
   - 切到自由翻读：`BookReader.onGuidedExit` → `settleActiveDecision('interrupted', '切换到自由翻读，未完成本次共读任务')`；
   - 点退出绘本/关闭：`closeBook` → `settleActiveDecision('interrupted', '退出绘本共读，未完成本次共读任务')`；
   - 完成后切自由/自动关闭：outcome 已 completed、active 已清理，不会降级；自由翻读不创建 decision，也不把 free_reading 曝光算进 outcome。
4. **完成语义不冒充掌握**：自然共读沿用既有课堂语义，走完全部共读任务 `summary.finished` 即活动 `completed` 并调用 `completeClassroomActivity`（既有 1/3 独立也完成课堂活动）；resultSummary 如实写 `共读任务全部走完（3 个）：独立找对 1 / 3 个；提示/揭示后 …；活动完成不等于全部独立掌握`，不把“走完 3 个任务”说成“走完 1/3”。步骤 criteria 对自然 guided-reading 明确“完成标准=走完全部共读任务；独立证据另计（0 独立也算走完活动但不等于理解达标）”；但若该步是 `review-needs`/`review-due`/`review-all-experienced` 复习步骤且 0 独立理解证据，则 outcome 如实 `incomplete`、不完成课堂进度、保持待复习。outcome 的 `evidenceIds` 只含本次新增 guided_reading 事件；提示后的命中仍按原 `independent/supported/revealed` 记录。
5. **Run/Plan 行为复用 A-1**：第一步即绘本步骤，`planRef.order=1`；完成后该 step completed、run 在无后续步骤时 completed；若计划含后续步骤，按 A-1 将下一步置 ready（不自动开始）。切自由/退出时 run 变 paused、step interrupted。
6. 不改既有 `guided_words`/`live_dialogue` 候选逻辑；`preferredActivityKey` 只在调用方显式传入时生效。独立听词点图（`POINT_GAME_POOL`）不是课程活动，仍不进 decision/plan/run；如未来要纳入需新的课程包活动建模，避免伪造 concept/plan。
7. **进入失败不偷偷放行**：`openBook` 先按年龄过滤绘本活动；若 `beginGuidedReading` 返回 null（无适龄/模式池/可执行 decision），打开自由翻读并 toast 说明；自由翻读中 `onGuidedStart` 返回 false 时 BookReader 不切到引导。避免“无 decision 却照记 guided_reading 证据/完成”。

## 当前边界

- 独立听词点图仍是练习工具：不创建 TeachingDecision/outcome/run；其曝光与尝试仍写入 learning profile，证据链仅用于 guided_reading/guided_words/live。
- 绘本“再读一次”不新开 decision/outcome（同一组件内重读）；只有关闭后再进入或切回引导才创建新 attempt。需要逐次尝试审计时留待后续。
- 绘本完成不要求全部独立（沿用既有课堂完成）；摘要明确写出独立/提示数量。不要把 outcome completed 当作掌握证明。
- 引导共读使用规则直出（rule-only），不调用模型；绘本活动是家长选定，不是模型选择。
- 关闭后立即自由翻读或系统自动关闭（4s）不会丢 outcome；若浏览器崩溃/刷新，沿用既有离开页面收束路径，尚未专门为绘本写刷新回归用例。
- `preferredActivityKey` 不绕过年龄/模式/合法性；未选书时仍按原规则先复习。家长明确选书是显式顺序例外：覆盖的复习概念按 review 记录，未覆盖的明确保留待复习；不声称 must-first，也不把活动完成当掌握。无 needs_review/due 时不额外输出家长例外 criteria（避免噪音）。
- 年龄不符或无法建立 decision（如 <23 月、导入包限龄）时，`openBook` 会 toast 并改为自由翻读；自由翻读中 `onGuidedStart` 返回 false 不切换到引导，不会无 decision 记录 guided 证据。

## 回滚

无新存储键/路由。新增 `preferredActivityKey` 为可选输入；`BookReader` 回调可选；`recordTeachingDecision` 的 kind 扩联合类型。回滚代码恢复此前行为；现有 decision/run/plan 记录仍可读，旧备份兼容（无 schema 变更）。

## 验证

- `tests/guidedReadingBinding.test.mjs` 3 项：preferred 优先/无效回退/不跨模式；选定绘本成计划第一步、planRef 绑定、候选不越池；preferred + needs_review 同书/异书、criteria 不自相矛盾、planId 指纹含选书。
- `tests/guidedReadingOutcome.test.mjs` 1 项：自然共读 0 独立仍 completed 但摘要明确“不等于全部独立掌握”；review-needs/due/all-experienced 0 独立 → incomplete 保持待复习；1 独立 → completed。
- 浏览器 `guidedReading.spec.ts`：原 2 用例扩展——引导开始即有 decision/plan/run；完成 outcome/evidenceIds/run completed；自由翻读无 decision；新增第 3 用例切自由翻读→再进入→退出，interrupted 与 run step 一致。
- Node 415、Playwright 93、build 663KB；独立复核后按发现补齐。
