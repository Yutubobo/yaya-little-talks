# ADR 0028：V1.0 B3 规则考核评估、学习报告与家长学习目标

- 状态：Accepted（V1.0 收尾阶段 B3）
- 日期：2026-12-23
- 基线：`97937e6`（V1.0 B1b）；相关阻塞：`docs/release/v1.0-blockers.md` P1-6
- 范围：补 AssessmentResult / LearningReport、家长目标选择与自动化贯通 E2E；**不引入 LLM 评估/自由 Agent 协作**，不改原始证据与掌握规则。

## 背景

阶段 A 审计（P1-6）指出：
- 没有显式 `AssessmentResult`、`LearningReport`（聚合阶段表现/薄弱点/复习建议/下一步）；设置页只有进度、知识点证据状态、时间线与知识解析分段。
- `LearningGoal` 只在 `conceptGraph.ts` 纯派生，未进入 `teachingOrchestrator`/`lessonPlan`；家长无法选择“本阶段学习目标”；`objectiveId` 仅 `objective:<activityKey>`。
- 10 步主学习闭环没有贯通 E2E（进入→目标→计划→教学→证据→评估→报告→下一步→保存/备份）。

## 决策

### 1. 规则版 AssessmentResult（`src/lib/learningReport.ts`）

- `buildAssessmentResult(ledger, now, labels?)`：
  - 从 `deriveLearningEvents` → `evaluateKnowledgeStates`（`yaya-learning-policy-v1`）派生；**只读**，不写证据/KnowledgeState，不调用模型。
  - 每个有证据概念输出：`conceptId/label/status/confidence/masteryEstimate/evidenceCount/comprehensionEvidenceCount/productionEvidenceCount/transferEvidenceCount/evidenceIds/nextReviewAt/lastEvidenceAt/note`。
  - `evidenceIds` 对外统一还原为**原始证据 ID**（KnowledgeState 的派生 `le:<rawId>:<type>` 去掉前缀/类型后去重），因此同一原始选择不会因 participation/comprehension/transfer 被重复计数，能与账本/时间线证据 ID 对齐；`evidenceCount` 仍是派生学习事件计数（理解/参与等分项）。
  - `counts`：unknown/introduced/developing/likely_mastered/needs_review（unknown 恒 0，因只列有证据概念）。
  - `caveats` 固定披露：规则汇总不是医学/发展诊断、不是教师人工评估、曝光/参与不等于理解、未用真实幼儿数据校准。
- 不把 `outcome`（教学完成记录）当能力评估：评估只看证据与保守阈值。

### 2. 学习报告 LearningReport

- `buildLearningReport({ledger, sessions, nextLessonPlan?, goal?, conceptLabels?, now?, windowDays?=7})`：
  - **阶段窗口**：默认最近 7 天（入参四舍五入后 clamp 1–90 天）；`period` 含学习天数/session 次数与分钟/曝光/发声/点选/独立理解命中/转写样本/目标词命中/证据数；窗口按事件 `at` 与 session `startedAt` 过滤；窗口外旧证据不入阶段计数（但仍可参与全量知识状态/FSRS）；`activeDays` 用**本地日界**（非 UTC slice），与 App 本地日期一致。
  - `assessment`：上面的 AssessmentResult（全量保留证据）。
  - `weakPoints`：仅 `needs_review` 与 `developing`（不把 introduced/无证据贴“薄弱”标签）；needs_review 优先，再按 masteryEstimate 升序；最多 3 个；含原因、最小建议、evidenceIds、nextReviewAt。
  - `reviews`：来自 KnowledgeState.nextReviewAt（FSRS；只由 comprehension 驱动）；按到期时间最早排序取前 5；`due` 比较当前时间；`dueReviewCount` 统计**全部排期中**已到期数（不受前 5 截断影响）。
  - `nextSteps`：当前 `nextLessonPlan.steps` 前 3 步（标题/活动/理由/概念/期望证据/readiness），不新造计划；无计划时 caveat 明确说明。
  - `goal`：所选目标的 conceptIds 与其中“当前已有证据的概念”数（不推断目标已达成）。
  - `evidenceIds`：窗口内证据 ID（可追溯）；`caveats` 说明规则局限、数据边界、证据不足不贴标签。
