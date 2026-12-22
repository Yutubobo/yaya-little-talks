# 对照《芽芽AI自主教学系统升级工程实施方案》v1.0 的差距核对

核对日期：2026-12-22（Phase D-2 后）。范围：实施方案第 0、5–10、13、17 节，以及当前仓库实际实现与测试。状态只按“已有可运行代码 + 回归验证”计，不把设计、提示词或待办检查表当成已完成。

## 1. 总览

| 方案区域 | 已完成 | 部分完成 / 仍需优化 | 未开始 |
| --- | --- | --- | --- |
| Phase 0 工程基线 | 基线、测试/构建、CI、部署入口、文档 | plan/talk/choice 已共享；identify/speak/guides 仍留在各入口适配 | 无阻断项 |
| Phase 1 学习证据与知识状态 | LearningEvent、KnowledgeState、版本化阈值、显式 transfer、旧曝光迁移、证据 ID、脚手架证据门控；独立知识点 FSRS 排期、`nextReviewAt`、`review-due` 到期复习 | FSRS 只对 comprehension 重放排期；旧历史复习时间未迁移，表达/发音不参与复习卡；多学生/家庭隔离依赖 Phase 4 | 多学生/家庭隔离（依赖 Phase 4） |
| Phase 2 自主教学中枢 | 结构化 TeachingDecision、合法候选、模型受约束选择/重验/回退、决策日志；单课 LessonPlan、到期复习优先；planRef/outcome、计划历史；LessonPlanRun/StepRun、evidenceIds、时间线、备份；A-2a 策略注册表/重规划建议；A-2b 导学 show_visual_example 预览、usage 预算；A-2b-2 重规划候选模型选择/服务端白名单重验/回退；A-2b-3 家长暂停/网络失败信号；A-3 绘本引导共读 decision/plan/run/outcome；B-1 纯派生概念图/先修关系/学习目标（77 概念、44 关系、12 目标）；B-2 KnowledgeAnalysis/VoiceScript Schema、只读规则模板 Knowledge Analyst/Voice Script Agent、AgentRun、家长知识解析界面 | 模型选择仍只在多个合法复习候选（基础）或导学重规划候选时启用；Run/时间线覆盖实时课、听词点图导学与绘本引导共读，独立听词点图仍不在链内；重规划仅导学两类策略真实执行，live/暂停仍只建议；完成标准仍是文字标准；计划只是下一课；概念图尚未接调度/门控；知识 Agent 仅规则模板、无 LLM/持久化 AgentRun | live 执行、parentSkipped、统一 Agent 重规划服务；独立听词点图证据/活动建模；跨多课长期规划；人工干预/回放；B 剩余：真实 LLM/持久化 AgentRun/其他 Agent/先修门控验证 |
| Phase 3 教材引擎 | TXT/Markdown 受控文本导入、预览、权利确认、版本化课程包、本机包进入权威实时请求；C-1 可搜索文本 PDF 本机导入（pdfjs-dist 逐页提取、页级 chunk/行/字符/textHash、SHA-256 内容指纹）；C-2 活动级 sourceRefs 随课程包/备份/实时信封持久化、本机导入来源记录（≤20、校验、筛选、删除）、备份往返、预览来源页 | 仅实时对话 + 听词点图；仍本机、每次请求携带完整信封；来源是页级 chunk（同页活动共享），无服务端 ImportJob/私有存储/全文检索/向量索引 | EPUB/DOCX/OCR、服务端上传/删除/队列/私有存储、全文检索、段落级精确来源、逐项修订 |
| Phase 4 云档案 | 本机备份导入导出、事务回滚；D-1 ADR/Postgres 29 表/82 条 RLS/Repository 契约+LocalStorage；D-2 离线 outbox（真实 IndexedDB）、幂等同步客户端/flag/RemoteRepository 骨架；D-3 导出/删除/撤销任务编排 + 只追加审计 + 内存适配器（五层 manifest、失败恢复、verify 残留、范围/白名单/泄漏检查、follow-up 删除） | 无真实云部署/账号/认证/同步路由；无 pull/多设备合并/冲突/定时同步；无真实 DB/对象存储/向量/缓存/备份适配器、Worker/队列、API/UI；App 仍 localStorage | 托管 DB/对象存储/OIDC、真实同步端点与认证、Worker/队列/重试、真实导出下载/备份到期删除/对象孤儿枚举、多设备/隔离/恢复演练与合规验收 |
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
- Phase A-2a（架构方案 v2.0）：新增 `teachingStrategies.ts` 策略注册表（现有 orchestrator 策略 + planned 重规划策略；声明触发、活动类型、期望证据、maxRepeats、fallback、supported）与 `sessionReplan.ts` 确定性重规划建议引擎（时间/家长/网络/沉默/talk 失败/未达标/中断/已完成/无信号优先级，guided→show_visual_example+repeat，live→repeat；预算耗尽暂停）。App 接实时 talk 失败/沉默信号与最近 outcome/活动类型/时长，侧栏显示「下一步策略建议」和合法候选。**当前只给建议，不自动执行、不调用模型、不写证据**；parentPaused/networkError/repeatCounts 参数尚未在 App 完全接线。
- Phase A-2b 第一片（架构方案 v2.0）：未达标后再次进入导学且策略首选匹配时，GuidedLesson 真实进入“先看示范”阶段（目标词/示范句，不调用 onEvidence、不产生证据），点“看好了，开始练习”才开始听辨；`repeat_same_prompt` 正常再导学。新增 `sessionReplanUsage.ts`（`yaya-replan-usage-v1`：supported/幂等/60 条/30 分钟窗口），usage 计数传入 `repeatCounts` 落实 maxRepeats，show 用一次后回退 repeat、耗尽暂停；`replanUsage` 纳入备份校验/事务导入。
- Phase A-2b-2（架构方案 v2.0）：新增 `replanChoice.ts`，把重规划策略候选转为既有 TeachingCandidate 并复用 `/api/teaching/choose`；模型只能在候选内选，非法/超时/网络失败回退 c1；未配置/单候选规则直出。服务端允许 strategyId 下划线并对 change_strategy 加白名单（仅 show_visual_example/repeat_same_prompt），拒绝 planned/自造策略。usage 增可选 `selection`（mode/candidates/chosen/model/fallbackReason）并纳入清洗/迁移/备份；浏览器验证模型 c2=repeat 真实生效。
- Phase A-2b-3（架构方案 v2.0）：`sessionSignals` 接 `parentPaused`（家长点主“结束”，网络失败后不覆盖网络归因；连接中结束兜底 interrupted）与 `networkError`（useRealtimeTutor onNetworkError：实时 error/session.error、RTCPeerConnection failed/disconnected、start catch 非 DOMException；onNetworkRecovered 在 connected 清除）；建议分别“家长已暂停”/“网络或模型服务失败”，completed 不被覆盖；普通 TTS/摄像头错误不误标，tryInitializeModel catch/20s 超时不标。新决策/新实时课/新活动/切模式清信号，实时结束保留暂停/网络供展示。`parentSkipped` 仍未接，暂停/网络建议不锁开始、不自动重连；live repeat 仍未真实执行。
- Phase A-3 绘本共读（架构方案 v2.0）：`TeachingDecisionInput.preferredActivityKey` 让家长选定的绘本在 guided_reading 池内优先（无效/不匹配回规则）；这是显式家长顺序例外：覆盖的 needs_review/due 按 review 策略记录，未覆盖复习概念保留在 criteria 不再声称 must-first；planId 指纹包含选书。`beginGuidedReading` 在建 GuidedBookReader 前生成 rule-only decision + 计划第 1 步 + run step（失败则改自由翻读/toast，不无决策放行），guided_reading 证据完整归入 evidenceIds；完成沿用“走完全部任务即活动完成”并如实写独立/提示数量与“不等于全部独立掌握”；切自由翻读/退出写 interrupted，自由翻读不建 decision 且不计入 outcome，完成后切自由不降级；“再读一次”不新开 decision（已断言）。独立听词点图仍不进链。
- Phase B-1（架构方案 v2.0）：新增 `conceptGraph.ts`（ADR 0007）：`Concept`/`ConceptRelation`/`ConceptSourceRef`/`LearningGoal`；统一 ID 规范 v1 沿用 word/sentence/reading 前缀，legacy 裸 ID 可唯一解析、不重写旧存储；`buildConceptGraph` 从课程包确定性生成 77 概念/44 关系（23 prerequisite/21 related）/12 目标，全部概念与关系带来源+版本，全部 rationale 标“非研究验证”；先修（词→句、词→共读页仅题干/正确项、同书 pageIndex 升序页序）与同主题 related 均标 curriculum_derived/recommended；目标来源按本单元活动过滤；`validateConceptGraph` + 拓扑/传递先修/学习目标查询；坏图/先修环/重复先修边拒绝。当前为纯派生层，尚未接决策/计划/KnowledgeAnalysis/VoiceScript/Agent/UI。
- Phase B-2（架构方案 v2.0）：新增 `agentContracts.ts` / `knowledgeAgents.ts` / ADR 0008：`AgentRun`、`KnowledgeAnalysis`、`VoiceScript` Schema 与校验；Knowledge Analyst / Voice Script Agent 为**规则模板**（`rule-template-v1`、0ms 未计时、无模型调用），从概念图+课程来源生成解释/直接先备/要点/例子（含听词点图示范）/相关概念提醒/年龄适配/来源/confidence 与 ≤6 段语音脚本；`runKnowledgeAgents` 只跑这两个只读 Agent，输出前 fail-closed 校验，未知概念/坏输入 error run；AgentRun 为内存返回对象不持久化。Settings 新增「知识点解析与语音脚本」只读区：按 kind 选概念、来源、先备、逐段试听/停止、AgentRun 明细；**试听走本地 TTS/设备语音，绝不走实时模型**；realtime active/starting 时禁用并提示，切概念/关闭停止播放；浏览器 2 项断言默认 `word:ball`、全 localStorage 仅 performance 可变化、无 agent 存储键、实时中试听禁用且不新增 realtime 事件。

