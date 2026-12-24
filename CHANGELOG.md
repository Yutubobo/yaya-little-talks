# Changelog

本项目从 V2.0 架构探索中收敛出 V1.0“单设备收尾”范围。变更按时间倒序；更早的 Phase A/B（教学总控、LessonPlan/LessonPlanRun、重规划、概念图、知识/语音规则模板、教材/PDF 导入、云档案设计与 SQL 测试）见 README 与 `docs/adr/`。

## [Unreleased] V1.0.0-rc.1 — 2026-12-23

> **状态：V1.0 单设备收尾候选版，不是正式对外发布。** 2026-12-23 用户本机 Key 的真实模型探针通过 `plan`/`talk`/`choose`/`identify`/`speak` 5 条标准端点链路；业务空间配置后 exact 域名 5 链路 200、Chromium(fake media)+授权后 realtime offer 200 并约 4.95s 进入“实时对话中”；**真实麦克风/扬声器/摄像头、手机/HTTPS、平台限流、法务/渗透未验收**；发布门禁未全部通过，详见 `docs/release/v1.0-release-checklist.md` 与 `docs/release/v1.0-real-acceptance-record.md`。realtime/真机等外部验收需用户补 workspace/设备后补测。

### Added

- **B1a 证据保留与播放门控**（ADR 0026）：核心学习证据 600 + 曝光 200 + 发声 100（总≤900）分账保留；追加曝光/发声不再抹掉掌握/FSRS；实时播放被自动播放策略拦截时不记 exposure、不完成活动、不出现重说按钮。
- **B1b 本机数据控制**（ADR 0027）：`localData.ts`；清空学习记忆（12 学习键 + state/ref，保留设置/课程/来源/授权/口令/persona/性能/目标）与清除全部本机数据（所有 `yaya-*` + outbox，reload 前再清，防 beforeunload 回写）；保存失败可见横幅 + 设置页内联提示；备份替换语义/缺失可选键删除/失败回滚；导入前结束活动并关闭导学/绘本/点图；全播完后跳过与 classroom 一致（reopen）；参与信号待结算曝光在跳过时丢弃、结束时 flush；清空/导入重置旧会话/参与/家长信号。
- **B3 规则评估、学习报告与家长目标**（ADR 0028）：`learningReport.ts` 的 `AssessmentResult`（状态/置信度/分项证据/FSRS 排期/原始 evidenceIds/caveat）与 `LearningReport`（近 7 天阶段事实、薄弱点、复习建议、下一步、证据追溯）；设置页“学习报告”与家长目标（自动+12 个概念图目标，只调自然顺序，不越过复习/月龄/模式/选书）；目标可选备份 `parentGoal`；十步自动化 E2E（`v1LearningLoop.spec`）。
- **B4 启动/交互**（ADR 0029，部分）：`configStatus` 状态机与“启动与配置检查”横幅/重新检查；`startLive` 防双击/可取消；下一课计划首个 `start_now` 的“开始下一步”CTA（实时/听词点图/引导共读）；活跃课堂/导学/绘本/点图/启动中 beforeunload 保护；清空全部自身 reload 抑制 beforeunload 并关闭旧活动（防旧内存回写）。
- **C 轻量 Agent 规范化**（ADR 0030，部分）：`agentRuntime.ts` 六类职责登记、`AgentTask`/`AgentResult`、同步/异步运行时（预算/超时/重试/校验/规则回退）、内存诊断日志（≤80，无原文、不落盘）；知识分析/语音脚本接入 `taskResults` 并保留旧 `AgentRun`；家长设置“Agent 职责与任务诊断”；新增 `docs/architecture/agent-responsibilities.md`、`docs/architecture/agent-contracts.md`。
- **E 安全/隐私/发布准备**（ADR 0031，主要项）：默认 `HOST=127.0.0.1`、非回环无有效 `APP_PASSPHRASE` 拒绝启动；托管 Cloudflare/Netlify 强制 APP_PASSPHRASE（缺 504）；`canonicalAppRoute` 统一限流/路由并拒绝原始非规范路径；Node 限流前置、错误口令耗额度；admin voice 15MB 先只读 cookie 鉴权；admin login/logout 4kb；占位 `ADMIN_PASSWORD`/`APP_PASSPHRASE` 拒绝（replace-with/change-me/change_me/…）；无配置/未就绪不再误显“百炼已就绪”；隐私文案修正（导入句卡/自动抓拍发百炼、导入解析仅本机）。
- **D/F 发布记录**：`v1.0-real-acceptance-record.md`（起初全部未验收 + 执行步骤/所需条件；后续真实模型 5 链路探针通过）；`v1.0-release-checklist.md`；`v1.0-known-limitations.md`；本 CHANGELOG；README「V1.0 使用说明（先读）」与真实边界。
- **B4/E 按钮级退出确认（ADR 0032）**：实时“结束/跳过”、导学“退出/跳过”、绘本“退出/跳过”、听词点图“退出”加原生 `window.confirm` 二次确认；取消完全无副作用，确认后走原 outcome/evidence/classroom 语义；正常完成/自动收尾/切换共读模式不弹；`tests/fixtures.ts` 测试夹具只自动接受本轮确认、`v1ExitConfirmation.spec.ts` **7** 项（实时/导学/引导绘本断言 dismiss 无 outcome、accept 写结果；自由翻读/点图断言 UI；引导绘本退出+跳过；正常完成 0 dialog）；既有 25 定向与全量 **130** 通过。关闭 B4/E“按钮级退出确认”残余。
- **B4 config 超时/自动重试（ADR 0033）**：每次 `GET /api/config` 4 秒 `AbortController` 硬超时；初次失败 500ms 后自动重试一次（共 2 次尝试）；`configured:false` 不重试；手动“重新检查”同策略；新请求/卸载中止旧请求 + seq 防过期回写；失败区分“配置检查超时 / 4 秒内没有响应（已自动重试一次）”与“无法连接本机服务（已自动重试一次）”，演示/内置课程仍可用。`v1StartupInteraction.spec.ts` 新增 3 项（自动重试成功、超时后重试成功、两次超时提示+演示可用）。关闭 B4“config 无超时/不自动重试”残余。
- **B4 手动纯语音模式（ADR 0034）**：`TutorSettings.voiceOnlyMode`（默认 false，设置/备份持久化）；设置页新增「实时媒体模式」→「纯语音模式（不启用摄像头）」；开始实时只请求麦克风（不请求/不显示/不发送 video）、`cameraEnabled=false`、`voiceOnlyActive=true`；实时识物/自动抓拍/摄像头开关禁用或 no-op；只能开始/结束会话切换，实时中改动只下次生效；非纯语音的媒体错误提示去设置开启后重试（**不自动切换**）；纯语音错误只提示麦克风权限/设备/占用、画面引导不再提示点物品/“后置摄像头预览”aria 降级。`v1VoiceOnlyMode.spec.ts` **5** 项（audio-only 约束与无视频轨/UI/引导；刷新持久化与关闭后恢复 audio+video；3 次 talk 失败+120s 不自动抓拍；麦克风拒绝不误提摄像头；实时中切换只下次生效+stop 复位）；`realtimeHarness` 记录媒体约束并只按约束生成视频轨；`backup.test` 增 voiceOnlyMode 往返/类型拒绝。
- **B4 摄像头失败自动降级（ADR 0035）**：默认全媒体 `getUserMedia` 抛媒体 `DOMException`（NotAllowed/Security/NotFound/Overconstrained/NotReadable）时，自动仅麦克风重试一次；成功则本次 `voiceOnlyActive=true`/`cameraEnabled=false`（同手动纯语音 UI，识物/自动抓拍禁用），toast 告知“已自动改用纯语音…”，`voiceOnlyMode` 设置保持 false（不持久化）；若仅麦克风也失败→最终麦克风专用错误文案、性能只记 1 条 error；非 DOMException/安全上下文/预览/plan/网络错误不降级。`v1VoiceOnlyMode.spec.ts` 第 6 项；camera denial/performance 断言随最终麦克风错误更新；verifier35 发现取消竞态→`isCurrentSession()` 双检查/停止旧流，补第 7 项取消测试。
- **真实百炼模型探针（2026-12-23，用户本机 Key）**：用真实 `DASHSCOPE_API_KEY`（未入库）经应用 handler 真实 prompt/校验/解析 + 标准 DashScope 兼容端点：`plan` 200/4.87s、`talk` 200/15.13s、`choose` 200/1.92s、`identify` 200/1.72s（自绘苹果→apple/苹果）、`speak` 200/0.76s（真实音频 URL）→ 5 链路通过；`DASHSCOPE_WORKSPACE_ID` 缺失，`realtime` 真实 SDP→标准端点 404 未验收。证据 `docs/release/v1.0-real-model-probe-2026-12-23.md` + 2 JSON；D 记录/checklist/matrix 更新为“部分验收（5 链路）+ realtime 未验收”。
- **B4 引导共读 CTA 全流程 E2E（2026-12-23）**：扩展现有 `v1StartupInteraction` 的 start_now→引导共读用例：从“全部实时/听词点图完成”的下一课计划 CTA 直达 Baby Babble 引导共读，走完整本（朗读/提问/提示/再试/翻页，独立找对 1/3），断言 completed outcome 摘要、引导共读证据、课堂活动 completed、plan/run 完成；关闭“CTA 只到阅读器、无整本读完/outcome 专项 E2E”的 B4 残余。测试数不变（140）；未改生产代码。
- **同一流程导出→全新环境导入恢复 E2E（2026-12-23）**：新增 `tests/v1BackupRoundTrip.spec.ts`：环境 A 走完导学（独立找对 3/3）并查看学习报告（正在积累 3/独立理解命中 3/薄弱点 3）→ 把 voice 从默认 Momo 改为 Jennifer → 导出真实下载 JSON；环境 B 为全新 browser context（空 localStorage，先断言证据 0/正在积累 0/voice 非 Jennifer）→ 真实导入确认框（计数=1）→ 导入该备份 → 断言 voice Jennifer、证据≥3、课堂活动 completed、最近 outcome completed、plan-run 恢复，刷新后报告与进度仍在。关闭 gate 1 的“导出→测试环境导入恢复同一流程 E2E”残余；**仍不是单一 11 步真实模型/真机全流程，也未验证自定义课程包恢复**（由 curriculumBackup 等另测）。
- **直接从活动切换确认（ADR 0036）**：新增 `confirmLeaveActiveActivity(nextLabel)`：有 active decision 时切另一活动/模式先原生 `window.confirm('确认结束当前活动并切换到…？当前活动将记为未完成；已产生的学习记录保留。')`；dismiss 完全无副作用；accept 走原 interrupted 语义。覆盖实时→听词点图/跟芽芽上课/演示模式/从设置开绘本，并给 `startLive`、`selectDemoObject` 加 guard；`changeMode` 同模式不弹。verifier35 复核发现：**绘本引导共读→演示确认后原先只清导学，绘本仍留屏**；已修 `changeMode` accept 时同时 `setBookSession(null)`/`setPointGameOpen(false)`/`restore loopPaused`，CTA live 分支先确认再 `setMode`（`switchConfirmed` 防双弹框）。再补 **`BookReader.onGuidedExit` 可返回 boolean** 阻止切 mode，App `requestEndGuidedReading` 确认后才从引导共读切自由翻读（取消保持引导）。`v1ExitConfirmation` 新增 **6** 项 native 断言（共 **13**，含绘本→演示、引导→自由回归）；自由翻读→引导共读无 active decision 不弹；自由翻读/点图 header 模式切换无 active decision 不弹但关覆盖层。
- **业务空间配置后 exact-domain / realtime 复测（2026-12-23 晚）**：用户配置 `DASHSCOPE_WORKSPACE_ID` 后重启本机服务：`configured=true`；exact 专属域名 `plan` 5.38s、`talk` 20.0s、`choose` 首次 fallback + 连续重试 2/2 model（1.69s/1.95s，已落盘）、`identify` 1.91s、`speak` 1.21s 均 200；真实 Chromium（fake media）+ 家长授权后 `/api/realtime/offer` 200、约 4.95s 出现“实时对话中”（active）且无控制台错误；合成最小 SDP 直打 offer 400（不代表应用完整 offer）。证据 [`v1.0-real-model-workspace-2026-12-23.md`](docs/release/v1.0-real-model-workspace-2026-12-23.md) + 2 JSON；仍缺真实麦克风/扬声器/摄像头/手机/HTTPS 与真实音频验收；`talk` 贴边、`choose` 偶发 fallback。
- **Teaching Tutor chat 回合接入统一 AgentTask（ADR 0048）**：默认 chat 的一次 `/api/talk` 文本回合经 `tutorAgent.ts` 包为 `teaching_tutor`/`chat_turn`（allowModel、25s、1 次、校验、安全回退、内存日志；429 等待/重试在 25s 任务预算之外，默认 60s 可等完、最多一次、二次/取消不无限）；实时 WebRTC 传输/播放、状态机与 cards 模式仍未迁移。`tutorAgent.test` **+3**（含 429 预算外重试语义）；Node **516**、UI149、build **766.47KB**（`index-BDuuT1BY.js`）；`v1ConversationMode.spec` 通过。
- **PDF 提取资源预算（ADR 0047）**：在 8MB/80 页/128k 字符基础上新增 30s 提取预算（getDocument/getPage/getTextContent 用剩余预算 race，超时 fail 尝试 destroy）、每页 ≤20,000 文本项、累计字符 >128k 立即停；仍不上传 PDF 原件。`pdfTextImport.test` **+2**（边界/NaN/Infinity + 注入假文档真实提取路径：正常/字符早停/items上限/超时+destroy/loader超时）；Node **513**、UI149、build **763.40KB**（`index-Ci_bmHG5.js`）；`pdfImport.spec` 2 样例通过；**仍非完整 PDF 解压炸弹防护**。
- **实时课堂显式“没声音？点此重播”（ADR 0046）**：用户反馈平板没声音而 blocked toast 指向不存在的“听一听”按钮。新增 `replayAudio()` + active 时“没声音？点此重播”（aria-label 重播声音），对已绑定 remote stream 重新 play()；成功 onplaying 解除门控，失败保留 blocked/toast；不重连、不重发 response、不重复 exposure。定向 playback gate + iPad/iPhone 布局通过；Node 511、UI 149、build **762.20KB**（`index-DfaPuPoG.js`）；**未证明平板没声音已修**，真机待确认。
- **深层 JSON 嵌套防护（ADR 0045）**：新 `jsonDepth.ts` 64 层扫描；课程包 `parseCoursePackage` 与备份 `importAll` 在 JSON.parse/递归校验前拒绝超深嵌套（不写 storage）；课程包/备份各 +1 测试（50000/70 层、字符串括号不误拒）；Node **511**、build **761.83KB**（`index-BYMVwC_U.js`）；PDF 压缩炸弹仍无防护。
- **默认真对话模式 `LIVE_MODE=chat`（ADR 0043）**：用户反馈“机械式读单词”→ 旧实时课堂是句卡循环，realtime 仅朗读。默认改为启动不自动念句卡/不自动 recast；孩子 ASR 原话 → `/api/talk` `conversation:true` → qwen4-max 自由简短回应 → realtime 朗读；`LIVE_MODE=cards` 保留旧句卡循环，旧测试 mock 无 `liveMode` 仍走 cards。新增 `v1ConversationMode.spec.ts`、dialogue chat 测试 +3；`turn_detection.create_response=false` 禁止噪音自发回答；Node **511**、Playwright **149**（5.5m）、build **761.83KB**（`index-BYMVwC_U.js`）；真实模型静音 fake mic + 注入 ASR 自测两轮 2,231/3,113ms、inbound 187,515B/energy 0.449；真实手机刷新后听感待确认、不记真机通过。
- **识物快速自动锁定 + 失败重试（ADR 0044）**：旧 1 秒连续稳定遇单帧抖动即清零；改 100ms 采样、900ms 滚动窗口（≥600ms、不稳定≤2、稳定≥70%），单次轻微闪动容忍；仍锁定后才上传一图。识别失败/unclear 自动重试一次（非无限；第二次失败需再点）。新增 `evaluateFocusWindow` 单测；`ui.spec` 3 项（含 unclear 自动重试一次）；Node 511、UI 149；非清晰度选帧；真实摄像头未验收。
- **真机“没声音/让我想一想”排障：TALKER_MODEL 默认切 qwen4-max（ADR 0042）**：真实手机 ASR 已转写孩子话语，但回答走 `/api/talk`；旧默认 `qwen3.8-omni-flash` 实测 15–20s（贴 20s 超时）→ 长时间“让我想一想…”。改为 `TALKER_MODEL = PLANNER_MODEL`（qwen4-max），仍可 env 覆盖；实测 `/api/talk` 3.38/3.71s、手机服务 3.32s、实时循环 1.47–5.44s；Chromium fake media 真实实时回合有 inbound 99,675B/144 包/energy 0.207，音频元素在播；Node 505；build 不变 760.12KB；真实手机/平板朗读仍待确认，不记真机通过。证据 `v1.0-real-model-realtime-self-test-2026-12-23.json`。
- **可信 HTTPS 隧道同源 403 排障 + 回归（ADR 0041）**：Pinggy 终止 TLS 后 5174 未设 `TRUST_PROXY=1` → Express 以 http 比较 Origin，手机点开始被 403“请从芽芽应用页面发起请求”；仅测试服务加 TRUST_PROXY 后同链 fake-media Chromium 约 6.5s 进入“实时对话中”；新增 `securityHardening.test` 第 10 项（可信反代同源 200 / 跨源 403）；Node **505**；真实手机需刷新重试；平板没声音与真实设备音视频仍未验收。
- **修复 `npm run dev:https` 自签证书（ADR 0040）**：`server/index.mjs` 对 `selfsigned@5.5.0` 的异步 `generate()` 补 `await`；此前 HTTPS 进程会启动但 TLS 握手失败（`pems.private` 为 undefined）。`securityHardening.test` 新增 1 项（spawn `server/index.mjs --https` → `node:https` `/api/config` 200）；Node **504**；build 不变 **760.12KB**；`HTTPS_KEY_FILE`/`HTTPS_CERT_FILE` 路径与安全策略未改；自签仍仅开发，不替代受信任 HTTPS/手机验收。
- **依赖与供应链只读审计（2026-12-23）**：`npm audit --omit=dev` 生产运行时 0 条已知公告；完整树（含 dev）16 条（1 critical/4 high/11 moderate），集中在 `netlify-cli`/`wrangler`→`miniflare`/`ws`/`cross-spawn`/`tar` 等部署构建 CLI；本轮未升级工具链（云部署暂缓），上云/边缘部署前必须升级并重审；记录 [`docs/audit/dependency-audit-2026-12-23.md`](docs/audit/dependency-audit-2026-12-23.md)；不是 SBOM/渗透结论。
- **本机导入大小上限（ADR 0039）**：`coursePackage.ts` 新增 2MB `COURSE_PACKAGE_IMPORT_MAX_BYTES`，App 课程包导入在 `file.text()`/`JSON.parse` 前按 `file.size` 拒绝，`parseCoursePackage` 也拒绝超限字符串；`backup.ts` 新增 16MB `BACKUP_IMPORT_MAX_BYTES`/`isBackupImportTooLarge`，App 备份导入在确认框/读文件/停止课堂前拒绝超限文件；超限只 toast，不改当前课程/学习状态。测试：coursePackage UI 既有流程+parse 断言、backup helper 新 1 项（Node **503**）；全量 Playwright 147；build **760.12KB**（`index-C5ydspi4.js` 760,116B）。边界：浏览器大小上限非上传安全；PDF 压缩炸弹/深层 JSON 仍未防护。
- **C 残余：Learning Planner 受限模型候选选择接入统一 AgentTask/AgentResult（ADR 0038）**：新增 `src/lib/plannerAgent.ts` `runPlannerTeachingChoice`：`learning_planner`/`choose_teaching_decision` hybrid 任务（`allowModel:true`、预算 timeout+500、单次尝试、候选白名单/decision 一致校验、runtime 规则 c1 回退）；`execute` 仍调 `chooseTeachingDecision` 并把 runtime AbortSignal 传入（`teachingChoice.ts` 加可选 `signal`、导出 `fallbackTeachingChoice`）；App `chooseDecisionFor` 与 `replanChoice` 模型分支接入；成功含内部 timeout/network/非法响应回退 c1 → `ok/hybrid`、`fallbackUsed:false`，回退原因保留在 selection；仅 runtime 级失败才是 fallback/rule。`plannerAgent.test.mjs` 5（Node **502**）；Playwright 147；build **759.83KB**（`index-3seLqEhr.js` 759,829B）；**Teaching Tutor 实时模型仍未迁移**；不是真实模型验收。
- **C 残余：Assessment / Learning Analyst 接入统一 AgentTask/AgentResult（ADR 0037）**：新增 `src/lib/analystAgents.ts`：`runAssessmentAnalyst`（`assessment`/`build_assessment_result`）与 `runLearningAnalyst`（assessment→`learning_analyst`/`build_learning_report`），走 `executeRuleAgentTaskSync`（预算/校验/规则回退/内存日志，无模型/无持久化）；输出与 `buildAssessmentResult`/`buildLearningReport` 完全一致、账本只读。App 报告 memo 改走 `runLearningAnalyst(...).report`，Settings 诊断/`AGENT_ROLES` 同步。`analystAgents.test.mjs` 4；Node **497**；Playwright 147；build **756.22KB**（`index-DHw4GDnO.js` 756,219B）。**仍未迁移** Learning Planner `/api/teaching/choose` 与 Teaching Tutor 实时模型；不是 LLM 评估。

