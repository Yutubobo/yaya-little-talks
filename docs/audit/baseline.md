# 工程基线（按实施方案 v1.0 的 Phase 0 盘点）

## 基线信息

- 仓库：`https://github.com/Yutubobo/yaya-little-talks`
- 分支：本地持续在 `main`（远端仅有 `main` 与旧的 `feature/low-latency-persona` WIP 分支；后者未发现声音安全实现）。
- 本轮开始前本地 HEAD：`811b331`（上游基线 `2814e5f`）。
- 运行时：Node.js 24.16.0、npm 11.13.0；要求 Node ≥22.12.0。
- 类型：TypeScript strict（`noUnusedLocals`、`noUnusedParameters`）；Vite 8 + React 19。
- 部署入口：`server/index.mjs`（Express 开发/生产）与 `functions/handler.mjs`（Netlify/Cloudflare 共用）；`functions/worker.mjs` 为 Cloudflare 适配。
- 许可证：仓库未声明顶层开源 LICENSE；随包绘本为 CC BY 4.0（逐书署名和来源见 `content/books/ATTRIBUTION.md`）。

## 本地可重复检查

```bash
npm ci
npm test
npm run build
npm run test:ui
```

2026-12-22 本轮完成后的最近结果：

- TypeScript 严格检查 + Vite 生产构建：通过（主 JS 约 708KB；另动态 PDF chunk ~397KB、worker ~1.08MB；Vite 给出 >500KB 非阻断提示）。
- Node 测试：454 个通过，0 失败（新增 LessonPlanRun/StepRun 40 项、outcome evidenceIds 7 项、策略/重规划 6 项、策略使用预算 5 项、重规划模型选择 3 项、绘本选定活动/复习例外/计划绑定 3 项、绘本完成语义 1 项、概念图 6 项、知识/语音 Agent 3 项、PDF 文本/别名 3 项、来源绑定/导入记录/备份 5 项、云档案契约/Repository/PGlite RLS 6 项、同步/outbox/RemoteRepository 3 项、导出/删除/撤销/审计 4 项、删除目标归属解析 1 项、SQL 归属列/解析器 2 项、归属写入加固 2 项、SQL 审计/job store 2 项、Worker 请求重新授权 2 项，以及既有结果/计划/FSRS/备份回归）。
- Playwright：98 个通过，0 失败（新增导学完成、提前退出、实时结束、历史 live 误报防护、刷新中断、再练升级、计划调整说明、实时沉默不误归因导学、show_visual_example 真实执行、重规划模型 c2 选择、网络失败/重连与启动失败建议、绘本引导共读执行链、家长知识解析/试听只读与实时中禁用、PDF 提取/审核导入/空白与伪造拒绝、IndexedDB outbox 持久化 17 个场景）。
- 真实百炼、真实麦克风/摄像头、线上托管与 iOS 真机未验收；所有模型测试均用 mock 上游。

## 主要 API 路由

| 类 | 路由（Express 前缀 `/api`，托管入口经 `/functions/v1/app`） | 说明 |
| --- | --- | --- |
| 公共 | `GET /config` | 模型名、地域、是否配置、口令/guideMode 状态；不返回密钥 |
| 目录 | `GET /course-catalog` | 内置课程版本、单元/课/活动类型、实时句 ID 等轻量元数据；不返回正文或私有导入包 |
| 教学 | `POST /plan` | 生成/规范化今日句卡，只取白名单候选，按年龄规则过滤 |
| 教学 | `POST /talk` | 模型在当前句卡内提议下一句；英文/中文与 state 均由服务端约束 |
| 教学 | `POST /teaching/choose` | 规则生成合法教学候选，模型只返回候选 ID；服务端重验并安全回退 c1 |
| 语音 | `POST /speak` | 独立 TTS，回传受允许域名的音频 URL |
| 语音 | `POST /realtime/offer` | 服务端交换 WebRTC SDP |
| 识物 | `POST /identify` | 图片识别 + 服务端选引导句 |
| 检索 | `GET|POST /guides` | 调试/后台引导句检索 |
| 管理 | `/admin/*`（登录、总览、声音实验） | 独立管理员会话与限流，生产需显式密码 |
| 其它 | 未知 `/api/*` 404 | 统一 JSON 错误，超限返回 413 |

