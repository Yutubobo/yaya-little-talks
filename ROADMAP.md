# 芽芽 · 一起说：落地状态与下一阶段路线

更新日期：2026-12-23。起点为上游 `main` 的 `2814e5f`；本地首个提交为 `266ff4e`，第二轮四项升级为 `811b331`。本轮继续按《芽芽AI自主教学系统升级工程实施方案》v1.0 的 Phase 0/1 顺序改造，并新增独立本机声音守护。

## 1. 产品目标

这不是“会聊天的英语玩具”，而是一位面向 23–36 个月幼儿的**自主启蒙老师**：

1. 有明确的教学目标和教材进度，知道今天教什么、练到哪一步、何时复习。
2. 能根据孩子刚才的可观察回应选择示范、提示、重试、换活动或结束。
3. 下一步由确定性课堂规则掌握，模型不能自由加课、改阶段、改目标或编造教材。
4. 家长容易开始、能看懂今天学什么；孩子端以听、看、指、说为主，不用打分和批评。
5. 曝光、发声、点选和转写证据分开记录，不把“听过/出过声/点对一次”包装成“掌握”。
6. 内容来源、许可和教材版本清楚。

## 2. 本轮已经落地

### A. 版本化课程包与许可校验

- 新增 `src/lib/coursePackage.ts`：`yaya-course-package` v1 明确描述 `教材 → 单元 → 课 → 活动`，包含稳定 ID、递增 revision、年龄范围、许可、署名、单元/课/活动限制和资源引用校验。
- 三种可执行活动：`live_dialogue`、`guided_words`、`guided_reading`；单元可选 `ageMonths`，课堂按孩子实际月龄选择适龄活动。
- 内置 `yaya-starter-23-36` r1：8 个原单元（每个含实时 + 听词点图）+ 4 个 Book Dash 绘本共读单元，共 20 个活动、11 个共读任务。
- 家长设置新增「教材与课程包」：下载示例模板、导入 JSON、查看当前版本/许可/权限人/署名、切换教材。导入只保存在本机，不执行内容、不请求外部资源。
- 许可只接受项目自有或开放许可声明，检查标准许可链接、权利人、署名和随包绘本 credits；明确标为“声明校验，不替代法律审查”。
- 课程库存入 `yaya-course-library-v1`，同 ID 必须递增 revision，最多 6 套；损坏数据回退内置课程。格式文档见 `docs/COURSE_PACKAGE.md`。

### B. 一个课堂进度与受限的模型角色

- 新增 `src/lib/classroom.ts`，统一进度 `yaya-classroom-v1` 按 `packageId + revision` 保存，每个活动保存状态、时间、曝光、发声、点选独立/提示后/揭示、语音命中/部分命中和已听实时句。
- 实时学习、听词点图、引导共读从同一个课程包与进度取当前课/活动：
  - 实时句卡候选只来自当前 `live_dialogue`（已听句 + 每轮至多 5 个新句）；没有实时活动会诚实提示，不偷偷退回内置课程。
  - 听词点图将当前 `guided_words` 活动映射为目标词，全部目标词均出现一次零错独立点对才完成活动；否则下次继续同一课。
  - 引导共读完成对应当前课程包的 `guided_reading` 活动；自由翻读只写曝光证据。
- 实时阶段仍由 `sessionLoop.ts` 确定性控制；服务端 `/api/talk` 现在**强制返回请求方控制器给定的 `state`**，模型只能从当前计划句卡提议英文/中文。模型不能借 `state` 改回合，也不能输出计划外句子或改写译文。
- 孩子出生日期进入新阶段时，课堂位置自动聚焦该阶段的适龄活动（内置单元年龄 23–25/25–27/27–30/30–36），不把别的龄段做完的活动算到当前课程路径里。

### C. 分账证据

- 新增 `src/lib/evidence.ts` 与本机 `yaya-evidence-v1`（最多 600 条有限事件，不含原始转写）：
  - `exposure`：完整播放/自由翻读听到；
  - `vocalization`：实时语音检测到孩子发声；
  - `selection`：三选一命中/未中、独立/提示后/揭示；
  - `speech_target`：实时转写与当前目标句的部分/完全文字重合，或“其他”，绝不存原文。
- 证据带上下文（live/guided_words/guided_reading/free_reading）和活动 key，实时、导学、绘本分别累加到各自活动；家长设置显示四类计数和明细。
- **App 已不再调用 `advanceUnitIfComplete` 用播放曝光推进单元**；FSRS 只保留为复习节奏。旧 `isUnitComplete`/`advanceUnitIfComplete` 只作为历史数据和旧测试保留，不再是课堂完成判定。
- 备份可选择导出/恢复 `courseLibrary`、`classroom`、`evidence`，并继续兼容旧备份与旧的 `guidedLessons` 字段。

### D. 可选绘本引导共读

- 保留原「自由翻读」：逐页 TTS、停 4 秒后手动翻页、最多 5 分钟。
- 新增 `guidedReading.ts` 与 `GuidedBookReader.tsx`：每页先朗读原句，再读问题，等待孩子在三张图卡中点选；第一次错指出所点并重问，两次错揭示正确图后自动下一页；完成页展示独立/提示后数量和总点按次数，明确不代表读懂或掌握。
- 从设置可直接选「自由翻读」或「引导共读」，绘本页顶栏也可双向切换。内置课程包为四本 CC BY 4.0 绘本人工编写 11 个共读任务；没有脚本的课程包/书仍可自由翻读。

### E. 按实施方案 v1.0 的第二轮增量

- **学习事件与知识状态（Phase 1 规则 MVP）**：新增 `src/lib/learningEvidence.ts`，从现有证据账本确定性派生带稳定 ID 的 `LearningEvent`（曝光/参与/理解/候选表达），不另存一份会漂移的事实。`evaluateKnowledgeStates` 输出 `unknown / introduced / developing / likely_mastered / needs_review`、置信度、证据数与策略版本 `yaya-learning-policy-v1`；曝光 1 次或 100 次都不会增加成功理解证据，ASR 文字命中最高 0.55 且不能单独达到“证据较充分”，需跨活动、跨日期累计至少 3 次独立理解成功（在规则阈值内）。家长设置展示规则状态，不展示为权威分数。
- **备份写入事务化（P0-05）**：`importAll` 先校验全部数据，再记录每个目标键旧值；任意写入失败会按逆序恢复已写键（新键用 `removeItem` 删除）并抛出“已回滚到导入前状态”，不再留下半导入状态。
- **工程基线（Phase 0 文档/CI）**：新增 `docs/audit/baseline.md`（commit、命令、路由、环境变量、测试结果与未验证边界）和 `.github/workflows/ci.yml`（Node 24：npm ci、Node 测试、构建、Playwright Chromium 回归）。
- **独立本机声音守护（未在原仓库发现旧实现，新落地 MVP）**：核对 `main` 全部文件、历史提交和远端 `feature/low-latency-persona` WIP 分支后，没有发现哭声/脏话/音量异常相关代码。新实现包括 `safety.ts`（保守中英文词表与有限事件）、`audioSafety.ts`（本地 dBFS/频段占比/峰值频率的持续窗口和冷却）、`useAudioSafetyAgent.ts`（独立 Hook 旁路读取实时麦克风流）与家长提醒横幅：
  - 默认关闭，家长设置开启；只复用实时麦克风流、不录音、不上传音频、不保存转写原文；事件最多 60 条，与学习证据/知识状态分开。
  - 疑似持续哭闹样声音（≥2.4s 的 -21dBFS/250–1200Hz能量占比≥0.55等条件）或成人不当转写 → 暂停课堂（静音+停止朗读）并显示家长安全提醒，家长确认后恢复；成人不当转写不进入儿童聊天、FSRS、学习证据或 TALKER。
  - 持续较大声（≥1.1s、-10dBFS）只提醒、不自动暂停，不指控任何人。所有声学结果都标注“可能/疑似”，不是确定身份或情绪判断，阈值尚未在真实家庭标定。详见 `docs/SAFETY_AGENT.md`。
- 上述知识状态目前是本地规则估计，不接远端学生档案；Phase 3 的 OCR/EPUB/DOCX 与服务端 PDF 来源流水线、Phase 4 云档案仍未实施（可搜索文本 PDF 已有 C-1 本机 MVP）。

### F. 规则优先教学总控 v1（本轮）

- 新增 `src/lib/teachingOrchestrator.ts`：输入课程包、课堂进度、`KnowledgeState[]`、月龄、剩余时长和可选模式，输出带版本的 `TeachingDecision`（动作、策略、目标活动、概念/内容 ID、期望证据、难度、理由、证据 ID、策略版本、安全标记）。
- 决策优先级：时间不足 1 分钟先 `finish`；`needs_review` 概念优先进入对应复习活动；否则保持当前未完成/选下一项适龄活动；全部体验后进入短复习。活动类型映射为 `demonstrate/guide/play/advance/review/ask`；所选模式不存在时 `pause + mode_unavailable`，不偷偷用别的内容。
- 实际接入：侧栏「教材进度」显示下一步规则建议及理由；点击开始实时学习或「跟芽芽上课」时使用 `decideNextTeachingAction` 选活动，并把决策追加到 `yaya-teaching-decisions-v1`（最多 60 条，可随备份导出恢复）。真实浏览器测试验证了“需再复习的 toy 概念会优先选择另一单元活动”，并记录证据 ID 与理由。
- Phase 1 缺口补齐：生成显式 `transfer` 事件；历史 curriculum 曝光幂等迁移为仅 `exposure`；`KnowledgeState.evidenceIds` 可追溯；`advanceDialogueScaffold` 不再因“含英文字母”升级，要求高置信目标句文字重合且连续两次。
- 仍未完成：决策结果回写、多课长期规划、人工干预/回放界面、真实学习效果校准；后续增量（I/J 节）已加入受约束模型选择、知识点 FSRS 到期复习和单课 LessonPlan；当前仍不是完整 LLM 总控。

### G. 服务端权威内置课程与共享教学服务（本轮）

- **远端推送与 CI 现状**：已通过仓库专用 Deploy Key（SSH over 443）把本地 `main` 推送到 `https://github.com/Yutubobo/yaya-little-talks`；首次 GitHub Actions `CI` 运行 [`50592454622`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50592454622) 通过（`ubuntu-latest`、Node 24：`npm ci` → `npm test` → `npm run build` → 安装 Chromium → `npm run test:ui`）。第二次纯文档提交运行 [`50592862034`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50592862034) 在 Playwright 的 `dialogue.spec.ts` superseded-response 用例偶发失败；已加 CI 单次重试与失败报告/trace 兜底，并继续定位根因：慢 CI 下开场后 4 秒等待计时器抢先触发主动重述，旧测试按 `/api/talk` 调用次数分配句卡并把开场回复误当 child turn，导致 `pendingSpeechResponses` 队列多出一项、`new-response` 也被取消。该用例已改为**暂停时钟**并按 `childUtterance` 分配回复，连续重复 30 次通过；后续运行 [`50610055853`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50610055853)、[`50614651271`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50614651271)、[`50617316384`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50617316384) 均通过。
- 新增 `shared/tutorService.mjs`（`runPlanTurn` / `runTalkTurn`）：规划、对话、课程上下文解析、回退与错误语义统一在两入口共享的教学服务中；Node 与 Netlify/Cloudflare 入口只保留 HTTP/JSON、限流、口令、CORS 适配，重复业务编排已收敛。
- 新增 `shared/courseAuthority.mjs`：内置课程实时上下文由服务端目录按 `packageId + revision + activityKey + 年龄` 解析并生成候选；调用方提供的 `sentenceCandidates` 被忽略。TALKER 计划必须属于解析出的实时活动句或服务端内置参考句型库，伪造句卡直接 400 且不调用模型。
- 本机导入课程包：客户端随实时上下文携带包信封，服务端每次请求重新做完整课程包校验（许可、署名、结构、活动类型、版本、月龄），只从对应 `live_dialogue` 活动生成候选，再返回不含完整包正文的课程描述。plan/talk JSON 限制提高到 256KB/512KB。
- 新增 `GET /api/course-catalog`（托管入口对应路径）只返回内置课程版本、单元/课/活动类型、实时句 ID 等元数据，不返回正文或私有导入包。客户端 plan/talk 已携带 `courseContext`，每日句卡 `scopeKey` 包含课程身份；浏览器回归验证请求带上内置上下文。
- 边界：没有 `courseContext` 的旧调用仍兼容旧白名单路径；本机导入包尚未上传/持久注册到服务端，因而不支持客户端只传 packageId；要真正实现方案里的服务端课程包注册表/多实例共享，仍需先确定数据库/对象存储与账号权限模型。

### H. TXT / Markdown 教材导入 MVP（Phase 3 起点，本轮）

- 新增 `src/lib/textbookImport.ts`：受控解析 `# 单元`、`## 课`、`### 听一听`（或“实时对话”）、`### 听词点图` 和 `-` 列表，生成符合 `yaya-course-package` v1 的草稿；自动生成稳定单元/课/活动/句子 ID，复用现有许可、版本、安装和课堂流程。
- 安全与可靠性：只接受 `.txt`/`.md`/`.markdown`、UTF-8、文件≤512KB、正文≤128,000 字符；拒绝 HTML 标签、控制字符、普通段落、非法英文句长、未知 `optionId`、重复条目、空单元/空课；错误带具体行号，不静默丢弃。正文不作为系统指令、不执行、不上传。
- 新增 `src/components/TextbookImportPanel.tsx` 家长预览与确认：粘贴文本或读取文件、编辑标题/ID/版本/月龄/权利人/署名/可选来源、预览单元/课/活动/句数、勾选权利确认；导入后切换当前课程并自动把版本加 1。课程包仍在 `yaya-course-library-v1`，随备份导出恢复；实时课堂的 `courseContext.source=local` 带完整信封，由服务端重新校验。
- 已验证浏览器流程：文本/文件导入、错误行、权利确认、预览、课程库安装、版本递增、本机课程上下文传入 `/api/plan`。Node 测试覆盖确定性、安全拒绝、BOM/CRLF、自定义内容与安装校验。
- 仍未完成：EPUB/DOCX、OCR、文件上传解析服务、服务端/活动级页码来源、家长逐项修订、教材向量索引与跨设备教材库；`guided_reading` 文本生成也留给后续。PDF 文本提取已由 C-1 完成本机 MVP（页级来源仅内存）。