### Changed

- 设置页：学习报告/目标、Agent 职责与任务诊断、启动与配置横幅、保存失败内联提示、备份/隐私说明、清空/全清说明；`SettingsSheet` 内联 notice/storageWarning 自动滚回顶部，避免被 `showModal` 遮挡。
- 学习报告标题明确“阶段计数=近 7 天；评估/薄弱点/复习=本机全部保留证据”；`activeDays` 用本地日界；窗口 clamp 1–90；评估 evidenceIds 还原为原始证据 ID；目标适用性按真实规则（适龄/未完成活动与目标概念交集）标注“暂不生效”。
- 启动配置失败不再伪造 `configured:false`；`/api/config` 不可达/未配置区分提示；演示仍可用。
- `/api/config` 4s 超时 + 一次自动重试，区分 timeout/unreachable；不再无限 loading。
- 备份替换语义扩展到 11 个可选受管键（含 `parentGoal`）；旧备份缺 parentGoal 会清除旧目标。
- 隐私文案：导入/解析在本机、不上传公共教材库；导入后的句卡会在实时课堂/规划请求中按最小必要发百炼；自动抓拍明确为开启摄像头+连续 3 次对话失败+约 2 分钟无新语音（可关摄像头、无单独确认弹窗）。
- 旧 `AgentRun` 保持 `durationMs=0`；`validateAgentRun` 删除不可达检查；`knowledgeAgents.test` 的确定性比较剥离 taskResults wall-clock 字段。

