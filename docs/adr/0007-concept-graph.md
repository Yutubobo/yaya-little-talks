# ADR 0007：Phase B-1——统一概念模型、先修关系与学习目标映射

- 状态：Accepted（纯派生层；尚未接入课堂调度/知识分析 UI）
- 日期：2026-12-21
- 基线：`72ed934`
- 依据：v2.0 架构方案第 6 章（多 Agent）、8.1（知识点解析中心）、Phase B 任务 1–3

## 背景

课程已有三类概念：`word:<optionId>`、`sentence:<sentenceId>`、`reading:<bookSlug>:<pageIndex>`，证据账本、`KnowledgeState`、TeachingDecision、LessonPlan 与 Run 都直接引用这些 ID。Phase B 需要 `Concept` / `ConceptRelation` / `ConceptSource`，增加先修关系和学习目标映射，且不能破坏这些历史数据。

## 决策

1. **统一概念 ID 规范 v1**：保留现有三种带前缀的规范 ID（`word:` / `sentence:` / `reading:`）作为统一概念主键；不重写证据、知识状态、决策、计划或 run 存储。`Concept.legacyIds` 记录旧数据可能出现的非规范别名（裸 optionId、sentenceId、`bookSlug:pageIndex`）；`resolveConceptId` 只解析规范 ID 或**唯一**别名，歧义/未知返回 null，不猜。`normalizeConceptIds` 可迁移调用方传入的 ID 列表（去重、返回 unresolved 与是否 changed），不改存储。
2. 新增 `src/lib/conceptGraph.ts`：
   - `Concept`：conceptId、kind、title、labels（en/zh 如有）、legacyIds、`sourceRefs`、version（年龄范围在 `LearningGoal.ageMonths` 上）。
   - `ConceptSourceRef` 与 v2.0 Agent `sourceRefs` 同形：`{documentId, chunkId, page?, quoteHash}`；当前来源全部是课程包 `course:<id>@<revision>`，chunkId 为活动 key（共读为 `activityKey:prompt-N`），page 为绘本页 1-based，quoteHash 为确定性 FNV-1a 文本哈希。
   - `ConceptRelation`：relationId、from→to、type（`prerequisite` / `related` / `part_of` / `contrasts_with`）、strength（required/recommended）、rationale、provenance（当前均 `curriculum_derived`）、sourceRefs、version。**prerequisite 的 from 是先备，to 是依赖方**。
   - `LearningGoal`：每个课程单元一个 `goal:<unitId>`，含标题、conceptIds、activityKeys、ageMonths 与来源；`conceptsForGoal` / `goalsForConcept` 双向查询。
3. **确定性生成 `buildConceptGraph(course)`**（不调用模型、不写存储、不改掌握状态）：
   - 概念与来源从 `flattenCourseActivities` + `conceptsForActivityRef` 实际活动生成；无证据/无来源不凭空造概念。
   - 先修边：句子文本包含目标词 → word→sentence；共读页**题干/正确选项**包含目标词 → word→reading（**干扰项不参与先修**）；同绘本页按 **pageIndex 升序** → 前页→后页（反序不会倒置，同页不连）；均为 `recommended`、`curriculum_derived`，全部 rationale 明确写“非研究验证”。
   - 关联边：同一主题单元的词汇两两 `related`（非先后、非 prerequisite）。
   - 当前内置包得到 77 个概念（18 word / 48 sentence / 11 reading）、44 条关系（23 prerequisite / 21 related）、12 个单元书目标，完整覆盖所有概念；word→reading 先修只剩 `word:water → reading:bathtub-safari:2` 一条（题干/正确项真实出现）。目标来源只取**本单元活动**的 chunk；共享词（book/water/ball/toy/door）不再把别的单元来源带进目标；关系来源合并两端全部来源/每次出现来源，不只取首来源。
4. **校验**：`validateConceptGraph` 检查类型/版本、概念 ID 唯一、来源非空与格式、关系端点存在且不自连、关系 ID 唯一、targets 引用、目标引用及 **prerequisite 无环**（Kahn）；坏图返回 errors，不静默当成先修链。`conceptTopologicalOrder` 有环返回 null；`prerequisitesOf` 去重并依赖优先，默认传递闭包、支持 direct-only。
5. 本片只交付可为后续 Knowledge Analyst / Voice Script Agent / 家长知识地图复用的**纯派生层**：当前不参与 `decideNextTeachingAction`、LessonPlan、重规划或掌握计算，也没有新增 UI/API/存储键。

## 当前边界

- 先修/关联是**课程文本的启发式派生**（英文整词匹配、同页顺序、同单元词汇），不是认知发展或教学实验验证的因果顺序；provenance 与 rationale 明确标记。没有 concept 难度、易错点、掌握先修门控。
- 只做英文词汇到句子/共读页的匹配；中文、同义词、词形变化、图片语义未纳入。没有先修关系时返回空，不伪造。
- 同一 sentenceId/共读页跨活动复用时，概念 title/labels 取首次出现，但先修匹配与来源按每次出现分别处理并合并 relation 来源；不假设课程包内 ID 全局唯一或 prompt 页序递增。`buildConceptGraph` 仍是对课程包内容的确定性派生，调用方应 `validateConceptGraph`（先修环/来源等）后再使用。
- 概念图是即时构建而非持久化/可编辑；导入课程包后随包重新构建。未与 Phase C 教材文档/页码/向量 chunk 关联（sourceRefs 形状已对齐，Phase C 接入）。
- 尚未实现 `KnowledgeAnalysis` / `VoiceScript` / `AgentRun`、Prompt Version、家长知识解析界面或 Agent 端点；这是 B-2 起的工作。
- legacy 解析只支持 v1 已知别名（裸 optionId/sentenceId/`bookSlug:pageIndex`）；同一个别名若指向多个概念（歧义）不解析。未对历史存储做一次性重写（因此不会破坏旧数据）。

## 回滚

无新存储键、备份字段、路由或 UI 改动；删除/停用纯模块与测试即可。现有概念 ID 契约不变，历史数据无需迁移或回滚。

## 验证

- `tests/conceptGraph.test.mjs` 6 项：确定性/规模/来源/无环；先修与 related 边方向/拓扑/多跳传递/干扰项不产生先修；legacy 解析与规范化；学习目标覆盖与**来源归属**互查；坏图（缺来源/未知端点/自连/重复/坏 kind/目标未知/先修环/重复先修边/坏年龄）拒绝；导入包反序 pageIndex 仍按页序且无环。
- Node 421、Playwright 93、build 663KB；独立复核后按发现修复来源错配、干扰项先修与统计/文档。