### I. 受约束的模型教学决策（Phase 2 增量）

- `proposeTeachingCandidates` 只在规则真实出现多个合法复习候选时生成多个候选；只要规则首选是 `review-needs`，候选集只能是复习候选，不能借模型选择绕过复习优先。指定了家长活动模式时，候选不跨模式。
- 新增 `POST /api/teaching/choose`（托管入口 `/functions/v1/app/teaching/choose`）与 `shared/teachingChoice.mjs`：服务端重新验证课程包版本/许可/本机包信封、活动所属与月龄、动作与活动类型、概念必须属于该活动、期望证据/难度、候选不重复与安全标记；模型只能从候选 ID 中选择。
- 新增 `runTeachingChoiceTurn`：上游失败、超时、非 JSON/候选外 ID 一律安全回退 `c1`；没有分歧时不调用模型。`selection` 写入教学决策日志：`mode`、候选集合、命中 ID、prompt 版本、model、回退原因，随备份保存。
- Node、Netlify、Cloudflare 均增加独立限流（12/分钟）；提示注入测试把候选标题/理由放在 user JSON 并声明不可信，系统提示禁止新增/改写候选或调用工具。
- 浏览器测试证明：两个合法复习候选时模型返回 `c2` 会真正打开对应活动；非法 `c9` 会回退规则首选并记录 `fallback` 原因。决策结果回写已由 K 节补齐；当时仍缺的会话内重规划见 M–P、纯派生概念图见 R（未接调度）；人工干预仍缺。完整核对见 `docs/audit/requirements-gap.md`。

### J. 知识点 FSRS 到期复习与下一课 LessonPlan

- 新增 `src/lib/knowledgeReview.ts`：独立确定性 FSRS 排期（关闭 fuzz/短期），仅 comprehension 驱动，`success→Good`、`partial→Hard`、`incorrect→Again`；曝光/参与/表达/transfer 不推进，FSRS 数字 state/评级不写进 KnowledgeStatus 或 mastery。无 comprehension 的概念无排期。
- `KnowledgeState.nextReviewAt` 现在由 `evaluateKnowledgeStates` 从排期填充；`isKnowledgeReviewDue` 以真实时间戳判断 due。教学总控在 `needs_review` 之后、自然推进之前给出 `review-due`，到期候选同样只能选复习动作，不能绕过复习优先/家长模式；家长设置显示下次复习日期。
- 新增 `src/lib/lessonPlan.ts` 的 `buildLessonPlan`：确定性单课 LessonPlan（`yaya-lesson-plan-v1`），首步为规则首选，后续只取合法候选，1–4 步；包含目标活动、概念、期望证据、理由、时间预算、可核验完成标准、`pendingReviewConceptIds` 与 `start_now/after_previous_step` 就绪标记。不足 1 分钟 `wrap_up`、无活动 `no_content`。
- App 侧栏现在展示「下一课计划」：时间预算、有序步骤、期望证据、折叠的完成标准与未覆盖复习告警；原“建议”理由保留。计划只是建议，不会自动连播，前一步完成后要用最新进度/知识状态重算。
- 浏览器测试覆盖：3 步新学生计划与完成标准；FSRS 到期证据使侧栏/导学选择 `review-due` 并显示“下次复习 2026-12-13”；规则/模型既有选择与回退无回归。决策结果回写由 K 节补齐；仍缺：跨多课长期规划、会话内重规划、人工干预。

### K. Phase 2 结果闭环：计划绑定、outcome、计划历史与调整说明（本轮）

- `RecordedTeachingDecision` 新增 `planRef`（planId/stepId/order）与 `outcome`（completed/incomplete/interrupted、recordedAt、activityKey、resultSummary、evidenceCountDelta）。`recordTeachingDecisionOutcome` 不可变且默认不覆盖已有 outcome；仅显式 `allowIncompleteToCompleted` 允许同一导学“再练一次”从 incomplete 单向升级 completed，completed→interrupted 等降级仍拒绝；错误活动键、非法状态、坏日期、空摘要安全拒绝；旧日志迁移保留新字段。
- 开始导学/实时课时保存当时的 LessonPlan 并绑定匹配步骤；模型候选不在计划中时 `planRef` 留空，不猜测。导学全部独立找对且活动完成→`completed`，未全部达标→`incomplete`，提前退出/切换入口或模式/课程切换/导入备份/刷新关闭/被新决策替代/实时结束/启动失败→`interrupted`；重复关闭幂等。实时完成只按**本次新增 live exposure**覆盖全部句卡判定，历史已完成不会冒充；`evidenceCountDelta` 仅是账本事件增量，不代表掌握。
- 新增 `src/lib/lessonPlanHistory.ts`（`yaya-lesson-plans-v1`，最多 12 条）：计划只在开始活动时追加，`compareLessonPlans` 比较上一份/当前计划的第一步、步骤、focus、pending 变化，并只按匹配 planId 的最新 outcome 解释“上一计划已完成/未达标/提前结束，下一步已调整/重排”；若只有 planId/时间变化而内容一致，只说“步骤未变化（仅计划标识更新）”；无结果时不编造调整原因。历史支持安全加载/迁移/保存。
- 侧栏「下一课计划」新增「计划调整说明」与可展开“查看计划变化”；家长导入/导出备份现在包含 lessonPlanHistory（旧备份无该字段兼容；坏计划条目会拒绝整次导入并保持原数据）。
- 6 个新浏览器场景覆盖：导学完成→completed + planRef + 调整说明 + 刷新保留；提前退出→interrupted 不伪造完成 + focus 刷新不夸大重排；实时结束→interrupted 并关联实时步骤；已完成 live 再次进入立即结束→interrupted 0/N（不冒充完成）；导学中刷新→interrupted 回写；未全部达标→“再练一次”→3/3 后同一 outcome 升级 completed。Node 新增 39 项（结果日志 14、计划历史 25）；备份往返/坏计划拒绝回归。仍缺：用结果驱动会话内重规划、跨多课长期计划、先修图、人工回放。

### L. Phase A-1 执行闭环：LessonPlanRun、evidenceIds 与家长时间线（v2.0 方案）

- 按架构方案 v2.0 的 Phase A 先做可验收切片：新增 `src/lib/lessonPlanRun.ts` 与 `docs/adr/0001-lesson-plan-run.md`；复用现有 LessonPlan/planRef/outcome，不另建计划与 Outcome 表。`LessonPlanRun`/`LessonPlanStepRun` 记录 `pending / ready / running / completed / skipped / blocked / interrupted`，与现有 decision outcome 关联；同 planId 或**内容指纹相同**（focus/时间只改 planId）的 run 复用并重绑 stepId；下一步 ready、全部完成才 run completed、incomplete/interrupted→paused；completed 不降级，再练可 blocked→completed 升级；最多 30 个 run；`familyId/studentId` 暂 null；重载/导入遇到无进行中课堂的 running step 收束为 interrupted+paused。
- Outcome 新增可选 `evidenceIds`（来自本次证据账本快照后的新增事件 ID，非模型文本），App 不传显式 delta，由清洗后的 IDs 派生 `evidenceCountDelta`，共同上限 120；迁移/幂等/升级规则与既有 outcome 兼容；App 开始导学/实时课时存 run、结束/刷新/替代时回写 outcome 与 run。
- 家长设置新增只读「教学执行时间线」：最近 3 个 run 的步骤、状态、当前/下一步、决策 ID、结果摘要、证据数量与展开证据 ID；标题优先当前/最近步骤，长标题换行，字号/对比度按可读性调整。`lessonPlanRuns` 纳入备份校验/导出/事务导入；坏 run 拒绝整次导入。`lessonPlanHistory` 仍负责计划对比。
- Node 新增 47 项（LessonPlanRun 40 + outcome evidenceIds 7）；浏览器扩展了 run/step/timeline/evidenceIds/focus 复用断言；独立复核无阻断，重点修了重复 active run、导入孤儿 running、证据上限不一致与移动端溢出。下一片：Phase A-2 会话内重规划 + 策略注册表，再 A-3 绘本/点图路径接入。

### M. Phase A-2 第一切片：策略注册表与确定性重规划建议（v2.0 方案）

- 新增 `teachingStrategies.ts` 注册表：现有 orchestrator 全部 strategyId + 新重规划策略；声明 action/活动类型/触发/按活动类型的期望证据/`maxRepeats`/fallback/说明/`supported`。shorten_sentence、switch_to_pointing、guided_choice_2_options、parent_assisted_turn、review_in_new_context 标为 planned，不能进候选。
- 新增 `sessionReplan.ts` 确定性优先级：时间不足 → 家长暂停/跳过 → 网络失败 → 连续沉默≥2 → talk 失败≥2 → 未达标/连续未命中 → 中断 → 已完成 → 无信号；guided 优先 show_visual_example + repeat_same_prompt，live 当前只 repeat_same_prompt；maxRepeats 耗尽则暂停；不调用模型/不写证据/不宣布掌握。
- App 新增实时 `onTalkFailure/onTalkSuccess` 信号、连续沉默与 talk 失败状态，和最近 outcome/活动类型/剩余时间一起评估；侧栏显示只读「下一步策略建议」和合法候选。当前只给建议，不自动执行；parentPaused/networkError/repeatCounts 参数已支持但 App 未完全接线。
- `tests/sessionReplan.test.mjs` 6 项；浏览器扩展了完成 continue、中断 pause、未达标 show_visual_example 两候选、再练后 continue 断言。下一片 A-2b：真实执行策略、重复预算持久化、模型只在候选内选择 + 服务端重验；A-3 绘本/点图路径接入。

### N. Phase A-2b 第一片：可视化示范真实执行与策略预算（v2.0 方案）

- 未达标后再次进入导学且重规划首选 `show_visual_example`、活动匹配时，GuidedLesson 进入真实 `example` 阶段：展示目标词/示范句，点“看好了，开始练习”后才听辨；预览不调用 onEvidence、不产生曝光/理解/掌握证据。`repeat_same_prompt` 正常再导学（无预览）。
- 新增 `sessionReplanUsage.ts`（`yaya-replan-usage-v1`）：只记 supported 策略、按 decisionId+strategyId+activityKey 幂等、最多 60 条、30 分钟窗口计数；`recentReplanRepeatCounts` 传入 `repeatCounts` 落实 `maxRepeats`，`show_visual_example` 用一次后自动回退 `repeat_same_prompt`，再耗尽暂停。`replanUsage` 纳入备份校验/导出/事务导入，坏策略/坏日期拒绝且不改数据。
- `sessionReplan` 输出 activityKey；App 只在 action=change_strategy、activityKey 与新决策一致、strategy 为 guided 支持项时应用并记录 usage；修复策略使用记录只允许 supported。浏览器新增“未达标→再次导学先看示范→不直接可点选→开始后正常听辨→usage 记录”的完整场景。
- 本片落盘时边界：真实执行只覆盖导学两类策略，live/暂停仍只建议，parent/network 信号未接线；模型候选/服务端重验由下一节 O 接入；无 `/api/teaching/replan`；usage 窗口全局 30 分钟；本次未实现 `shorten_sentence` 等 planned。

### O. Phase A-2b-2：重规划候选受约束模型选择与服务端重验（v2.0 方案）

- 新增 `replanChoice.ts`（ADR 0004）：把注册表重规划候选转为既有 `TeachingCandidate`（change_strategy、真实 expectedEvidence/concepts、easier），复用 `/api/teaching/choose`；未配置/单候选规则直出，模型只能在 c1/c2 中选，非法/超时/网络失败回退 c1；不新增 endpoint/密钥/限流规则。
- 服务端允许 strategyId 下划线，同时对 change_strategy 加白名单：只允许当前有真实执行路径的 `show_visual_example`/`repeat_same_prompt`；planned/自造 strategyId 拒绝。既有活动/概念/动作/证据/安全/重复校验不变。
- usage 增可选 `selection`（mode/candidateIds/chosenCandidateId/promptVersion/model/fallbackReason），清洗/迁移/备份；浏览器验证 configured 模型 c2=repeat 真实生效、无预览、usage selection=model c2。
- Node 新增 4 项（replanChoice 3 + usage selection 1）；边界：live/pause/parent/network 未自动执行；仅在 guided 两策略、>1 候选且已配置时发起重规划请求（基础+重规划各 7s 上限，串行最坏约 14s 回退 c1）；进入导学有 in-flight 防双击保护；服务端 change_strategy 白名单与注册表两处手工同步；selection 只记 usage；无统一 Agent replan 服务。下一片：live/家长/网络信号 + A-3 路径。

### P. Phase A-2b-3：家长暂停与网络失败信号接线（v2.0 方案）

- `sessionSignals` 增 `parentPaused/networkError`；家长主“结束”走 `pauseLiveLesson`（networkError 存在时保留网络归因），已建立会话写 interrupted，连接中结束兜底写 interrupted；建议为“家长已暂停”。已完成 outcome 不被这两信号覆盖。
- `useRealtimeTutor` 新增 `onNetworkError/onNetworkRecovered`：实时 error/session.error、RTCPeerConnection failed/disconnected、start catch 的非 DOMException 启动失败（含 offer 502）标 networkError；connected 清网络信号；普通 TTS/摄像头错误不标，tryInitializeModel catch/20s 超时不标。建议为“网络或模型服务失败”，不伪装成功回应。
- 新决策/新实时课/新活动/切模式/演示物品清全部信号；实时结束只清沉默/talk 失败，保留暂停/网络信号供展示；startLive 再清。`parentSkipped` 当时仍未接（D-4j/§36 已为 live/导学/绘本引导共读接 parentSkipped；自由翻读仍无跳过）；暂停/网络建议不锁开始、不自动重连；live `repeat_same_prompt` 已由家长点击按钮执行一次（其它 live 策略仍未真实执行）。
- 新增/扩展 2 个网络浏览器用例：pc failed→重连→session.error→网络失败后结束；offer 502 启动失败；既有实时结束用例增加“家长已暂停”断言。下一片：A-3 绘本共读/独立听词点图接入 Run→decision→outcome；其它 live 策略执行与自由翻读/点图跳过仍留待后续（live/导学/绘本引导共读 parentSkipped 已由 D-4j/§36 接；live repeat_same_prompt 已通过按钮接入）。

