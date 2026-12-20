# 对照《芽芽AI自主教学系统升级工程实施方案》v1.0 的差距核对

核对日期：2026-12-20。范围：实施方案第 0、5–10、13、17 节，以及当前仓库实际实现与测试。状态只按“已有可运行代码 + 回归验证”计，不把设计、提示词或待办检查表当成已完成。

## 1. 总览

| 方案区域 | 已完成 | 部分完成 / 仍需优化 | 未开始 |
| --- | --- | --- | --- |
| Phase 0 工程基线 | 基线、测试/构建、CI、部署入口、文档 | plan/talk/choice 已共享；identify/speak/guides 仍留在各入口适配 | 无阻断项 |
| Phase 1 学习证据与知识状态 | LearningEvent、KnowledgeState、版本化阈值、显式 transfer、旧曝光迁移、证据 ID、脚手架证据门控；独立知识点 FSRS 排期、`nextReviewAt`、`review-due` 到期复习 | FSRS 只对 comprehension 重放排期；旧历史复习时间未迁移，表达/发音不参与复习卡；多学生/家庭隔离依赖 Phase 4 | 多学生/家庭隔离（依赖 Phase 4） |
| Phase 2 自主教学中枢 | 结构化 TeachingDecision、合法候选、模型受约束选择/重验/回退、决策日志；单课 LessonPlan、到期复习优先；planRef/outcome、计划历史与调整说明；Phase A-1 的 LessonPlanRun/StepRun、真实 evidenceIds、家长执行时间线、备份 | 模型选择仍只在多个合法复习候选时启用；Run/时间线只覆盖实时课与听词点图导学；outcome 只用于对比/时间线，不驱动会话内重规划；完成标准仍是文字标准；计划只是下一课，不是长期课程 | Phase A-2 会话内重规划与策略注册表；绘本/独立点图接入；先修关系；跨多课长期规划；人工干预/回放 |
| Phase 3 教材引擎 | TXT/Markdown 受控文本导入、预览、权利确认、版本化课程包、本机包进入权威实时请求 | 仅实时对话 + 听词点图；仍本机、每次请求携带完整信封 | PDF/EPUB/DOCX/OCR、上传解析服务、页码/章节来源、逐项修订、向量索引、删除管线 |
| Phase 4 云档案 | 本机备份导入导出、事务回滚 | 无账号/租户；localStorage 单设备 | 云数据库/对象存储、家庭与学生隔离、离线队列、跨设备同步、授权撤销与删除审计 |
| 儿童安全与质量 | 词表/阈值声音守护、不当转写拦截、备份事务、Prompt Injection 测试、限流 | 真实声学与家长设置时段/频率限制未完整落地 | 真实设备标定、正式合规评估 |

## 2. Phase 0 核对

- P0-01 基线：`docs/audit/baseline.md`、`README.md`、`docs/COURSE_PACKAGE.md` 与 CI 已存在；GitHub Actions 已实际运行并成功（run 4：`50614651271`）。**完成。**
- P0-02 共享业务入口：`shared/tutorService.mjs` 承接 plan/talk，`shared/courseAuthority.mjs` 权威解析课程，`shared/teachingChoice.mjs` 受约束选择；两个 HTTP 入口均接入。identify、speak、guides 仍是各自入口的局部实现，后续可继续收敛。**部分完成。**
- P0-03 曝光/掌握分离：`learningEvidence.ts` 的 exposure/participation/comprehension/production/transfer 分账；曝光不增加成功证据。**完成。**
- P0-04 脚手架：只有高置信目标句文字重合连续两次才升级；中文、普通英文、低置信不升级。**完成。**
- P0-05 备份事务：导入全量校验 + 逆序回滚，覆盖新增 `teachingDecisions`。**完成。**
- P0-06 CI：push/PR 运行 Node 24、Node 测试、构建、Chromium Playwright；CI 单次重试，失败上传报告/trace。**完成。**

## 3. Phase 1 核对