公共模型路由均经服务端；设置了 `APP_PASSPHRASE` 时除 `/config`、`/admin` 外要求 `X-App-Passphrase`。限流在 Express 与 Netlify/Cloudflare 各自注册，多实例仍由平台入口约束。

## 环境变量清单（只列名称与用途，不含值）

- 核心：`DASHSCOPE_API_KEY`、`DASHSCOPE_WORKSPACE_ID`、`DASHSCOPE_REGION`
- 模型覆盖：`PLANNER_MODEL`、`TALKER_MODEL`、`VISION_MODEL`、`REALTIME_MODEL`、`TTS_MODEL`、`EMBEDDING_MODEL`
- 访问/服务：`APP_PASSPHRASE`、`ADMIN_PASSWORD`、`PORT`、`NODE_ENV`、`TRUST_PROXY`、`HTTPS_KEY_FILE`、`HTTPS_CERT_FILE`
- 检索：`RAG_SERVICE_URL`、`RAG_SERVICE_TOKEN`、`RAG_PYTHON`、`RAG_CHROMA_PATH`、`RAG_COLLECTION_NAME`、`RAG_SEED_PATH`、`RAG_EMBEDDING_MODEL`、`RAG_SCORE_THRESHOLD`、`RAG_QUERY_TIMEOUT_MS`、`RAG_SERVICE_HOST`、`RAG_SERVICE_PORT`
- 测试：可选 `CHROME_PATH`

完整默认值和说明见根目录 `README.md` 与 `.env.example`。

## 本轮已补强的 Phase 0 / Phase 1