缺口 / 优化：

1. **LessonPlan 仍只是下一课短计划。** 已有 1–4 步目标/活动/期望证据/完成标准、计划历史、planRef/outcome、Run/StepRun 与调整说明，但不是跨多课长期课程规划；`completionCriteria` 仍是文字标准，未自动逐步验证达成；Run 已覆盖实时课/听词点图导学/绘本引导共读，仍不覆盖独立听词点图（练习工具，不是课程活动）；一次 attempt 只有一个终态 outcome，没有记录每个中间动作。
2. **重规划执行只覆盖导学两类策略（A-2b）。** 已能真实进入“先看示范”/重复导学、记录预算，并在两候选时让模型受约束选择/服务端重验；家长暂停/网络失败已接建议层；但 live 仍只给建议、`pause_and_resume` 不强制锁开始，`repeatCounts` 只按 30 分钟全局窗口，`parentSkipped` 与 planned 策略（shorten_sentence/二选一/家长协助等）尚未接线；教学总控仍不会在会话内即时改策略，证据仍只驱动下一次独立决策。
3. **模型候选范围仍窄。** 家长点“实时/导学”时用户模式是硬约束；基础决策仍只在需要再复习且存在多个合法活动时出现多候选；`change_strategy` 目前只在 guided 的 show_visual_example/repeat_same_prompt 两候选且已配置时由模型受约束选择。新内容、跨模式、难度升阶及 live 重规划仍由规则决定。这是有意的安全边界，不是完整自主总控。
4. **重规划执行仍不完整（A-2b）。** 导学已能执行 show_visual_example/repeat_same_prompt、按 usage 预算回退、在候选内受约束选择并复用 `/api/teaching/choose` 重验；家长暂停/网络失败已接建议，但 parentSkipped 未接；没有 `/api/teaching/replan` 独立端点/统一 Agent 重规划服务，服务端不重跑触发信号/注册表（仅白名单+既有活动校验），实时课不自动执行；没有 daily time / 时段 / 教材范围等完整家长限制。
5. **先修图已有纯派生层，但尚未接入教学调度/门控；无 LessonState；知识 Agent 仍为规则模板。** B-1 已生成 `ConceptRelation` 先修/关联边、`ConceptSourceRef` 来源与 `LearningGoal` 映射；B-2 已有只读 KnowledgeAnalysis/VoiceScript 规则模板、AgentRun 与家长界面；但 `decideNextTeachingAction`/LessonPlan 仍不校验先修；无课状态机/目标优先级；AgentRun 不持久化、无 LLM 调用/超时重试/成本预算；Planner/Assessment/Learning Analyst 未做。
6. **无人工干预/回放界面。** 家长可看到证据、知识点状态和最近 3 个 Run 时间线，但不能标记“代答/不认真”、回放完整决策链、手工跳过/调整下一步或编辑策略。