### Fixed

- 600 条证据截断抹掉知识状态/FSRS；播放被拦仍记 exposure；清空不完整/无全量删除；live 中清空后 session 回写复活；参与信号跳过 4s 后回写 completed/推进；全清 reload 前 pagehide 写回性能记录；清空/导入旧跳过/暂停/网络建议残留；纯清空后旧内存回写。
- 全播完后跳过 classroom 已推进；家长目标适用性标注与实际行为不一致；学习目标选择只影响自然顺序且不越权；计划指纹包含目标。
- 报告 `now` 用真实当前时间而非挂载 `clockNow`（避免新证据被 7 天窗口排除）。
- 启动 pending 期间重复点击/重复 offer；取消后旧启动 finally 清掉新启动锁；连接窗口背后切活动（导学/点图按 `starting` 禁用）。
- 设置页 toast/存储横幅被 dialog 遮挡；清空全部自身 reload 再弹 beforeunload（用户选留下导致旧状态回写）。
- 占位管理员密码可登录；`replace-with-*`/`change_me` 占位 APP 口令可绕过口令 fail-closed；Cloudflare `/plan/`、`/x/plan` 等绕过限流；Node 错误口令不限流；admin voice 15MB 在鉴权前解析。
- 修复复核发现的 verifier34 4 项 B1b 阻断、C 确定性测试时序 flake、E 两项占位口令阻断（详见 ADR 0027/0030/0031）。