- 曝光与掌握语义：App 不用 `advanceUnitIfComplete` 由曝光推进单元；`learningEvidence.ts` 将证据确定性派生为 `LearningEvent` 和保守 `KnowledgeState`，曝光 1 或 100 次都只停留“已接触”。
- 备份事务：`importAll` 写入任一键失败后按逆序恢复已写键（原来不存在的键用 `removeItem` 删除），再抛出错误；写入前仍完整校验 schema。
- 本机数据最小化：安全事件/学习证据都不保存原始转写、音频或视频。
- 规则教学总控 v1：`teachingOrchestrator.ts` 根据 `needs_review`、当前活动、年龄和剩余时长产出可追溯 `TeachingDecision`；实际实时/导学入口与侧栏建议使用它，决策日志可备份。显式 transfer 事件、旧曝光迁移、证据门控脚手架已补齐。
- 共享教学业务服务：`shared/tutorService.mjs` 承接两入口的 plan/talk 编排；`shared/courseAuthority.mjs` 对内置课程按服务端目录解析候选，对本机包每次请求重新校验；客户端请求已带 `courseContext`，`/api/plan` JSON 限制提高到 256KB、talk 512KB；新增 `/api/course-catalog` 轻量目录。
- 远端同步与 GitHub Actions：通过仓库专用 SSH Deploy Key 已把 `main` 推送到 `Yutubobo/yaya-little-talks`；首次 CI 运行 [`50592454622`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50592454622) 通过。第二次纯文档提交运行 [`50592862034`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50592862034) 在 Playwright 步骤偶发失败；截图与受控时钟实验共同确认是 `dialogue.spec.ts` superseded-response 用例在慢 CI 下被开场后 4 秒等待计时器插入主动重述，旧测试按调用次数分配句卡而污染 `pendingSpeechResponses` 队列。已把该用例改为暂停时钟 + 按 `childUtterance` 回复，并额外断言子轮转录顺序；连续 30 次通过。CI 的单次重试、HTML 报告/截图/trace 保留为兜底；后续 [`50610055853`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50610055853)、[`50614651271`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50614651271)、[`50617316384`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50617316384) 均通过。
- CI：`.github/workflows/ci.yml` 在 push/PR 运行 `npm ci`、`npm test`、`npm run build` 和 Playwright Chromium 回归；CI 环境带一次自动重试，失败时上传 `playwright-report` 与 `test-results` 7 天。
- TXT/Markdown 教材导入 MVP：`textbookImport.ts` 受控解析 `# 单元`/`## 课`/`### 听一听`/`### 听词点图`（另有 ASCII Listen/Live Dialogue/Point/Listen and Point 别名；标题查找已改 `Object.hasOwn` 防原型链绕过），带行号拒绝 HTML、控制字符、普通段落、非法句长/optionId/重复项；家长面板可粘贴或读文件、编辑元数据、确认权利、预览后导入为版本化课程并自动递增版本；换文件会重置权利确认。仅本地、仅实时对话/听词点图，不支持扫描 OCR/图片/音频或 `guided_reading`。
- 受约束的模型教学决策：`proposeTeachingCandidates` 只在存在多个合法复习候选时给模型选择；`/api/teaching/choose` 服务端重验课程/活动/年龄/动作/概念与安全标记；非法、超时或上游失败回退规则 c1；`selection` 记录选择来源与回退原因。新增 Node 12/min、Netlify 12/min、Cloudflare limiter 配置；旧活动/句卡单候选路径不调用模型。
- 知识点 FSRS 与下一课 LessonPlan：`knowledgeReview.ts` 仅重放 comprehension 证据派生 `nextReviewAt`，不写 KnowledgeStatus/mastery；`review-due` 位于 `needs_review` 之后并只能选复习候选。`lessonPlan.ts` 生成确定性 1–4 步单课计划（时间预算、期望证据、完成标准、pendingReview/pendingDue、start_now/after_previous_step），侧栏展示，Settings 显示本地下次复习日期。独立复核发现并修正了 live 完成标准要求不可达 participation/comprehension 的阻断问题：期望证据按真实活动通道映射（live 仅 exposure/production），LessonPlan 与服务端候选都拒绝不可达证据；另修极端时间戳溢出、临近到期一次性定时器/聚焦刷新与 pendingDue 透明提示。
- Phase 2 结果闭环：`RecordedTeachingDecision` 增加 `planRef` 与 `outcome`；`recordTeachingDecisionOutcome` 不可变、默认不覆盖已有结果（仅显式允许 incomplete→completed 的“再练一次”单向升级），导学完成/未达标/退出、切换入口或模式/课程、刷新关闭、实时结束/启动失败/被替代分别回写 completed/incomplete/interrupted，`evidenceCountDelta` 仅是证据事件增量。独立复核发现并修正：实时 completed 曾把历史已完成活动误当本次完成，现只按本次新增 live exposure 覆盖全部句卡判定；切换/刷新不再悬空；计划对比在仅 planId/时间变化时不再谎称已重排。新 `lessonPlanHistory.ts` 保存最近 12 份实际开始的计划，`compareLessonPlans` 按步骤/focus/pending 差异与匹配 outcome 生成“计划调整说明”；历史纳入备份导出/校验/事务导入，旧备份兼容、坏计划拒绝且不改数据。
- Phase A-1 执行闭环（架构方案 v2.0）：新增 `lessonPlanRun.ts` / `docs/adr/0001-lesson-plan-run.md`，记录 LessonPlanRun/StepRun 的 `pending/ready/running/completed/skipped/blocked/interrupted`、决策/outcome 与真实 `evidenceIds`；Run 最多 30 个，本地 family/student 为 null；完成不降级、再练单向升级、下一步 ready、全部完成才 run completed；内容指纹相同（focus/时间只改 planId）复用同一 run 并重绑 stepId；重载/导入孤儿 running 收束 interrupted+paused。家长设置新增只读「教学执行时间线」；`lessonPlanRuns` 纳入备份校验/导出/事务导入。独立复核无阻断；修了重复 active run、导入孤儿 running、证据上限不一致、长标题移动端溢出和时间线可读性。当前只接实时课与听词点图导学；Phase A-2 重规划与 A-3 其余路径尚未完成。
- Phase A-2a 策略与重规划建议：`teachingStrategies.ts` 注册表 + `sessionReplan.ts` 确定性引擎；优先级固定、supported/planned 分离、`maxRepeats` 预算；App 接实时 talk 失败/沉默与最近 outcome，侧栏显示只读「下一步策略建议」及候选。当前只给建议，不自动执行策略、不调用模型、不持久化本次 repeatCounts；parentPaused/networkError 参数已支持但 App 未完全接线。下一片 A-2b 执行/模型候选/重验。
- Phase A-2b 第一片：`sessionReplanUsage.ts` / ADR 0003；未达标后再次进入导学，匹配的 `show_visual_example` 会先显示目标词/示范句的“先看示范”阶段（不产生证据），点“看好了，开始练习”才开始听辨；`repeat_same_prompt` 正常再导学。usage 按 supported/幂等/60 条/30 分钟窗口记录并传入 repeatCounts，show 用一次回退 repeat、耗尽暂停；`replanUsage` 纳入备份校验/导出/事务导入。live/暂停仍只建议；模型候选、服务端重验与 parent/network 事件尚未接线。
- Phase A-2b-2：`replanChoice.ts` / ADR 0004；重规划策略候选转 TeachingCandidate 并复用 `/api/teaching/choose`，模型只能选候选；未配置/单候选规则，非法/超时/网络失败回退 c1。服务端 strategyId 允许下划线并对 change_strategy 白名单限定 show_visual_example/repeat_same_prompt；usage 可选 selection 记录来源并清洗/迁移/备份。浏览器验证 configured 模型 c2=repeat 生效、无预览、usage selection=model c2。live/pause/parent/network 仍未自动执行；无统一 Agent replan 服务。
- Phase A-2b-3：`parentPaused`/`networkError` 信号接线（ADR 0005）；家长主“结束”（networkError 时保留网络归因）写 interrupted 并建议“家长已暂停”；连接中结束兜底 interrupted；实时 error/session.error、连接 failed/disconnected、start catch 非 DOMException（含 offer 502）给“网络或模型服务失败”，connected 清网络信号；completed 不被覆盖；普通 TTS/摄像头错误不误标。parentSkipped 未接；暂停/网络建议不锁开始、不自动重连；live repeat 仍未真实执行。
- Phase A-3 绘本引导共读：`preferredActivityKey`（家长选书顺序例外；覆盖的 needs_review/due 走 review，未覆盖明确保留；planId 含选书）+ `beginGuidedReading` / `BookReader` 回调（失败改自由翻读，不无决策放行）；首次引导/自由→引导先建 rule-only decision、计划第 1 步与 run，再记 guided_reading 证据；完成写 completed（摘要“共读任务全部走完…独立 1/3”），退出/切自由写 interrupted；自由翻读不建决策、不计入 outcome；再读一次不新开 decision。独立听词点图仍不进链；绘本不调模型。
- Phase B-1 概念图：`conceptGraph.ts` / ADR 0007；统一 Concept/ConceptRelation/ConceptSource/LearningGoal；77 概念、44 关系（23 prerequisite/21 related，词→共读先修只按题干/正确项；内置仅 water→bathtub 第 3 页）、12 目标；目标来源按本单元活动过滤，关系合并两端全部/每次出现来源；来源 documentId/chunkId/page/quoteHash + version；legacy 别名与规范化不重写旧数据；校验先修无环/重复先修边/kind 前缀/目标年龄与来源；导入包反序 pageIndex 仍按页序；纯派生层，未接决策/计划/KnowledgeAnalysis/Agent/UI。
- Phase B-2：`agentContracts.ts` / `knowledgeAgents.ts` / ADR 0008；`AgentRun`、`KnowledgeAnalysis`、`VoiceScript` Schema/校验；Knowledge Analyst 与 Voice Script Agent 规则模板（`rule-template-v1`、0ms 未计时、无模型调用）从概念图+课程来源生成只读解析和 ≤6 段脚本（含听词点图示范例子、相关概念提醒，sourceRefs/promptVersion/confidence/estimatedSeconds）；`runKnowledgeAgents` fail-closed 校验；Settings「知识点解析与语音脚本」按 kind 选概念、显示先备/来源/要点/例子/相关概念、逐段试听/停止、AgentRun 明细；**试听本地 TTS/设备语音，不走实时模型**（realtime active/starting 禁用并提示，切概念/关闭停止）；浏览器 2 项断言默认 word:ball、全 localStorage 仅 performance 可变化、无 agent 存储键、实时中零 realtime 新事件。AgentRun 不持久化；无 LLM/API；先修仍不门控。
- Phase C-1：`pdfTextImport.ts` / ADR 0009 + `pdfjs-dist@5.4.624`（Apache-2.0）动态加载；本机浏览器逐页提取可搜索文本 PDF，校验 `.pdf`/≤8MB/`%PDF-`/≤80 页/≤128k 字符；空/伪造/带 `/Encrypt`（含权限加密）/需密码/无法恢复损坏/无文本拒绝，扫描或无 Unicode 映射页 warning，轻微 xref 损坏可能被 PDF.js 恢复需审核；`PdfImportJob` 内存返回页级 chunk/行/字符（0-based 半开）/textHash/SHA-256 内容指纹（页间空行不归页，page/chunk hash 一致），不存原件/全文；提取文本进入原审核/发布；浏览器 2 项 + Node 3 项；独立复核无阻断并修加密口径/空行归属/别名提示/原型链/换文件权利重置。
- Phase C-2：`textbookImportJobs.ts` / ADR 0010；活动 `sourceRefs`（documentId=`pdf:<contentHash>`、chunkId、page、line/chars 半开、quoteHash）由 `parseTextbookImport(...,{source})` 按行→页→页级 chunk 生成，`validateCoursePackage` 严格校验并在课程库/备份/实时信封中持久化；旧课程无字段仍有效；预览显示“来源页”。本机 `yaya-textbook-import-jobs-v1`（≤20、去重、严格校验、不存 PDF 原件/正文预览）在导入成功后记录，UI 可按元数据筛选、展开、删除（不删课程）、刷新恢复；`Backup.textbookImportJobs` 导出/校验/事务导入（写回规范化 store），旧备份兼容、坏记录拒绝。测试 5 项 + PDF 浏览器扩展。仍无服务端 ImportJob API/私有存储/上传/删除原件/队列/全文检索/向量/Tutor 来源检索；页级来源非段落级；无旧课程回填/删除课程；主 JS 708KB。
- Phase D-1：ADR 0011 / `docs/backend/0001_cloud_archive.sql` / `0002_roles_grants.sql` / `archiveContracts.ts` / `archiveRepository.ts` / `docs/backend/README.md`；**仅设计+本地验证，未部署云**。Postgres 15+ 29 表/82 条 RLS + 0002 角色授权；`learning_events` `(family,student,eventId)` 幂等 + server_seq 游标 + 仅 SELECT/INSERT + payload 契约 UTF-8 ≤20KB/DB≤30KB；角色矩阵（child 仅 read+write_learning 且必须非空 studentIds、parent 无 manage_members、service 仅受控维护角色）；事件/Outbox/游标/幂等契约；五类 Repository 接口 + LocalStorage 适配器（复用现有键/迁移/保存、evidence eventId≤80 幂等、无效 draft 拒绝、单家庭作用域/跨家庭拒绝、child 只可 append）。PGlite 实跑验证跨家庭互读 0 行、跨家庭 insert 与复合 FK 引用拒、parent/child 白名单、child 空白名单 deny-all、member 只读、隐私偏好不可读、归档/恢复、客户端 DELETE 0 行且不级联、export/deletion 伪造 completed/requester/manifest 拒、deletion target/家庭级同意限制、audit/users 防伪造、bootstrap/自封 admin 拒、维护角色删带 import_job 的文档只清 document_id、learning_events 不可改删且不能写 server_seq/无 TRUNCATE、重复 eventId 拒绝；verifier13 的 A–D RLS 缺口、import_jobs SET NULL 误清、archived 锁死与本地契约 bug 已修并加回归。**截至 D-1**仍无云账号/认证中间件/真实 RemoteRepository/同步服务端/Outbox/feature flag/导出删除撤销 Worker/pgvector/真实供应商验收；D-2 已补客户端骨架（见下）；App 仍 localStorage。
- Phase D-2：ADR 0012 / `archiveSync.ts` / `archiveOutbox.ts` / `archiveRemoteRepository.ts`；**无真实后端/账号/同步端点，feature flag 默认关，App 未接入**。Memory + 真实 IndexedDB outbox（浏览器测试写入/重开/删除/校验）；同步客户端 enqueue 幂等/角色与作用域/deviceId 统一、flush **同实例串行化**/到期批量/回执子集与重叠/坏 serverTime 校验/先持久化游标再只删确认项/指数退避 1s→300s 封顶/**单实例下游标只增**/scoped localStorage 游标/不匹配游标忽略；网络失败/部分回执/坏回执不丢不推进；HTTP transport 占位（fake fetch，path 补 `/`）；RemoteRepository 抽象委托 + flag/actor 预检，多家庭由服务端 RLS 决定。Node 441、UI 98、build 主 JS 708KB（D-2 模块不进入 App bundle）。仍无 pull/多设备合并/冲突/定时同步/后台 flush/死信/真实服务端/认证 token/限流/真实云端验收；跨实例/跨标签并发可能重复发送/游标回退（单实例已串行化）；IndexedDB 仅 Chromium 测试；outbox 无配额/清理/attempts 上限。verifier14 无阻断；已修并发/退避/NaN batch/游标/deviceId/IDB 等发现。
- Phase D-3：ADR 0013 / `archiveAudit.ts` / `archiveDeletion.ts` / `archiveExport.ts` / `archiveRevocation.ts`；**纯编排 + 内存适配器；无真实 DB/对象存储/向量/缓存/备份/Worker、无 API/UI、未接入 App**。审计只追加（重复 id 拒、随机 nonce、不写原始媒体/正文/对象 key/token；residual 明细只留 manifest）；删除状态机 queued→running→completed|failed、manifest 五步 DB→对象→向量→缓存→备份（scheduled 非立即删）、执行前步骤校验、失败恢复、verify 残留/畸形/任一步失败不 completed、completed 幂等、family/consent 仅 admin/service、student 白名单、document/asset 自 D-4a 起强制 ownership resolver、跨家庭拒、审计只安全摘要/数量；导出受限 parent 白名单、过期/无效 expiresAt failed、跨家庭 familyId 泄漏 fail-closed 不写对象、checksum/bytes/expiry、writer bytes 必须与正文一致否则 failed、writer/source 失败安全摘要、审计无正文、completed 幂等；同意撤销先资格校验再读 consent 防 oracle、学生级白名单外/不存在统一 INVALID_EVENT、家庭级仅 admin/service、revokedAt + follow-up（自动补 studentId）删除、失败 errors + failed job 不伪造完成、重复撤销幂等。测试 4 项（含 verifier15 三个阻断回归：审计无 key、删除 target 授权、存在性 oracle；以及 same-now 重试/畸形 verify/过期/无效 expiry/bytes 一致/bytes 不一致）。复验确认 3 阻断关闭无新阻断。边界：无真实 DB 事务/SDK/孤儿对象枚举/Worker/队列/定时重试/审计链/API/云验收；SQL job 表未接内存 job；consent 撤销与 follow-up 清理非原子，已撤销后重复调用不自动重试 failed deletion；verify 残留后重试只再 verify（需人工清理/按旧 manifest 重放）；execute 不重新认证 actor；scanForeignFamily 仅字符串字段；document/asset 归属解析由 D-4a 强制（见下）；Node 445、UI 98、build 主 JS 708KB（D-3 模块不进入 App bundle）。
- Phase D-4a：ADR 0014 / `archiveOwnership.ts`；**纯接口 + 内存 resolver + 编排强制；无真实 DB 归属查询/API/schema 变更/UI**。`ArchiveOwnershipResolver`、`createMemoryArchiveOwnershipResolver`、`resolveOwnedDeletionTarget`；`createDeletionJob` 对 document/asset 强制 ownership（缺 resolver 即使 admin 也拒），先家庭级 delete 资格校验再解析，归属学生过 `actorCan`（受限 parent 白名单；越权/不存在/owner=null 非 admin 统一 INVALID_EVENT），owner=null 仅 admin/service，自定义 resolver 返回 undefined/缺字段比照归属无效，声明 studentId 与真实归属不一致拒绝，manifest 回填服务端解析值；`authorizeDeletion` 直接调用不再接受 document/asset；`revokeConsentAndPurge` 透传 ownership；consent 的 asset follow-up 按真实归属校验。测试 1 项 + lifecycle 4 项更新（自报 a1 删 a2、缺 resolver、无归属家庭资源、consent follow-up、malformed resolver）。verifier16 无阻断。边界：D-1 schema 的 textbook_documents/content_assets 无 student_id 归属列，真实 DB resolver 需 D-4 schema/归属推导；此前真实 document/asset 仅 admin/service 可删（无声明），有学生归属的 media-consent follow-up 因 consent.studentId 自动补充与 owner=null 不一致，parent 与 admin 都会失败并进入 errors（不伪造完成）；不解决 student target oracle；resolver 异常上抛。Node 446、UI 98、build 主 JS 708KB（D-4a 不进入 App bundle）。
- Phase D-4b：ADR 0015 / `docs/backend/0003_archive_ownership.sql` / `archiveOwnershipSql.ts` / `archiveOwnershipSql.test.mjs`；**可选 SQL 迁移 + SQL 解析器 + PGlite 本地联调；无真实云 DB/连接池/部署/API/Worker/UI**。0003 为 textbook_documents/content_assets 增加可空 student_id（NULL=家庭级）、复合 FK（family,student）→students on delete set null(student_id)（防跨家庭、删学生保留 family_id）、索引、幂等；不新增表/策略，RLS 不变；SQL resolver 最小 query 接口，document/asset 按 family+id 读归属，排除 deleted/deleted_at（pending_delete 可解析），缺失/跨家庭→null，非法归属抛 INVALID_EVENT；PGlite 实测复合 FK 拒绝、删学生只清归属、RLS 下受限 parent a1/a2 归属解析、自报 a1 删 a2 拒、a1 允许、owner=null 非 admin 拒、adminB 隔离、跨家庭解析前拒。边界：未执行 0003 无归属列；既有行未回填、无写入入口/触发器/导入校验；0003 单独执行时 parent 可经 family_parent_insert/update 写本家庭 student_id 后绕过白名单（D-4c 0004 已关闭 archive_app 绕过）；owner=null 的 student-consent follow-up 仍失败（errors）；BYPASSRLS Worker 依赖 actor/job 可信；未跑真实 Postgres/连接池/Worker/API 验收。Node 448、UI 98、build 主 JS 708KB（D-4b 不进入 App bundle）。
- Phase D-4c：ADR 0016 / `docs/backend/0004_ownership_write_guard.sql` / `archiveOwnershipGuard.test.mjs`；**可选 SQL 加固 + PGlite 权限/对抗联调；无真实云 DB/连接池/部署/API/Worker/UI**。0004 在 0002+0003 后：收回 archive_app 对 document/asset 表级 INSERT/UPDATE，INSERT 按列授予除 student_id 外全部列，UPDATE 另收回关联/定位列（doc 仅 title/source_type/content_hash/status/created_at/deleted_at；asset 仅 mime_type/byte_size/sha256/encryption_key_ref/status/created_at/deleted_at）；archive_app（含 admin/parent）不能直接写 student_id 或 UPDATE 关联/定位列，普通列/读取/RLS 不变；新增仅 family_admin 的 SECURITY DEFINER RPC `app.set_archive_target_student`（search_path 固定、revoke PUBLIC、grant archive_app、同家庭学生 23503、目标不存在/跨家庭 P0002、NULL=家庭级、document/asset 常量映射+参数化）。PGlite 实测：limited parent 直接写/RPC 均失败；resolver 仍返 a2 → createDeletionJob 拒；admin RPC 改归 a1 后 resolver 跟随、asset-a2 仍拒；has_column_privilege/函数执行权断言；admin 直写 student_id 也拒。边界：可选迁移；未执行 0004 仍暴露 0003 parent 写归属绕过；需 0002+0003 后执行；未来加列要补列级 GRANT；service/BYPASSRLS 维护角色仍可直接写归属；family_admin 可任意改同家庭归属（管理员权限，非越权）；parent 无上传设归属 RPC/API/UI；不保证 asset/document 归属一致；无审计/审批/变更历史；不替代认证层；无真实 Postgres 验收。Node 450、UI 98、build 主 JS 708KB（D-4c 不进入 App bundle）。verifier18 无阻断；复核后追加：UPDATE 同时收回关联/定位列（doc document_id/family_id；asset asset_id/family_id/document_id/storage_key），关闭 parent 改挂 asset 到白名单文档后借级联删除的路径；空串 student_id 显式 22023；测试锁定 CTE/ON CONFLICT/关联列 UPDATE/PUBLIC execute（带 schema usage 的 outsider）；parent 仍可改 title/status/deleted_at 等非保护列（Worker 不得据软删状态直接物理删除）；重跑 0002 风险与 owner/迁移 role 执行要求已披露。