### Q. Phase A-3：绘本引导共读接入 decision → plan → run → outcome → evidence（v2.0 方案）

- `TeachingDecisionInput.preferredActivityKey`：家长选定的绘本在当前 requestedMode 池内优先（无效/不匹配回规则）；`buildLessonPlan` 透传并纳入 planId 指纹，选定绘本成为计划第 1 步；候选不越池。家长选书是显式顺序例外：覆盖的 needs_review/due 按 review 策略记录，未覆盖概念保留并在 criteria 明确；不再声称 must-first。新增 `guidedReadingBinding.test.mjs` 3 项（含同书/异书复习与 planId）。
- App `beginGuidedReading`：从设置打开引导共读或自由翻读切引导前，先 rule-only 记录 decision/plan history、绑定 planRef 并开始 run step，再允许 guided_reading 证据进入；初始 guided 与运行中切换都覆盖。
- 完成：自然共读沿用“走完全部共读任务即课堂完成”，`settleActiveDecision('completed')` + `completeClassroomActivity`；摘要如实写“共读任务全部走完（N 个）：独立找对 x / N…”与“活动完成不等于全部独立掌握”；若是 review-needs/due 复习步骤且 0 独立证据 → 如实 incomplete、不完成课堂进度、保持待复习（`guidedReadingOutcome.ts` + 单测）。criteria 对自然 guided-reading 明确“完成标准=走完任务；独立证据另计”。证据 ID 只含本次 guided_reading 新增证据；`run` 无后续步骤时 completed；有后续步骤则下一步 ready（不自动开始）。
- 退出/切自由翻读：写 interrupted、run step interrupted；自由翻读不创建 decision；完成后切自由不降级；`BookReader` 新增 onGuidedStart/onGuidedExit。
- 浏览器 `guidedReading.spec.ts` 扩展原 2 用例并新增切换/再进入/退出第 3 用例（共 93 项）。边界：独立听词点图仍是练习工具不在链内；绘本“再读一次”不新开 decision；引导共读 rule-only 不调模型。下一片：Phase B 知识/Agent 职责或独立点图证据边界。

### R. Phase B-1：统一概念模型、先修关系与学习目标映射（v2.0 方案）

- 新增 `conceptGraph.ts` / ADR 0007：`Concept`（word/sentence/reading）、`ConceptRelation`、`ConceptSourceRef`、`LearningGoal`、`ConceptGraph`；规范 ID 沿用现有三类前缀，`legacyIds` 支持裸 ID 别名；`resolveConceptId`/`normalizeConceptIds` 不猜歧义/未知，不重写历史存储。
- `buildConceptGraph(course)` 确定性派生：内置包 77 概念（18/48/11）、44 关系（23 prerequisite / 21 related）、12 个目标；概念/关系均带课程来源（documentId、chunkId、page?、quoteHash）与 version；先修来自词→句、词→共读页（**仅题干/正确选项，干扰项排除；只剩 water→bathtub 第 3 页**）、同书 pageIndex 升序页序；同主题词 related；全部 rationale 标 curriculum_derived/recommended 与非研究验证。目标来源按本单元 activity chunk 过滤（共享词来源不再错配）；关系来源合并两端全部/每次出现来源。
- `validateConceptGraph`（来源/端点/自连/重复/目标引用/先修无环/重复先修边/kind 前缀/目标年龄）、`conceptTopologicalOrder`、`prerequisitesOf`、`conceptsForGoal`/`goalsForConcept`；`conceptGraph.test.mjs` 6 项（含多跳/干扰项/目标来源归属/导入包反序页序）。
- 边界：纯派生层，尚未接入决策/计划/知识分析 UI/Agent；英文整词启发式、非认知验证；无持久化/编辑；未接 Phase C 教材来源。下一片 B-2：KnowledgeAnalysis/VoiceScript Schema、Knowledge Analyst/Voice Script Agent、AgentRun 与家长界面。

### S. Phase B-2：KnowledgeAnalysis / VoiceScript Schema、规则模板 Agent 与家长知识界面（v2.0 方案）

- `agentContracts.ts`：`AgentRun`（agent/status/mode/modelVersion/promptVersion/schemaVersion/inputHash/sourceRefKeys/confidence/startedAt/durationMs）、`buildAgentRun`/`validateAgentRun`；prompt 版本 `yaya-knowledge-analyst-prompt-v1` / `yaya-voice-script-prompt-v1`；rule-template 模式；ok run 必须有来源、promptVersion 与 agent 匹配。
- `knowledgeAgents.ts`：`KnowledgeAnalysis`（解释/直接先备/要点/例子/易混淆/年龄适配/sourceRefs/confidence/版本）、`VoiceScript`（≤6 段，analysisId/segmentIndex/language/estimatedSeconds/pauseAfterMs/sourceRefs 字符串 key）；`buildKnowledgeAnalysis`、`buildVoiceScripts`、`runKnowledgeAgents`（只跑两个只读 Agent，0ms、无模型）；校验器拒绝坏来源/坏置信度/非直接先修/坏分段等；未知概念 error run。
- 家长 Settings 新增「知识点解析与语音脚本」：按 kind 选概念、展示先备/要点/例子（含听词点图示范句）/容易混淆或相关概念/来源/版本、逐段试听/停止、AgentRun 明细；**知识试听走本地 TTS/设备语音、不走实时模型**：realtime active/starting 时禁用并提示，切换概念/关闭设置会停止播放；既有“试听声音”保持原路径（实时中走实时音色试听，既有回归依赖）；`runKnowledgeAgents` 返回前校验，坏输出 fail-closed。浏览器 2 项断言默认 `word:ball`、试听前后全部 localStorage 仅 performance 可变化、无 agent 存储键、实时中知识试听禁用且不新增 realtime 事件。新增 `knowledgeAgents.test.mjs` 3 项 + `knowledgeAnalysis.spec.ts` 2 项。
- 边界：未接真实模型/LLM 路径/API；AgentRun 仅内存不持久化；解析为课程来源规则模板、不补百科；confidence 为来源完整度非掌握概率；VoiceScript 时长为估算、无音频缓存；先修仍不门控；Planner/Assessment/Learning Analyst 未做。下一片：Phase C PDF 文本导入 MVP。

### T. Phase C-1：可搜索文本 PDF 本机导入 MVP（v2.0 方案）

- 新增 `pdfTextImport.ts` / ADR 0009 + `pdfjs-dist@5.4.624`（Apache-2.0）动态依赖：本机浏览器逐页文本提取；PDF chunk ~397KB、worker ~1.08MB；主 JS 约 698KB。文件校验：`.pdf`/≤8MB/`%PDF-`/≤80 页/≤128k 字符；空/伪造/带 `/Encrypt`（含权限加密）/需密码/无法恢复损坏/无文本拒绝；扫描/无 Unicode 映射页 warning、整份无文本拒绝并提示 OCR/自定义 CMap 不支持；轻微 xref 损坏可能被 PDF.js 恢复，需审核。
- `PdfImportJob`（内存）：SHA-256 内容指纹、pages（页码/预览/字符数/textHash/hasText）、chunks（pdf:<hash>:pN + line/char 0-based 半开范围 + textHash，页间空行不归页）、warnings/errors；不保存 PDF 原件/完整页面文本到 job 或存储。
- 提取文本进入原受控审核/发布：可读改、权利确认、预览、导入 rN；新增 ASCII `Listen/Live Dialogue/Point/Listen and Point` 小节别名（旧 TXT/Markdown 不变）；手动编辑后提示来源按原始行号生成、编辑后可能不对应，以人工审核为准；UI 展示 PDF 任务/指纹/页级来源。
- 测试/复核：`pdfTextImport.test.mjs` 3 项（行重建、前置校验含加密标记/原型链、英文别名解析）；`pdfImport.spec.ts` 2 项（真实生成 PDF 2 页提取→审核→导入，page/chunk hash 与 char 边界；空白扫描/伪造 PDF 拒绝）。独立复核无阻断；已修加密口径/空行归属/别名提示/原型链/换文件权利重置/字体误诊措辞。C-1 边界：无服务端 ImportJob API/私有存储/上传/删除/检索索引；无 OCR/EPUB/DOCX；非服务端隔离 Worker；多栏/表格需审核。C-2 已补活动级来源/本机记录（见 U）。

### U. Phase C-2：活动级 sourceRefs、本机 PDF 来源记录与备份

- 新增 ADR 0010 / `textbookImportJobs.ts`。活动可选 `sourceRefs`（documentId=`pdf:<contentHash>`、chunkId、page、line/chars 半开、quoteHash）；`validateCoursePackage` 严格校验并在返回中保留；旧课程包无字段仍有效，服务端校验复用同模块。
- `parseTextbookImport(...,{source})` 按活动行→页→页级 chunk 生成来源；预览显示“来源页”；粒度是页级 chunk（同页活动共享），无映射不伪造。导入后来源随课程库/备份/实时信封持久化。
- 本机来源记录 `yaya-textbook-import-jobs-v1`（最多 20、去重、严格校验）：文件元数据/contentHash/pages/chunks 定位/hash/课程关联/活动与来源数/textEdited；不存 PDF 原件、完整文本、页面预览或编辑文本。UI 可筛选（元数据，不是全文检索）、展开、删除记录（不删课程）；刷新可恢复。
- 备份可选 `textbookImportJobs`：导出/严格校验/事务导入；旧备份无字段兼容；坏记录拒绝整份备份。
- 测试：`textbookImportSource.test.mjs` 2 项 + `textbookImportJobs.test.mjs` 3 项 + `pdfImport.spec.ts` 扩展（活动来源绑定、记录无正文、刷新/筛选/删除）。边界：仍无服务端 ImportJob/私有存储/上传/删除原件/队列/全文检索/向量/Tutor 来源检索；无段落级精确活动来源/旧课程回填/删除课程；不保存 PDF 原件。下一片：C-3 服务端存储/全文检索需外部账号，或 Phase D ADR。

### V. Phase D-1：云档案 ADR、Postgres Schema/RLS、Repository 契约与本地适配器

- 新增 ADR 0011、`docs/backend/0001_cloud_archive.sql`（29 表/82 条 RLS）、`docs/backend/0002_roles_grants.sql`（非 owner 应用角色/列级 INSERT/禁 TRUNCATE）、`docs/backend/README.md`；**仅设计 + PGlite 本地验证，未部署任何云服务/账号/连接**。
- 建议托管 PostgreSQL 15+（后续 pgvector，供应商/区域/预算待定）、私有 S3 兼容对象存储（短期签名 URL/服务端加密/只存 key）、托管 OIDC；服务端每请求设置 `app.user_id`，RLS + 业务层双检；不保存儿童原始媒体/完整 prompt。
- Schema：users/families/memberships/students/consents/preferences；learning_events 幂等 PK + server_seq 游标、仅 SELECT/INSERT、payload 契约 UTF-8 ≤20KB/DB≤30KB；29 表/82 条 RLS；同意/隐私/幂等仅 admin/parent 且受白名单限制；child 必须有非空 `student_ids`（空白名单 deny-all）；客户端无 DELETE 策略；export/deletion INSERT 仅 queued/当前用户/空结果字段；users 认证适配写、客户端只读自己；复合 FK 防跨家庭引用/唯一键投毒。
- `archiveContracts.ts`：角色能力矩阵（child 仅 read+write_learning、parent 无 manage_members、service 仅受控维护角色语义）、scope/actor 授权、事件/Outbox/游标/幂等键校验、payload UTF-8 ≤20KB 与循环引用防护；`archiveRepository.ts`：五类接口 + LocalStorage 适配器（复用现有键；evidence eventId 幂等且上限 80；无效 draft 明确拒绝；child 只可 append 不能 save；仅单家庭作用域）。
- PGlite 真实执行 SQL 测试：29 表/82 策略 + 0002 授权；两家庭互读 0 行、跨家庭 insert 与复合 FK 引用拒；parent/child 白名单、child 空白名单 deny-all、member 只读；归档/恢复可用；客户端 DELETE 0 行且事件不级联；export/deletion 伪造 completed/requester/manifest 拒；deletion target 范围/家庭级同意限制；audit 伪造拒；bootstrap/自封 admin 拒；learning_events 不可 UPDATE/DELETE 且不能显式写 server_seq、无 TRUNCATE；维护角色删带 import_job 的文档只清 document_id；重复 eventId 拒绝。
- 边界（**截至 D-1**；D-2 见 W）：无真实云部署/账号/OIDC/数据库/对象存储/备份 PITR；无认证中间件、真实 RemoteRepository、同步服务端/outbox/feature flag、导出/删除/撤销 Worker、pgvector、多设备/家庭验收；未接入 App（仍 localStorage）；供应商/区域/预算/保留期/合规与许可证待用户确认。

### W. Phase D-2：离线 Outbox、幂等同步客户端、Feature Flag 与 RemoteRepository 骨架