- 规则阈值 `yaya-learning-policy-v1`（3 次独立理解、2 个上下文、2 个日期、置信度≥0.7）与 `needs_review` 规则已实现。
- 显式 `transfer`：首次成功上下文之后，在另一新活动/场景独立理解成功才生成；`KnowledgeState.evidenceIds` 可追溯。
- 旧 `curriculum.records` 曝光迁移为历史 exposure，不伪造理解/表达；迁移幂等。
- 本轮已实现知识点级 FSRS（`knowledgeReview.ts`）：仅 comprehension 驱动，按真实时间排序重放；成功/提示后/错误分别映射 Good/Hard/Again；曝光、参与、表达、transfer 不前进复习卡；FSRS state/评级不写回 KnowledgeStatus/mastery。
- `KnowledgeState.nextReviewAt` 现在由排期填充；`review-due` 已接入教学总控（位于 `needs_review` 之后、自然推进之前）与候选，到期候选只能是复习；到点本身不改掌握，复习完成后必须追加新的 comprehension 证据。
- 仍未做：旧数据历史复习时间/主动发声的 FSRS 迁移（当前仍只迁移曝光）；FSRS 只对 comprehension 重放，未对表达/发音质量建卡；复习卡未单独持久化（由事件确定性重放）。

## 4. Phase 2 核对

已实现：

- `TeachingDecision` 字段、动作集合、`decisionVersion`、`policyVersion`、证据 ID、`safetyFlags`。
- 规则总控优先时间收尾、`needs_review`、当前/下一项适龄活动、全部完成后的温和复习；当前模式不存在时明确暂停。
- 上一轮新增：`proposeTeachingCandidates` 生成合法候选；存在多个真实复习候选时才调用 `/api/teaching/choose`；模型只能返回 `candidateId`；服务端独立重验课程版本、活动、月龄、动作、概念、期望证据、重复候选与安全标记；非法/超时/上游失败回退 `c1`。
- 决策日志 `selection` 记录 `rule-only / model / fallback`、候选 ID、命中 ID、prompt/model 版本和回退原因。`/api/teaching/choose` 已在 Node、Netlify、Cloudflare 入口和限流中接入。
- 提示注入测试：候选标题/理由放在 user JSON，并声明是不可信数据；输出只接受候选 ID。
- 本轮新增：`review-due` 在 `needs_review` 之后、自然推进之前优先；`buildLessonPlan` 生成确定性的 1–4 步单课建议（目标、活动、概念、期望证据、理由、可核验完成标准、时间预算、`pendingReviewConceptIds`、`start_now/after_previous_step`）；侧栏显示“下一课计划”，Settings 显示下次复习日期。
- 结果闭环新增：`RecordedTeachingDecision.planRef/outcome`；`recordTeachingDecisionOutcome` 不可变且默认不覆盖已有 outcome（仅显式允许同一导学 incomplete→completed 的“再练一次”单向升级）。导学完成/未达标/退出、切换入口/模式/课程、刷新关闭、实时结束/启动失败/被替代会如实回写 completed/incomplete/interrupted；实时 completed 只按本次新增 live exposure 覆盖全部句卡判定，历史已完成不冒充；`evidenceCountDelta` 仅表示账本事件增量。开始活动时保存当时 LessonPlan 并绑定同活动步骤；模型候选不在计划中则不硬绑。
- 计划历史 `yaya-lesson-plans-v1`（最多 12 条）只在开始活动时追加；`compareLessonPlans` 比较上一份/当前计划步骤、focus、pending，并用匹配 planId 的最新 outcome 解释调整；仅 planId/时间变化而步骤内容一致时写“步骤未变化（仅计划标识更新）”，不谎称已重排；侧栏显示“计划调整说明”和可展开差异；计划历史随备份导出/校验/恢复，旧备份兼容、坏计划拒绝且不修改现有数据。
- Phase A-1（架构方案 v2.0）：新增 `lessonPlanRun.ts` / ADR 0001，用 `LessonPlanRun/StepRun` 记录 `pending/ready/running/completed/skipped/blocked/interrupted` 与决策/outcome/证据 ID；只在实际开始计划步骤时创建/复用 run，完成不可降级、再练可 blocked→completed 升级、完成一步推进下一 ready、全部完成才 run completed；最多 30 run、`familyId/studentId` 暂 null。Outcome 新增可选 `evidenceIds`（仅本次新增证据事件 ID）。家长设置新增只读「教学执行时间线」；`lessonPlanRuns` 纳入备份校验/导出/事务导入。当前只接实时课与听词点图导学。

缺口 / 优化：