## 5. Phase 3 核对

已实现：TXT/Markdown 受控解析、行号错误、安全拒绝（HTML/控制字符/普通段落/未知 optionId/重复）、预览、版权确认、版本递增、课程包安装、本机包权威信封。C-1：`pdfTextImport.ts` + `pdfjs-dist` 本机提取可搜索文本 PDF（扩展/魔数/8MB/80 页/128k 字符；带 `/Encrypt`（含权限加密）/需密码/无法恢复损坏/无文本拒绝；轻微 xref 损坏可能被 PDF.js 恢复，需审核；空页/无 Unicode 映射 warning）；`PdfImportJob` 页级来源（page/chunk/line/char 0-based 半开/textHash/contentHash，空行不归页，page/chunk hash 一致）；提取文本进入原审核/导入；`Listen/Live Dialogue/Point/Listen and Point` ASCII 别名。**C-2**：活动 `sourceRefs`（documentId=`pdf:<hash>`、chunk/page/line/char/quoteHash）经 `parseTextbookImport({source})` 绑定并随课程库/备份/实时信封持久化；`validateCoursePackage` 严格校验；本机 `yaya-textbook-import-jobs-v1`（≤20、去重、严格校验、无正文预览）及备份 `textbookImportJobs`；家长 UI 来源记录筛选/展开/删除/刷新恢复。`textbookImportSource.test.mjs` 2 项 + `textbookImportJobs.test.mjs` 3 项 + `pdfTextImport.test.mjs` 3 项 + `pdfImport.spec.ts` 扩展。