### Security

- API Key 仍只在服务端；前端构建不含密钥；错误/日志脱敏既有回归。
- Node 默认回环；非回环/托管强制有效 APP 口令；占位/短口令拒绝；限流前置；admin/voice 先鉴权后解析。
- 删除/覆盖恢复/清空有确认与结果提示；**结束/跳过/退出导学·绘本·听词点图的按钮级二次确认已补（ADR 0032）**：取消无副作用、确认后写原 outcome；正常完成不弹；**从进行中活动直接切另一活动/模式的主要入口已补确认（ADR 0036）**；引导共读→自由翻读已补（自由→引导无 active decision 不弹）；beforeunload 仍依赖浏览器提示。
- 真实部署/HTTPS/平台限流/独立渗透/儿童隐私法务评审未做（外部条件）。

### Tests & CI

- Node **493 pass / 0 fail**（新增 `securityHardening` 8、`agentRuntime` 5、`learningReport` 3、`learningGoal` 1、`localData` 2、backup parentGoal/rollback、classroom reopen、v1DataSafety/v1Skip 相关等）。
- Playwright **149 pass**（5.5m；含 `v1BackupRoundTrip` 1、`v1VoiceOnlyMode` 7、`v1ExitConfirmation` 13（6 直接切换）、config 超时/重试 3、`v1DataSafety` 6、`v1SkipConsistency` 3、`v1LearningReport` 2、`v1LearningLoop` 1、`v1StartupInteraction` 11；含 B1a playback gate 等）。
- Node **516 pass**（新增 `analystAgents.test.mjs` 4、`plannerAgent.test.mjs` 5）；Build **766.47KB**（`index-BDuuT1BY.js` 766,471B；ADR 0048 后）；CI run 63–110、114 success（111–113 因 Agent 诊断文案/启动 5s 超时失败，已由 71cac67 修复） success；自动重试 `06032fc` run 98、深层 JSON `cef663c` run 99、重播按钮 `48bc1a8` run 102、PDF 预算 `d07eac9`/`732a536` run 106/107、Tutor chat `b3494ac`/`22550e7`/`71cac67` run 114；ADR 0035 代码 `953ca17` / CI run 73 success；引导共读 CTA 全流程 E2E `def0091` / CI run 75 success；同流程导出→全新环境导入恢复 E2E `e6aeab0` / CI run 77 success；直接切换确认 ADR 0036 代码 `1327894` / CI run 79 success；引导→自由确认 `674deff` / CI run 81 success；Assessment/Learning Analyst `d9656ad` / CI run 83 success；多轮独立复核阻断修复后提交；D/F 文档复核发现项已修；ADR 0032 复核发现项已修并复验。