- App `learningReport` useMemo：`now: new Date()`，**不能用挂载时 `clockNow`**（否则刚产生的证据晚于它会被窗口排除；B3 E2E 发现并修）；随证据/sessions/plan/goal 变化重算。

### 3. 家长学习目标（`src/lib/learningGoal.ts`）

- `PARENT_GOAL_STORAGE_KEY='yaya-parent-goal-v1'`；`{version:1, goalId, selectedAt}`；校验版本/goalId/时间；空/损坏无效。
- 仅保存一个目标（来自当前课程概念图 `goals`：8 个单元目标 + 4 个绘本共读目标，12 个）；`selectedAt` 记录选择时间。
- `TeachingDecisionInput` 增加 `preferredGoalId?` 与 `preferredGoalConceptIds?`：
  - `decideNextTeachingAction`：在 **needs_review → due-review → 自然顺序** 的既有优先级中，**只替换自然顺序**：在合法 pool 内先找“未完成且覆盖目标概念”的活动；找不到再回原逻辑。
  - 不越过月龄/模式边界；`preferredActivityKey`（家长选书）仍在其前；模型候选选择只从合法候选里选，服务端重验不变。
  - `lessonPlan.buildLessonPlan` 透传两字段，并把它们纳入 `planFingerprint`（目标变化产生新 planId，不伪装成旧计划）。
- UI：设置页学习报告区顶部“本阶段学习目标”下拉：自动（规则优先）+ 当前课程 goals；说明“只调整自然顺序；复习仍优先”。
- 备份：`Backup.parentGoal?` 可选；严格校验；导入写/替换并随可选受管键删除；旧备份无该字段时清除旧目标；`clearLearning` 保留目标（家长设置），`clearAllData` 随 `yaya-*` 全清。
- 切换课程/导入后若旧 goalId 不在当前概念图，自动清除，避免无效偏好。
- 目标下拉保留当前课程全部 12 个目标；适用性**按真实规则计算**（适龄活动的概念与该目标有交集才算适用；有交集但活动全部完成也不算可执行）——无适龄覆盖标“当前月龄无适用活动，暂不生效”，覆盖活动全完成标“目标相关活动已完成，暂不生效”；**不用 `goal.ageMonths` 粗判**（跨单元共享概念时，月龄外的目标仍可能优先到适龄活动，复核 probe 已证实）。报告目标说明同步并注明回退规则顺序。清除目标时若存储移除失败返回错误、不假装成功。

### 4. 设置页学习报告 UI

- 新增 `aria-label="学习报告"` 区块（在“学习进度”之后、“教学执行时间线”之前）：
  - 标题明确“阶段计数=最近 7 天；评估/薄弱点/复习建议=本机全部保留证据（非仅 7 天）”；阶段事实（近 7 天学习天数、会话、分钟、曝光/发声/独立理解命中/目标词命中）；
  - 评估汇总（4 个状态计数 + 证据引用数 + 规则策略版本）；
  - 薄弱点/待加强、复习建议（到期数）、下一步（来自当前下一课计划；`li data-activity-key` 可定位）；
  - `评估依据` details 列出原始证据 ID；固定 caveat 三条全文渲染（含窗口/全量口径与证据上限）。
  - 无证据/无薄弱/无排期/无计划均有明确空态，不伪造结论。

## 测试与验证