缺口：

- PDF 文本仅 C-1 本机 MVP：`PdfImportJob` 只在 React 内存，刷新丢失；无服务端 ImportJob API/私有对象存储/上传/删除/队列/限流；非隔离服务 Worker（PDF.js 自带 worker 在浏览器解析，编排在主线程）；没有 MIME 双检/压缩炸弹防护。
- 活动级来源已持久化，但粒度仍是**页级 chunk**（同页活动共享）；没有段落/字符级精确活动区间、多栏/页眉页脚过滤或 OCR；扫描页只 warning，整份无文本拒绝。来源记录仅本机元数据，不保存 PDF 原件/正文；没有 `ContentAsset`/`ReviewApproval` 统一模型。
- EPUB、DOCX、OCR 尚未开始；家长审核仍沿用 TXT 的元数据/权利确认/预览，不是逐项教材修订界面；没有教材检索索引或 Tutor 按教材来源检索/删除。
- TXT/Markdown 是第二批格式的早期 MVP，不能当作“任意教材导入”已完成。

## 6. Phase 4 核对

D-1 已完成（**仅设计 + 本地 WASM 验证，未部署**）：ADR 0011（Postgres 15+/pgvector 后续、私有 S3 兼容对象存储/短期签名 URL/加密、托管 OIDC、备份/PITR、导出/级联删除/撤销与审计策略）；`docs/backend/0001_cloud_archive.sql` 29 表/82 条 RLS + `0002_roles_grants.sql`（非 owner archive_app、列级 learning_events INSERT、禁 TRUNCATE、撤销 PUBLIC 函数执行）；`learning_events` 幂等 PK+server_seq、仅追加、payload 契约 UTF-8 ≤20KB/DB≤30KB；`archiveContracts.ts` 角色矩阵（child 仅 read+write_learning 且需非空 studentIds、parent 无 manage_members、service 仅受控维护角色语义）、事件/Outbox/游标/错误码；`archiveRepository.ts` 五类 Repository 接口 + LocalStorage 适配器（复用现有存储、单家庭作用域、evidence eventId≤80 幂等、无效 draft 拒绝）。PGlite 实跑验证跨家庭互读、跨家庭 insert 与复合 FK 引用拒、parent/child 白名单、child 空白名单 deny-all、member 只读、归档/恢复、客户端 DELETE 0 行且不级联、export/deletion 伪造 completed/requester/manifest 拒、deletion target/家庭级同意限制、audit/users 防伪造、bootstrap/自封 admin 拒、维护角色删带 import_job 的文档只清 document_id、UPDATE/DELETE 0 行；复核 verifier13 的 A–D RLS 缺口、import_jobs SET NULL 误清、archived 锁死与本地契约 bug 已修并加测试。

