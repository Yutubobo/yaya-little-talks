# ADR 0094：掌握后推进用直接先修元数据过滤后继，缺失时兼容旧行为

- 状态：已采纳（默认关闭的 Tutor V2 规则核心内）
- 日期：2026-12-28
- 关联：[先修推进说明](../architecture/v2.5-phase4-prerequisite-aware-mastery-progression.md)

## 背景

T06 的“已掌握后推进”只根据扁平 concepts/knowledgeStates 排序选下一目标，没有使用 ConceptGraph 已生成的先修边；因此可能跳过未掌握的先修。图先修关系是课程内容确定性命名的推荐关系，并非不可伪造的认证数据。

## 决策

1. 给 `TutorV2Concept` 增加可选有界 `prerequisiteIds`（直接先修，≤8 个/概念），客户端从 `directPrerequisiteIds(graph, conceptId)` 透传，服务端严格校验并可忽略旧客户端缺省。
2. 仅原有掌握推进分支中用直接先修过滤：每个先修须为 `likely_mastered`、掌握阈值 ≥0.85 且未到期；缺失/较弱/到期不满足。先修本身若较弱/到期仍可作为“先补先修”的候选。
3. 满足条件的候选中优先直接依赖当前已掌握目标的后继，再沿用既有状态/掌握度/到期/类型/ID 排序；无候选则原有澄清，不强行选。
4. 不新增 Flag/API 路径/DB/Schema/模型调用，不改到期复习优先、单次正确不判 mastered、Evidence/FSRS 和 V1。

## 后果

- 正面：掌握推进开始尊重课程先修，优先自然后继，并保持旧客户端兼容。
- 负面：直接先修来自客户端请求且图边标为 recommended/curriculum-derived，可能过严或过松；无 concept 级年龄过滤/真实学习效果校准，不是完整课程编排。回滚关闭既有 Tutor flag 或回退提交，无迁移。