- Phase D-4d：ADR 0017 / `archiveAuditSql.ts` / `archiveJobStoreSql.ts` / `archiveJobStoreSql.test.mjs`；**SQL 审计 Sink + Job Store 映射 + PGlite 本地联调；无真实 Worker/队列/API/部署/UI，未自动接入 D-3 编排**。`createSqlArchiveAuditSink` 写/读 audit_logs（校验、重复 audit_id 主键拒、按家庭时间排序、jsonb/timestamp 兼容、无正文/key；archive_app 无 INSERT 策略，需 Worker/维护角色）；`createSqlArchiveJobStore` 映射 D-3 Deletion/Export job ↔ deletion_jobs/export_jobs（manifest/payload/storage_key/expiry/completedAt、immutable 身份 WHERE 保护、无效 manifest 抛错、save/get/list、未知 null）；PGlite 实测删除 queued→completed 往返+审计 requested/completed、导出往返/checksum/storage_key/受限 parent 映射/审计顺序、archive_app 可读/queued 空 manifest 请求、完整 manifest 被 RLS 拒、UPDATE 状态不生效、不能写审计、重复审计拒；0005 导出请求 payload 必须 `{}`（伪造 allowedStudentIds 被拒），store payload schemaVersion:1，空 payload 请求 getExportJob fail-closed。边界：app 请求行 manifest='{}'/payload='{}' 不能直接 store 加载、无 Worker 初始化/重新授权流程；无 claim/lease/乐观锁/并发互斥；job+audit 非原子；无轮询/重试/死信；未实现 blocked/expired；无审计链/保留策略；需 worker/owner 连接；无真实 Postgres/云验收。Node 452、UI 98、build 主 JS 708KB（D-4d 不进入 App bundle）。