D-2 已完成（同样**没有真实后端/认证**）：ADR 0012、`archiveSync.ts`、`archiveOutbox.ts`、`archiveRemoteRepository.ts`；feature flag 默认关且无 UI；IndexedDB outbox 真浏览器持久化；同步客户端 enqueue 幂等/权限/作用域、flush 同实例串行化/批量/到期/退避、回执子集与重叠/坏 serverTime 校验、先持久化游标再只删确认项、**单实例下游标只增**、失败不丢不推进、attempts=11 退避 300s 封顶、scoped localStorage 游标、跨 scope 不匹配忽略；HTTP transport 占位（无服务端路由，path 补 `/`）；RemoteRepository 抽象委托（无 HTTP API 实现）。跨实例/跨标签并发仍可能重复发送与共享游标回退，已披露；verifier14 的并发/退避/NaN batch/游标/deviceId/IDB 等发现已修并加测试。

D-3 已完成（**纯编排 + 内存适配器，无真实云/Worker/API/UI**）：ADR 0013、`archiveAudit.ts`（只追加、重复 id 拒、随机 nonce、无原始数据）、`archiveDeletion.ts`（queued→running→completed|failed、五层 manifest、失败恢复、verify 残留/畸形不完成、备份仅调度、family/consent 仅 admin/service、student 白名单、document/asset 需 studentId 或 admin/service、跨家庭拒、审计只留安全摘要/数量）、`archiveExport.ts`（受限白名单、过期/无效 expiresAt failed、跨家庭 familyId 泄漏 fail-closed、checksum/bytes/expiry、writer bytes 必须与正文一致、writer/source 失败安全摘要、审计无正文）、`archiveRevocation.ts`（先资格校验再读 consent 防 oracle、白名单外/不存在统一 INVALID_EVENT、家庭级仅 admin/service、revokedAt + follow-up 删除；失败 errors 不伪造完成）。测试 4 项（含 verifier15 的 3 个阻断回归与复验）。**具体**：删除 backup 仅 `scheduled`（非立即删）、consent 撤销与 follow-up 清理非原子、已撤销不自动重试 failed deletion。

D-4a 已完成（**纯接口 + 内存归属解析器 + 编排强制；无真实 DB 归属查询/API/schema 变更/UI**）：ADR 0014、`archiveOwnership.ts`；`createDeletionJob` 对 document/asset 强制 `ownership`（缺解析器即使 admin 也拒），先家庭级资格校验再解析，解析归属学生过 `actorCan`（受限 parent 白名单；越权/不存在/owner=null 非 admin 统一 INVALID_EVENT），owner=null 仅 admin/service，自定义 resolver 返回 undefined/缺字段比照归属无效，声明 studentId 与真实归属不一致拒绝，manifest 回填服务端解析值；`authorizeDeletion` 直接调用不再接受 document/asset；`revokeConsentAndPurge` 透传 ownership。测试 1 项 + lifecycle 4 项更新；verifier16 无阻断。**D-1 schema 的 textbook_documents/content_assets 无 student_id 归属列**：真实 DB resolver 需 D-4 schema/归属推导；此前真实 document/asset 仅 admin/service 可删（无声明），有学生归属的 media-consent follow-up 因 consent.studentId 自动补充与 owner=null 不一致，parent 与 admin 都会失败并进入 errors（不伪造完成）。

D-4b 已完成（**可选 SQL 迁移 + SQL 解析器 + PGlite 本地联调；无真实云 DB/API/Worker/UI**）：ADR 0015、`docs/backend/0003_archive_ownership.sql`、`archiveOwnershipSql.ts`、`archiveOwnershipSql.test.mjs` 2 项。0003 为 textbook_documents/content_assets 增加可空 student_id（NULL=家庭级）、复合 FK 防跨家庭/不存在学生、删学生只清 student_id 保留 family_id、幂等、不加表/策略；SQL resolver 按 family+id 读取并为 D-4a ownership 提供真实 DB 来源，PGlite 实测 RLS 下受限 parent a1/a2、owner=null、跨家庭与 createDeletionJob 白名单强制。边界：未执行 0003 则无归属列；既有行未回填/无写入入口/触发器/导入校验；0003 单独执行时 parent 可改本家庭 student_id 再绕过白名单（**D-4c 0004 已关闭 archive_app 绕过**）；owner=null 的 consent follow-up 仍失败；无真实 Postgres/连接池/Worker/API 验收。verifier17 无阻断；其测试/文档建议已补。