- 新增 ADR 0012、`archiveSync.ts`、`archiveOutbox.ts`、`archiveRemoteRepository.ts`；**无真实后端/账号/同步端点，feature flag 默认关，App 未接入**。
- Feature flag `yaya-archive-sync-enabled-v1`（默认 false，无 UI）；未开启 RemoteRepository 抛 `ARCHIVE_SYNC_DISABLED`。
- Offline outbox：Memory + **真实 IndexedDB 适配器**（持久化/重开/删除/校验；Playwright 真浏览器验证）；localId scope+eventId FNV 确定性；`SyncOutboxStore` 抽象。
- Sync client：enqueue actor 权限/事件作用域/deviceId 统一/同事件幂等；flush 同实例串行化、到期批量（20/50，NaN 回退）、eventKey 去重；回执 accepted/duplicate 子集/重叠/坏 serverTime 校验；先持久化游标再删确认项；网络失败/部分/坏回执退避（1s→300s 封顶），不丢不推进游标；**单实例下游标 max 只增**；可选按 scope+device 隔离 localStorage 游标、不匹配游标忽略；无跨标签/跨实例锁（at-least-once，共享游标可能回退，依赖服务端幂等；D-3 需 Web Locks/CAS）。
- HTTP transport 占位 `POST /api/archive/sync/push`（Bearer/fake fetch 测试）；RemoteRepository 通过 `ArchiveRemoteApi` 抽象 + flag/actor 预检委托；无 HTTP RemoteApi 实现。
- 边界：无 pull/多设备合并/冲突解决、无服务端同步路由/认证 token/定时同步/后台 flush/死信/限流抖动；IndexedDB 仅 Chromium 测试；outbox 无配额/清理/attempts 上限；HTTP 无 timeout/401/429；未做真实后端验收。verifier14 无阻断；已修同实例并发游标回退/退避上限/NaN batch/scoped key/deviceId/IDB 等。下一片 D-3：导出/删除/撤销 Worker、审计、真实云端与多设备/恢复演练。

### X. Phase D-3：导出/删除/同意撤销任务编排与只追加审计（本地适配器）

- 新增 ADR 0013、`archiveAudit.ts`、`archiveDeletion.ts`、`archiveExport.ts`、`archiveRevocation.ts`；**纯编排 + 内存适配器；无真实 DB/对象存储/向量/缓存/备份/Worker、无 API/UI、未接 App**。
- 审计只追加（重复 id 拒、随机 nonce 防 same-now 冲突、按家庭读）；不写原始媒体/正文/对象 key/token；residual 明细只留 manifest，审计只 residualCount/安全摘要；adapter 原始错误不回显审计/failureReason。
- 删除状态机 `queued→running→completed|failed`，失败恢复；manifest 五步 DB→对象→向量→缓存→备份保留（scheduled）；执行前校验步骤完整；verify 残留/畸形/任一步失败不 completed；备份不立即删；completed 幂等；family/consent 仅 admin/service、student 白名单、**document/asset 自 D-4a 起强制 ownership resolver（Y）**；审计 requested/failed/completed（数量）。
- 导出受限 parent 白名单、过期/无效 expiresAt 任务 failed、跨家庭 familyId 泄漏 fail-closed 不写对象、checksum/bytes/expiry、writer bytes 必须等于正文否则 failed、writer/source 失败 failed（不回显原始错误/正文）、审计无正文、completed 幂等。
- 同意撤销先资格校验再读 consent（无跨家庭 oracle）；学生级白名单外/不存在统一 INVALID_EVENT；家庭级仅 admin/service；revokedAt + 审计 + follow-up（自动补 studentId）删除；失败 errors + failed job 不伪造完成；重复撤销幂等（已撤销后不自动重试 failed deletion，需 Worker 重跑）。
- 测试 `archiveLifecycle.test.mjs` 4 项（含 B1 残留审计无 key、B2 删除 target 授权、B3 存在性 oracle、same-now 重试、畸形 verify、过期、writer bytes）；Node 445、UI 98、build 708KB。verifier15 的 3 个阻断已修。
- 边界：无真实 DB 事务/SDK/孤儿对象枚举/Worker/队列/定时重试/审计链/API/云验收；SQL job 表未接内存 job；consent 撤销与清理非原子；verifyCleanup 依赖适配器；残留失败重试只再 verify（需人工清理/按旧 manifest 重放）；execute 不重新认证 actor；scanForeignFamily 只认字符串字段；**document/asset 删除自 D-4a 起强制服务端 ownership resolver（见 Y）；D-4b 已提供可选 0003 + SQL resolver（Z，PGlite 本地验证；未执行迁移/未回填/未部署/未接 API）**。下一片：真实云端 Worker/API 与恢复演练（需账号/合规）或 Phase B 剩余。

### Y. Phase D-4a：document/asset 删除目标的服务端归属解析强制

- 新增 ADR 0014、`archiveOwnership.ts`：`ArchiveOwnershipResolver` + 内存测试解析器 + `resolveOwnedDeletionTarget`。
- `createDeletionJob` 对 document/asset 强制 `ownership`（缺解析器即使 admin 也拒）；先家庭级 delete 资格校验再解析；解析归属学生须过 `actorCan`（受限 parent 白名单；越权/不存在统一 INVALID_EVENT）；owner=null 仅 admin/service（其他身份统一 INVALID_EVENT）；resolver 返回 undefined/缺字段比照归属无效；声明 studentId 与真实归属不一致拒绝；manifest 回填服务端解析值；`authorizeDeletion` 直接调用不再接受 document/asset；`revokeConsentAndPurge` 透传 ownership。
- 测试 `archiveOwnership.test.mjs` 1 项 + lifecycle 4 项更新（自报 a1 删 a2、缺 resolver、无归属家庭资产、consent follow-up）；Node 446、UI 98、build 708KB。
- 边界：D-4a 本身仅接口/内存解析器/编排强制；**无真实 DB 归属查询/API/UI**（D-4b 另以可选 0003 + SQL resolver 增补，见 Z）。D-1 基础 schema 的 textbook_documents/content_assets 无 student_id 列（0003 可选、未回填/未部署）；未执行 0003 时真实 document/asset 仅 admin/service 可删（无声明），有学生归属的 media-consent follow-up 因 consent.studentId 自动补充与 owner=null 不一致，parent 与 admin 都会失败进入 errors（不伪造完成）；不解决 student target oracle；resolver 异常上抛。下一片：D-4 真实 DB 归属适配/Worker/API，或 Phase A-2b-4 live repeat/parentSkipped、B 剩余。

### Z. Phase D-4b：SQL 归属列迁移与真实数据库归属解析器（PGlite 验证）

- 新增 ADR 0015、可选迁移 `docs/backend/0003_archive_ownership.sql`、`archiveOwnershipSql.ts`、`archiveOwnershipSql.test.mjs` 2 项（PGlite）。
- 0003：document/asset 可空 student_id（NULL=家庭级）、复合 FK 防跨家庭/不存在学生、on delete set null(student_id) 保留 family_id、索引、幂等；不新增表/策略，RLS 不变。
- SQL resolver：最小 query 接口（PGlite/pg 兼容）；document/asset 按 family+id 读 student_id，排除 deleted/deleted_at；行缺失/跨家庭 → null；非法归属抛错；PGlite 实测 RLS 下受限 parent 归属解析 + createDeletionJob 白名单强制/自报 a1 删 a2 拒/owner=null 非 admin 拒/adminB 隔离。
- 边界：可选迁移/解析器 + PGlite 本地验证；**无真实云 DB/连接池/部署/API/Worker/队列/UI**；不执行 0003 时无归属列；既有行未回填、无写入入口/触发器/导入校验；parent 可经 family_parent_insert/update 写本家庭 student_id，**可先把 a2 资源归属改成白名单 a1 再走删除——D-4 API 前必须加列级 UPDATE 限制/触发器/受控 RPC**；owner=null student-consent follow-up 仍失败；BYPASSRLS Worker 依赖 actor/job 可信；无真实 Postgres 验收。Node 448、UI 98、build 708KB。下一片：D-4 真实 Worker/API/部署与恢复演练（需账号/合规），或 A-2b-4 live repeat/parentSkipped、B 剩余。

### AA. Phase D-4c：归属写入加固——收回 student_id 列权限 + 仅 family_admin RPC

- 新增 ADR 0016、可选 `0004_ownership_write_guard.sql`、`tests/archiveOwnershipGuard.test.mjs` 2 项（PGlite：0001→0002→0003→seed→0004×2）。
- 0004：收回 archive_app 对 document/asset 的表级 INSERT/UPDATE；INSERT 按列授予除 student_id 外全部列；**UPDATE 另收回关联/定位列**（doc: document_id/family_id/student_id；asset: asset_id/family_id/document_id/storage_key/student_id）；`archive_app` 不能直接写 student_id 或改挂文档/改 storage_key，title/status/deleted_at 等仍可写；RLS 不变。SECURITY DEFINER RPC `app.set_archive_target_student`（search_path 固定、revoke PUBLIC、grant archive_app）：仅 family_admin；常量映射+参数化；同家庭学生/23503；空串/空白 22023；不存在/P0002；NULL=家庭级。
- 闭合实测：limited parent 直写 student_id（含 CTE/ON CONFLICT）与改 document_id/storage_key 均失败；resolver 仍返 a2 → createDeletionJob 拒；admin RPC 改归 a1 后 resolver 跟随、asset-a2 仍拒；`has_column_privilege`/PUBLIC execute/函数权限断言。
- 边界：可选迁移 + PGlite 本地验证；**无真实云 DB/连接池/API/Worker/UI**；未执行 0004 仍暴露 0003 parent 写归属绕过；需在 0002+0003 后由 owner/迁移 role 执行（SECURITY DEFINER owner 需可绕 RLS 更新两表）；**0004 后重跑 0002 会恢复表级 grant 并重新暴露，必须再跑 0004**；未来加列要补列级 GRANT；service/BYPASSRLS 维护角色仍可直接写归属（可信 Worker/运维）；family_admin 可任意改同家庭归属（管理员权限）；parent 无上传设归属 RPC/API/UI；**parent 仍可改 title/status/deleted_at 等非保护列（含软删），Worker 不得据软删状态直接物理删除**；不保证 asset/document 归属一致；无审计/审批/变更历史；不替代认证层。Node 450、UI 98、build 708KB。verifier18 无阻断；关联列/空串/PUBLIC 测试/文档已补。下一片：D-4 真实 Worker/API/部署与恢复演练（需账号/合规），或 A-2b-4 live repeat/parentSkipped、B 剩余。

### AB. Phase D-4d：SQL 审计 Sink 与 Job Store 映射（PGlite 本地验证）

- 新增 ADR 0017、`archiveAuditSql.ts`、`archiveJobStoreSql.ts`、`archiveJobStoreSql.test.mjs` 2 项（PGlite）。
- SQL audit sink：写入/读取 `audit_logs`（校验、重复 ID 主键拒、按家庭时间排序、jsonb/时间兼容、无原始正文/key）；需 Worker/维护角色（archive_app 无 INSERT 策略）。
- SQL job store：映射 D-3 job ↔ `deletion_jobs`/`export_jobs`（manifest jsonb、export payload 学生清单/manifest/failureReason、storage_key/expiry/completedAt；immutable 身份 WHERE 保护；无效 manifest 抛错；save/get/list、未知 null）。
- 新增 0005 导出请求 payload 防护：export_jobs INSERT 请求必须 `payload='{}'`；store payload 带 `schemaVersion:1`，空 payload 请求不能当受控 job 加载（fail-closed）；Worker 仍须重新授权/初始化，不能只凭 payload。
- PGlite 实测：删除 queued→completed 往返+审计落库；导出往返/checksum/storage_key/受限 parent 映射/审计顺序；archive_app 可读、可 INSERT queued 空 manifest 请求、完整 manifest 被 RLS 拒、不能 UPDATE 状态/写审计；重复审计拒；0005 伪造 export payload 被拒/空 payload 请求 fail-closed。
- 边界：**SQL 适配器 + 0005 + PGlite；无真实 Worker/队列/API/部署/UI，未自动接入 D-3 编排或 D-1 请求→Worker 流程**；app 请求行不能直接 store 加载、无 Worker 初始化/重新授权流程；无 claim/lease/乐观锁/并发互斥；job+audit 非原子；无轮询/重试/死信；未实现 blocked/expired；无审计链/保留策略；需 worker/owner 连接；无真实 Postgres/云验收。Node 452、UI 98、build 708KB。下一片：D-4 真实 Worker/API/部署与恢复演练（需账号/合规），或 A-2b-4 live repeat/parentSkipped、B 剩余。

### AC. Phase D-4e：Worker 请求→job 的重新授权与初始化（PGlite 联调）

- 新增 ADR 0018、`archiveWorkerRequests.ts`、`archiveWorkerRequests.test.mjs` 2 项（PGlite：0001+0002+0003+seed+0004+0005+0006）、可选 `0006_deletion_request_target_guard.sql`。
- 请求读取：listQueuedDeletionRequests（queued 空 manifest）/listQueuedExportRequests（queued 空 payload）；loadArchiveActorForRequest 从 family_memberships active 行重建 actor，非成员/撤销→null。
- 删除：createDeletionJobFromRequest **重读请求行**（queued/空 manifest；重放拒），actor=DB requested_by；target 重新校验同家庭（family targetId=familyId；student/consent 查 DB；跨家庭/不存在 INVALID_EVENT；admin 跨家庭 family/consent/student 请求也拒）；doc/asset 需 ownership resolver；复用 ID；Worker now（不用客户端 created_at）；requested 审计同 ID。
- 0006：deletion_jobs INSERT 策略收紧（family target=family、consent 同家庭存在、student 白名单）；app 跨家庭 family/consent 请求在 RLS 拒；未执行 0006 时 Worker 重校验仍拒。
- 导出：createExportJobFromRequest 重读请求行、不信任 payload，按 actor 当前 student_ids 重算 allowed（limited→a1、admin→null 全部），requested=null，**Worker now 定 expiry=now+7d（不用客户端 created_at/expires_at）**；源列 a1/a2 只导出 a1；撤销成员/身份不符/已完成重放被拒。
- `createDeletionJob`/`createExportJob` 新增受控可选 jobId 覆盖（isArchiveId 校验）；默认不变。
- 边界：**请求→job + 0006 + PGlite；无 claim/lease/队列/并发锁/事务/真实 Worker/API/部署/UI**；list 后重复处理、create 重读但非原子、崩溃重试、无拒绝/阻塞回写/失败审计、无轮询/重试/死信/blocked/expired、读取→执行/保存 TOCTOU、无请求最大等待（Worker now 重新计时）、请求不能指定学生子集、list 坏行整批抛错、limit 无分页、ID 覆盖不查重、测试 superuser 为 Worker；无真实 Postgres/云验收。Node 454、UI 98、build 708KB。下一片：Worker claim/lease/队列/事务，或 A-2b-4 live repeat/parentSkipped、B 剩余。