- `tests/learningReport.test.mjs`（3）：证据引用（原始 ID 对齐）/计数/薄弱点/复习/下一步/只读；无证据空态；家长目标自然顺序优先 + needs_review 优先 + 不越权策略 + preferredActivityKey 仍赢。
- `tests/learningGoal.test.mjs`（1）：保存/恢复/清除/损坏/空白拒绝。
- `tests/backup.test.mjs` 新增：parentGoal 随备份往返、旧备份清除旧目标、坏 parentGoal 拒绝且不改存储。
- `tests/v1LearningReport.spec.ts`（2）：
  - 种子 apple 3 次独立理解 + water 最近未命中：学习报告显示 `证据较充分 1 · 正在积累 0 · 需要再复习 1 · 已接触 1`、weakPoint water、复习 apple、下一步 meals、证据依据；
  - 选 `goal:unit-23-play`：下一步首步 activityKey 转 `unit-23-play`，`yaya-parent-goal-v1` 保存，刷新后仍保留，改回自动后恢复 meals。
  - 适用性一致性：23 月选 `goal:unit-25-dressing`（无适龄概念覆盖）→ 标注“暂不生效”且下一步不变；选 `goal:unit-25-bath`（月龄外但与适龄活动共享概念）→ 不标“暂不生效”、实际改为适龄的 meals 活动（标注与行为一致）。
- `tests/v1LearningLoop.spec.ts`（1）十步自动化 E2E：进入 → 内置课程/当前单元 → 下一课计划 3 步 → 导学（milk/water/mouth 独立完成）→ outcome completed/evidenceIds → 规则评估 `正在积累 3`/独立理解命中 3/薄弱点 3/下一步/证据引用 → 刷新后报告仍在 → 导出备份含 evidence/classroom/lessonPlanRuns。
  - 这是模拟/本机自动化 E2E，**不是真实设备/真实百炼验收**。
- 既有 v1DataSafety 清空学习记忆保留 parentGoal 断言；Node **480** pass；Playwright **115** pass（3.7m）；build 主 JS **733,282 B（733.28KB，index-DcbQpr1r.js）**；CI [run 57](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51199660828) success（`f80bb60`）。
- 真实百炼/真实设备/公网/合规未验收；P1-6 的规则版已补，但真实 LLM 评估/真实儿童校准仍未做。

## 边界/残余

- Assessment/LearningReport 是确定性规则汇总：不做语音/发音评分、不做模型评估、不做长期跨设备档案；薄弱点只覆盖 needs_review/developing，最多 3 个；reviews 只列最近 5 个（dueReviewCount 统计全部排期）；窗口只统计 7 天（可传 1–90），知识状态/FSRS 使用全部保留证据（受证据上限约束）。
- 家长目标只影响自然顺序，不是硬约束；若目标活动都完成/不适龄/不在当前模式，会回退原规则；不改变完成标准或掌握判定；`objectiveId` 仍未变成家长目标 ID（下一步可做，当前报告显示 goal 覆盖仅计数）。
- 报告没有独立持久化：每次从本机证据派生；没有导出 PDF/分享；备份只含原始证据，报告不单独入备份（可由证据重算）。
- 10 步 E2E 走的是默认目标/导学路径，不包含实时课真实音频、绘本/点读、真实模型、真机、恢复导入的完整闭环；现有其它 spec 覆盖这些片段，但不能等同真实验收。
- 真实 LLM 评估 Agent/持久化 AgentRun（C）仍待；B4/C/E/D/F 未做；P1-6 规则版不能宣称“自动化评估已校准”。

## 回滚

- 删除 `learningReport.ts`/`learningGoal.ts`、三个新测试文件、ADR；恢复 `teachingOrchestrator.ts`/`lessonPlan.ts`/`backup.ts`/`App.tsx`/`SettingsSheet.tsx`/`styles.css` 与本 ADR 相关增量；恢复 docs 计数。
- 已保存的 `yaya-parent-goal-v1` / 备份 parentGoal 在旧版本被忽略；清空全部数据仍会按 `yaya-*` 前缀删除。