D-4c 已完成（**可选 SQL 加固 + PGlite 权限/对抗联调；无真实云 DB/API/Worker/UI**）：ADR 0016、`docs/backend/0004_ownership_write_guard.sql`、`archiveOwnershipGuard.test.mjs` 2 项。0004 在 0002+0003 后执行：收回 archive_app 对 document/asset 的表级 INSERT/UPDATE，INSERT 按列授予除 student_id 外全部列，UPDATE 另收回关联/定位列（doc 仅 title/source_type/content_hash/status/created_at/deleted_at；asset 仅 mime_type/byte_size/sha256/encryption_key_ref/status/created_at/deleted_at）；archive_app（含 admin/parent）不能直接写 student_id 或 UPDATE 关联/定位列，普通列/读取/RLS 不变；新增仅 family_admin 可调用的 SECURITY DEFINER RPC `app.set_archive_target_student`（search_path 固定、revoke PUBLIC、同家庭学生校验、目标不存在/跨家庭 P0002、NULL=家庭级）。PGlite 实测 limited parent 直接写/RPC 均失败、resolver 仍返 a2 → createDeletionJob 拒、admin RPC 改归 a1 后 resolver 跟随、asset-a2 仍拒、列级 has_column_privilege 断言。边界：可选迁移；未执行 0004 仍暴露 0003 绕过；需 0002+0003 后执行；未来加列要补列级 GRANT；service/BYPASSRLS 维护角色仍可直接写归属；family_admin 可任意改同家庭归属（管理员权限）；parent 无上传设归属 RPC/API/UI；不保证 asset/document 归属一致；无审计/审批/变更历史；不替代认证层；无真实 Postgres 验收。verifier18 无阻断；复核后追加：UPDATE 同时收回关联/定位列（doc document_id/family_id；asset asset_id/family_id/document_id/storage_key），关闭 parent 改挂 asset 到白名单文档后借级联删除的路径；空串 student_id 显式 22023；测试锁定 CTE/ON CONFLICT/关联列 UPDATE/PUBLIC execute（带 schema usage 的 outsider）；parent 仍可改 title/status/deleted_at 等非保护列（Worker 不得据软删状态直接物理删除）；重跑 0002 风险与 owner/迁移 role 执行要求已披露。

D-4d 已完成（**SQL 审计 Sink + Job Store 映射 + PGlite 本地联调；无真实 Worker/队列/API/UI**）：ADR 0017、`archiveAuditSql.ts`、`archiveJobStoreSql.ts`、`archiveJobStoreSql.test.mjs` 2 项。SQL audit sink 读写 `audit_logs`（校验、重复 audit_id 主键拒、按家庭时间排序、jsonb/timestamp 兼容、无正文/key；需 Worker/维护角色，archive_app 无 INSERT 策略）；SQL job store 映射 D-3 job ↔ `deletion_jobs`/`export_jobs`（manifest/payload/store/expiry/completedAt、immutable 身份 WHERE 保护、无效 manifest 抛错、save/get/list、未知 null）；PGlite 实测删除 queued→completed 往返+审计 requested/completed 落库、导出往返/checksum/storage_key/受限 parent 映射/审计顺序、archive_app 可读本家庭 job/可 INSERT queued 空 manifest 请求、完整 manifest 被 RLS 拒、不能 UPDATE 状态或伪造审计；新增 `0005_export_request_payload_guard.sql` 后 archive_app 导出请求 payload 必须 `{}`（伪造 allowedStudentIds 被拒），store payload 带 schemaVersion:1，空 payload 请求行 getExportJob fail-closed。边界：**SQL 适配器 + 0005 + PGlite；无真实 Worker/队列/API/部署/UI，未自动接入 D-3 编排或 D-1 请求→Worker 流程**；app 请求行 manifest='{}'/payload='{}' 不能直接 store 加载、无 Worker 初始化/重新授权流程；无 claim/lease/乐观锁/并发互斥；job+audit 非原子；无轮询/重试/死信；未实现 blocked/expired；无审计链/保留策略；需 worker/owner 连接；无真实 Postgres/云验收。