### AD. Phase D-4f：Worker claim / lease / 续租 / 完成守卫（PGlite 联调）

- 新增 ADR 0019、`archiveWorkerQueue.ts`、`archiveWorkerQueue.test.mjs` 2 项、可选 `0007_worker_claim_lease.sql`。
- 0007：claimed_by/claimed_at/lease_expires_at/attempts + CHECK + claim 索引；重建 queued INSERT 策略禁止 app 伪造 claim 字段；可重复；不新增表/策略数量。
- 原子 claim（UPDATE + FOR UPDATE SKIP LOCKED；仅已初始化 manifest v1/payload schemaVersion1；queued 或 running lease 过期；attempts+1；familyId 可选；lease 1s–1h/默认60s）；renew（worker+attempts 匹配）；finish 守卫（completed/failed；worker+attempts+running 否则 false；清 lease 保留 claimed_by）；PGlite 实测 claim/续租/过期重领 attempts2/迟到写回 false/完成后不可领。
- 边界：**无轮询/daemon/真实 Worker/API/部署/UI**；0008 前无自动重试/退避/死信/最大 attempts，failed 无 requeue（D-4g 0008 见 AE；D-4f 测试已加载 0008）；无事务包裹 claim→execute→finish / job→audit / create→save；**租约不停止旧 Worker 外部副作用**（真实适配器须幂等）；PGlite 单连接顺序未做多连接并发压测；finish 要求 lease 未过期（过期未重领也 false，需 renew）；renew 可延长过期未重领租约/无上限、attempts 必填；store.save 仅更新 queued 未 claim 行；claim 校验数值 version/schemaVersion + steps/数组类型（坏行仍可能 claim 后读失败）；finish 不重验 target/ownership；lease 时间来自调用方 now（时钟偏差）；claimed_by 无认证/FK/历史；**重跑 0005/0006 后须重跑 0007**；测试 superuser 为 Worker。Node 456、UI 98、build 708KB。下一片：真实 Worker/队列/对象存储/云部署（需账号/合规），或 A-2b-4 live repeat/parentSkipped、B 剩余。

### AE. Phase D-4g：失败重试、指数退避与最大尝试（死信边界）

- 新增 ADR 0020、`archiveWorkerRetry.test.mjs` 2 项、可选 `0008_worker_retry_backoff.sql`（最后执行；可重复）。
- 0008：next_attempt_at/max_attempts（默认5，1..20）+ retry 索引；INSERT 策略要求 next 空/max=5（app 不能伪造）；**重跑 0005/0006/0007 后须再跑 0008**。
- claim：attempts<max 且（queued/failed 且 next 空或到期；或 running lease 过期）；清 next、attempts+1；failed attempts>=max 为死信不可领；finish failed attempts<max 写 `now + min(300s, 2^(attempts-1)×1s)`，completed/死信清 next；仍要求 worker+attempts+running+lease 未过期。
- PGlite 实测删除/导出失败→退避 1s→未到期 null→到期等号重领 attempts2→成功 completed；max=2/1 死信不再可领；app 不能设 max_attempts/next_attempt_at。
- 边界：无轮询 daemon/真实 Worker/API/部署/UI；无死信表/告警/人工重放/独立状态；无 jitter；退避基于 Worker now；无事务；租约不停止旧副作用（适配器须幂等）；running 过期且 attempts>=max 不自动死信，停留 running；无 attempts 历史/指标；D-4f/D-4g 测试均加载 0007+0008（claim/finish SQL 依赖 0008）；测试 superuser 为 Worker。Node 458、UI 98、build 708KB。下一片：真实 Worker/daemon/对象存储/云部署（需账号/合规），或 A-2b-4 live repeat/parentSkipped、B 剩余。

### AF. Phase D-4h：单次 Worker tick 编排（初始化→claim→execute→finish→审计）

- 新增 ADR 0021、`archiveWorkerRun.ts`、`archiveWorkerRun.test.mjs` 4 项（PGlite：0001+0002+seed+0005+0006+0007+0008+0009×2；D-4h 2 + D-4k 2）。
- `runArchiveWorkerTick`：初始化本家庭 queued 请求（每类最多成功初始化 10 条、扫描≤100 条；actor→D-4e create→save；单条错误进 errors、不阻塞、保持 queued）；每次处理一个 job（deletion 优先，否则 export）：claim→execute（audit）→finish；返回 `{initialized,processed,leaseLost}`；同一 tick 同一 now。
- 0009：CHECK job/target ID 格式 + created_at 2000–2100 区间（拒 ±infinity 与极端年份）；防 app 畸形行毒化整族 list/tick；maxInitialize:0 真正跳过（修复 fallback 20）；冻结 now 下 leaseLost 语义已披露；**D-4k：maxInitialize 计成功数、每类扫描最多 100 条，错误不占成功槽（前 100 条均失败/≥100 条连续失败仍可能挡住）**。
- 测试：删除 tick 成功+doc 无 ownership 错误不阻塞+第二 tick 空转；导出 tick 失败退避→空转→到期重领成功（attempts2、输出仅 a1、审计 requested+failed+completed、storage/payload 保留）。
- 边界：单 tick + PGlite；**无 daemon/定时器/while/sleep/信号/并发池/真实 Worker/API/UI**；调用方调度；必须传 familyId；无 family 发现；无事务（部分写/requested 审计可能重复/异常路径无审计）；租约不停止外部副作用（适配器须幂等）；冻结 now 下 leaseLost 仅 DB finish 0 行；无 sleep 等到期/死信表/告警/人工重放；初始化错误不持久化（D-4k 起前 100 条内错误不占成功槽）；0009 未执行时畸形行可毒化 list/tick；同刻审计顺序不保证；superuser Worker。Node 460、UI 98、build 708KB。下一片：真实 Worker/daemon/scheduler/对象存储/云部署（需账号/合规），或 A-2b-4 live repeat/parentSkipped、B 剩余。

### AG. Phase D-4i：claim 后按当前 DB 成员关系重新授权（tick 内）

- 新增 ADR 0022、`tests/archiveWorkerReauth.test.mjs` 4 项（PGlite：0001+0002+seed+0005+0006+0007+0008+0009；含白名单收紧→EXPORT_SCOPE_CHANGED）。
- tick 在 claim→execute 之间复核：deletion 先用 `assertDeletionTargetBelongsToFamily` 查 DB 当前 student/consent 同家庭归属 + 复用 `createDeletionJob`（无 audit）重验 target/ownership；export 复用 `createExportJob` 重验导出权限+allowed 单调收紧（job.allowed⊆当前 allowed）；失败不调用 execute/adapter/writer，`finish*Claim retryable:false`（attempts 置 max_attempts、next null 永久失败）并写 system failed 审计（authorization_changed/attempts/detail）。
- 测试：导出/删除撤销 limited parent→tick2 重领复核失败→无写入/无 adapter 调用、DB attempts5/next null/storage null/verified false、安全 failureReason、3 条审计（requested+2 failed）、tick3 不再可领；student 目标移出 family 但白名单仍含旧 ID→复核拒/无 adapter/system 审计 detail='ARCHIVE_INVALID_EVENT'。
- D-4j 安全收尾：审计 detail 只落安全错误码；`finish*Claim retryable` 非布尔抛 `ARCHIVE_INVALID_SCOPE`（D-4f 测试补断言）；原始 Error 仅留在 initialized.errors/意外 failureReason（返回调用方、不持久化/不入审计）。
- 边界：只在 tick 内复核（直接 claim→execute 不经过）；复核→execute TOCTOU；无事务；审计失败被吞；仅 finish 成功时写 system 审计，leaseLost 时 attempts 未置 max 且不写审计、后续重领再复核；永久失败消耗剩余 attempts（DB attempts=max）；无 attempts 历史/独立 dead_letter 状态/告警/人工重放/UI；无 daemon；superuser Worker。Node 463、UI 98、build 708KB。下一片：真实 Worker/daemon/scheduler/对象存储/云部署（需账号/合规），或 A-2b-4 live repeat/parentSkipped、B 剩余。

### AH. Phase A-2b-4：家长跳过当前活动（live / 导学小课堂 / 绘本引导共读）

- 新增 ADR 0023；`App.tsx` 接 `parentSkipped` 信号 + 实时课堂“跳过当前活动”按钮（`starting || realtime.active` 时与“结束”并列）；`skipLiveLesson` 停课堂/清信号→回写 interrupted，resultSummary “家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容”；即使句卡全播完也不标 completed；planRef/decision 保留。
- 重规划输入 parentSkipped（completed 时不生效）→ pause/pause_and_resume/parent_skip 建议；不自动推进/不新增 decision/不新增 evidence（已有证据保留）；结束清 parentSkipped、跳过清 parentPaused；新决策/切模式清信号。
- Playwright 新用例（decisionOutcome.spec.ts）：跳过→开始可见/跳过消失→outcome interrupted/planRef 同→resultSummary→pause/parent_skip 文案→decision 条数不变。
- 补充导学/绘本引导共读：`GuidedLesson` onSkip（非 finished）、`GuidedBookReader` onSkip（非 finished/wrapping）、`BookReader.onGuidedSkip`；`skipGuidedLesson`/`skipBookReading` 设 parentSkipped→interrupted 精确文案→关闭当前活动，不自动推进/不新增决策；自由翻读不传 onSkip、无跳过按钮；`skipBookReading` 不依赖 App 侧 `bookSession.mode`（free→guided 为 BookReader 内部切换）。测试再增 2 项 Playwright：导学跳过→lesson 关闭/outcome interrupted 同 id/planRef/决策数不变/parent_skip 建议；绘本引导共读跳过→reader 关闭/同断言→自由翻读无跳过按钮→自由翻读顶栏“引导共读”→跳过→reader 关闭/新 decision interrupted 同 id/精确跳过文案/建议。
- 边界：**live + 导学小课堂 + 绘本引导共读**；自由翻读/听词点图/演示无跳过；导学/绘本普通退出仍既有 interrupted 原因、不写 parentSkipped；finished/wrapping 隐藏跳过；本 decision 已产生终态 outcome（含再练一次/再读一次重启后）也隐藏跳过（outcome 仍 completed/incomplete 不能再标 parent_skip）；无纠正/调整目标、无其它 live 策略执行（`repeat_same_prompt` 已由 AI 执行）、无暂停锁定、无统一 Agent replan、`/api/teaching/replan`；跳过不删除已有证据；连接中跳过/无 live activeDecision 可写时（含 live 被导学替换后）只停连接、不写 outcome；不持久化独立跳过事件；无后端/API/多设备。**UI 101、Node 463、build 主 JS 约 709.92KB**。下一片：真实 Worker/daemon/scheduler/对象存储/云部署（需账号/合规），或统一 Agent replan、B 剩余。

### AI. Phase A-2b-4c：实时课 `repeat_same_prompt` 真实执行
- 新增 ADR 0024、`tests/liveRepeat.spec.ts` 1 项 Playwright；`useRealtimeTutor.speakText` 兼容 string / `{learningCardId?,sentenceId?,translation?}`。
- 条件：**当前 active decision 是 live**（`kind==='live_dialogue'` 且 activityKey===liveActivityRef.key===advice.activityKey；防导学/绘本打开时 live 连接仍 active 却误重说旧 live 句卡，verifier28 阻断回归）+ `realtime.active` + 建议 `repeat_same_prompt` + 上次句卡存在 + 本 decision 未重说 → “按建议重说上一次句卡”按钮；点击经同一实时朗读通道重说（`conversation.item.create`+`response.create`），成功后记 usage（repeat_same_prompt/decisionId/activityKey/rule-only c1）并隐藏（同一 decision 最多一次）；失败不消耗预算；完成 response 记 live exposure；不新增 outcome/decision、不掌握、不完成活动。
- 测试：假时钟+mock plan/talk→连续沉默 2 次得 repeat_same_prompt→点按钮→真实重说最后一句→usage/按钮消失→exposure 增加→outcome 仍未完成。
- A-2b-4d 加固：抽 `src/lib/liveRepeat.ts` `canRepeatLiveSentence` 纯守卫（当前 live decision+liveActivityKey+advice 一致+未重说；guided/绘本/无 active/其它策略/已用拒绝）+ `tests/liveRepeatPolicy.test.mjs`；`liveRepeat.spec` 用两句对话并等每个 response.create，断言重说最后一句与 exposure targetId；outcomeSettled 后跳过隐藏、export retryable 非布尔、EXPORT_SCOPE_CHANGED 均补断言。
- 边界：仅 live `repeat_same_prompt`；shorten_sentence/pause 等仍只建议；非本地音频回放（TTS 逐字朗读，依赖模型/音色节奏）；无 sentenceId 无按钮；每 decision 一次；新 decision 清 liveRepeatDecisionId/guard，但 usage 为 30 分钟全局预算（窗口内已用过 repeat_same_prompt 时新 live 建议可能直接 pause/无按钮）；liveRepeatDecisionId 仅内存；usage 已写 localStorage；recordReplanUsage 异常时可能已发声无 usage；不改完成标准；无服务端审计/真实百炼。UI 102、Node 467、build 主 JS 约 711.91KB。下一片：真实 Worker/daemon/scheduler/对象存储/云部署（需账号/合规），或统一 Agent replan、B 剩余。