- Phase D-4e：ADR 0018 / `archiveWorkerRequests.ts` / `archiveWorkerRequests.test.mjs`；**Worker 请求→job 的重新授权/初始化 + PGlite 联调；无 claim/lease/队列/真实 Worker/API/UI**。`listQueuedDeletionRequests`（queued 空 manifest）/`listQueuedExportRequests`（queued 空 payload）只读请求；`loadArchiveActorForRequest` 从 family_memberships 当前 active 行重建 actor；`createDeletionJobFromRequest` **重读请求行**（queued/空 manifest；重放拒）并要求 actor=DB requested_by；重新校验 target 同家庭（family targetId=familyId；student/consent 查 DB；跨家庭/不存在/超级用户写入的跨家庭 family/consent/student 请求均拒）；doc/asset 需 ownership resolver；D-1 允许的 parent doc-a2 请求被 Worker 拒且保持 queued；`createExportJobFromRequest` 重读请求行、不读 payload，按 actor 当前 student_ids 重算 allowed（limited→a1、admin→null 全部），requested=null，**Worker now 定 expiry=now+7d（不用客户端 created_at/expires_at）**；复用请求 ID、requested 审计同 ID；createDeletionJob/createExportJob 新增受控 jobId 覆盖；**新增 0006 收紧 deletion_jobs INSERT 策略（family target=family、consent 同家庭存在、student 白名单）**。边界：无 claim/lease/队列/并发锁/事务；list 后重复处理（create 重读但非原子）；无拒绝/阻塞回写/失败审计；无轮询/重试/死信/blocked/expired；读取→执行/保存 TOCTOU；Worker now 重新计时（无请求最大等待）；请求不能指定学生子集；list 坏行整批抛错、limit 无分页；ID 覆盖不查重；测试 superuser 为 Worker；无真实 Postgres/云验收。Node 454、UI 98、build 主 JS 708KB（D-4e 不进入 App bundle）。