D-4e 已完成（**Worker 请求→job 重新授权/初始化 + PGlite 联调；无 claim/lease/队列/真实 Worker/API/UI**）：ADR 0018、`archiveWorkerRequests.ts`、`archiveWorkerRequests.test.mjs` 2 项。`listQueuedDeletionRequests`/`listQueuedExportRequests` 只读 queued 空请求；`loadArchiveActorForRequest` 从 family_memberships 当前 active 行重建 actor（非成员/撤销→null）；`createDeletionJobFromRequest` **重读请求行**（queued/空 manifest；重放拒绝）并要求 actor=DB requested_by；重新校验 target 同家庭（family targetId=familyId；student/consent 查 DB 同家庭；跨家庭/不存在 INVALID_EVENT；超级用户写入的跨家庭 family/consent/student 请求也拒）；doc/asset 需 D-4a ownership resolver；D-1 允许的 parent doc-a2 请求被 Worker 拒绝并保持 queued；`createExportJobFromRequest` 重读请求行、不读 payload，按 actor 当前 student_ids 重算 allowed（limited→a1、admin→null 全部），requested=null，**Worker now 定 expiry=now+7d（不用客户端 created_at/expires_at）**；复用请求 ID、requested 审计同 ID；createDeletionJob/createExportJob 新增受控 jobId 覆盖；**新增 0006 收紧 deletion_jobs INSERT 策略（family target=family、consent 同家庭存在、student 白名单）**。边界：无 claim/lease/队列/并发锁/事务，list 后重复处理（create 重读但非原子）；崩溃重试；无拒绝/阻塞回写/失败审计；无轮询/重试/死信/blocked/expired；读取→执行/保存 TOCTOU；Worker now 重新计时（无请求最大等待）；请求不能指定学生子集；list 坏行整批抛错、limit 无分页；ID 覆盖不查重；测试 superuser 为 Worker；无真实 Postgres/云验收。

D-4f 已完成（**Worker claim/lease/续租/完成守卫 + PGlite 联调；无轮询队列/daemon/真实 Worker/API/UI**）：ADR 0019、`archiveWorkerQueue.ts`、`archiveWorkerQueue.test.mjs` 2 项、可选 `0007_worker_claim_lease.sql`。0007 加 claimed_by/claimed_at/lease_expires_at/attempts + CHECK/索引，重建 queued INSERT 策略禁 app 伪造 claim；claim 单条 UPDATE + FOR UPDATE SKIP LOCKED（仅已初始化 manifest v1/payload schemaVersion1；queued 或 running lease 过期；attempts+1；familyId 可选；lease 默认60s/1s–1h）；renew 需 worker+attempts 匹配；finish 需 completed/failed + worker+attempts+running 才写回（清 lease、保留 claimed_by；0 行 false）；PGlite 实测 claim/有效期他人 null/续租/过期重领 attempts2/迟到写回 false/完成不可领/导出 payload 保留/app 不能插 claimed_by。边界：无轮询/daemon/真实 Worker/API/部署/UI；无自动重试/退避/死信/最大 attempts；failed 无 requeue；无事务包裹 claim→execute→finish / job→audit / D-4e create→save；**租约不停止旧 Worker 外部副作用**（finish 只防 DB 覆盖；真实适配器须幂等）；PGlite 单连接顺序测试未做多连接并发压测；finish 不重验 target/ownership；finish 要求 lease 未过期（过期未重领也 false，需 renew）；renew 可延长过期未重领租约/无上限、attempts 必填；store.save 仅更新 queued 未 claim 行（迟到 save 不重置 running）；claim 校验数值 version/schemaVersion + steps/数组类型（坏行仍可能 claim 后读失败成 running 至 lease 到期）；lease 时间来自调用方 now（跨 Worker 时钟偏差）；claimed_by 无认证/FK/历史；重跑 0005/0006 后须重跑 0007；测试 superuser 为 Worker；无真实 Postgres/云验收。

仍未做：上述所有真实云端依赖（账号/供应商/区域/预算/合规评审）、真实 DB 事务与 job 表联动（D-4d 显式适配器、D-4e 请求→job、D-4f claim/lease/守卫；尚未真实 Worker 轮询/队列/daemon/事务/自动接线）、对象存储 SDK/孤儿枚举/签名 URL、pgvector/缓存/备份到期 Worker、队列/重试/死信、HTTP API/认证/限流、UI/App 接入、多设备/两家庭/恢复演练验收。