### AJ. Phase D-4k：Worker tick 初始化头部阻塞修复（maxInitialize 计成功数）

- `runArchiveWorkerTick` 初始化每类 `listQueued*Requests(client, familyId, 100)`（扫描最多 100 条 queued）；`maxInitialize` 计**成功初始化条数**（默认 10），成功数达到上限即停；错误进 `initialized.errors` 但不占成功槽，被拒请求保持 queued/空 manifest。
- 修复前：list limit=maxInitialize=10，前 10 条无 ownership doc 失败占满槽位，第 11 条合法 student 请求永远饿死（verifier23 指出）；现在 10 条失败后第 11 条仍在本 tick 初始化并 claim→execute→finish。
- 测试 `archiveWorkerRun.test.mjs` 2 项：① 10 条 doc 无 ownership 排前 + `del-z-good` student-a1 → errors=10、initialized.deletion=1、processed del-z-good completed；doc 保持 queued/空 manifest、只有 good 有 requested 审计；② maxInitialize=2 + 3 条合法请求 → 只初始化前 2 条（cap-01 completed、cap-02 queued 已初始化、cap-03 queued 空 manifest），下次 tick 才初始化 cap-03 并完成 cap-02。
- 边界：每类最多扫描 100 条；**前 100 条均失败（≥100 条连续失败）**仍可能挡住后面（无游标/轮转/拒绝状态）；initialized.errors **每类最多 100 条、两类合计最多 200 条**、仍不持久化/无告警；maxInitialize=0 仍跳过；成功数达上限后剩余留到下次；无 daemon/真实 Worker/API/UI；Node 465、UI 102、build 主 JS 约 711.36KB。下一片：真实 Worker/daemon/scheduler/对象存储/云部署（需账号/合规），或统一 Agent replan、B 剩余。

### AK. Phase D-4l：真实 PostgreSQL 17 本地验证 + 自托管部署包（云上待下月）

- 新增 ADR 0025、`deploy/`（Compose PG17、env 模板、迁移/角色/校验/备份/恢复、`_compose.sh`、OSS RAM 策略模板、cron）、`scripts/postgres-smoke.mjs`、`pg@8.13.1`、`smoke:postgres`。
- 本机 Docker 真实 PG17：0001–0009 成功（29 表/82 策略）；archive_app 真实登录 RLS 插请求/伪造 claimed_by 拒/UPDATE 0；archive_worker BYPASSRLS 真实连接跑通 `runArchiveWorkerTick` 删除+导出→audit；导出只含 a1；0009 坏 ID 拒；`POSTGRES-SMOKE-PASS`；bootstrap/verify `VERIFY-OK`；pg_dump→pg_restore --no-owner 到新库后 82 策略/GRANT/BYPASSRLS 保留。
- 用户确认：云上（ECS+OSS）下月再说，先本地/自托管（闲置笔记本跑后台、PostgreSQL 17 本机装、本地磁盘对象存储）。未部署用户 ECS/OSS；本机验证容器/卷已清理。
- 复核后加固：migrate 无账本仅首次/空库（0008 在 0005–0007 后、0009 只加 CHECK）；bootstrap 拒 CHANGE_ME/短密码；verify 断言 app 非 superuser/BYPASSRLS/worker 非 superuser；backup `.tmp`+`pg_restore -l` 后改名；restore 先预检/失败提示 dropdb；smoke loopback guard+新建角色回收+连跑两次通过；遗留 3 匿名卷已清理；pg-protocol CVE 提示。
- 边界：**基础设施包 + 真实 PG 验证，不是云档案上线**；无真实同步 API/OIDC/连接池事务/常驻 Worker/真实 OSS 或本地磁盘对象存储适配器/签名 URL；App 仍 localStorage；单机无 HA/PITR、备份未加密、镜像未固定 digest、`.env` 文件密钥、Docker Hub 国内可能需镜像；无真实数据/合规/顶层 LICENSE。Node 467、UI 102、build 主 JS 约 711.91KB（pg 不进 bundle）。下一片：本地 pg 连接/事务层→本地同步 API→常驻 Worker→本地对象存储→登录，等笔记本到位后迁移部署。

### AL. V1.0 单设备收尾：阶段 A 现状审计与范围冻结（2026-12-22）

- 读取用户最新方案（V1.0 单设备收尾与轻量多 Agent），做 3 个只读独立审计（主流程/数据、Agent/模型、安全隐私），回到源码复核；交付 `docs/release/v1.0-current-state.md`、`v1.0-blockers.md`、`v1.0-acceptance-matrix.md`。
- 基线：HEAD aa572ac；Node 467 pass、Playwright 102（CI run 52 success）、build 711.91KB；真实百炼/设备/公网未验收。
- 结论：仅本机回环访问前提下无已证实 P0（同网 LAN 暴露不满足该前提）；P1：证据 600 条截断抹掉 KnowledgeState/FSRS、实时 exposure 未验播放完成（播放被拦仍记）、清空学习记忆不完整/无全量删除、全播完后跳过 classroom 已 completed、保存失败静默/旧备份部分合并、无 AssessmentResult/学习报告/家长目标；条件性公网 P0：CF 路径限流绕过、无口令开放、占位管理员密码；LAN 默认 0.0.0.0。
- 阶段 A 后顺序：B1 数据正确性 → B2 播放/跳过 → B4 启动交互 → B3 报告/评估/目标 → C Agent 规范化 → E 安全隐私 → D/F 验收与发布文档；V2 多设备/Worker/复杂多 Agent 继续暂缓且 V1.0 不依赖。当前不能宣称 V1.0 已收尾。

### AM. V1.0 B1a：证据保留优先 + 实时播放门控（2026-12-22）

- 修阶段 A 审计 P1-1/P1-2，ADR 0026：`evidence.ts` `compactEvidenceEvents`（核心学习证据 600 + exposure 200 + vocalization 100，分开计数总≤900；新追加必保留；按对象保留；3 个入口统一）；`learningEvidence.test` 追加 800 曝光/700 vocalization 后仍 likely_mastered/nextReviewAt 不变、重载一致；`backup.test` 900 条往返。
- `useRealtimeTutor` playbackBlocked + onPlaybackBlocked/onPlaybackStarted；App onAssistantDone blocked 时不记卡片/句卡 exposure、不设 lastPlayedSentence，提示“不会记为已听”；新 session 清 blocked；`v1PlaybackGate.spec.ts`（ontrack + 去 autoplay + play reject → 等 250ms 后 exposure0/无 outcome/classroom 非 completed；二次沉默 repeat 建议但无按钮；playing 后 exposure=1；结束 interrupted）。
- Node 470、UI 103（3.3m）、build 主 JS 712.45KB（712,445B）；残余：play 拒绝晚于 response.done 仍可能误记（已披露）；P1-3/4/5/6 及 P2/C/E/D/F 仍待。

### AN. V1.0 B1b：数据管理、跳过一致性与保存/恢复语义（2026-12-23）

- 修阶段 A 审计 P1-3/P1-4/P1-5，ADR 0027：新增 `localData.ts`（学习记录 12 键 vs 全部 `yaya-*` + outbox）；清空学习记忆重置 12 个 state/ref、保留设置/课程/来源/授权/口令；新增“清除全部本机数据”（确认→删除→reload 前再清→默认空状态）；按钮按 `hasLearningData`。
- `classroom.reopenClassroomActivity` + `activeDecisionAtStart.activityCompletedAtStart`：本次开始时未完成、最后 exposure 自动 completed 后跳过 → 撤回 in_progress/activeKey 回 live（保留 exposures/liveSentenceIds），outcome interrupted；历史已完成不降级。
- 保存失败可见：主要持久化 effect 检查布尔 → 顶部“本机存储提醒”横幅；`importAll` 替换语义（移除备份未包含的可选受管键，失败回滚）；导入前结束活动/停实时/关导学绘本点图，toast 更新。
- 复核补修（verifier34）：live 中清空先丢弃参与窗口/清零 session refs（stop 后不再回写 session）；`participationSignal=true` 跳过丢 4s 待结算曝光、结束先 flush；`clearAllData` 清性能缓存且 pagehide 空缓存不写 `[]`；清空/导入重置 `sessionSignals`/`parentSkipRef`（旧跳过/暂停/网络建议不残留）。
- 测试：`localData.test` 2、`classroom.test` reopen、`backup.test` 替换、`v1DataSafety.spec.ts` 6、`v1SkipConsistency.spec.ts` 3；既有跳过/清空/备份回归。Node 475、UI 112（3.4m）、build 719.04KB（719,044B）；P1-6 与 B4/C/E/D/F 仍待。
- 独立复核 verifier34：4 项阻断（live 清空 session 回写/参与信号跳过 4s 回写/全清 pagehide 性能写回/旧建议残留）均修复并复验，无未解决阻断；干净全量 UI 112/112；设置页内联提示已滚回顶部可见，backup 删除失败回滚覆盖被删键恢复。

### AO. V1.0 B3：规则考核评估、学习报告与家长学习目标（2026-12-23）

- P1-6 规则版，ADR 0028：新增 `learningReport.ts`（`buildAssessmentResult`/`buildLearningReport`；只读派生、不写证据/不调模型；阶段窗口、评估汇总、薄弱点、FSRS 复习建议、下一步、证据 ID、caveat）；无证据不贴标签；报告 `now` 用真实当前时间（修挂载时 `clockNow` 导致新证据被 7 天窗口排除的问题）。
- 家长目标：`learningGoal.ts`（`yaya-parent-goal-v1`）与设置页选择（自动 + 12 个 goals）；`teachingOrchestrator`/`lessonPlan` 增加 `preferredGoalId/preferredGoalConceptIds`，只在 `needs_review → 到期复习 → 自然顺序` 的最后一步偏好目标活动，不越过月龄/模式/家长选书；计划指纹包含目标；无效目标自动清除；备份可选 `parentGoal`（旧备份清除旧目标）；清空学习保留、全清删除。
- 学习报告 UI：阶段事实/评估汇总/薄弱点/复习建议/下一步/评估依据；下一步 `li data-activity-key` 可追溯。
- 测试：`learningReport.test` 3、`learningGoal.test` 1、`backup.test` parentGoal 1、`v1LearningReport.spec.ts` 2、`v1LearningLoop.spec.ts` 1（十步自动化 E2E：进入→内置课程→计划→导学完成 3 目标→证据→报告→下一步→刷新→备份导出）；`v1DataSafety` 清空保留 parentGoal。Node **480**、UI **115**（3.7m）、build **733.28KB（index-DcbQpr1r.js 733,282B）**；CI run 57 success（`f80bb60`）。
- 边界：无真实 LLM 评估/发音评分/真实儿童校准；目标非硬约束、objectiveId 未改；无报告导出 PDF；十步 E2E 为本机模拟自动化，真实百炼/真机/公网未验收；B4/C/E/D/F 仍待。

### AP. V1.0 B4：启动就绪检查、启动防双击、下一步 CTA 与退出保护（2026-12-23，部分完成）

- ADR 0029：`configStatus=loading|ready|unconfigured|unreachable` + `refreshConfig` 序号防过期；`/api/config` 失败不再假 configured:false；页头状态诚实；新增“启动与配置检查”横幅（不可达/未配置区分 + 重新检查 + 演示仍可用）；`startLive` wrapper/`liveStartSeqRef` 防双击，可被结束/跳过/切模式/打开其它活动/清空/导入取消并立即释放锁（修曾致两个重复启动 ui 用例失败）；`nextLessonPlan` 首个 `start_now` 增加“开始下一步”CTA（live/guided_words/guided_reading）；活跃课堂/导学/绘本/点图/启动中注册 `beforeunload`。
- 测试：`v1StartupInteraction.spec.ts` 8（含复核阻断回归：导学中清空全部不额外弹 beforeunload、旧导学/classroom/evidence 不复活；live/guided_reading CTA）；全量 Node 480、UI **123**、build **736.37KB（index-DfrZaoTC.js，736,373B）**；CI run 59 success（`1b08e67`）。
- **B4 部分完成**：按钮级退出确认当时未做（后续由 ADR 0032 关闭）；实时 camera+audio 无纯语音降级（后续 ADR 0034 补手动、ADR 0035 补自动仅麦克风）；配置不自动重试（后续由 ADR 0033 关闭）；guided_reading CTA 已到阅读器但未做整本读完/outcome 专项 E2E（后续由 `v1StartupInteraction` 扩展关闭）；真实设备未验收。C/E/D/F 仍待。

### AQ. V1.0 C：轻量 Agent 职责登记、统一任务/结果协议与规则运行时（2026-12-23，部分完成）

- ADR 0030 + `docs/architecture/agent-responsibilities.md` / `agent-contracts.md`：六类职责如实登记（当时仅 Knowledge Analyst / Voice Script 是可独立调用的规则 Agent 模块并产出 AgentRun；Learning Planner 为 Orchestrator 服务；Teaching Tutor 为实时模型服务+状态机；Assessment/Learning Analyst 为纯规则服务；**后续 ADR 0037 把 Assessment/Learning Analyst 也接入统一 AgentTask/AgentResult**）；不做自由协作/递归/投票/黑板/独立微服务。
- 新增 `agentRuntime.ts`：`AGENT_ROLES`、`AgentTask`、`AgentResult`、`executeRuleAgentTaskSync`（预算实测/校验/可选回退）、`executeAgentTask`（预算硬超时+AbortSignal/最多3次尝试/非法输出重试/规则回退/校验）、内存诊断日志（≤80，仅摘要+关联 ID，无原文/不落盘）；`runKnowledgeAgents` 成功路径产生 `taskResults`（2 项）并保留旧 AgentRun/`durationMs=0`；删除 `validateAgentRun` 不可达检查；设置页「Agent 职责与任务诊断」。
- **未统一迁移**：Teaching Tutor 实时模型；Learning Planner 的 `/api/teaching/choose` 后续由 **ADR 0038** 接入（learning_planner hybrid，保留 7s/candidateId 白名单/服务端重验/回退 c1）；Assessment/LearningReport 纯函数已由 **ADR 0037** 接入（规则评估+报告两次任务、输出不变）；无真实 LLM 知识分析/语音脚本/模型评估；异步 runtime 仅测试假执行器；无跨会话日志/回放。**C 部分完成**。
- 测试：`agentRuntime.test.mjs` 5；`knowledgeAnalysis.spec.ts` 增诊断断言且无敏感存储；Node **485**、UI **123**、build **745.77KB（index-Me7wNE27.js，745,769B）**；CI run 61 success（`0c6feec`）。