1. **LessonPlan 仍只是下一课短计划。** 已有 1–4 步目标/活动/期望证据/完成标准、计划历史、planRef/outcome、Run/StepRun 与调整说明，但不是跨多课长期课程规划；`completionCriteria` 仍是文字标准，未自动逐步验证达成；Run 目前只覆盖实时课/听词点图，尚未覆盖绘本共读和独立听词点图；一次 attempt 只有一个终态 outcome，没有记录每个中间动作。
2. **结果尚未驱动重规划。** 决策日志已记录终态、证据 ID 与 Run 时间线，但 outcome 目前只用于调整说明/计划对比/复盘；教学总控不会据此在会话中因连续失败、沉默或疲劳切换策略，也没有“下一步是否改策略”的自动闭环；证据仍只驱动下一次独立决策。
3. **模型候选范围仍窄。** 家长点“实时/导学”时用户模式是硬约束，且只有需要再复习且存在多个合法活动时才出现多候选；新内容、跨模式、难度升阶和 `change_strategy` 仍完全由规则决定。这是有意的安全边界，不是完整自主总控。
4. **无跨轮 / 会话内重规划（Phase A-2）。** 会话中不会因连续失败、疲劳、沉默而更新 TeachingDecision；`remainingMs` 只在会话开始/打开活动时计算，没有 daily time / 时段 / 教材范围等完整家长限制。
5. **无先修关系与 LessonState。** 课程顺序由课程包和进度决定，没有 `ConceptRelation` 先修图、课时状态机或目标优先级队列。
6. **无人工干预/回放界面。** 家长可看到证据、知识点状态和最近 3 个 Run 时间线，但不能标记“代答/不认真”、回放完整决策链、手工跳过/调整下一步或编辑策略。

## 5. Phase 3 核对

已实现：TXT/Markdown 受控解析、行号错误、安全拒绝（HTML/控制字符/普通段落/未知 optionId/重复）、预览、版权确认、版本递增、课程包安装、本机包权威信封。

缺口：

- 多格式管线（PDF 文本、EPUB、DOCX、图片 OCR）全部未开始；没有 MIME 双检/压缩炸弹/页数限制/隔离解析进程。
- 没有上传/私有存储/审核接口；`ImportJob`、`Textbook`、`ContentChunk`、`ContentAsset`、`ReviewApproval` 统一模型未实现。
- 没有页码/章节/原始位置保留、家长逐项修订、教材检索索引或 Tutor 按教材来源检索。
- TXT/Markdown 是第二批格式的早期 MVP，不能当作“任意教材导入”已完成。

## 6. Phase 4 核对

完全未开始：没有数据库/对象存储选型与 ADR，没有家庭/学生/权限/授权实体，没有服务端事件追加与幂等、离线队列、跨设备同步、导出/删除后台。当前仅有本机 `localStorage` 与手工备份文件。

因涉及数据合规与后端凭据，不能在没有存储/账号设计的情况下伪装“已完成云档案”。

## 7. 测试与真实验收

- 当前本地结果：`npm test` 397 通过；`npm run test:ui` 87 通过；构建通过（单 JS 分块约 637KB 非阻断）。
- 已覆盖的自动化：课程权威、本机包重验、伪造句卡、受约束教学决策候选/提示注入/超时回退、知识点 FSRS 排期/due、LessonPlan 合法性与侧栏显示、结果回写/计划绑定/调整说明、计划历史与备份往返、TXT/Markdown 导入安全、备份事务、声音守护、月龄规则、旧数据迁移等。
- 仍未验收：真实百炼模型质量/延迟、真实麦克风/摄像头、iOS 真机、线上部署（Vercel/Netlify/Cloudflare 真实发布）、真实家庭声学阈值与长期学习效果。

## 8. 建议的后续顺序（按实施方案依赖）

1. **Phase A-2 重规划与 A-3 路径收口：用 outcome/信号驱动会话内策略调整 + 接齐剩余课堂路径。** 连续失败/沉默/疲劳/时长不足时在规则允许集合内 `change_strategy`；补“不能越权/不能跳过复习”的边界测试；把绘本共读/独立点图纳入 Run→decision→outcome→evidence 链；之后做跨多课目标排序。
2. **Phase 2 扩展：先修关系与人工回放/干预。** 建 `ConceptRelation` 先修图和目标优先级；家长可回放决策链、标记“代答/不认真”或人工调整下一步，同时保留审计。
3. **Phase 3：PDF 文本提取与审核预览。** 先做有授权 PDF 的文本、页码保留、导入任务状态、家长确认/修正；随后做 OCR、EPUB、DOCX 与索引。不要先做 OCR 再补解析可靠性。
4. **Phase 4：先写 ADR 选型，再实现服务端档案。** 数据库/对象存储、家庭/学生权限模型、事件幂等、离线队列、删除/导出审计；未完成前不宣称跨设备。
5. **工程与真实验收：** 真实模型录制样本、真机/iOS、托管平台发布与限流验证；持久化服务端课程注册表与私有资产包；拆包减少约 637KB 主 chunk。
