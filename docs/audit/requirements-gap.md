# 对照《芽芽AI自主教学系统升级工程实施方案》v1.0 的差距核对

核对日期：2026-12-20。范围：实施方案第 0、5–10、13、17 节，以及当前仓库实际实现与测试。状态只按“已有可运行代码 + 回归验证”计，不把设计、提示词或待办检查表当成已完成。

## 1. 总览

| 方案区域 | 已完成 | 部分完成 / 仍需优化 | 未开始 |
| --- | --- | --- | --- |
| Phase 0 工程基线 | 基线、测试/构建、CI、部署入口、文档 | plan/talk/choice 已共享；identify/speak/guides 仍留在各入口适配 | 无阻断项 |
| Phase 1 学习证据与知识状态 | LearningEvent、KnowledgeState、版本化阈值、显式 transfer、旧曝光迁移、证据 ID、脚手架证据门控 | `nextReviewAt` 仍为 `null`；FSRS 只调度旧句卡，未独立调度知识点 | 多学生/家庭隔离（依赖 Phase 4） |
| Phase 2 自主教学中枢 | 结构化 TeachingDecision、规则决策、合法候选生成、模型受约束选择、服务端重验、规则回退、决策日志 | 模型选择目前只在规则确实产生多个合法复习候选时启用；自然推进/实时活动多为单候选；无跨轮重新规划 | 结构化下一课 LessonPlan；决策结果与活动结果回写；先修关系；从疲劳/连续失败切策略；人工干预/回放 |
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
- **缺口 1：知识点级 FSRS/复习调度未接入。** `KnowledgeState.nextReviewAt` 仍为 `null`；`curriculum.ts` 的 `ts-fsrs` 只调度实时句卡。实施方案 6.5 要求的 `ReviewScheduler → nextReviewAt/review state` 与“复习完成生成新事件、不把 FSRS 等级当掌握”的适配器尚未实现。
- **缺口 2：`review due` 未进入教学候选。** 当前只按 `needs_review` 状态优先，不按到期复习时间排程；因此长时间未复习但状态仍为 developing 的知识点不会自动回来。
- 旧数据历史复习时间/主动发声的 FSRS 迁移未做；当前只迁移曝光。

## 4. Phase 2 核对

已实现：

- `TeachingDecision` 字段、动作集合、`decisionVersion`、`policyVersion`、证据 ID、`safetyFlags`。
- 规则总控优先时间收尾、`needs_review`、当前/下一项适龄活动、全部完成后的温和复习；当前模式不存在时明确暂停。
- 本轮新增：`proposeTeachingCandidates` 生成合法候选；存在多个真实复习候选时才调用 `/api/teaching/choose`；模型只能返回 `candidateId`；服务端独立重验课程版本、活动、月龄、动作、概念、期望证据、重复候选与安全标记；非法/超时/上游失败回退 `c1`。
- 决策日志 `selection` 记录 `rule-only / model / fallback`、候选 ID、命中 ID、prompt/model 版本和回退原因。`/api/teaching/choose` 已在 Node、Netlify、Cloudflare 入口和限流中接入。
- 提示注入测试：候选标题/理由放在 user JSON，并声明是不可信数据；输出只接受候选 ID。

缺口 / 优化：

1. **结构化下一课 LessonPlan 仍缺失。** 当前侧栏只展示一条 `TeachingDecision` 建议，不是方案 7.5 的“一组有目标、有活动、有证据标准的教学单元”，也没有持久化 `LessonPlan`、课时顺序或证据达标条件。
2. **结果回写闭环不完整。** 决策日志记录“为什么选/选了谁”，但没有记录“该决策是否执行、活动是否完成、结果如何、下次是否改策略”；证据仍只驱动下一次独立决策。
3. **模型候选范围仍窄。** 家长点“实时/导学”时用户模式是硬约束，且只有需要再复习且存在多个合法活动时才出现多候选；新内容、跨模式、难度升阶和 `change_strategy` 仍完全由规则决定。这是有意的安全边界，不是完整自主总控。
4. **无跨轮 / 会话内重规划。** 会话中不会因连续失败、疲劳、沉默而更新 TeachingDecision；`remainingMs` 只在会话开始/打开活动时计算，没有 daily time / 时段 / 教材范围等完整家长限制。
5. **无先修关系与 LessonState。** 课程顺序由课程包和进度决定，没有 `ConceptRelation` 先修图、课时状态机或目标优先级队列。
6. **无人工干预/回放界面。** 家长可以看到证据和决策日志，但不能标记“代答/不认真”、回放决策链或手工调整下一步。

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

- 当前本地结果：`npm test` 279 通过；`npm run test:ui` 79 通过；构建通过（单 JS 分块约 585KB 非阻断）。
- 已覆盖的自动化：课程权威、本机包重验、伪造句卡、受约束教学决策候选/提示注入/超时回退、TXT/Markdown 导入安全、备份事务、声音守护、月龄规则、旧数据迁移等。
- 仍未验收：真实百炼模型质量/延迟、真实麦克风/摄像头、iOS 真机、线上部署（Vercel/Netlify/Cloudflare 真实发布）、真实家庭声学阈值与长期学习效果。

## 8. 建议的后续顺序（按实施方案依赖）

1. **Phase 1 收尾：知识点级 FSRS 复习调度。** 独立 `ReviewScheduler` 从 LearningEvent 派生 due review，不改写掌握状态；`KnowledgeState.nextReviewAt` 只做复习节奏字段；将 due 复习送入 `TeachingDecision` 与侧栏，补“复习后产生新证据但不直接变掌握”的测试。
2. **Phase 2 收尾：结构化下一课 LessonPlan + 决策结果回写。** 生成有 `objectiveIds / activityKey / expectedEvidence / readiness` 的短计划；活动完成/失败后回写 `decisionOutcome`；在下一次计划中比较证据变化；保持模型只做受约束选择。
3. **Phase 2 扩展：受约束的多目标选择与会话内重规划。** 将难度、连续失败、沉默、疲劳信号和剩余时长纳入候选；只在规则允许集合内让模型换策略；补“不能越权/不能跳过复习”测试。
4. **Phase 3：PDF 文本提取与审核预览。** 先做有授权 PDF 的文本、页码保留、导入任务状态、家长确认/修正；随后做 OCR、EPUB、DOCX 与索引。不要先做 OCR 再补解析可靠性。
5. **Phase 4：先写 ADR 选型，再实现服务端档案。** 数据库/对象存储、家庭/学生权限模型、事件幂等、离线队列、删除/导出审计；未完成前不宣称跨设备。
6. **工程与真实验收：** 真实模型录制样本、真机/iOS、托管平台发布与限流验证；持久化服务端课程注册表与私有资产包；拆包减少约 585KB 主 chunk。