### AR. V1.0 E：安全、隐私与发布准备（2026-12-23，主要项完成）

- ADR 0031：默认 `HOST=127.0.0.1`；非回环无有效 APP_PASSPHRASE 拒绝启动（bindPolicy）；托管 worker/Netlify `requireAppPassphrase` 无口令 503；`canonicalAppRoute` 与 worker/handler 共用，尾斜杠/双斜杠/点段/未知段 404 不再绕过限流；Node AI 路由/admin login·voice limiter 前置到口令与 body 解析之前（错误口令也耗额度；admin/voice 15MB 先只读 cookie 鉴权，未登录 401 不解析；login/logout 4kb）；拒绝占位 ADMIN_PASSWORD（占位值 login 503、Admin UI 说明、hasValidAdminSession 只认 ok）；隐私文案修正（导入句卡/自动超时识物会发百炼；导入解析仅本机）。
- 测试：`securityHardening.test.mjs` 8（路径规范化/worker/handler 404/托管 fail-closed/占位密码/绑定策略/Express 非回环拒绝/错误口令限流/admin voice 401 先于解析）；Node **493**、UI **123**、build **746.42KB（index-Csw5sMwx.js，746,422B）**；CI run 63 success（`8216462`）。
- **E 主要项完成但非全部**：真实 Cloudflare/Netlify 部署/HTTPS/平台限流/真机/百炼未验收；无强认证/账号/OIDC；未做法务/渗透测试；按钮级退出确认后续由 ADR 0032 关闭；F/D 文档见 AS。

### AS. V1.0 D/F：真实验收记录、发布清单、已知限制、CHANGELOG 与 README 使用说明（2026-12-23）

- 新增 `docs/release/v1.0-real-acceptance-record.md`（D）：逐项记录真实百炼 API/鉴权/延迟、真实麦克风/扬声器/摄像头、真实弱网/刷新/真机触控、家长控制、误判风险、真实 HTTPS/公网；本轮**全部标记未验收**并写明自动化证据≠真机、执行步骤、记录字段、所需用户账号/设备/域名。未获取真实百炼账号、真机、HTTPS，故不得写成通过。（**后续 2026-12-23：用户本机 Key 的真实模型 5 链路标准端点探针通过；realtime 缺 workspace、真机/HTTPS 仍未验收，见 AX/探针记录。**）
- 新增 `docs/release/v1.0-release-checklist.md`（F）：12 项发布门禁逐项 `[x]/[ ]` 与证据——自动化/类型/构建/已知限制/不依赖云 Worker 已满足；主闭环仅自动化未真机；真实百炼/麦克风扬声器/摄像头/儿童数据安全未验收/未完全；**正式发布门禁未通过，当前为本机回环/家长自管部署候选版**；含发布/回滚步骤。（后续真实模型 5 链路探针通过；gate 5 改部分验收，realtime/真机仍未验收。）
- 新增 `docs/release/v1.0-known-limitations.md`：范围/模型与证据/Agent C 部分/数据与隐私/B4-E 残余/自动化与真实验收/暂缓 V2.0 完整边界；新增 `CHANGELOG.md`（V1.0.0-rc.1）；README 顶部新增「V1.0 使用说明（先读）」：环境/配置（HOST/APP_PASSPHRASE/ADMIN_PASSWORD 占位拒绝）/启动/家长使用/备份恢复/隐私/验证/未完成边界。
- 本轮无代码改动；基线 Node 493、UI 123、build 746.42KB、CI run 63/64/65 success（D/F 文档 `3a033f5`）。**D/F 文档与自动化证据已交付；V1.0 仍是未通过发布门禁的 RC（B4/C/E 代码残余照旧），正式发布与真实验收仍不通过**；下一步需用户提供真实百炼/真机/HTTPS 后执行 D，再按 F 门禁重评；之后才进入 V2.0/后续升级。

### AT. V1.0 B4/E 残余关闭：按钮级退出二次确认（ADR 0032，2026-12-23）

- 实时结束/跳过、导学退出/跳过、绘本退出/跳过、听词点图退出均加原生 `window.confirm` 按钮级确认；取消无副作用、确认后原 outcome 语义；正常完成/自动收尾不弹；`onRequestClose` 区分 X 与“完成”/自动 wrapping。
- 测试：`tests/fixtures.ts`（只自动接受本轮 `确认(结束|跳过|退出)…`；其它 dialog 仍原样）+ `v1ExitConfirmation.spec.ts` **7**（dismiss 保留/无 outcome；accept 才写结果；real/guided/book/point；引导共读退出+跳过；正常完成 0 dialog）；定向 25 与全量 **130** 通过；Node 493；build **747.54KB**（`index-CjQLcmdF.js` 747,541B）；CI [run 67](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51257025533) success（`87ba298`）。
- **残余**：从当前活动直接切另一活动/模式主要入口确认后续由 ADR 0036 补上（引导→自由已补；自由→引导无 active decision 不弹）；原生确认样式/键盘随浏览器；beforeunload 仍依赖浏览器；纯语音由 ADR 0034 补手动、ADR 0035 补媒体失败自动仅麦克风一次（不覆盖 preview/plan/网络）；真实 realtime/真机/HTTPS/平台限流/法务、C 的 Teaching Tutor 实时模型迁移未完成（Assessment/Learning Analyst 规则服务已由 ADR 0037 接入，Planner `/api/teaching/choose` 已由 ADR 0038 接入）。**仍是未通过发布门禁的 RC，不是正式发布。**

### AU. V1.0 B4 残余关闭：`/api/config` 超时与一次自动重试（ADR 0033，2026-12-23）

- `GET /api/config` 每次 4 秒 `AbortController` 硬超时；首次失败 500ms 后自动重试一次（总 2 次）；`configured:false` 不重试；手动“重新检查”同策略；新请求/卸载 abort 旧请求 + seq 防过期回写。
- 失败区分 `timeout`/`unreachable`：横幅显示“配置检查超时 / 4 秒内没有响应（已自动重试一次）”或“无法连接本机服务（已自动重试一次）”；演示/内置课程仍可用、不显“百炼已就绪”/实时入口。
- 测试：`v1StartupInteraction.spec.ts` 新增 3（自动重试成功、超时后重试成功、两次超时提示+演示可用）+ 未配置不重试断言，启动 11 项全通过；全量 **133**（4.7m）；Node 493；build **748.46KB**（`index-CvJreNCU.js` 748,460B）；ADR 0033 代码 `75c6ffe` / CI run 69 success。
- **残余**：固定 4s/1 次重试/500ms，不可配置；无退避/轮询；只覆盖 `/api/config`；真实弱网/半开连接未验收；纯语音手动（0034）+自动仅麦克风（0035，媒体获取一次）已补、guided_reading 整本 CTA E2E 已补、直接切换主要入口确认由 ADR 0036 补上；**仍是未通过发布门禁的 RC**。

### AV. V1.0 B4 残余关闭：手动纯语音模式（不启用摄像头，ADR 0034，2026-12-23）

- `TutorSettings.voiceOnlyMode`（默认 false；设置/备份持久化，旧备份无字段按 false）；设置页「实时媒体模式」→「纯语音模式（不启用摄像头）」。
- 实时开始只请求 audio（无 video 约束、无视频轨/画面）；`cameraEnabled=false`、`voiceOnlyActive=true`；显示“纯语音模式（未启用摄像头）”“AI 正在听”；隐藏摄像头开关、禁用点选识物；自动识物因 cameraEnabled=false 不触发；其它活动/演示不受影响；音频仍走既有 WebRTC。
- 实时中改动只保存、下一次生效；`stop()` 复位；关闭后下一次恢复 camera+audio；非纯语音媒体错误提示“可在家长设置开启纯语音模式后重试”；**自动 camera→audio 由 ADR 0035 补上（仅媒体获取失败一次）**。
- 测试：`v1VoiceOnlyMode.spec.ts` **5**（audio-only 约束/无视频轨/UI/引导/识物禁用；刷新持久化+关闭恢复 audio+video；talk 3 次失败+120s 不自动抓拍；麦克风拒绝仅提示麦克风；实时中切换下次生效+stop 复位）；`realtimeHarness` 记录媒体约束；`backup.test` 增往返/类型拒绝；全量 **138**（4.9m）；Node 493；build **751.90KB**（`index-BKkn1yTx.js` 751,904B）；ADR 0034 代码 `7c1af52` / CI run 71 success。
- **残余**：自动摄像头失败降级由 ADR 0035 补（仅媒体获取一次，不覆盖 preview/plan/网络）；纯语音手动设置仅下次会话生效；真实设备/真实 realtime/HTTPS/平台限流/法务、C 模型服务迁移等仍在；直接切换主要入口确认由 ADR 0036 补（含引导→自由；自由→引导无 active decision 不弹）；**仍是未通过发布门禁的 RC**。

### AW. V1.0 B4 残余关闭：摄像头/全媒体失败自动仅用麦克风继续（ADR 0035，2026-12-23）

- 默认 camera+audio 的 `getUserMedia` 抛媒体 `DOMException`（NotAllowed/Security/NotFound/Overconstrained/NotReadable）时自动仅麦克风重试一次；成功则本次 `voiceOnlyActive=true`/`cameraEnabled=false`（同手动纯语音 UI；识物/自动抓拍禁用；toast 告知），`voiceOnlyMode` 设置保持 false（不持久化）；仅麦克风也失败→最终麦克风专用错误、性能 1 条 error；非 DOMException/安全上下文/video.play/plan/网络错误不降级。
- 测试：`v1VoiceOnlyMode.spec.ts` 第 6 项（第 1 次含 video 抛 NotFound、第 2 次 audio-only 成功；calls=2/无 video/纯语音 UI/toast/设置不持久化）+ 第 7 项（待权限期间结束学习后不再重试/不弹成功 toast/无遗留轨）；camera denial/performance 断言更新为最终麦克风错误；定向 7 与全量 **140**（5.1m）通过；Node 493；build **752.50KB**（`index-BvzkIbXH.js` 752,495B）；ADR 0035 代码 `953ca17` / CI run 73 success。
- **边界**：只降级媒体获取一次；浏览器可能先弹 camera+mic 再弹 mic；不区分摄像头/麦克风拒绝（两次失败提示麦克风）；不改变默认偏好/手动模式；取消/停止时不再二次请求（ADR 0035 复核修复）；真实设备/D 验收仍未做；仍是未通过发布门禁的 RC。

### AX. 真实百炼模型探针（2026-12-23，用户本机 Key）

- 用户本机 `DASHSCOPE_API_KEY` 可用（未入库）；`DASHSCOPE_WORKSPACE_ID` 缺失；197 个模型，默认 `qwen4-max`/`qwen3.8-omni-flash`/`qwen3.8-omni-flash-realtime`/`qwen3-tts-flash` 在列。
- 经应用 handler（真实 prompt/校验/解析）与标准兼容端点真实调用：`plan` 200/4.87s、`talk` 200/15.13s（接近 20s 超时）、`choose` 200/1.92s、`identify` 200/1.72s（苹果识别正确）、`speak` 200/0.76s（真实音频 URL）——5 链路探针通过；`realtime` 真实 SDP→标准端点 404（缺 workspace）未验收。
- 详见 `docs/release/v1.0-real-model-probe-2026-12-23.md`（+ 2 JSON）。当时请用户提供 `DASHSCOPE_WORKSPACE_ID`（**后续已配置并完成 exact/realtime 晚复测，见 `v1.0-real-model-workspace-2026-12-23.md`**）；真机/HTTPS/平台限流/法务仍未验收；仍是未通过发布门禁的 RC。

### AZ. B4 残余关闭：start_now → 引导共读整本/outcome 全流程 E2E（2026-12-23）

- 扩展现有 `v1StartupInteraction` 的“全部实时/听词点图完成后 start_now 是引导共读”用例：从下一课计划 CTA 直达 Baby Babble 引导共读 → 朗读/提问/提示/再试/翻页 → “All done!” → 断言 `completed` outcome 摘要（共读任务全部走完 3 个/独立找对 1/3/活动完成不等于独立掌握）、引导共读证据、课堂活动 `completed`、plan/run 完成；测试数不变（140），未改生产代码。
- 关闭“guided_reading CTA 只验证到阅读器、无整本读完/outcome 专项 E2E”残余；**仍不自动连播下一步、直接切换主要入口确认由 ADR 0036 补上、真机未验收；仍是未通过发布门禁的 RC**。

### BA. Gate 1 残余关闭：同一流程导出→全新浏览器环境导入恢复 E2E（2026-12-23）

- 新增 `tests/v1BackupRoundTrip.spec.ts`：环境 A 走完导学（milk/water/mouth，独立 3/3）→ 查看学习报告（正在积累 3/独立理解命中 3/薄弱点 3 条）→ **voice 由默认 Momo 改 Jennifer** → 导出真实下载的备份 JSON；在同一浏览器**全新 browser context**（空 localStorage；先断言证据 0、报告“正在积累 0”、voice 非 Jennifer）真实触发导入确认框（计数=1）并导入该备份 → 断言 voice 恢复 Jennifer、证据≥3、最近 outcome completed、课堂活动 completed、plan/run 保留、报告/学习进度恢复；刷新后仍在。**未验证自定义课程包恢复**（curriculumBackup 等另测）。
- 关闭 gate 1 的“缺同一流程导出→测试环境导入恢复 E2E”残余；**仍不是单一 11 步真实模型/真机全流程**（真机、realtime、HTTPS 未验收）。Playwright **141 pass**（5.2m）；Node 493；build **752.50KB** 未变；未改生产代码；verifier35 复核（voice 改 Jennifer/导入确认计数）后“可提交”；代码 `e6aeab0` / CI run 77 success。