### Known limitations / not done

- **真实模型 5 条标准端点探针通过（2026-12-23）；业务空间配置后 exact 域名 5 链路 200、Chromium fake media realtime offer 200 并约 4.95s 进入“实时对话中”（晚复测）；真实麦克风/扬声器/摄像头/手机/HTTPS 与真实音频未验收**；发布门禁未通过；不能对外宣称“V1.0 已发布/真实验收通过”。
- B4/E 残余：默认仍 camera+audio；手动纯语音模式（0034）与摄像头失败自动仅麦克风一次（0035）已补；guided_reading CTA 全流程已由 `v1StartupInteraction` 扩展覆盖（不自动连播下一步）；直接切换主要入口确认已由 ADR 0036 补上（引导→自由已补、自由→引导无 active decision 不弹）；按钮级退出确认（0032）、config 超时/重试（0033）已关闭；自动降级不覆盖 video.play/网络/计划错误，真实设备未验收。
- C 部分：统一 AgentTask/AgentResult 已接 Knowledge Analyst / Voice Script / Assessment / Learning Analyst（均规则、无模型；ADR 0030/0037），以及 Learning Planner `/api/teaching/choose` 受限模型候选选择（hybrid 任务；ADR 0038）；**Teaching Tutor 的 chat 回合已由 ADR 0048 接入 AgentTask；实时 WebRTC 传输/播放、状态机与 cards 模式仍未迁移**；无真实 LLM 评估/知识生成/语音脚本；无跨会话 Agent 日志/回放；报告任务日志在 useMemo 渲染期记录，StrictMode 可能重复、最近 8 条可能被后续任务挤出。
- E 残余：真实 Cloudflare/Netlify/HTTPS/平台限流/代理头/法务/渗透未验收；admin voice 独立限流仅 Node；无强认证/OIDC；APP_PASSPHRASE 非强认证；课程包导入已加 2MB、备份导入 16MB 上限（ADR 0039）；PDF 已加 ADR0047 30s/20k项/早停提取预算，仍非完整压缩炸弹专项防护（8MB/80 页/加密标记）；无 CSRF token/除 voice 外无全局上传预算。
- **`/admin` 声音实验（声音设计/授权音频复刻/10–20 秒上传/合成）仍是可达实验能力**：上传发百炼、可生成远端音色、当前无删除/撤销远端音色接口；未真实验收/未做法务/声纹授权；勿对真实儿童复刻（D 第 11 项）。
- 自动化 E2E 是 `v1LearningLoop` **十步片段**；新增 `v1BackupRoundTrip` 覆盖同一流程“导学→报告→导出→全新 browser context 导入恢复→刷新保留”；仍非单一 11 步真实模型/真机全流程；真机仍未验收；真实模型 5 条标准端点探针 + exact 域名/realtime 连接复测通过（fake media）。
- 备份明文/无跨设备同步；清除不是安全擦除；无真实儿童校准/学习效果研究；导入仅 TXT/MD/文本 PDF + JSON 课程包；无 OCR/EPUB/DOCX；声音守护/防误判仅启发式。
- 完整清单：`docs/release/v1.0-known-limitations.md`。发布前剩余项：`docs/release/v1.0-release-checklist.md`。真实验收执行：`docs/release/v1.0-real-acceptance-record.md`。

## 更早里程碑（摘要）

- **Phase A-1/A-2/A-3**：LessonPlanRun/StepRun/outcome/evidenceIds、策略注册表/重规划/预算/使用窗口、show_visual_example、绘本引导共读。
- **Phase B-1/B-2**：概念图/先修/学习目标、KnowledgeAnalysis/VoiceScript 规则模板与家长只读界面。
- **Phase C-1/C-2**：TXT/Markdown/文本 PDF 本机导入、活动级 sourceRefs/导入来源/备份往返。
- **D-1…D-4**：云档案/RLS/outbox/PG17/部署包等设计/测试（V2.0 暂缓，App 未接）。
- **V1.0 阶段 A**：`docs/release/v1.0-current-state.md`/`v1.0-blockers.md`/`v1.0-acceptance-matrix.md`（2026-12-22，基线 `aa572ac`）。