## 仍是后续阶段（不假装完成）

- plan/talk 已收敛到 `shared/tutorService.mjs` + `shared/courseAuthority.mjs`（没有强制套用 `server/services` 目录名）；identify/speak 等仍主要留在各自入口适配，后续可按同样模式迁移。
- 教材导入目前是受限 JSON 课程包 + 受控 TXT/Markdown + C-1/C-2 可搜索文本 PDF 本机导入（活动级页 chunk sourceRefs、本机来源记录/备份）；仍未实现 EPUB/DOCX/OCR、服务端文件上传/私有存储/队列、全文检索/向量索引、段落级精确来源、逐项修订；不执行上传内容，JSON 仅引用内置词库与随包四本 CC BY 绘本。
- Phase 2 仍未完成：outcome 已能驱动导学的有限重规划，但 live 重规划/长期多课规划/先修关系/人工干预/回放未完成；完成标准仍是文字标准而非逐步自动判定；Run/时间线覆盖实时课、听词点图导学与绘本引导共读，独立听词点图仍不在链内；模型只在多合法复习候选或导学重规划候选的分歧中参与，新内容和实时活动通常为单候选规则直出。
- 详细核对与后续顺序见 [`requirements-gap.md`](requirements-gap.md)。
- `KnowledgeState` 是本机确定性规则 v1，尚未接真实教学实验校准；没有云端学生档案、家庭多租户、同步、删除/保留后台。
- 声音守护为本机启发式 MVP，只覆盖实时麦克风流；阈值需实机标定，未验证真实哭声/脏话识别准确率。
- 生产 JS 分块超过 500KB 的非阻断告警需后续按路由拆包。