### BB. B4 残余关闭：从进行中活动直接切另一活动/模式确认（ADR 0036，2026-12-23）

- `confirmLeaveActiveActivity(nextLabel)`：有 active decision 时切另一活动/模式先原生 `window.confirm('确认结束当前活动并切换到…？当前活动将记为未完成；已产生的学习记录保留。')`；dismiss 无副作用；accept 走原 interrupted。覆盖实时→听词点图/跟芽芽上课/演示/从设置开绘本；`startLive`、`selectDemoObject` 加 guard；`changeMode` 同模式不弹。
- verifier35 阻断修复：`changeMode` 确认后原先只清导学，**绘本引导共读→演示仍留绘本**；已同时 `setBookSession(null)`、`setPointGameOpen(false)`、`realtime.setLoopPaused(false)`；`startReadyPlanStep` live 分支先确认再 setMode（`switchConfirmed` 防双弹框）。
- 再补：`BookReader.onGuidedExit` 可返回 boolean，App `requestEndGuidedReading` 确认后才从引导共读切自由翻读（dismiss 保持引导/无 outcome）；`v1ExitConfirmation` 第 6 项 native（共 **13**）。
- 测试：`v1ExitConfirmation` 新增 **6** 项 native（共 **13**，含绘本→演示、引导→自由）→ 全量 **147 pass**（5.3m）；Node 493；build **753.08KB**（`index-Df4CLb_o.js` 753,075B）；**自由翻读→引导共读无 active decision 不弹；自由翻读/点图 header 模式切换无 active decision 不弹但关覆盖层**；真机未验收；verifier35 终核“可提交”；代码 `674deff` / CI run 81 success。

### BC. C 残余：Assessment / Learning Analyst 接入统一 AgentTask/AgentResult（ADR 0037，2026-12-23）

- 新增 `src/lib/analystAgents.ts`：`runAssessmentAnalyst`（`assessment` / `build_assessment_result`）与 `runLearningAnalyst`（assessment → `learning_analyst` / `build_learning_report`），走 `executeRuleAgentTaskSync`（预算、校验、规则回退、内存日志；无模型/无网络/无持久化/只读）；输出分别与 `buildAssessmentResult` / `buildLearningReport` 完全一致。
- App `learningReport` memo 改走 `runLearningAnalyst(...).report`；设置诊断/`AGENT_ROLES` 更新为 4 个规则模块/服务已接入；报告任务摘要进入 80 条环形日志（最近 8 条可见，可能被后续任务挤出）。
- 测试：`tests/analystAgents.test.mjs` 4（Node 497）；Playwright 147；build **756.22KB**（`index-DHw4GDnO.js` 756,219B）；**未迁移** `/api/teaching/choose`、Teaching Tutor 实时模型；不是 LLM 评估；useMemo 渲染期记日志可能重复；verifier35 终核可提交；代码 `d9656ad` / CI run 83 success。

### BD. C 残余：Learning Planner 受限模型候选选择接入统一 AgentTask/AgentResult（ADR 0038，2026-12-23）

- 新增 `src/lib/plannerAgent.ts` `runPlannerTeachingChoice`：把 `/api/teaching/choose` 包装为 `learning_planner`/`choose_teaching_decision` hybrid 任务（`allowModel:true`、预算 timeout+500、单次尝试、候选白名单/所选 decision 一致校验、runtime 规则 c1 回退），`execute` 仍调既有 `chooseTeachingDecision` 并把 runtime AbortSignal 传入；`teachingChoice.ts` 加可选 `signal`、导出 `fallbackTeachingChoice`。
- App `chooseDecisionFor` 与 `replanChoice` 模型分支接入；候选≤1/未配置/缺上下文短路保持原样；服务端/prompt/候选/回退语义未改。
- 语义：成功（含内部超时/网络/非法响应回退 c1）→ taskResult ok/hybrid/fallbackUsed false，回退原因留在 selection；只有 runtime 级失败才 fallback/rule/fallbackUsed true。
- 测试：`tests/plannerAgent.test.mjs` 5（Node 502；含 runtime 1s 预算 fallback 用例）；定向 teachingOrchestrator+decisionOutcome 16 pass；Playwright 147；build **759.83KB**（`index-3seLqEhr.js` 759,829B）；**Teaching Tutor 实时模型仍未迁移**；verifier35 终核可提交；代码 `aeaf244` / CI run 85 success。

### BE. 本机导入大小上限：课程包 2MB / 备份 16MB（ADR 0039，2026-12-23）

- `coursePackage.ts` 新增 `COURSE_PACKAGE_IMPORT_MAX_BYTES=2MB`；App 课程包导入前检查 `file.size`，`parseCoursePackage` 也拒绝超限字符串；`backup.ts` 新增 `BACKUP_IMPORT_MAX_BYTES=16MB`/`isBackupImportTooLarge`，备份导入在确认/读文件/停止课堂前拒绝超限文件；超限只 toast、不改状态。
- 测试：coursePackage UI 既有流程+parse 断言、backup helper 新 1 项（Node **503**）；全量 Playwright 147（5.3m）；build **760.12KB**（`index-C5ydspi4.js` 760,116B）；`coursePackage.spec` 定向 pass。
- 边界：`File.size` 是浏览器可绕过的本机大小边界，不是上传安全；PDF 压缩炸弹/深层 JSON 未解决；备份上限未加 UI E2E；无服务端/存储变化；待独立复核/提交/CI。

### BF. 依赖与供应链只读审计（2026-12-23）

- 记录 [`docs/audit/dependency-audit-2026-12-23.md`](docs/audit/dependency-audit-2026-12-23.md)：`npm audit --omit=dev` 生产运行时 0 条；完整树含 dev 16 条（1 critical/4 high/11 moderate），集中于 `netlify-cli`/`wrangler`→`miniflare`/`ws`/`cross-spawn`/`tar` 等部署构建 CLI。
- 本轮不升级大版本工具链；**上云/边缘部署前必须升级 netlify-cli/wrangler 并重审/重跑部署测试**；不是 SBOM/供应链红队/渗透；不改变 Gate 10 未完全通过；verifier35 终核可提交；代码 `7dd2624` / CI run 89 success。

### BG. 修复 `npm run dev:https` 自签证书未 await（ADR 0040，2026-12-23）

- `selfsigned@5.5.0` 的 `generate()` 是异步 Promise；server 旧代码同步取 `pems.private` → undefined，导致 `--https` 进程启动但 TLS 握手失败。已改为 `await`。
- 测试：`securityHardening.test` 新增 1 项（spawn `--https`；`https.request rejectUnauthorized:false` `/api/config` 200）；Node **504**；build 不变 **760.12KB**（`index-C5ydspi4.js` 760,116B）；全量 UI 147 + Node 504 CI run 92 success；自签仍仅 localhost/127 开发，不替代受信任 HTTPS/手机；verifier35 终核可提交；代码 `0e4caa3` / CI run 92 success。

## 3. 仍然必须诚实说明的边界

- 课程包导入是本机 JSON 或受控 TXT/Markdown/可搜索文本 PDF 导入；JSON 只能引用内置表情词表和随包四本绘本页，文本/PDF MVP 只生成实时对话与听词点图；暂不支持任意图片、音频、扫描 PDF/EPUB/DOCX、OCR 或远程资源。
- 许可检查是结构与声明校验，不能确认上传者真的拥有授权；发布前仍需人工核实。商业绘本不因列出书名就自动获得授权。
- 课堂控制器不是通用自主教学规划器：它按课程包顺序和规则状态机执行；LLM 在当前实时句卡内提议一句，或当规则产生多个合法复习候选时在其中选择一个。已有单课 LessonPlan 建议和活动结果回写，但结果只用于说明/计划对比，尚未驱动跨轮重规划；没有跨课长期规划或自主评估掌握。
- 点选和文字重合证据只能表示一次界面表现或转写重合，不能代表长期记忆、发音、语言能力或学习成效；家长代点、猜测、ASR 错转和提示都会影响证据。
- 声音守护是启发式旁路提示：哭声样频谱会被笑声、玩具或电视误触发，词表会漏掉谐音/方言并可能把成人背景说话中的明确用语作为暂停信号；不能确认是谁说的、不能替代家长查看孩子，也没有经真实数据验证的准确率。当前只覆盖实时麦克风开启期间，不支持回放音频文件。
- 真实模型 5 条标准端点探针已通过；用户配置 workspace 后 exact 域名 5 链路 200 + Chromium fake media realtime 会话建立（晚复测）；仍未验收真实麦克风/扬声器/摄像头、手机/HTTPS、托管线上入口、iPhone/iPad 真机与实际幼儿学习效果。
- 课程包、进度、证据和会话都在本机浏览器，没有账号、云同步或跨设备恢复；清缓存会丢失。备份可导出但需手动保存。D-1/D-2 只有云档案 ADR/Schema/契约/本地 Repository 与客户端同步骨架（flag 默认关、App 未接），未部署云；不要称“云档案/云同步已上线”。

## 4. 下一阶段优先级

| 顺序 | 建议交付 | 验收重点 |
| --- | --- | --- |
| 1 | 持久化服务端课程包注册表与私有资产包 | 把当前“内置目录已权威解析 + 本机包每次重验”升级为客户端只传 packageId/lessonId；多实例共享版本；处理授权图片/音频包及发布/删除 |
| 2 | Phase B-2 知识分析与 Agent 职责（接 B-1 概念图） | KnowledgeAnalysis / VoiceScript Schema 与规则回退 Agent、AgentRun / promptVersion / sourceRefs / 置信度、家长知识解析界面；Agent 不写学习状态；先修图不接调度门控直到有验证 |
| 3 | 教材导入后续（Phase 3） | C-1 可搜索文本 PDF 本机提取；C-2 活动级 sourceRefs、本机导入来源记录/备份/筛选/删除；继续做服务端私有存储/上传删除/队列、全文检索/向量、OCR/EPUB/DOCX 与段落级来源；不把本机 MVP 称为完整教材引擎 |
| 4 | 引导共读内容与体验扩充 | 先人工审阅更多授权页任务；音频可重听、图片加载失败兜底、低龄无障碍；仍然保留自由翻读与家长退出权 |
| 5 | 家庭账号与数据生命周期 | D-1 云档案 ADR/Schema+RLS/Repository 契约；D-2 离线 outbox/同步客户端/flag/RemoteRepository 骨架；继续 D-3 导出/删除/撤销 Worker、真实同步端点与多设备验收；为 `yaya-safety-v1` 增加清理入口；真实云部署前需账号/区域/预算/合规评审 |
| 6 | 真实模型评估与真机验收 | 用录制样本检查守句卡、守动作、受约束选择、月龄规则、沉默处理与误报；真实百炼/iOS 真机分别归档 |
| 7 | 工程体验 | 当前主 JS 约 762.20KB（`index-DfaPuPoG.js` 762,204B；另动态 PDF chunk 397KB / worker 1.08MB；Vite >500KB 提示），后续按路由拆包；补齐性能与可访问性回归 |
| 8 | 声音守护标定 | 明确授权下在目标手机/客厅环境记录漏报/误报，校准 `AUDIO_SAFETY_THRESHOLDS`；若引入本地或云端声音分类模型先补隐私授权与删除路径，模型只能输出候选信号 |

## 5. 验证基线

- `npm run build`：通过（TypeScript 严格检查 + Vite 生产构建；目前有单个构建分块略超 500KB 的非阻断提示）。
- `npm test`：493 个 Node 测试全部通过（新增 LessonPlanRun 40 项、outcome evidenceIds 7 项、策略/重规划 6 项、策略使用预算 5 项、重规划模型选择 3 项、绘本选定活动/复习例外/计划绑定 3 项、绘本完成语义 1 项、概念图 6 项、知识/语音 Agent 3 项、PDF 文本/别名 3 项、来源绑定/导入记录/备份 5 项、云档案契约/Repository/RLS 6 项、同步/outbox/RemoteRepository 3 项、导出/删除/撤销/审计 4 项、删除目标归属解析 1 项、SQL 归属列/解析器 2 项、归属写入加固 2 项、SQL 审计/job store 2 项、Worker 请求重新授权 2 项、Worker claim/lease 2 项、Worker 重试/退避 2 项、Worker claim 后复核 4 项、Worker tick 4 项（D-4h 2 + D-4k 2）、live repeat 资格守卫 1 项，以及既有结果/计划/FSRS/备份回归）。
- `npm run test:ui`：123 个浏览器测试全部通过（新增**家长跳过实时活动/导学小课堂/绘本引导共读 parent_skip、live repeat_same_prompt 真实重说**；新增结果回写、历史 live 误报防护、刷新中断、再练升级、计划调整说明、实时沉默不误归因、可视化示范执行、重规划模型 c2、家长暂停/网络重连与启动失败信号、绘本引导共读执行链、家长知识解析/试听只读与实时中禁用、PDF 文本提取/审核导入/空白 PDF 拒绝/活动来源与记录持久化、IndexedDB outbox 持久化验证）。
- 完整差距核对：[`docs/audit/requirements-gap.md`](docs/audit/requirements-gap.md)；架构 v2.0 的 Phase A-1 设计见 [`docs/adr/0001-lesson-plan-run.md`](docs/adr/0001-lesson-plan-run.md)。
- 基线记录见 `docs/audit/baseline.md`。
- 未验证：真实百炼账号下的模型行为、真实媒体权限与 iOS 行为、线上部署和实际幼儿学习效果。上述需要对应账号、设备、时间和合规评估。