仍未做：真实云账号/供应商/区域/预算、OIDC 中间件与 `app.user_id` 连接池事务适配、对象存储/备份 PITR、真实 `/api/archive/sync/*` 服务端（幂等入库/限流/鉴权）、pull/多设备合并/冲突解决、定时同步/后台 flush/死信/人工重放、导出/删除/撤销 Worker、pgvector、真实多设备/两家庭验收、专业儿童隐私法务评审。当前 App 仍只使用本机 `localStorage` 与手工备份。

## 7. 测试与真实验收

- 当前本地结果：`npm test` 456 通过；`npm run test:ui` 98 通过；构建通过（主 JS 约 708KB + 动态 PDF chunk 397KB/worker 1.08MB，非阻断）。
- 已覆盖的自动化：课程权威、本机包重验、伪造句卡、受约束教学决策候选/提示注入/超时回退、知识点 FSRS 排期/due、LessonPlan 合法性与侧栏显示、结果回写/计划绑定/调整说明、计划历史与备份往返、策略注册表/重规划优先级与预算、策略使用窗口/幂等/备份、show_visual_example 真实预览与 usage、重规划模型候选/白名单/回退与 selection、家长暂停/网络失败建议、绘本选定活动/计划绑定/引导共读 Run 链、概念图/先修/学习目标/来源归属/干扰项排除/legacy、KnowledgeAnalysis/VoiceScript/AgentRun/规则模板/家长只读界面、实时沉默/talk失败建议及清零、TXT/Markdown 与 PDF 文本导入/空白扫描/伪造 PDF 拒绝、活动 sourceRefs/来源记录/备份往返与坏记录拒绝、云档案角色/事件/本地 Repository 与 PGlite 真实 RLS 隔离（含 A–D 对抗：伪造导出/删除、DELETE 级联、白名单、跨家庭 FK 投毒）、离线 outbox（内存+真实 IndexedDB）/同步幂等/退避/游标/部分坏回执/RemoteRepository flag、导出/删除/撤销/审计（五层恢复/范围隔离/泄漏 fail-closed/follow-up 失败不伪造/审计无 key/删除 target 授权/撤销 oracle 防回归）、备份事务、声音守护、月龄规则、旧数据迁移等。
- 仍未验收：真实百炼模型质量/延迟、真实麦克风/摄像头、iOS 真机、线上部署（Vercel/Netlify/Cloudflare 真实发布）、真实家庭声学阈值与长期学习效果。

## 8. 建议的后续顺序（按实施方案依赖）

1. **Phase C 剩余（C-3）：** 本机活动 sourceRefs 与来源记录已完成；下一步是服务端 ImportJob API/私有对象存储/上传/删除/队列、全文检索与 Tutor 按来源检索、段落级精确来源与逐项修订，随后 OCR/EPUB/DOCX。需要授权 PDF 样例与上传/私有存储/账号方案。
2. **Phase B 剩余（不阻塞 C）：** 真实 LLM Agent 调用/超时重试/成本与 prompt 注入防护、AgentRun 持久化与评估、Planner/Assessment/Learning Analyst、先修图是否用于调度/门控（需验证）；A-2b/A-3 剩余：live 执行/parentSkipped/暂停锁定、独立听词点图建模、人工回放/干预。
3. **Phase D 剩余（D-4/实装）：** D-1/D-2/D-3/D-4a/D-4b/D-4c/D-4d/D-4e/D-4f 已做 ADR/Schema+RLS/Repository、outbox/同步客户端/flag、导出/删除/撤销/审计编排（内存适配器）、document/asset 删除归属解析强制（接口+内存 resolver）、可选 0003 student_id 归属列 + SQL resolver、可选 0004 归属写入加固（列级权限 + admin RPC）、SQL 审计 sink + job store 映射、Worker 请求→job 重新授权/初始化、Worker claim/lease/续租/完成守卫（PGlite）；继续真实同步端点+认证/限流/幂等入库、真实 Worker 轮询/队列/事务/重试/死信、真实 DB（含 0003–0007 执行/归属回填/导入写入）/对象/向量/缓存/备份适配器、pull/多设备合并/冲突、真实云端与恢复演练。需要用户确认托管数据库/对象存储/OIDC/区域/预算并做合规评审；未完成前不宣称云档案/跨设备已完成。
4. **工程与真实验收：** 真实模型录制样本、真机/iOS、托管平台发布与限流验证；持久化服务端课程注册表与私有资产包；拆包减少约 708KB 主 chunk。
