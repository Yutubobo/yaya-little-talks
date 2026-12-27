# Yaya Little Talks 2.0 实施检查点

> 更新：2026-12-27（Phase 4 收尾 + Phase 5 只读策略/歌曲授权/策略执行/视觉选项活动/原创故事角色扮演切片 + Phase 6 Provider Usage、发布预检/回滚、Realtime 客户端 usage 可选未核验汇聚切片 + V2.5 Phase 0 只读审计/Phase 1A 生成式 Tutor/Phase 1B 会话持久化与幂等/Phase 1C 文本主入口灰度/Phase 1D 主入口规则证据自动闭环/Phase 1E 服务端会话能力绑定/Phase 4 方向固定 20 条规则/工程教学评测基线（离线只读）/Phase 4 方向规则教学缺口修复切片/Phase 4 方向规则优先模型兜底 Evaluator（默认关闭）切片完成后；真实 Key 最小 live 验证见下）
> 用户方案：[`Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md`](file:///D:/Users/Downloads/Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md)（仓库外，继续前先读）
> 实施起点：`3b66c6f2b99b832172bb0678411cd840114d54bf`
> 已落盘 main：`34571b4`（Phase 1）、`a2d7e13`（Phase 2 后端）、`31980b1`（Phase 2 UI/HTTP 收尾）、`7142de0`（Phase 3 规则核心/影子接入）、`1380572`（Phase 4 记忆核心/API/UI/影子接入）。远端：`Yutubobo/yaya-little-talks`

## 当前结论

V1.0 教学核心未改动。**Phase 0、Phase 1、Phase 2 已完成；Phase 3 的规则核心、受控 API、影子语音/文字演练与 LearningEvidence 提案适配已完成；Phase 4 的自研 SQLite 长期记忆 MVP 核心、Memory API、家长控制面板、Tutor V2 影子接入、Mem0 OSS 隔离对照、按 learner 备份恢复与在线删除清理均已完成；Phase 5 已落地只读教学策略建议、默认关闭且仅作用于 Tutor V2 受控回合的策略执行/自适应难度切片、文字+emoji+项目自绘 SVG 图像的结构化视觉选项活动切片、项目自编原创故事与情景角色扮演分支切片、只读家长报告 2.0/跟读文字线索切片、只对语音转写 repeat 做文字重合提示的跟读文字反馈切片，以及只读原创歌曲授权台账与元数据面板；Phase 6 完成 Node 本地与 serverless 四文本模型路由的真实 Provider Usage 内存账本、识物 vision、TTS `/api/speak` 与管理员声音实验上游确有 token usage 时的可选记账、默认关闭的 Realtime `response.done.response.usage` 浏览器本地只读捕获、本机 RAG/Tutor V2 handler 延迟账本及本地 RAG 服务真实内部阶段耗时的可选只读账本、本地发布预检/回滚手册、临时进程回滚演练、默认关闭的管理员真实用量/服务端延迟展示面板、默认关闭且仅 Node 本地的可观测账本 SQLite 持久化（同机多进程共享/重启保留，非跨主机或账单），以及默认关闭、仅 Node 本地的 Realtime 客户端 usage 可选上报汇聚（客户端自报 token 计数，管理员单列为未核验，不并入 Provider Usage/账单，非服务端核验）。** 所有 V2 开关默认关闭；V2 还不是默认生产主路径。**未完成：Phase 5 其余真实图像理解/音频多模态活动、歌曲音频播放与跟唱、真实发音跟读反馈等（策略执行/视觉选项/原创故事/家长文字摘要/跟读文字反馈/歌曲元数据面板不等于 Phase 5 完成），以及 Phase 6 其余真实账单/价格、GPU 调度/显存、真实用户延迟/语音首响应、跨主机与分布式持久化聚合、服务端核验 Realtime 账单、真实远端 CI/真实流量发布回滚演练、备份加密/抗取证擦除、多用户强权限。** 合成演示/工程测试不是真实教学效果验收。用户另提供 V2.5 实施方案；本轮已完成只读 Phase 0 基线审计、Phase 1A 生成式文本前置切片、Phase 1B 会话持久化/幂等切片、Phase 1C 默认关闭文本主入口灰度、Phase 1D 默认关闭主入口规则证据自动闭环、Phase 1E 默认关闭服务端会话能力绑定，以及 Phase 4 方向固定 20 条规则/工程教学评测基线（离线只读，无新运行时开关；14/20 场景通过、6 个缺口；见下），但**尚未完成 V2.5 Phase 1/P0 改造，不能把 V2 切片写成 V2.5 P0 进展；固定工程基线也不是真实教学效果或 V2.5 Phase 1/4 验收**。其后本轮完成 Phase 4 方向规则教学缺口修复切片：修复固定基线 6 个规则缺口（拒学、连续错误拆步、已掌握推进、单词拆分/慢速提示、ASR 低置信 uncertain 不落账、无音频不进入 sing），固定集 20/20、39/39 checks，`--strict` 退出 0；这仍只是 20 条合成规则/工程场景的局部通过，不是真实教学效果/人工标注/真实 ASR 或 V2.5 验收。其后本轮新增默认关闭 `YAYA_TUTOR_EVALUATOR_V2_ENABLED` 规则优先模型兜底 Evaluator：仅规则字面未匹配的开放题 recall/spoken_answer 最多一次模型复核，严格枚举 JSON/超时/取消/低置信回退；模型正确只作 supported 非独立证据，不直接写 mastery；无真实 Key live 或模型质量验收，仍不是 V2.5 Phase 4 完成。

### V2.5 Phase 0 只读基线审计

- 已按 V2.5 方案在 `cd19c60` 重新执行 Phase 0 只读审计：Node **629/629**、Playwright **174/174（6.2m）**、Python RAG **52/52**、RAG PDF 快照 **2/2**、TypeScript 通过、生产构建通过（1692 modules）、预检 104 checks/0 failed、回滚演练 21 checks；详见 [V2.5 Phase 0 基线审计](v2.5-baseline-audit.md)。
- 审计结论：V2.5 Phase 1 的关键缺口仍未完成——`/api/talk` 默认 `chat` 仍走 V1 `runChatTurn` + Bailian，Tutor V2 仅规则核心/设置面板影子、`providerCalls:0`；无 `turnId`/幂等、Session 仅进程内 Map、V2 Evidence 提案未自动闭环；RAG/Obsidian 无真实教材/Vault 验收，Memory 无语义召回。不能把该审计当作 V2.5 Phase 1 或真实教学完成。

### V2.5 Phase 1A：Tutor V2 默认关闭生成式文本回应层（仅受控回合）

- 新增独立默认关闭开关 `YAYA_TUTOR_GENERATIVE_V2_ENABLED`（`V2_FEATURE_FLAGS.tutorGenerative`、`/api/config.v2Features.tutorGenerative`），**必须同时开启 `YAYA_TUTOR_V2_ENABLED`**；未开 Tutor 时 Node 不注册该路由（404；直接调用 service 为 503 `tutor_disabled`），单开生成 flag 不调用 Provider。仅 Node `/api/teaching/turn`；只对 `intent:'teach'` 且 `action:'demonstrate'|'explain'`、无叙事/视觉活动/歌曲元数据的回合生效，其他回合 `generationV2.fallbackReason:'not_applicable'` 并保留规则文案。无新增路由/依赖/数据库表/serverless 路由；V1 `/api/talk`、Realtime 实际回复、证据/FSRS/Mastery、长期记忆、知识库、歌曲/备份未改。
- 规则 Planner/Evaluator 仍为权威：`shared/tutorGenerativeV2.ts` 只构造受限 Prompt 与校验模型 JSON，`server/tutorGenerativeV2.mjs#createTutorGenerativeV2` 最多 1 次 `TALKER_MODEL`（默认 `qwen4-max`）调用，12s 硬超时/调用方 AbortSignal 取消，无重试；超时/上游失败/非法输出/取消均回退规则 `responseText`/`translation`。生成层只改这两个文本字段，不改变 action/difficulty/target/expectedEvidence/sourceRefs/evidenceProposal/state/decision 核心；仍 `shadow:true`。Prompt 仅含当前输入、月龄/意图/动作/难度、目标概念/知识状态、规则文案与最多 3 条 excerpt（每条 ≤260 字符），不含历史/全部概念/Memory 全文/音频；严格 JSON 仅两键、≤420/220 字符、英文 ≤36 词、拒绝控制字符/URL/Markdown/内部 prompt/掌握类过度声称，译文需含中文。
- 响应新增可选 `generationV2`（policy/prompt 版本、model、attempted/generated/fallbackUsed/可选 fallbackReason、providerCalls）；`decision.token.providerCalls` 如实显示 0/1 次尝试（默认/不适用/未配置为 0，实际发起为 1）。真实上游 usage（即便随后输出校验失败，只要收到 HTTP 成功 JSON）经既有 `extractProviderUsage` 记入 `providerUsage` 新路由 `tutor_v2_generative`，缺失不估算；Node 若同时开启 `observabilityStore`，随既有 Provider Usage 进入本机 SQLite；不存 prompt/原话/ID/音频。
- `TutorV2Panel` 在收到 `generationV2` 时显示只读“Phase 1A 生成式文本（仅改写表达）”：模型/回退原因、provider 调用次数与“不改变动作/难度/目标/证据提案、不写 LearningEvidence/Mastery、不保存额外原话、失败/超时/取消自动回退规则文案”；标题说明默认零额外生成模型、仅显式开启的受控演练回合可能调用一次。API 未配置 Key 时 Node 真实 `/api/teaching/turn` 返回 200 规则文案并带 `fallbackReason:'not_configured'`、不发外部请求。
- 回滚/文档：设 `YAYA_TUTOR_GENERATIVE_V2_ENABLED=0` 并重启即回规则模板，无需删数据；新 flag 纳入默认关闭检查/回滚 marker，三份 V2.5 文档/ADR 0077 纳入预检清单，`.env.example`/README/回滚手册/Provider Usage 文档同步。详见 [Phase 1A 生成式 Tutor](v2.5-phase1a-generative-tutor.md)、[ADR 0077](../adr/0077-phase1a-tutor-generative-text-adapter.md)。
- 新增 `tests/tutorGenerativeV2.test.mjs` **5/5**（资格/受限 Prompt/严格输出；单次调用与真实 usage/缺 usage 不猜；上游/非法/超时/取消 fail-closed；Service 依赖 flag 且逐项保留规则核心；Node 无 Key 配置安全回退）；`tests/tutorV2Ui.spec.ts` **8/8**（新增生成元数据/边界用例，既有 7 例回归）；`tests/v2Contracts`、`v2ReleasePreflight`、`v2RollbackDrill` 更新并通过；全量数字见下。
- **未完成/边界（不得写成 Phase 1/V2.5 完成）**：不是 V1 实时主入口切换，未实现 `turnId`/幂等、Session 持久化/恢复/并发、服务端 learner/session 强绑定、Context Builder 完整合约、Evaluator/Evidence/FSRS 自动闭环、流式输出或 20 条教学评测；生成仍有模型语义/事实误差，校验仅覆盖格式/明显违规/过度声称，不是完整安全分类器或真实儿童教学验收；**本切片没有用真实 Key 做 live 生成或账单验证**，全部 fake/无 Key 工程测试；不新增真实音频/发音/歌曲能力。

### V2.5 Phase 1B：Tutor V2 会话持久化与 `turnId` 幂等（默认关闭，仅 Node 本地）

- 新增独立默认关闭开关 `YAYA_TUTOR_SESSION_V2_ENABLED`（`V2_FEATURE_FLAGS.tutorSession`、`/api/config.v2Features.tutorSession`），**必须同时开启 `YAYA_TUTOR_V2_ENABLED`**；仅 Node `/api/teaching/turn`。关闭（默认）不导入/创建会话 SQLite、不创建 `tutor-sessions/.data`，服务用原内存 Map（上限 200）；未开 `tutor` 时 Node 路由不注册（直接调用 service 为 503 `tutor_disabled`）；只开 `tutorSession` 不启用 Tutor。开启但 service 未注入 store 返回 `503 tutor_session_unavailable`，不静默回退。
- 新增 `server/tutorSessionStore.mjs`：Node 内置 `node:sqlite`，`PRAGMA user_version=1`，`tutor_sessions`/`tutor_turns` 两表，默认 DB `tutor-sessions/.data/tutor-sessions.sqlite3`（已 gitignore），`YAYA_TUTOR_SESSION_DB_PATH` 可覆盖；WAL/busy_timeout/secure_delete，state/response JSON 各限 256KB；保存结构化 state、稳定 SHA-256 请求哈希、已完成响应与状态/版本/过期元数据。**不存原始请求文本/原话/转写/音频/完整历史**；默认 24h TTL，过期会话不恢复，但已完成 turn 记录仍可用于同请求重放；没有后台过期清理/历史轮转/加密/备份/跨版本迁移。
- `TutorV2Request` 增可选 `turnId`（白名单 `/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/`），客户端 `useTutorV2Shadow.sendTurn` 每个新回合生成唯一 `turn-v2-*` 并经 `requestTutorV2Turn` 发送；旧客户端不传仍兼容但不保证重发幂等（服务生成内部随机 ID）。启用持久化时同 `learnerId+sessionId` 用同进程 promise 队列串行化，`claimTurn` 在 `BEGIN IMMEDIATE` 写 `processing` 占位；已完成同哈希 `turnId` 直接返回已存响应，不重复调用规则/检索/记忆/生成 Provider，不增 `turnCount`/`stateVersion`；同 id 不同内容 `409 turn_id_conflict`；处理中 `409 turn_in_progress`；失败 `409 turn_failed`；同 session 并发乐观锁冲突 `409 session_conflict` 不覆盖状态。新回合完成后在单个 SQLite 事务更新 state（`state_version+1`、`turn_sequence=state.turnCount`）与 completed 响应；store/DB 故障 `503 tutor_session_unavailable`。
- 重启/重开 DB 后从 store 恢复上轮 state/pending，并正确评估下一轮；跨重启重复 `turnId` 重放原响应且不重复调用生成层；规则核心/生成/记忆的默认关闭 flag 顺序不变。回滚设 `YAYA_TUTOR_SESSION_V2_ENABLED=0` 并重启回内存 Map，**不删除已有本机会话 DB**，持久记录不与 Memory/Observability DB 混用；本地回滚演练新增临时会话 SQLite 全开创建/全关重启哈希不变及仓库 `tutor-sessions/.data` 未新建/修改检查，共 23 项。
- 新增 `tests/tutorSessionPersistence.test.mjs` **5/5**：store/请求哈希/claim/complete/过期/版本冲突/重开；flag 默认关闭不写库、依赖 Tutor、缺 store 503、turnId 校验；持久化+生成层跨关闭重开/真实进程重启重放不重复模型调用、第二轮恢复 pending、DB 无原始请求文本；同 session 并发重复只调用模型一次、同 turnId 不同内容 409；真实 Node HTTP 临时 SQLite 路径跨进程重启恢复。`tests/tutorV2Ui.spec.ts` 既有共享会话用例增发唯一 `turnId` 断言（文件 8/8）；`v2Contracts`/`v2ReleasePreflight`/`v2RollbackDrill` 更新并通过。详见 [Phase 1B 会话持久化](v2.5-phase1b-session-persistence.md)、[ADR 0078](../adr/0078-phase1b-durable-tutor-sessions-and-idempotency.md)；README、`.env.example`、回滚手册与预检清单同步。
- **未完成/边界（不得写成 V2.5 Phase 1 完成）**：仍非 V1 `/api/talk` 实时主入口切换，`shadow:true` 保留；未实现服务端真实身份/家庭权限、learner/session 强认证、完整 Context Builder、Evaluator/Evidence/FSRS 自动闭环、流式、多实例高可用/跨进程 session 锁、processing 超时接管、失败重试/过期清理/备份加密/用户可见历史清理；SQLite 冲突/失败用新 turnId 继续，开启 flag 需按本地学习数据保护会话库。无真实 Key live、真实家庭长期/并发压测或生产验收。

### V2.5 Phase 1C：Tutor V2 文本主入口灰度（默认关闭，V1 自动回退）

- 新增独立默认关闭开关 `YAYA_TUTOR_MAINLINE_V2_ENABLED`（`V2_FEATURE_FLAGS.tutorMainline`、`/api/config.v2Features.tutorMainline`），需同时开启 `YAYA_TUTOR_V2_ENABLED`；只对客户端 `liveMode:'chat'` 且 `conversation:true` 的真实时文字回合生效。cards 模式、Realtime WebRTC/ASR/VAD/朗读/播放、V1 `/api/talk` 服务端实现/提示词/契约/限流未改；不新增服务端路由、数据库表、依赖或直接模型调用。
- `useTutorV2Shadow` 增 `getSnapshot`（learnerId/sessionId/当前有界 Context）与 `adoptTurn`；`App` 仅在 tutor+tutorMainline 同开时把 `tutorV2` 快照通过 `TalkContext` 传给 `useRealtimeTutor`，并关闭 `onChildTranscript` 的独立 shadow `sendTurn`（避免同一回合调用两次 V2）。`useRealtimeTutor.requestTalk` 在 `conversationMode` 且有快照时生成唯一 `turn-v2-*` 并 POST 既有 `/api/teaching/turn`（`input:{type:'text',text:childUtterance}`），成功响应含非空 `responseText/translation` 时映射为既有 `TalkResult` `{en,zh,state:'model'}` 继续走既有 `speakText`/Realtime 播放/课堂状态流程，同时 `onTutorV2Turn`/`adoptTurn` 让设置面板看到这次主入口结果。
- **自动回退 V1**：V2 非 2xx（429 除外）、缺 `responseText/translation`、JSON/网络异常时，在同一 25s `runTutorTalkAgentTask` 预算内继续调用原 V1 `/api/talk`（原 requestBody 含 conversation/history/plan/courseContext/scaffold），V1 仍按既有规则/校验/安全回退；V2 429 转 `TutorRateLimitError` 走既有等待/重试一次（同 turnId），不立即切 V1；V1 最终失败仍由 AgentTask 安全文案收尾。`tutorGenerative`/`tutorSession` 等仍各自默认关闭，开启 mainline 不自动启用；Node `/api/teaching/turn` 仍沿用同源/口令/30/min、64KB、取消及内存/SQLite 会话语义。
- 测试/文档：`tests/tutorV2Ui.spec.ts` 新增 3 例（文件 **11/11**）：mainline 开启只 POST V2、不发 V1、以 V2 文本朗读并更新面板；V2 503 同回合回退 V1；缺省 flag 时 V1 仍为回复路径且只有原 voice shadow。新增 [Phase 1C 主入口灰度](v2.5-phase1c-tutor-mainline-pilot.md)、[ADR 0079](../adr/0079-phase1c-tutor-v2-text-mainline-pilot.md)，预检/回滚手册/README/`.env.example` 纳入新 flag。
- **未完成/边界（不得写成 V2.5 Phase 1 完成）**：仍是默认关闭的客户端文本入口灰度；没有服务端认证/家庭权限或 learner/session 强绑定，没有完整 Context Builder、Evaluator→Evidence→FSRS 自动闭环、流式输出、20 条固定教学评测、真实设备/真实 Provider live 或生产/多实例验证。V2 证据提案仍只展示、不因 mainline 落账；只切换文本回复，Realtime 音频/播放与 cards 模式沿用 V1；V2 成功但播放被门控时不重新调用 V1。关闭 flag 并刷新/重启即回 V1，无需删除数据。

### V2.5 Phase 1D：主入口规则证据自动闭环（默认关闭，仅真实主入口成功回合）

- 新增独立默认关闭开关 `YAYA_TUTOR_EVIDENCE_V2_ENABLED`（`V2_FEATURE_FLAGS.tutorEvidence`、`/api/config.v2Features.tutorEvidence`），须同时开启 `YAYA_TUTOR_V2_ENABLED` 与 `YAYA_TUTOR_MAINLINE_V2_ENABLED`；仅客户端 `liveMode:'chat'` 的真实主入口 V2 成功回合（`onTutorV2Turn`）生效。只开 evidence 或缺少主入口时仍走 V1/原有影子，不写账；本面板文字演练、旧影子、V1 回退均不自动落账。无新增服务端路由/依赖/数据库表/模型调用/服务端证据存储；V1 `/api/talk`、Realtime 音频/播放、cards、长期记忆、知识库、歌曲与备份边界未改。
- 新增 [`src/lib/tutorEvidenceClosure.ts`](../../src/lib/tutorEvidenceClosure.ts) 的 `applyTutorV2MainlineEvidence`：校验启用、提案存在、`turn.state.sessionId/learnerId` 与当前 V2 快照一致后，复用既有 `applyTutorEvidenceProposal` 映射写入既有本机 `yaya-evidence-v1` 账本；任何拒绝/异常不改账本、不影响回复/朗读。`applyTutorEvidenceProposal` 增严格提案形状校验；由 `proposal.id` 计算稳定 64 位 FNV-1a 双哈希事件 ID（`tutor-v2-<16hex>`，≤80 字符）并让 `appendEvidence` 接受可选稳定 `eventId`；重复/重放同一提案返回 `duplicate`，不新增证据。`knowledge:` 等无映射 concept → `unsupported_concept`，畸形/未知 outcome → `invalid_proposal`。
- 语义沿用既有规则：曝光仍只写 `exposure`（状态 `introduced`、Mastery 0、无 FSRS 排期）；sentence attempt → `speech_target`；word/reading attempt → `selection`（独立/提示后/视觉 supported 语义不变）；提示后正确不追认独立。**不直接写 mastery/masteryEstimate**；由既有 `deriveKnowledgeStates`（LearningEvidence 规则 + ts-fsrs）重新派生状态与 `nextReviewAt`，下一次主入口 V2 context 带更新后的 `knowledgeStates`（`evidenceCount`/`nextReviewAt`）。不保存原话/转写/音频/提示词；证据仍只在当前浏览器 localStorage。
- `TutorV2Panel` 仅在三 flag 实际生效时显示 `tutor-v2-evidence-closure`（已写入/未写入原因、`重复提案，已幂等跳过`、不直接写 mastery、FSRS 由既有规则派生）并改说明文案；默认关闭/仅开 evidence 保持“提案只展示”原状。回滚设 `YAYA_TUTOR_EVIDENCE_V2_ENABLED=0` 并刷新/重启即停写，不删已有证据、不迁移数据；新 flag/文档/ADR 0080 纳入预检/回滚手册/.env.example/README。详见 [Phase 1D 规则证据闭环](v2.5-phase1d-tutor-evidence-closure.md)、[ADR 0080](../adr/0080-phase1d-rule-evidence-closure.md)。
- 测试：新增 `tests/tutorEvidenceClosureV2.test.mjs` **4/4**（幂等/稳定事件 ID/重载后去重；曝光/非法/未知 outcome；真实 `runTutorV2Turn` teach→答错→提示后答对三轮写账后 Mastery 0/developing/FSRS 且重放不增；flag/session/learner 绑定与畸形回合拒绝）；`tests/tutorV2Evidence.test.mjs` 既有 **4/4**（两个 fixture 补唯一提案 ID，断言未变）、`tests/tutorV2.test.mjs` **13/13**、`tests/v2Contracts.test.mjs` **5/5** 通过。`tests/tutorV2Ui.spec.ts` 新增 **4** 例（文件 **15/15**）：默认关闭不写、三 flag 全开主入口写入且下一次 context 含更新后的知识状态/重复幂等卡、只开 evidence 走 V1 且影子/文字演练不写、V1 回退不写。全量数字见下。
- **未完成/边界（不得写成 V2.5 Phase 1/Phase 4 完成）**：这是既有规则提案到既有本机证据/FSRS 派生的最小闭环；没有模型 Evaluator/错因扩展/ASR 置信度/开放题 uncertain 评估，没有服务端身份/家庭权限/learner 强绑定、完整 Context Builder、流式、20 条固定教学评测或真实教学验收；Evidence 仍限于当前浏览器，关闭 flag 不清已写入证据；V1 `/api/talk`、cards、Realtime 音频/播放、长期记忆、知识库、歌曲与家长备份未改。

### V2.5 Phase 1E：Tutor V2 服务端会话能力绑定（默认关闭，能力型，不是账号/家庭强认证）

- 新增独立默认关闭开关 `YAYA_TUTOR_SESSION_BINDING_V2_ENABLED`（`V2_FEATURE_FLAGS.tutorSessionBinding`、`/api/config.v2Features.tutorSessionBinding`），须同时开启 `YAYA_TUTOR_V2_ENABLED`。它只作用于既有 Node `/api/teaching/turn` 的 V2 会话（内存 Map 与 SQLite 持久化两条路径）；无新增路由/模型调用/依赖/数据表；V1 `/api/talk`、Realtime、Evidence/FSRS/Mastery、长期记忆、知识库、歌曲与备份边界未改。
- 请求契约新增可选 `sessionBindingKey`（`TutorV2Request`，白名单 `^[A-Za-z0-9_-]{16,128}$`；不合法 400 `invalid_request`）。客户端 `createTutorV2SessionBindingKey()` 每会话生成 `tutor-bind-<UUID>`，`useTutorV2Shadow` 仅内存持有；仅当 `/api/config.v2Features.tutorSessionBinding===true` 时主入口 fetch、影子与面板文字演练才发送；`startNewSession()`（面板“新会话”/新实时会话）同时轮换 sessionId 与 key。flag 关闭时请求体不含 key、服务端不校验，旧形状/哈希/回滚保持。
- 服务端：开关开启后缺失 key → `403 session_binding_required`（不执行回合、不建会话）；首次成功回合把 `SHA-256(key)` 绑定到 `learnerId+sessionId`；后续（含 completed-turn 同 turnId 重放）必须 `timingSafeEqual` 匹配，否则 `403 session_binding_mismatch`，且在 `claimTurn` 的 `BEGIN IMMEDIATE` 内、早于返回任何已存响应；不新增 turn 行、不改 state、不写证据。内存路径有独立 `inMemoryBindings` 哈希 Map（随 LRU/新会话清理）。**请求哈希排除 `sessionBindingKey`**（独立校验），避免开关切换破坏同 turnId 重放哈希；原始 key 不进 state/response/prompt/日志/DB，只存 64 位 hex 哈希。
- SQLite：`tutor_sessions` 新增 nullable `binding_hash TEXT`，打开时以 `PRAGMA table_info` 检测并 `ALTER TABLE` 补齐（新建/v1 旧库均兼容）；**`user_version` 保持 1** 以便上一版应用仍能打开同一 DB（additive nullable 列，旧代码忽略），flag 关闭后代码回退不因 schema 版本被拒；`claimTurn` 新增 `requireBinding`/`bindingHash`，`completeTurn` 新增 `bindingHash`（活跃会话 COALESCE 保留已绑定值，过期重置写回同一凭据，与 state 同一事务），`loadSession` 返回可空 `bindingHash`。旧会话行 null → 下一成功回合首次绑定；过期只影响 state 恢复、不解除已存绑定（已过 TTL 的 completed replay 也校验）；另一 learner 即使同 sessionId 也必须自有 key。
- 错误只回固定错误码/短消息，不回显 key/hash；主入口 V2 403 走既有非 429 路径回退 V1 `/api/talk`；面板文字演练显示既有错误区；“新会话”/新实时会话轮换 key 与 sessionId。回滚设 `YAYA_TUTOR_SESSION_BINDING_V2_ENABLED=0` 并重启/刷新即停校验，不删列/不删数据，重新开启沿用既有绑定（含已过期行）。凭据仅内存、刷新丢失并新建会话沿用既有 session 生命周期；无专门绑定 UI 文案。
- 测试：新增 `tests/tutorSessionBindingV2.test.mjs` **4/4**：可选字段校验/默认关闭；内存路径 required/mismatch/首绑/推进/隔离/flag-off 无 key/无 Tutor 503；SQLite 持久化只存哈希（扫描主库/WAL/SHM 无原始 key）、错 key replay 403、错 key 新回合不改 turnCount、state 过 TTL 后错 key 新回合/replay 仍 403 且正确 key 的 completed replay 仍 200（不恢复旧 state）、重开 DB 仍生效、另一 learner 独立；手工 v1 旧库自动补 nullable 列不丢 state、首成功回合绑定、错 key 403、`user_version` 保持 1。`tests/tutorSessionPersistence.test.mjs` **5/5**（原 schema 断言保持 1）。`tests/tutorV2Ui.spec.ts` 新增 2 例（**17/17**）：主入口+文字演练同一 key 且“新会话”轮换；无主入口时影子+文字演练同 key；既有默认主入口用例补断言无 `sessionBindingKey`。全量数字见下。
- **未完成/边界（不得写成 V2.5 Phase 1/Phase 3 完成）**：这是每会话随机 bearer 能力凭据的服务端绑定，**不是账号/家庭/家长/learner 身份强认证或强制访问控制**；没有凭据找回/撤销/轮换 UI（只能新会话）、跨设备同步、多进程写绑定协调、端到端加密；同时拿到 learnerId+sessionId+key 的人仍可冒用。模型 Evaluator/错因分类、完整 Context Builder、固定 20 条教学评测、真实教材/Vault、Memory 语义召回、多模态/真实教学验收仍未完成。V1 `/api/talk`、cards、Realtime 音频/播放、证据/FSRS/Mastery、长期记忆、知识库、歌曲、家长备份未改。

### V2.5 Phase 4 方向：固定 20 条规则/工程教学评测基线（离线只读，无新运行时 flag）

- 审计后选择的最小切片：既有 Tutor V2 规则/会话/证据/生成回退各有单测与 Playwright 用例，但 V2.5 §15 的固定 20 条教学评测此前不存在，无法给出“哪些场景行为满足、哪些明确缺失”的可重复基线。本轮只新增离线脚本与数据，**不改规则 Evaluator/策略/上下文/证据逻辑，不扩大默认关闭运行时灰度面**。无新增运行时 flag（`V2_FEATURE_FLAGS` 仍 20 个、默认全关）、无 `.env.example` 新变量、无路由/API/schema/依赖/模型调用；脚本不被服务端或前端导入，不进入生产构建。
- 固定集 [`evals/tutorV2/ruleEngineeringBaselineV1.json`](../../evals/tutorV2/ruleEngineeringBaselineV1.json)：`schemaVersion=1`、`id=tutor-v2-rule-engineering-baseline-v1`、`policyVersion=yaya-tutor-v2-rules-v1`、固定时钟；T01–T15 沿用 V2.5 §15 的场景/预期，扩展 T16 提示后答对仅 supported、T17 单次独立正确不判掌握且有 FSRS、T18 视觉选项非独立口语、T19 闲聊零检索/零模型/无证据、T20 批准来源 citation 片段引用且零新增模型。固定 20 条、20 个唯一 ID。
- 脚本 [`scripts/v2TutorEvaluationBaseline.mjs`](../../scripts/v2TutorEvaluationBaseline.mjs) / `npm run eval:tutor-v2` 离线调用真实本地 `runTutorV2Turn`、`createTutorV2Service`、`createTutorSessionStore`、`createTutorGenerativeV2`、`applyTutorV2MainlineEvidence` 与 `deriveKnowledgeStates`；按全部 V2 运行时开关默认关闭的规则核心口径执行（T01–T10/T16–T20 只调用规则核心/本机证据适配，未开启 strategy/strategyExecution/activity 等可选开关；T11–T13 探针内只开 tutor+tutorSession 并使用临时 SQLite，T15 探针内只开 tutor+tutorGenerative 并注入 fetch）。检索/生成只用注入桩，T11–T13 用系统临时目录 SQLite 并在结束后清理，T15 用永不返回的注入 fetch + 25ms 超时触发真实适配器回退，不调用真实 Provider/网络；不读环境密钥，不写仓库默认运行数据。默认模式完成报告即退出 0，`--strict` 有 gap 时退出 1（当前为 1，不是 20 条全通）。
- **本轮实际基线：20 场景 14 pass / 6 gap；39 个检查 31 通过 / 8 失败；场景通过率 70%。** 这是固定合成/工程场景局部检查口径，**不是教学动作准确率、真实教学效果、人工标注、真实教材/RAG/ASR 验收或 V2.5 Phase 1/4 完成**。缺口保留为失败样例：T01 有示范/等待 repeat 但无显式拆分；T02 无慢速示范模式，且请求校验丢弃 `input.confidence`（ASR 不确定性无法表达，低置信文字仍按 correct/independent 处理）；T04 第二次未正确温和暂停并清空 pending，未换例/降难度/拆步；T06 `likely_mastered` 只把 difficulty 提到 challenge，仍对同一未到期目标重复 demonstrate 模板；T08 pending 下“我不想学了”被判 answer 并产生 incorrect 尝试/逼答 hint；T10 已识别的“Sing a song”无合法可播放音频仍进入 sing 模板（未编造 audioAsset）。
- 通过项覆盖 T03 答错提示、T05 部分正确保留重试、T07 到期复习优先、T09 无依据澄清、T11 同 sessionId 服务端 SQLite 重开恢复 pending、T12 turnId/证据重放幂等、T13 临时 SQLite 按 learnerId 的会话进度隔离、T14 RAG 503 澄清降级无伪造引用、T15 超时/取消回退规则文本、T16–T20 保守证据/选择/闲聊/批准来源边界。T11 不证明浏览器关闭重开或内存 bindingKey 恢复；T13 不证明账号/家庭强认证、Memory/知识库权限；T20 注入 citation 不是真实教材/Vault 验收；逐条限制见报告 `results[].limitations`。
- 新增 [`tests/tutorV2EvaluationBaseline.test.mjs`](../../tests/tutorV2EvaluationBaseline.test.mjs) **3/3**：固定 20 条与 T01–T15/扩展来源、14/6 与 39 checks 31 通过锁定、将 `globalThis.fetch` 换计数抛错桩确认整轮不泄漏网络、CLI 默认/严格退出码及不创建/删除仓库 `tutor-sessions/.data`。`package.json` 仅新增 `eval:tutor-v2`；预检文档清单 +2、对应 fixture 同步；`.env.example` 无改动。
- 回滚：不运行该离线脚本即可，无运行时行为/数据/迁移可回滚；如需移除仅回退脚本/数据/文档/一行 npm script。V1 `/api/talk`、Realtime、cards、Evidence/FSRS/Mastery、长期记忆、知识库/Obsidian、歌曲与家长备份全部未改。详见 [Phase 4 固定评测基线](v2.5-phase4-rule-evaluation-baseline.md) 与 [ADR 0082](../adr/0082-phase4-fixed-rule-engineering-evaluation-baseline.md)（代码提交 `690a513`）。

### V2.5 Phase 4 方向：规则教学缺口修复（无新运行时 flag，2026-12-27）

- **范围与回滚**：无新 `V2_FEATURE_FLAGS`（仍 20 个默认关闭）/路由/DB 迁移/依赖/模型调用；改动只在既有默认关闭的 `YAYA_TUTOR_V2_ENABLED` Tutor V2 规则核心内。V1 `/api/talk`、Realtime 音频/播放、cards、Memory、Knowledge/Obsidian、Evidence/FSRS 派生规则与备份边界未改。回滚关闭既有 tutor flag 并重启；或回退本切片代码/测试/文档提交，不删数据。
- **T08 拒学**：在 pending answer 判断前识别明确拒学（“我不想学了”、累了等），返回 `intent:'chat'`/`action:'encourage'`/`strategyId:'chat-refusal-pause'`，清 pending、`phase:'complete'`、**无 evidenceProposal/无检索/无模型**；`不知道/不会` 仍是 answer。拒学不再产生 incorrect attempt 或逼答 hint。
- **T04 连续错误**：第一次错仍 `hint`/attempts=1；第二次及以后保留同一目标 `action:'hint'`/`strategyId:'answer-scaffold-after-retries'`/`difficulty:'easy'`，`TutorV2Pending` 仍只有既有字段（`acceptedTerms` 扩为可接受小块）：word 以确定性小块（如 `ap · ple`）、sentence 取前短语、其他更短提示，仍只写 incorrect attempt；下一轮说出小块可被接受为 `correct/supported`、`independent:false`。三层 strategy 执行开关同开时仍可由既有 `gentle_pause` 覆盖为 `encourage`+清 pending+`complete`（保守路径不变）。
- **T06 已掌握推进**：`likely_mastered` 且 `masteryEstimate>=0.85`（`TUTOR_V2_MASTERY_ADVANCE_MIN`）且未到期时，difficulty=`challenge`，不再重复示范原目标；优先选 Context 中下一未掌握概念，`action:'ask'`、新 pending、新目标仅 exposure 提案，strategyId=`teach-mastered-advance`；无下一目标则 `clarify`/`teach-mastered-no-next` 问孩子想学什么。低于阈值仍保留原示范/支架；`needs_review`/到期仍复习；不直接改 mastery。
- **T01/T02 发音、拆分与 ASR 置信度**：`TutorV2Request.input` 新增可选 `confidence?: number`（仅有限 0–1，否则 400 `input.confidence_invalid`；规范化保留；不进 state/Provider Prompt）；`voice_transcript` 且 `<0.5` → `outcome:'uncertain'`，`action:'ask'`/`answer-asr-uncertain-confirm`，保留 pending、不增 attempts、请孩子再说一次，零模型调用。`TutorV2EvidenceProposal.outcome` 增 `uncertain`；`applyTutorEvidenceProposal`/`applyTutorV2MainlineEvidence` 返回 `uncertain_not_recorded` 不写账；面板显示原因。策略增 `uncertain_transcript`/`confirm_repeat`，只建议确认不降难/不判错。word 示范显式分块，慢速/不会读线索给慢速分部分文字提示（不是 TTS 慢速或发音评分）。**当前 Realtime 客户端尚不提供 confidence**，真实语音缺失时仍走原路径。
- **T10 歌曲门控**：无真实可访问、已授权、可播放音频时，chat 歌曲请求不再进入 `action:'sing'`，返回 `encourage`/`chat-song-unavailable` 诚实说明并可提议拍节奏/小韵律，不编造音频字段/不调用模型。`YAYA_SONGS_V2_ENABLED` 仍可把已批准 `songSuggestion`（`audioPlayback:false`/无歌词/无音频）作为只读元数据附加在该请求；元数据不是播放能力。面板收到 `songSuggestion` 的展示逻辑不变。
- **行为契约变化**：`TutorV2EvidenceProposal.outcome` 增加 `uncertain`，`TutorStrategyV2ErrorType` 增加 `uncertain_transcript`、`TutorStrategyV2Next` 增加 `confirm_repeat`；`TUTOR_V2_POLICY_VERSION`、固定集 `schemaVersion/id/policyVersion`、Session state schema 与 `tutor_sessions` schema 未变。无新 env 变量、无新回滚 marker。
- **测试与文档**：新增 `tests/tutorV2RuleGapsV2.test.mjs` **6/6**（拆分/慢速/confidence 校验；低置信 uncertain 不增 attempts 不落账、再答仍独立、高置信/文本不受影响、策略确认、判分不泄漏；拒学/不知道；二次错拆词+小块 supported 非独立；掌握推进/无下一目标/0.82 边界；歌曲不出 sing/元数据只读）。更新 `tests/tutorV2.test.mjs`、`tutorStrategyV2.test.mjs`、`tutorStrategyExecutionV2.test.mjs`、`songLibraryV2.test.mjs` 的旧行为断言；固定评测脚本/测试更新为 **20/20、39/39 checks、0 gap、`--strict` 退出 0**，仍 `usesProvider:false/usesNetwork:false` 且不写仓库运行数据。详见 [规则缺口修复说明](v2.5-phase4-rule-adaptation-gaps.md)、[ADR 0083](../adr/0083-phase4-rule-adaptation-gap-remediation.md)；预检文档清单新增本说明与 ADR；README/`v2-song-library.md`/`v2-song-ui.md`/`v2-tutor-orchestrator.md`/`v2-tutor-adaptive.md`/原固定基线说明同步、原基线保留为历史记录。
- **未完成/边界**：这是 20 条合成规则/工程场景的局部通过（不是教学动作准确率 ≥85%、真实教学效果/人工标注/真实 ASR、发音或教材验收），**不是 V2.5 Phase 1/4 完成**。仍无独立模型 Evaluator/错因分类/预算 Flag、完整 Context Builder、流式输出、真实账号或家庭强认证、真实 RAG/教材/Vault/100 题标注评测、Memory 语义召回、真实音频/歌曲播放/跟唱与多模态；阈值/拆词/拒学短语为未经真实儿童数据校准的启发式。

### V2.5 Phase 4 方向：规则优先模型兜底 Evaluator（默认关闭，2026-12-27）

- **新开关与范围**：新增 `YAYA_TUTOR_EVALUATOR_V2_ENABLED`（`V2_FEATURE_FLAGS.tutorEvaluator`、`/api/config.v2Features.tutorEvaluator`），默认 false；须同时开启 `YAYA_TUTOR_V2_ENABLED`。只 Node `/api/teaching/turn`；无新路由/DB 表/迁移/依赖/UI；V1 `/api/talk`、Realtime、cards、Memory、Knowledge/Obsidian、Evidence/FSRS 派生规则和备份边界未改。V2 flags 由 20→21 个，仍默认全关。
- **资格（规则优先）**：仅 `intent:'answer'`+pending、`expectedEvidenceType` 为 `recall`/`spoken_answer`、规则 outcome 为 `incorrect`/`partial`、非显式低置信 `voice_transcript`（`input.confidence<0.5`）时调用；repeat 单词/句子、choice、已由规则接受的答案、低置信 ASR 不调用（真实语音无 confidence 不伪造）。关闭时无 `evaluationV2`/无额外调用；开启缺 adapter 在合格回合返回 `mode:'rule_fallback', fallbackReason:'not_configured', providerCalls:0` 并保留规则结果。最多 1 次 Provider 调用，无重试。
- **共享/服务实现**：新增 [`shared/tutorEvaluatorV2.ts`](../../shared/tutorEvaluatorV2.ts) 与 [`server/tutorEvaluatorV2.mjs`](../../server/tutorEvaluatorV2.mjs)：payload 仅当前 `learnerAnswer`（≤500）、目标 id/title/kind/labels、expectedEvidenceType、最多 8 acceptedTerms、ruleOutcome、age/language，不含 history/audio/transcript/Memory/密钥；系统提示面向 23–36 月龄语义容错且不确定不猜正确；严格枚举 JSON（`verdict: correct|partially_correct|incorrect|uncertain`、`errorType` 可选 7 类、`confidence` 0–1、`feedbackAction: praise|hint|demonstrate|simplify|retry|review`；额外字段/越界/非法回退 `invalid_output`）。`TALKER_MODEL`、OpenAI-compatible、`extractDialogueContent`、`extractProviderUsage` 复用既有；8s 硬超时 + AbortSignal（预取消不发、进行中取消中止）；网络/非2xx/缺内容/超时/取消均回退规则。`server/index.mjs` 把 adapter `evaluateOpenAnswer` 注入 Tutor 服务；真实 usage 记 Provider Usage 新路由 `tutor_v2_evaluator`（`server/providerUsageLedger.mjs` 白名单；缺失不估算/不存 prompt/原话/ID）。
- **应用语义与响应**：`confidence >= 0.7`（`TUTOR_EVALUATOR_V2_MIN_CONFIDENCE`）才应用；`correct`→`outcome:'correct', independent:false, supported:true, countsAsCorrectEvidence:true`（`strategyId:'answer-correct-model-evaluated'`，不声称独立答对）；`partially_correct`→partial；`uncertain`→保留 pending/不增 attempts、`answer-evaluator-uncertain-confirm`、不写正确/错误证据；`incorrect`→维持规则错误/提示。低置信（如 0.4）→`mode:'rule_fallback', fallbackReason:'low_confidence'`、保留规则结果、仍计 1 次调用。`evaluationV2` 记录 policy/prompt/model/mode/ruleOutcome/attempted/generated/fallbackUsed/fallbackReason/providerCalls/applied 及可选的 verdict/confidence/errorType/feedbackAction；`decision.token.providerCalls` 计入复核调用（生成层同开时不再覆盖成 0，按现有 core token 累加）。策略新增 `uncertain_evaluation`/`confirm_repeat`（与 ASR 的 `uncertain_transcript` 区分）；模型结果仍经既有 Evidence 适配/LearningEvidence/FSRS 派生，不直接写 mastery，模型正确不产生独立证据。既有 SQLite `turnId` 幂等重放只返回已存响应，不再调用 evaluator。
- **测试与文档**：新增 `tests/tutorEvaluatorV2.test.mjs` **5/5**（资格/Prompt 边界/严格枚举解析/映射；adapter 单次调用+真实 usage `tutor_v2_evaluator`+invalid/usage/未配置/502/预取消/超时/进行中取消；规则优先核心仅合格开放题调用、模型正确 supported 非独立可写入既有 Evidence 适配、repeat/低置信 ASR/规则正确不调用、模型 uncertain 保留 pending/attempts 且策略 `uncertain_evaluation/confirm_repeat`、adapter 抛错回退；service flag 默认关闭/缺 adapter/成功/非法输出/低置信回退/SQLite 重放 `replayCalls=1` 且响应完全一致；真实 Node 子进程 `/api/config.v2Features.tutorEvaluator` 与 `/api/teaching/turn` 空 Provider 配置返回 not_configured/规则错误）。`tests/v2Contracts.test.mjs` 21 flags、`tests/v2ReleasePreflight.test.mjs`/预检清单/回滚 marker（`YAYA_TUTOR_EVALUATOR_V2_ENABLED`）、`.env.example`、README、说明/ADR 0084 同步。
- **未完成/边界**：未用真实 Key 做 live 模型 Evaluator/账单验证；全部为注入 fetch/usage 的工程测试，没有真实儿童/人工标注的模型质量评测，20 条规则/工程固定集不等价于模型质量评测。模型可能误判/受提示注入影响；阈值/错误类型/反馈动作均为未校准启发式。仍无完整 Context Builder、真实教材/RAG/Vault 100 题标注评测、Memory 语义召回、真实账号/家庭强权限、流式、多实例/真实设备验收。**不是 V2.5 Phase 4 或 V2.5 完成**。回滚设 `YAYA_TUTOR_EVALUATOR_V2_ENABLED=0` 并重启即回纯规则；无 schema/数据迁移；关闭 Tutor flag 回 V1。

### 真实 Key 最小 live 验证（2026-12-26，工程烟测，非教学/账单验收）

- 按上面环境更正，只在当前进程从 Windows User 环境加载 `DASHSCOPE_API_KEY`/`DASHSCOPE_WORKSPACE_ID`（不打印、不写仓库、无 `.env`），以随机本机回环端口和 OS 临时记忆/可观测数据目录启动临时服务；临时数据与进程已清理。真实 `/api/config`：`configured:true`、`configurationIssue:null`、`liveMode:'chat'`，**13 个 V2 flag 默认全部 false**；此时 `/api/teaching/turn` 与 `/api/songs` 均为 404。
- 临时仅在该验签进程打开 13 个 V2 flag：`/api/config.v2Features` 全部 true；`GET /api/songs` 200（2 首已批准、无音频）；`GET /api/memory/summary` 200；`GET /api/knowledge/sources/obsidian/status` 200（未配置真实 Vault）；`POST /api/knowledge/search` 503 `knowledge_not_configured`（未启动本地 RAG 服务，故未验证真实 `timing_ms` 阶段）；`POST /api/teaching/turn` “教我 apple”→200 `demonstrate/teach`、`evidenceProposal` 存在、`providerCalls:0`；新会话“讲个故事”→200 `story`、`story:little-seed` 第 1 步、`audioAsset:null`、`providerCalls:0`；`POST /api/realtime/offer` 故意发送非法 SDP→400（只证明路由仍注册，不是 Realtime 媒体验收）。
- 真实 Provider 最小链路：`POST /api/talk`（`conversation:true`，孩子说 `apple`）→200；管理员登录后的 `providerUsage` 中 `chat` 1 次、538 total tokens。`POST /api/identify`（脚本生成的 256×256 纯色 PNG）→200，`providerUsage` 中 `vision` 1 次。总计 2 条真实 token usage，`estimated:false`、`droppedSamples:0`、`lastAt:2026-12-26T06:15:40.317Z`。`POST /api/speak`（`apple`/`Serena`）→200 且返回可信 HTTPS 音频 URL，响应体只有 `audioUrl`；另只读查看上游原始响应：`usage` 仅有 `characters` 数值，没有合法 token 字段，所以**按设计不入账**，不能写成 TTS token usage 已通过 live 验证。
- 管理员 `/api/admin/overview`（随机临时密码登录）只读取摘要：`v2Features.adminObservability:true`、`providerUsage`/`serverLatency` 存在、`serverLatency` 已见 `tutor_v2_turn`/`knowledge_search` 两路由样本；并确认 overview 原文不含真实 Key/Workspace 值。未把任何 Key、Workspace、管理员密码、Cookie 或原始音频 URL 写入仓库。
- 本次仍是**最小工程 live 烟测**：未验证真实 RAG 内部阶段、serverless 部署、真实 Realtime/麦克风/摄像头/语音首响应、真实账单/价格对账、GPU/显存、真实设备/网络、真实儿童教学或家长验收；不能替代这些验收或宣称 Phase 5/6 完成。

### 环境更正（2026-12-26，重要，继续前先读）

- Windows 用户环境变量确实保留了真实 `DASHSCOPE_API_KEY`，`DASHSCOPE_WORKSPACE_ID` 也存在于用户/当前进程环境（只检查了是否存在，未读取或写入密钥值）；仓库下没有 `.env`，只有 `.env.example`。此前一次运行命令的进程没有继承该用户级 API Key；**不要把它误写成“没有真实百炼 Key/账号”**。
- 最近这些 V2 切片（Provider Usage、Realtime 本机捕获、RAG 阶段账本等）仍只做了 fake/本地测试，尚未用该真实 Key 做最新的 live 回归/账单对账；启动新会话做真实调用前，可先只在当前进程加载用户环境变量（不要把值贴到日志或文档）：`$env:DASHSCOPE_API_KEY = [Environment]::GetEnvironmentVariable('DASHSCOPE_API_KEY','User')`、`$env:DASHSCOPE_WORKSPACE_ID = [Environment]::GetEnvironmentVariable('DASHSCOPE_WORKSPACE_ID','User')`，再开受控服务验证 `/api/config` 与最小真实路径。此前历史真实百炼探针见根 README §51/§58。
- 真正仍未具备的外部条件主要是：经核验授权的歌曲音频/伴奏/跟唱素材与真实发音/声学评估能力、远端 CI/部署/生产流量/监控访问与真实家庭/教材验收资源。真实 Key 存在并不代表这些已完成，也不代表最新 V2 已做过 live 验收。

## 已完成

### Phase 0（commit `0822e0e`）

- `shared/contracts/{tutor,knowledge,memory}.ts`、`shared/featureFlags.mjs`；TutorTurn/TeachingSessionState/KnowledgeSearch/MemoryCandidate 校验；V2 flags 默认关闭。
- [Phase 0 基线](v2-phase-0-baseline.md)、[ADR 0049](../adr/0049-v2-contracts-isolated-flags.md)。

### Phase 1（commit `34571b4`）

- `rag_poc/`：PDF 快照/切块、BGE-M3、SQLite-vec+FTS5、RRF、引用回查、超时降级、`search`/`ask`、删除/清理/wipe、40 题合成演示集与 eval。
- 本地 Knowledge API：`server/knowledgeProxy.mjs` + `POST /api/knowledge/search`（flag 默认关；启用时同源、可选口令、30/min、32KB body、1500ms 超时）；Python `rag_poc serve` 仅 127.0.0.1 + token，无 CORS。详见 [Knowledge API](v2-knowledge-api.md)。
- 集合（`collections`/`source_collections`，`collectionIds` 生效）；schema v2/v3 自动迁移；`retrieval_events` 只存非敏感指标。
- 可选本地 `BAAI/bge-reranker-v2-m3` CUDA fp16（revision `953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e`），默认关；失败回退 RRF。**Windows 顺序约束：reranker 必须先于 CUDA embedding worker 加载。**
- 最新合成 demo test：lexical Recall@5 0.5667、vector 0.7667、hybrid 0.8667、hybrid+Reranker 0.9000；hybrid+Reranker nDCG 0.8994、p95 32.1ms；全部无答案误报 0、引用有效 100%。**工程烟测，不是真实教材/盲评。**
- 边界：`conceptIds` 非空返回 400；无 learner 权限/多用户；Reranker 无独立 killable worker；无真实教材验收。

### Phase 2 Obsidian（后端 commit `a2d7e13` + 收尾）

- `rag_poc/obsidian.py` + CLI `obsidian` / `obsidian-status`：白名单目录、默认排除 `.obsidian/.git/99-Archive`、YAML frontmatter、仅 `status: approved` 且有 `source_license`、标题/语言/年龄/tags/双链/集合；frontmatter 不进入索引正文。
- schema v3（`sources.kind` 加 markdown/obsidian；`obsidian_vaults`/`obsidian_notes`）；其它 PDF/explanation 来源保留。
- 增量：未变 chunk 复用向量（`reused_vector_count`）、只对变更调用 embedding；每次生成新 generation 并原子切换；删除/未批准/移出白名单后旧内容不再出现在 active 搜索；全部删完可生成空 active generation。非 watcher。
- 测试：Python **52/52**；真实 BGE-M3 CLI 烟测 2 篇自编笔记 → 2 chunk，lexical 返回 `source_type: obsidian` 且引用回查。
- 详细用法/边界：[Obsidian 适配器](v2-obsidian.md)。
- **Phase 2 收尾**：`server/obsidianProxy.mjs` 在独立 `YAYA_OBSIDIAN_V2_ENABLED` 开关后提供 `GET /api/knowledge/sources/obsidian/status`（只读 SQLite 状态、隐藏绝对路径）与 `POST /api/knowledge/sources/obsidian/index`（单飞、shell-free 调用既有 CLI、返回脱敏摘要；不重做索引算法）。`/api/config` 增只读 `v2Features`；家长设置新增 `ObsidianVaultPanel`（仅 flag 开启时加载）：白名单、上次同步/错误、笔记/片段计数、手动“重新扫描并索引”、轮询完成/失败与跳过原因。状态 120/min、索引 6/min、4KB body、沿用同源/可选口令。
- 收尾测试：Node `obsidianProxy` **6/6**、Playwright `obsidianUi` **3/3**、`tsc --noEmit` 通过；Node→真实 Python CLI 烟测（1 篇自编笔记，CPU，本机缓存）成功生成 1 chunk 并读回状态；仅本机回环，不暴露公网。
- 未做：watcher；真实用户 Vault 验收；主题/标签图谱检索；白名单/多 Vault 的 UI 编辑（由服务端环境变量配置）。

### Phase 3 Tutor Orchestrator 2.0（规则核心 + 影子/受控接入）

- `shared/tutorV2.ts`：规则优先的纯状态机与请求校验，意图路由（chat/teach/answer/review/practice/clarify），ConceptGraph 目标匹配、LearningEvidence 摘要驱动的复习/练习优先级、待回答 `pending` 与 `teacher → ask → evaluate → next` 闭环；输出冻结 `TutorTurn` 的兼容超集（含 `rationale/why/phaseTrace/retrieval/evidenceProposal`）。
- `server/tutorV2Service.mjs` + `POST /api/teaching/turn`：`YAYA_TUTOR_V2_ENABLED` 独立开关、同源/可选口令、30/min、64KB；最多 200 个进程内存会话，仅存结构化 ID/枚举/理由摘要，不存原话/转写/音频。**不调用生成模型（providerCalls=0）**；仅 `teach` 尝试一次 KnowledgeService 检索（默认 topK=3，≤5），聊天/复习/练习/回答/澄清一律不检索。
- `src/hooks/useTutorV2Shadow.ts` + `TutorV2Panel`：实时语音转写在 V1 处理之后**非阻塞**影子调用 V2；设置里的文字演练与语音共享同一 `sessionId`（同一 learner）；面板展示 action、phaseTrace、why、检索状态与证据提案。V1 `/api/talk`/Realtime 实际回复未替换。
- `src/lib/tutorV2Client.ts`：`buildTutorV2Context` 从真实 ConceptGraph/KnowledgeState 构造有界快照（最多 48 个概念，优先活动/学情）；`applyTutorEvidenceProposal` 将 V2 的 exposure/attempt 映射到既有 `appendEvidence`（word/sentence/reading），不写 mastery。影子模式不自动落账；外部 `knowledge:*` 不伪造映射。
- 曝光≠尝试≠正确≠掌握：讲解/示范只给 `exposure`；回答始终给 attempt 与 outcome；提示后的正确标 `supported`、非独立，置信度更低；连续两轮未正确则温和收束。Mastery 仍只由既有 LearningEvidence/FSRS 规则派生。
- 详细边界/API/测试见 [Tutor Orchestrator 2.0](v2-tutor-orchestrator.md) 与 [ADR 0051](../adr/0051-v2-tutor-orchestrator-shadow.md)。
- 未做/边界：V2 规则模板尚未成为生产自然语言回复主路径；会话不跨进程重启；外部知识 explain 没有稳定的待回答评估；无真实教材/用户验收、无多用户隔离、无长期记忆。

### Phase 4 长期记忆 MVP（自研 SQLite，commit `1380572`）

- **独立开关与存储边界**：`YAYA_MEMORY_V2_ENABLED` 默认关闭；关闭时不导入 Memory 服务、不注册路由/限流/解析器、不创建数据库，家长面板也不挂载/不发请求。启用后默认数据库 `memory/.data/memory.sqlite3`（已 gitignore，可用 `YAYA_MEMORY_DB_PATH` 指定）；Node `node:sqlite` schema v1，自研本地表 `learner_memories` / `memory_links` / `memory_versions` / `memory_access_events` / `learner_memory_settings` / `memory_meta`。知识库、LearningEvidence/Mastery 与长期记忆分开；不引入 Mem0 作为生产存储。
- **四类结构化记忆**：`profile / episodic / semantic / procedural`；字段、置信度/重要性、过期时间、来源会话/证据 ID/轮次链接、版本与状态完整。`candidate` 即待确认记忆（不复制候选内容表）。来源仅保存不透明会话/证据/轮次 ID，不保存原话/转写/音视频；结构化数据有限深/限长并拒绝 transcript/utterance/audio/video 等字段；不写 mastery/masteryEstimate。
- **规则候选（无新增模型）**：`shared/memoryV2.ts#extractTutorMemoryCandidates` 只消费 Phase 3 的结构化 `evidenceProposal`；曝光/尝试产生 episodic 候选（`notMastery: true`）；仅提示后正确重试另产生 procedural 候选，文本明确需家长确认与多轮验证。**不自动从单句推断 profile/semantic**；这两类由家长面板/受控 API 明确录入候选。所有自动候选仍需家长确认才可召回。
- **去重/冲突/确认**：活跃 `dedupe_key` 去重；同一证据重复提交是 `duplicate`，不增版本/置信度；只有新增来源/证据才 `merged`，置信度用 `1-(1-a)(1-b)` 上限 0.99 并留版本。`topicKey` 同主题不同内容才冲突：未确认时旧确认记忆不被取代；解决必须 `status=confirmed + resolveConflict=true`，旧行标 `superseded` 并保留内容/来源/版本，新行建立 `memory` 取代链接。删除新赢家不自动复活旧 `superseded`。
- **有界本地召回**：`POST /api/memory/recall` 只查已确认、未过期、未关闭类型，按本地词面/结构化重合评分（无 embedding/模型调用），不相关查询返回 `no_match`。默认最多 3 条、硬上限 5 条，默认 600 字符（可 120–1200），`estimatedPromptTokens` 只是 `/4` 估算；`providerCalls=0`。只写 `lastAccessedAt` 与 `query_digest` 访问事件，**不记录原始查询**。
- **Memory API**：启用后提供 summary / 列表（类型、状态筛选）/ 详情（版本、链接、被谁取代）/ 候选提交 / 召回 / 编辑与确认 / 单条硬删除 / learner 清空 / 类型开关设置；沿用同源、可选 APP_PASSPHRASE、60/min 与 32KB/8KB/4KB 分级 body 限额；错误统一结构化，不泄露 DB 路径。
- **生命周期/隐私**：候选可编辑内容/类型/置信度/重要性/结构化数据/过期时间；确认后仅在有效类型/未过期时召回。单条 DELETE 为硬删除并级联版本/链接/访问事件；清空 learner 硬删除该 learner 的记忆/设置，不影响其他 learner、知识库、Mastery 或 V1 本机备份。关闭某类：不写新候选，立即从召回排除，历史仍可管理；过期自动不召回。**DELETE 不等于磁盘安全擦除；WAL/加密/独立备份未做。**
- **家长 UI**：`MemoryV2Panel`（仅 `v2Features.memory` 时挂载）四类计数、类型/状态筛选、四类关闭开关、新增候选、确认/冲突替代、编辑、删除、带二次确认的清空、来源/版本/结构化数据显示、只调用本地 API 的召回测试。Tutor V2 影子结果区也显示 `memoryV2` 本轮召回/候选跟踪。
- **Tutor V2 受控/影子接入**：仅 Tutor 与 Memory 两开关同时开启且注入服务时，在规则核心之后做一次有界召回与规则候选提取，响应附加可选 `memoryV2`，命中 ID 进入本轮 `state.memoryIds`（≤5）。`context.memory.enabled=false` 可关本轮；`limit` 1–5。Memory 故障/关闭只记录 `upstream_error/memory_disabled`，教学回合仍 200。只写 `sourceKind='tutor_v2_rule'` 候选；V1 `/api/talk`、Realtime 实际回复、证据账本与 Mastery 规则不变；没有 memoryService 时响应形状与 Phase 3 相同。
- **测试**：新增 `tests/memoryV2.test.mjs` **9/9**（默认关闭/四类/跨会话重开/去重合并/冲突版本/删除不复活/编辑过期/关闭类型/清空隔离/输入与隐私/Tutor 影子/实际 Express handler HTTP），`tests/memoryV2Ui.spec.ts` **3/3**（零请求隐藏、完整家长控制流、冲突替代与旧版本查看）。验证了四类、跨会话、不相关不召回、删除/清空/关闭后不可召回、来源追溯、不保存原话。
- **真实 HTTP smoke（临时端口/DB，已清理；不提交数据）**：启 flag 后 `/api/config v2Features.memory=true`；候选创建→确认→中文“短时学习”召回命中；`/api/teaching/turn` 教学 200/demonstrate/提取 episodic 候选且 providerCalls=0；新 V2 会话闲聊“我喜欢短时学习”命中确认记忆并写入 `state.memoryIds`；跨站 Origin 403；清空成功。
- **详细文档**：[长期记忆 MVP](v2-memory.md)、[ADR 0052](../adr/0052-v2-sqlite-learner-memory.md)。
- **当时边界（Phase 4 MVP 提交时；Mem0 对照已在下一节收尾，其余仍有效）**：无真实家庭长期使用/标注测试集/语义 embedding 召回评估；无长期记忆导出/备份恢复、WAL 检查点/VACUUM 安全擦除、落盘加密、多用户 per-learner 强隔离、后台异步提取；规则召回是轻量词面/结构化匹配，可能漏掉同义改写；V2 仍非实时主回复，记忆仅在 V2 影子响应中出现，V1 未注入长期记忆、也未新增模型调用。

### Phase 4 收尾 A：Mem0 OSS 隔离对照（分支 `feat/mem0-oss-isolated-poc`，合并提交 `3825c24`）

- 在独立工作树/分支、独立 `.venv-mem0-poc`（Python 3.10.6）与独立忽略数据目录 `memory/experiments/mem0_oss/.data/` 中，实际运行 **`mem0ai==2.2.1`（Apache-2.0）** 的本地 Qdrant 向量库与 SQLite 历史库；依赖锁定、合成数据、运行脚本与结果均在 `memory/experiments/mem0_oss/`，**不被生产服务/前端/构建导入**，生产 `package.json`/Node 依赖不变。
- 显式 `YAYA_MEM0_ISOLATED_POC=1` 才运行；脚本强制隔离路径并校验生产 `memory/.data` 存在性与全文件哈希前后一致（本次前后均不存在、0 文件）。Mem0 的 `MEM0_DIR`/HOME/临时目录全部重定向，`MEM0_TELEMETRY=false`；导入 guard LLM 一调用即失败，实测 **LLM calls=0**，无远程 embedding 调用。
- 对照采用 `infer=False` + 注入的确定性词面哈希 embedding（仅 96 维代理），不是语义模型评测。固定 12 条合成记忆/12 条正例/4 条无关查询：正例 top-3 两边均 12/12；自研无关注入 0/4；Mem0 在代理向量默认阈值 0.1 下无关非空 3/4。**仅为工程烟测，不能外推真实检索质量或教学效果。**
- 两边均跑通跨实例重开持久化、按学习者隔离、单条删除、按学习者删除/清空后不再召回。发现 Mem0 边界：单条/按学习者删除只清向量，SQLite `history.old_memory` 仍留删除文本（按学习者删除后 **14** 条 `is_deleted=1` 历史行含旧文本）；`reset()` 清历史但删全体学习者；同内容 `infer=False` 重复 add 多出 1 条向量；默认 import 会建 `~/.mem0` 且默认开 telemetry。候选确认/冲突版本/类型关闭/来源约束也非其内建应用生命周期。
- **决定（[ADR 0053](../adr/0053-mem0-oss-isolated-comparison.md)）暂不采用 Mem0 OSS 作为生产长期记忆存储**，不引入生产依赖、路由、UI、备份或额外每轮模型调用；继续使用默认关闭的自研 SQLite Memory。详细证据、限制与复现见 [隔离对照说明](../../memory/experiments/mem0_oss/README.md) 与结果文件。

### Phase 4 收尾 B：长期记忆导出、替换式恢复与删除清理

- 仍复用 `YAYA_MEMORY_V2_ENABLED` 默认关闭；不新增生产模型调用、生产依赖或独立开启项。`GET /api/memory/export?learnerId=` 按单个 learner 导出明文 JSON（四类记忆含候选/已确认/已取代、所有版本、来源链接、类型开关和查询摘要访问事件），`POST /api/memory/import` 仅接受 `mode:"replace"` 且须 learnerId 一致；沿用同源/可选口令/限流/脱敏错误，导入路由 body 上限 2MB，服务层备份上限 1,000,000 字节。
- 备份信封带 `format=yaya-memory-export`/`formatVersion=1`/schema/policy 版本、计数、SHA-256 规范化 `data` 摘要；严格字段白名单/限额（≤500 记忆、≤5000 版本/链接/访问事件）校验后才进入单个 `BEGIN IMMEDIATE` 事务替换目标 learner；坏备份/篡改/跨 learner/不支持版本/raw 转写字段/坏引用/重复 ID/超限 fail-closed 且不改现有数据，其他 learner 不受影响。
- **SQLite 在线清理评估**：打开连接设 `PRAGMA secure_delete=ON`；单条 DELETE 提交后 `PRAGMA wal_checkpoint(TRUNCATE)`，不逐条 `VACUUM`；learner 清空与导入替换提交后 `checkpoint(TRUNCATE) → VACUUM → checkpoint(TRUNCATE)`。响应 `privacyCompaction` 如实报告 `walCheckpointBefore/After` 与 `vacuumed`；若 busy/failed 不宣称清理完成且不回滚逻辑删除。合成唯一标记实测：单条删除/learner 清空/导入替换后，SQLite 主库、`-wal`、`-shm` 的原始字节扫描均不含被删文本，另一 learner 仍可召回。**仍不保证 SSD 磨损层、系统快照、备份/已下载明文副本或取证级不可恢复擦除；无加密。**
- 家长 `MemoryV2Panel` 增加“导出长期记忆备份”/“从备份恢复”（≤1MB JSON、可见确认、恢复替换计数、类型开关刷新）；删除/清空提示会区分 WAL/VACUUM 是否完成。详细格式、实测与限制：[备份与清理](v2-memory-backup-privacy.md)、[ADR 0054](../adr/0054-memory-backup-restore-and-privacy-compaction.md)。
- 新增 `tests/memoryV2BackupPrivacy.test.mjs` **5/5**、`tests/memoryV2Ui.spec.ts` 新增 1 例共 **4/4**；既有 `memoryV2` **9/9** 回归。详细验证见下面汇总与专题文档。

### Phase 5 切片 A：错误类型与自适应难度建议层（只读影子）

- 新增独立默认关闭开关 `YAYA_TUTOR_STRATEGY_V2_ENABLED`（`V2_FEATURE_FLAGS.strategy`，`/api/config.v2Features.strategy`），还必须 `YAYA_TUTOR_V2_ENABLED` 同时开启；只开 strategy 仍 `503 tutor_disabled`。V1 `/api/talk`、Realtime、知识库与所有记忆开关边界不变。
- `shared/tutorStrategyV2.ts` 纯规则 `deriveTutorStrategyV2`：消费既有结构化 `evidenceProposal`/`difficulty`/尝试次数/可选月龄，输出 `errorType`（曝光、独立/提示后正确、部分、错误、无回应、连续两轮未正确等）、`nextStrategy`（保持、继续曝光、降支架、支架后重试、温和等待/收束、后续评估拓展）、`recommendedDifficulty` 与中文理由；`providerCalls:0`、`notMastery:true`、`mode:'advisory_shadow'`。不读原始音频/转写，不写 LearningEvidence/Mastery。
- 保守内建：曝光/示范不算答对；错/部分/无回应建议降到 `easy` 支架；连续两轮未正确建议温和收束；提示后正确不升难度；单次独立正确也不自动升难度。按既有 23–25/25–30/30–36 月阶段边界限制建议难度上限（产品启发式上限，不是能力诊断）。
- `runTutorV2Turn` 仅在开关开启时附加可选 `response.strategyV2`；**不改变**核心 `action/responseText/translation/difficulty/evidenceProposal/decision/state/why`，`turn.difficulty` 仍是原规则难度。未开启时响应形状与之前一致；零新增模型调用/持久化。
- `TutorV2Panel` 在收到 `strategyV2` 时展示只读“Phase 5 教学策略建议（只读影子）”：错误类型、建议难度对比本轮基础、下一步建议、理由与 `providerCalls=0`；明确标注不改本轮动作/难度/台词、不写掌握。详见 [教学策略切片](v2-tutor-strategy.md)、[ADR 0055](../adr/0055-phase5-advisory-tutor-strategy.md)。
- **未完成（不得写成 Phase 5 完成）**：本轮只是建议层，尚未执行策略变更（不改动作/难度/台词/提示模板），没有多模态活动、合法歌曲库/授权记录/原创歌曲音频、故事/角色扮演、跟读发音反馈、新家长报告、真实教材/用户效果校准。这些是后续切片。
- 新增 `tests/tutorStrategyV2.test.mjs` **5/5**；既有 `tutorV2` **13/13**、`tutorV2Evidence` **4/4**、`v2Contracts` 与 `tutorV2Ui` 回归；具体全量结果见下。

### Phase 5 切片 B：合法歌曲库与授权记录（默认关闭，元数据只读）

- 新增 `YAYA_SONGS_V2_ENABLED` 独立默认关闭 flag（`v2Features.songs`）；只在开启时注册只读 `GET /api/songs`（同源/可选口令/60/min 限流），不新增音频文件/依赖/模型调用。`content/songLibraryV2.json` 仅含两条项目自编原创英文短歌词与一条 `project-owned-original` 授权台账，**无录音/伴奏/外部音频 URL，`audioAsset:null`、`clearedForAudioPlayback:false`**。授权登记是工程记录，不是法律审查或权属证明；不包含商业歌曲/在世人歌手模仿。
- `shared/songLibraryV2.ts#validateSongLibraryV2` 严格校验 schema/policy、授权与歌曲字段白名单、授权引用/来源/审核元数据、标题/歌词安全长度、语言/主题/年龄范围、ID 唯一；**本版本明确拒绝任何非空 `audioAsset`**，未知媒体字段、授权声称可播放、占位来源、歌词 markup 等 fail-closed。`server/songLibraryService.mjs` 在关闭时不返回歌曲，开启时按需加载目录；损坏/无效返回 503 `song_library_unavailable` 且不泄露条目；只列出 `approved`、授权存在且无音频资产的条目。
- 仅当 Tutor V2 与歌曲服务都在同一 Node 进程开启/注入时，`sing` 回合附加可选 `songSuggestion`（id/title/language/theme/授权 id/type/rightsHolder/sourceRef、`audioPlayback:false`、`lyricsIncluded:false`、`providerCalls:0`、`notMastery:true`）；不含歌词正文或音频地址，不改既有模板/action/difficulty/evidence/decision/state/why，不检索教材、不模型调用。非 `sing`、未开启/无适龄已批准条目/目录损坏时不出现该字段。
- 新增 `tests/songLibraryV2.test.mjs` **5/5**：目录合法且无音频授权；隔离验证 10 类非法台账（缺授权、音频资产、授权可播放、未知授权类型、重复 ID、月龄倒置、歌词 markup/过多、额外媒体字段、占位来源）；服务默认关闭 503/null、批准过滤/年龄/晚安主题/只读 HTTP；损坏目录 fail-closed；Tutor `sing` 默认不附加、开启仅附元数据且核心逐字段不变、无歌词泄漏。
- **未完成（不得写成 Phase 5 完成）**：当前不能播放或真正唱歌，只是授权台账 + 只读元数据；没有音频/伴奏/旋律、UI 展示、跟唱/发音评分、家长编辑/授权撤回、真实法务核验、供应商音频/演唱能力；普通 TTS 不被当作唱歌。详见 [歌曲库与授权](v2-song-library.md)、[ADR 0057](../adr/0057-song-library-license-ledger.md)。

### Phase 5 切片 C：策略执行与自适应难度（默认关闭，仅 V2 受控回合）

- 新增独立默认关闭开关 `YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED`（`V2_FEATURE_FLAGS.strategyExecution`、`/api/config.v2Features.strategyExecution`）；必须同时开启 `YAYA_TUTOR_V2_ENABLED` 与 `YAYA_TUTOR_STRATEGY_V2_ENABLED`，缺少依赖时保持只读建议或完全关闭；仅开执行且 Tutor 未开仍是 `503 tutor_disabled`。没有新增路由、依赖、模型调用或持久化。
- 新增纯规则 [`shared/tutorStrategyExecutionV2.ts`](../../shared/tutorStrategyExecutionV2.ts)（`planTutorStrategyExecutionV2`）：消费既有 `strategyV2` 建议与已评估的 V2 回合，**难度只下调或维持**（含年龄阶段上限，防御性拒绝任何升难度建议），在本轮实际重建 `difficulty/action/responseText/translation/nextStep/expectedEvidence` 并同步 `state.lastDifficulty`。原 `strategyV2` 建议对象保持 `advisory_shadow` 不变；响应附加可选 `strategyExecution`（`mode:'executed'`、`changes[]`、执行前后难度/动作、是否安排重试、理由、`providerCalls:0`、`notMastery:true`）。
- 执行规则：错误/部分/无回应改用更短 `hint` 支架并保留同一待答目标；提示后正确不追认为独立，改为 `hint` 并重建同目标 attempts+1 的待答状态（下一次正确仍为 `supported`，再错进入温和收束），**支持性重试额度至多一次、不会无限循环**；连续两轮未正确保持 `encourage`、清空待答目标、`nextStep:'review'`；`easy` 的 ConceptGraph 示范用更短“先听—再说”模板，**外部资料 `explain` 保留原文与引用、不改写**；单次独立正确不自动升难度或扩展任务。
- **证据与隐私边界不变**：`evidenceProposal`、`masteryBefore`、检索语义不被执行层改写；仍只产生提案、不自动落账、不写 `mastery/masteryEstimate`；会话仍只存结构化 ID/枚举/待答目标/尝试次数，不保存儿童原话/转写/音视频，执行元数据不含原始输入。V1 `/api/talk`、Realtime、`guideProvider`、知识库与长期记忆边界未改。
- `TutorV2Panel` 在收到 `strategyExecution` 时显示“Phase 5 教学策略执行（仅本 V2 演练回合）”、实际 `changes`、难度/动作变化、重试安排与理由；仅收到 `strategyV2` 时仍显示只读建议。详见 [教学策略执行与自适应难度](v2-tutor-adaptive.md)、[ADR 0059](../adr/0059-phase5-tutor-strategy-execution.md)；README、发布预检文档清单与回滚变量表已同步。
- 新增 `tests/tutorStrategyExecutionV2.test.mjs` **7/7**：单向难度/拒绝升难度、短曝光模板不重写引用、三层开关默认关闭/依赖、错误→提示后支持重试→温和收束全流程、支持性重试至多一次且不追认独立、证据/Mastery 快照与只读建议不变、零 Provider 调用/无原始输入。既有 `tutorStrategyV2` **5/5**、`v2Contracts` **5/5**、`v2ReleasePreflight` **3/3**、`tutorV2` **13/13**、`tutorV2Evidence` **4/4** 回归；`TutorV2Panel` 相关 Playwright **4/4**。
- **未完成（不得写成 Phase 5 完成）**：本切片只是在 Tutor V2 受控演练回合内执行规则策略、下调支架与难度，不是 V1 实时回复主路径、不是跨重启持久化会话；多模态活动、歌曲音频播放/跟唱、故事/角色扮演、跟读发音反馈、新家长报告与真实教材/儿童效果校准仍未完成。

### Phase 5 切片 D：结构化视觉选项活动（文字 + emoji，默认关闭，仅 Tutor V2）

- 新增独立默认关闭开关 `YAYA_ACTIVITY_V2_ENABLED`（`V2_FEATURE_FLAGS.activity`、`/api/config.v2Features.activity`），须同时开启 `YAYA_TUTOR_V2_ENABLED`；仅开活动而 Tutor 未开仍是 `503 tutor_disabled`。没有新增路由/依赖/模型调用/持久化/外部媒体；无音频播放。
- 将既有安全词表图标抽到 [`shared/emojiMap.ts`](../../shared/emojiMap.ts)，`src/lib/emojiMap.ts` 原路径 re-export，V1 点图游戏与既有测试不变。新增纯规则 [`shared/visualActivityV2.ts`](../../shared/visualActivityV2.ts#buildVisualActivityV2)：仅当 Tutor V2 回合存在 `pendingNext.expectedEvidenceType==='repeat'` 的 `word:` 目标时，尝试用目标 + 两个安全干扰项生成三选一 `activityV2`（`kind:'visual_choice'`、`modality:'text+emoji'`、`prompt`、`options[{optionId,conceptId,label,visual}]`、`audioAsset:null`、`providerCalls:0`、`notMastery:true`）。目标无合适 emoji、干扰项不足、错误 kind/非数组/缺目标时 fail-closed 不附加；选项顺序由 `turnId+target` 稳定哈希决定；不包含儿童原话/转写/外部 URL。**recall/练习/复习、句子、闲聊或待答已清空不附加**，避免把视觉识别当独立回忆。
- 新增 `TutorV2InputType` 的 `activity_choice`（无 pending 只澄清，不启动教学/检索/活动）；`TutorV2Panel` 只在收到 `activityV2` 时显示 prompt 与 emoji+label 按钮，点击经 App 以 `activity_choice` 发送 label 到同一 V2 会话，`inputType` 显示“视觉选择”。
- **证据边界**：点选走既有确定性评估，但正确时固定为 `evidenceType:'choice'`、`countsAsCorrectEvidence:true`、`independent:false`、`supported:true`、`confidence:0.45`（低于口语 repeat 的 0.55/0.72）；错误仍只记 attempt。仅产生 `evidenceProposal`，不自动落账、不写 `mastery/masteryEstimate`；V1 `/api/talk`、Realtime、`guideProvider`、知识库/长期记忆不变。另以 `pending.supportedRetryUsed` 显式标记将支持性重试上限收紧到一次（也覆盖视觉首次点选即 supported 的路径，不因 choice 循环）。
- 新增 `tests/visualActivityV2.test.mjs` **5/5**：三选一安全 emoji/失败关闭/无外部 URL、单独开关默认关闭且核心字段逐字段不变、choice 不标独立且点选路径重试至多一次、只对 word repeat pending 附加、无原始输入/无音频/无 pending 的 choice 只澄清。`TutorV2Panel` 相关 Playwright **5/5**（新增视觉选择发送独立 `activity_choice` 且仍显示支持性证据的用例）。详见 [视觉选项活动](v2-visual-activity.md)、[ADR 0060](../adr/0060-phase5-visual-choice-activity.md)。
- **未完成（不得写成 Phase 5 完成）**：只是文字+emoji 视觉选择，不是真实图像理解/摄像头素材、音频/发音评估、歌曲播放、故事/角色扮演或家长报告；emoji 词表有限，规则/证据阈值未用真实儿童校准；V2 仍未升级为实时回复主路径，会话不跨重启持久化。

### Phase 5 切片 E：原创故事与情景角色扮演（内置原创分支，默认关闭，仅 Tutor V2）

- 新增独立默认关闭开关 `YAYA_NARRATIVE_V2_ENABLED`（`V2_FEATURE_FLAGS.narrative`、`/api/config.v2Features.narrative`），须同时开启 `YAYA_TUTOR_V2_ENABLED`；仅开 narrative 且 Tutor 未开仍是 `503 tutor_disabled`。没有新增路由/依赖/模型调用/持久化/音频或外部内容；`audioAsset:null`、`providerCalls:0`、`notMastery:true`。
- 新增纯规则 [`shared/narrativeV2.ts`](../../shared/narrativeV2.ts)：两个**项目自编原创**短剧本 `story:little-seed`（3 步，浇水/唱歌→绿叶→微笑/挥手→小花结尾）与 `roleplay:bakery`（3 步，苹果/面包两条不同点单分支→致谢/分享→告别）。脚本是原创工程内容，不是外部绘本/商业 IP；`detectNarrativeKind`、`startNarrativeV2`、`advanceNarrativeV2`、`getNarrativeV2` 为纯函数并校验 DAG 深度/分支引用/完成态，选项只含 `choiceId/label/translation`。
- narrative 开启时，故事/角色扮演请求（`action:'story'|'roleplay'`、`intent:'chat'`）在 Tutor V2 回合附加可选 `narrativeV2`（`policyVersion`、`narrativeId/kind/title/stepId/stepNumber/totalSteps`、`text/translation`、`choices[]`、`completed`、`audioAsset:null`、`providerCalls:0`、`notMastery:true`）；`TutorV2SessionState.narrative` 只存 `{narrativeId,kind,stepId}`，不保存儿童原话/选择文本/转写/媒体。无关新回合、完成或重启清除/不恢复，进程内仍有界。
- 新增 `TutorV2InputType` 的 `narrative_choice`（文本为选项 ID）：有效选项推进，结束清空指针并返回结尾；无效选项保留当前步骤重问、不猜测/不回显原话；无活动或 narrative 关闭只澄清、不启动/推进。叙事回合不产生 `evidenceProposal`/`masteryBefore`、不检索、不写 LearningEvidence/Mastery；V1 `/api/talk`、Realtime、`guideProvider`、知识库/长期记忆边界不变。
- `TutorV2Panel` 仅在收到 `narrativeV2` 时显示“原创故事/情景角色扮演 · 标题”、步数、双语选项按钮与“内置原创分支剧本/不写掌握/不调用模型”说明；点击经 App 发送 `narrative_choice` 到同一 V2 会话，`inputType` 显示“叙事选择”；结尾显示结束提示。默认关闭或无该字段时不显示。
- 新增 `tests/narrativeV2.test.mjs` **5/5**：原创 DAG/两分支/完成态/无效输入；narrative 单独默认关闭/no-Tutor 503/无活动 choice 只澄清；故事完整循环无证据/掌握；角色扮演分支不同且无关回合取消指针；无效选择不回显原始输入/不推进。`TutorV2Panel` 相关 Playwright **6/6**（新增故事选项流程）。详见 [原创故事与情景角色扮演](v2-narrative-activity.md)、[ADR 0061](../adr/0061-phase5-story-roleplay-narrative.md)。
- **未完成（不得写成 Phase 5 完成）**：只有固定原创工程脚本，没有自由生成故事、语音表演、配乐/音效、真实图片/动画、故事库/家长编辑、跨重启持久化或真实儿童效果验证；歌曲音频播放/跟唱、真实跟读反馈、新家长报告与真实图像/音频多模态活动仍未完成；V1 主链路未改。

### Phase 5 切片 F：家长报告 2.0 / 跟读文字线索（只读派生，默认关闭）

- 新增独立默认关闭开关 `YAYA_PARENT_REPORT_V2_ENABLED`（`V2_FEATURE_FLAGS.parentReport`、`/api/config.v2Features.parentReport`）；只控制家长设置中的只读面板，不要求 Tutor V2、不新增路由/依赖/模型调用/持久化/数据采集。默认关闭时不渲染面板、不发额外请求。
- 新增纯函数 [`src/lib/parentReportV2.ts`](../../src/lib/parentReportV2.ts)（`buildParentReportV2`）：只消费既有 `LearningReport` 与 `EvidenceSummary`，输出 `yaya-parent-report-v2`（`policyVersion:'yaya-parent-report-v2-rules-v1'`、period/statusCounts、`readAloud`、`expressionClues≤5`、`reviewFocus≤3`、`nextStep` 首项、`parentTips≤6`、`evidenceIds≤80`、caveats、`readOnly:true`、`writesMastery:false`、`providerCalls:0`）；不修改输入/原报告/证据。
- **跟读文字线索不是发音评分**：只复述既有 `speech_target` 三分类计次（包含目标文字/部分匹配/其他语音），有样本时明确“文字重合不等于发音标准或掌握/部分匹配和其他语音不应当作说错”，无样本时写“没有记录不等于不会说”并给不要求重复/跟读的建议；`expressionClues` 只列既有报告中 `productionEvidenceCount>0` 的概念线索，不新增证据、不写学情；不读/存原话、原始音频、逐句转写，不评分音素/声调。
- 新增 `ParentReportV2Panel`，仅在 `config.v2Features.parentReport` 为真时挂载在 `SettingsSheet` 既有学习报告后，显示“跟读文字线索（不是发音评分）”、三类计数与解释、表达线索、复习关注、建议下一步、家长可以怎么做、证据依据与“只读/`writesMastery:false`/`providerCalls:0`”说明；V1 学习报告、LearningEvidence/FSRS/Mastery、长期记忆、知识库与 V1 `/api/talk`/Realtime 未改。
- 新增 `tests/parentReportV2.test.mjs` **3/3**：既有转写计数的诚实解释/无发音或掌握宣称/不修改输入/无原始字段；无样本非评判留白；复习关注/下一步有界及只读字段。新增 `tests/parentReportV2Ui.spec.ts` **3/3**：默认关闭隐藏且不发新请求；开启且有证据时展示 3 次文字线索/表达线索/只读边界；空证据留白。详见 [家长报告 2.0](v2-parent-report.md)、[ADR 0063](../adr/0063-phase5-parent-report-and-readaloud-clues.md)；README、预检文档清单与回滚手册同步。
- **未完成（不得写成 Phase 5 完成）**：没有真实发音/声学/音素评分、录音回放、逐句发音反馈或真实家长/儿童验收；仅复用既有证据的规则摘要，不是专业评估。真实图像/音频多模态、歌曲播放/跟唱、自由生成、跨设备同步仍未完成；V2 未成为实时回复主路径。

### Phase 5 切片 G：歌曲授权元数据只读面板（无音频，不新增开关）

- 不新增 V2 flag/接口/依赖/模型调用/存储：沿用既有 `YAYA_SONGS_V2_ENABLED` + Tutor V2 + 歌曲库注入，仅当 `sing` 响应带 `songSuggestion` 时，`TutorV2Panel` 才显示 `tutor-v2-song` 只读块；默认关闭/普通回合/非 `sing` 时界面与旧版一致。
- 面板展示 `songSuggestion` 的歌名/id、语言/主题、授权类型（`project-owned-original`）、权利人、授权 id、来源引用文本、`audioPlayback:false`、`lyricsIncluded:false`、`providerCalls:0`、`notMastery:true` 与“仅授权台账/无音频或伴奏/不包含歌词/不把普通 TTS 当唱歌/授权登记不是法律审查”的边界；不展示歌词正文、不渲染任意可点击 URL、不新增 `/api/songs` 请求、不创建 `<audio>` 元素或播放/合成音频。
- 新增 `tests/tutorV2Ui.spec.ts` 歌曲元数据面板用例（普通回合无面板、`sing` 响应显示授权字段/边界/无 `<audio>`）；`tests/tutorV2Ui.spec.ts` **7/7**。详见 [歌曲授权元数据面板](v2-song-ui.md)、[ADR 0066](../adr/0066-phase5-song-license-metadata-ui.md)；`v2-song-library.md`、README、预检文档清单与回滚手册同步。
- **未完成（不得写成 Phase 5 完成）**：仍无授权音频/伴奏/旋律、播放、演唱/跟唱/发音评分、歌词回放、家长授权编辑/撤回或法务核验；本片只补只读元数据 UI，不是唱歌上线。

### Phase 5 切片 H：跟读文字反馈（仅语音转写文字重合，不是发音评分，默认关闭）

- 新增独立默认关闭开关 `YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED`（`V2_FEATURE_FLAGS.readAloudFeedback`、`/api/config.v2Features.readAloudFeedback`），须同时开启 `YAYA_TUTOR_V2_ENABLED`；仅开反馈而 Tutor 未开仍 `503 tutor_disabled`。无新路由/依赖/模型调用/持久化。
- 新增纯函数 [`shared/readAloudFeedbackV2.ts`](../../shared/readAloudFeedbackV2.ts)（`deriveReadAloudFeedbackV2`）：只对 `inputType:'voice_transcript'` 且 `evidenceType:'repeat'` 的已有 attempt 生成可选 `readAloudV2`：`correct→target_heard`（“转写包含目标文字”）、`partial→partial_heard`（“部分匹配…不应当作说错”）、`incorrect→not_matched`（“未匹配…不应当作说错或不会”）。固定 `mode:'text_match_only'`、`pronunciationScored:false`、`audioStored:false`、`transcriptEchoed:false`、`providerCalls:0`、`notMastery:true`，不包含原话/转写/音频/模型文本；文字输入、`activity_choice`、recall、chat/teach/曝光不附加。
- `runTutorV2Turn` 在既有证据/核心结果确定后仅附加 `readAloudV2`；去掉该可选字段后 `action/responseText/difficulty/evidenceProposal/state/why` 与关闭时逐字段一致。`TutorV2Panel` 仅在字段存在时显示 `tutor-v2-read-aloud` 只读卡与“不评分发音/不保存原话音频/不写掌握”边界，不新增请求/音频元素。V1 `/api/talk`、Realtime、LearningEvidence/Mastery、知识库/长期记忆未改。
- 新增 `tests/readAloudFeedbackV2.test.mjs` **3/3**：三种文字匹配/不可评测返回 null/边界字段；默认关闭/依赖 Tutor/去掉反馈字段后核心一致；correct/incorrect voice、typed/视觉/recall/chat 分支与无原话/音频字段。`tests/tutorV2Ui.spec.ts` **7/7** 在既有实时转写 shadow 用例新增 `tutor-v2-read-aloud` 文案/边界并在文字输入后消失；其余面板回归通过。详见 [跟读文字反馈](v2-read-aloud-feedback.md)、[ADR 0069](../adr/0069-phase5-read-aloud-feedback.md)；README、预检清单与回滚手册同步。
- **未完成（不得写成 Phase 5 完成）**：没有真实发音/声学/音素/声调评分、录音回放或专业评估；ASR 文字重合可能误识别，不能证明发音正确或掌握；无真实儿童/家长验收。真实音频/歌曲播放/跟唱、真实图像/音频多模态仍未完成。

### Phase 5 切片 I：视觉选项活动的项目自绘 SVG 图像（本地静态，默认关闭）

- 不新增 V2 flag/接口/依赖/模型调用：沿用既有默认关闭的 `YAYA_ACTIVITY_V2_ENABLED`（须 Tutor V2）。新增 7 张项目手绘 120×120 SVG：`public/activity-v2/{apple,banana,cat,dog,fish,sun,rain}.svg`，冻结允许列表 `VISUAL_ACTIVITY_IMAGE_PATHS` + `imagePathForObject`；其他词 `imagePath:null`，原 emoji/三选一/fail-closed/证据边界不变。
- `activityV2.options` 增 `imagePath`（本地 `/activity-v2/*.svg` 或 null），`modality:'text+emoji+image'`；`TutorV2Panel` 仅在 `imagePath` 存在时渲染本地 32×32 `<img>`（aria-hidden）、标题改为“文字 + emoji + 自绘图像”。点击仍发 `activity_choice`，仍只记 `choice`/`supported` 尝试提案，不按独立口语/掌握计；不采集儿童图片、不调用视觉模型、无外部图片/网络/音频/新请求。
- 新增 SVG 文件测试（`tests/visualActivityV2.test.mjs` 增至 **6/6**）：允许列表恰 7 条/路径本地、文件存在、SVG 外形、无 `<script>/<foreignObject>/<image>/外链/url()/事件处理器`、未知词 null；`tests/tutorV2Ui.spec.ts` **7/7** 视觉活动用例验证本地 `<img>` 路径与无外链。详见 [视觉活动自绘图像](v2-visual-activity-art.md)、[ADR 0070](../adr/0070-phase5-project-owned-activity-illustrations.md)；`v2-visual-activity.md`、README、预检文档清单与回滚手册同步。
- **未完成（不得写成 Phase 5 完成）**：只有 7 张简单原创工程矢量图，不是教材图库/真实图像理解或通用多模态；无家长上传/替换、法务审查、真实儿童验收、音频/跟唱/真实发音反馈或 Phase 5 完成。

### Phase 6 切片 J：管理员真实用量与服务端延迟观测面板（默认关闭，仅调试台）

- 新增独立默认关闭开关 `YAYA_ADMIN_OBSERVABILITY_V2_ENABLED`（`V2_FEATURE_FLAGS.adminObservability`、`/api/config.v2Features.adminObservability`）；Node/serverless 的需管理员鉴权 `/admin/overview` 响应增只读 `v2Features` 布尔快照（供调试台判断，无密钥/配置值、无新公开请求）；无新采集/接口/依赖/模型调用/持久化。
- `AdminApp` 仅在登录后 `overview.v2Features.adminObservability===true` 时渲染 `data-testid="admin-observability"` 面板：Provider Usage 表按路由显示 calls/prompt/completion/total/cached/reasoning（文本四路由+上游确有真实 usage 的 vision/TTS）；服务端延迟表按路由显示 samples/P50/P95/最大/5xx（本地 Node 的 knowledge_search/tutor_v2_turn；serverless 无 serverLatency 时显示空态）。固定说明“真实 token usage 才记、缺失不估算、每进程/isolate 内存/冷启动清零/不跨实例/不是账单；serverLatency 仅 handler wall-clock，不是客户端/语音首响应/GPU；不存 prompt/原话/图片/音频/ID”。关闭时面板不渲染，既有管理员配置/性能面板/登录 Cookie/鉴权与 V1/知识/记忆边界不变。
- 新增 `tests/adminOverviewFeatures.test.mjs` **1/1**：serverless 管理员登录后的 overview 中 adminObservability 默认 false/env 开启 true、其他 flag 仍 false、无 Key/密码泄漏。新增 `tests/adminObservabilityV2.spec.ts` **2/2**：默认关闭隐藏；mock 管理员 overview 开启时展示 chat/vision/tts 真实 usage 行及 tutor_v2_turn/knowledge_search P50/P95/5xx 行与边界文案。详见 [管理员观测面板](v2-admin-observability.md)、[ADR 0071](../adr/0071-phase6-admin-observability-panel.md)；README、预检清单与回滚手册同步。
- **未完成/边界**：只展示已有每实例内存窗口，不补 Realtime/声音实验用量、跨实例持久化、真实账单/价格、GPU/显存、客户端/语音首响应、真实远端 CI 或生产监控告警/回滚演练；不宣称 Phase 6 完成。

### Phase 6 切片 K：Realtime `response.done.response.usage` 浏览器本地只读捕获（默认关闭）

- 新增独立默认关闭开关 `YAYA_REALTIME_USAGE_V2_ENABLED`（`v2Features.realtimeUsage`）；`useRealtimeTutor` 在 `response.done` 的 `response.usage`（兼容顶层 `message.usage`）存在时调用可选 `onRealtimeUsage` 回调，不改回复/播放/证据/会话流程；仅 `config.v2Features.realtimeUsage===true` 时 App 调用本地记录。无新接口/服务端存储/依赖/模型调用/上传。
- 新增 `shared/realtimeUsageV2.ts#normalizeRealtimeUsage / extractRealtimeResponseUsage`：仅接受真实非负整数 token 字段（含 input/output 与 audio/text/cached/reasoning 明细），缺失/负数/小数/字符串/非法 total 返回 null、不估算，忽略 transcript/音频/文本；新增 `src/lib/realtimeUsage.ts`：localStorage `yaya-realtime-usage-v1` 最多 100 条、按 responseId 去重，仅存 token 计数/时间/随机 responseId；管理员观测面板在同时开启 `adminObservability` 与 `realtimeUsage` 时显示本机汇总/清空按钮与“单浏览器、不上传、不验证、不是账单/完整会话”边界。
- 新增 `tests/realtimeUsageV2.test.mjs` **2/2**（规范化/非法不记/无内容；100 条有界、去重、汇总、损坏 JSON/清空、无原话/音频）与 `tests/realtimeUsageV2Ui.spec.ts` **2/2**（默认关闭不写；开启后真实事件只记一条、无原话/音频、重复 responseId/缺失 usage 不增加）；`tests/adminObservabilityV2.spec.ts` 增本机汇总断言。详见 [Realtime 本机 usage](v2-realtime-usage-local.md)、[ADR 0072](../adr/0072-phase6-local-realtime-usage-capture.md)；README、预检清单与回滚手册同步。
- **未完成/边界**：仅单浏览器本地事件，跨设备/清站点丢失，取决于供应商事件是否带 usage；不上传/服务端不验证、不写 server `providerUsage`、不是百炼账单或完整会话用量，也不覆盖声音实验/管理台试打；无真实 Key 的 Realtime 端到端账单/真实设备/CI 验收。跨实例持久化聚合、真实账单/价格、GPU/显存、客户端/语音首响应与 RAG 内部阶段延迟、真实远端 CI/生产回滚演练仍未完成。

### Phase 6 切片 L：RAG 内部阶段延迟（本地服务真实 `timing_ms` 的只读账本）

- 无新增 flag/接口/依赖/模型/Python 行为改动：`server/knowledgeProxy.mjs#normalizeStageTimingsMs` 只复制本地 RAG 服务 `poc.timing_ms` 已计算的有限非负数字：`lexical_ms/embedding_ms/vector_sql_ms/rerank_ms/total_ms` → `stageTimingsMs` 的 camelCase；缺失/非法忽略、全无则省略该键、不补零/不估算。成功 knowledge 响应可多只读 `stageTimingsMs`；handler 把同一对象作为 `stages` 传 `onResult`；Node knowledge 回调写入既有 `latencyLedger`。
- `latencyLedger.summary()` 增 `stages.knowledge_search.{lexical,embedding,vectorSql,rerank,total}` 的 samples/nearest-rank P50/P95/max/mean（仅用窗口内确有该阶段值的样本计算，无样本 0/null）；既有 `window.byRoute` wall-clock/错误计数/tutor 统计不变。`AdminApp` 的既有默认关闭 `adminObservability` 面板有阶段值时增加只读“RAG 内部阶段（本地服务真实 timing_ms）”表与“不补零/不估算、内存窗口、非 GPU/显存/生产延迟”边界；无值不渲染。
- 新增/扩展测试：`tests/knowledgeProxy.test.mjs` **8/8**（阶段白名单/非法丢弃/缺失省略/handler 传递）、`tests/serverLatencyLedger.test.mjs` **4/4**（阶段窗口/缺失不编造/tutor 无阶段）、`tests/adminObservabilityV2.spec.ts` **2/2**（增 RAG 阶段表断言）；全量结果见下。详见 [RAG 内部阶段延迟](v2-rag-stage-latency.md)、[ADR 0073](../adr/0073-phase6-rag-stage-latency.md)；README、`v2-server-latency.md`/`v2-admin-observability.md`、预检清单与回滚手册同步。
- **未完成/边界**：只记录本地服务确实返回的阶段数，fake 测试不是实际 GPU/生产延迟验收；没有 GPU 调度/显存/内核、embedding worker 启动、rerank 内部子阶段、客户端/语音首响应、跨实例/持久化、真实百炼账单或生产监控告警/SLA；Phase 6 仍未完成。

### Phase 6 切片 M：本地可观测账本 SQLite 持久化（默认关闭，仅 Node 本地）

- 新增独立默认关闭开关 `YAYA_OBSERVABILITY_STORE_V2_ENABLED`（`V2_FEATURE_FLAGS.observabilityStore`、`v2Features.observabilityStore`）。**关闭时（默认）不导入 store、不创建目录/DB，原内存账本与管理员 overview 形状不变**；仅 Node `server/index.mjs` 在显式开启时把已有 Provider Usage / serverLatency 账本换成同机 SQLite 持久账本；serverless 不启用该 store，仍为每 isolate 内存。无新路由/依赖/模型调用/儿童数据；V1 `/api/talk`、Realtime、Tutor V2、Memory、Knowledge、证据/Mastery 边界未改。
- 新增 [`server/observabilityStore.mjs`](../../server/observabilityStore.mjs#L1)：Node 内置 `node:sqlite`，默认 DB `observability/.data/observability.sqlite3`（已 gitignore，`YAYA_OBSERVABILITY_DB_PATH` 可覆盖；flag 开但 DB 打不开则启动 fail-fast）。沿用既有 route 白名单、真实 usage 规范化/非负整数校验、真实毫秒/HTTP 状态/RAG 阶段白名单与有界窗口（默认 400、上限 5000）；WAL、`busy_timeout=3000`、`BEGIN IMMEDIATE` 事务支持同机多连接共享累计与重启保留。只存 route/时间/token 计数/毫秒/5xx/阶段实数与聚合 meta，**不存 prompt、原话、转写、图片、音频、查询、引用、用户/会话 ID、密钥、管理员密码或 DB 路径**。
- 开启时 `providerUsage`/`serverLatency` 摘要各增可选只读 `persistence`（`mode:'sqlite_local'`、`durable:true`、`sharedAcrossLocalProcesses:true`、`scope:'local_node_only'`、本进程 `writeErrors`、边界说明）；既有 `total/byRoute/window/totals/stages` 字段与统计不变、仍需原管理员鉴权 `/api/admin/overview`。`clear()` 只清对应账本表，不互相影响。`AdminApp` 既有默认关闭 `adminObservability` 面板在 `persistence.mode==='sqlite_local'` 时改显本地 SQLite 持久化/同机共享/重启不清零/仍非跨主机或账单，未启用仍为原每进程内存文案；仅持久化文案变化，不新增界面。
- 回滚：设 `YAYA_OBSERVABILITY_STORE_V2_ENABLED=0` 并重启，Node 回内存账本，**不删除**已有 `observability/.data`；本地回滚演练把该 flag 纳入全开/全关并指定临时 observability DB 路径，核对关闭期间文件哈希不变、仓库 observability 数据不被触碰。预检 marker/文档清单、`README`、`.env.example`、[回滚手册](../releases/v2-release-rollback.md) 已同步；详见 [本地可观测持久化](v2-observability-persistence.md)、[ADR 0074](../adr/0074-phase6-local-observability-persistence.md)。
- 新增 `tests/observabilityPersistence.test.mjs` **2/2**：持久账本校验/窗口/累计/P50-P95/RAG 阶段/关闭重开保留/同 DB 两连接共享/clear 隔离/无内容字段；默认关闭不建 DB，显式开启临时 Node 服务重启后 serverLatency 仍保留、overview 无测试密码。更新 `v2Contracts` flag 白名单、`v2ReleasePreflight` 文档/回滚 marker、`v2RollbackDrill` 临时路径/不变性检查及 `adminObservabilityV2` 持久化文案用例；全量结果见下。
- **未完成/边界**：只是同机 Node 本地 SQLite（同机多进程共享/重启保留），不是跨主机/分布式/跨 serverless isolate、无加密/备份恢复/保留轮转/告警/并发压测；仍非真实百炼账单/价格、服务端核验 Realtime/声音实验用量、客户端/语音首响应、GPU/显存、生产监控或远端 CI，Phase 6 仍未完成。

### Phase 6 切片 N：管理员声音实验真实 Provider Usage（有则记，缺则不猜；Node+serverless）

- 不新增 V2 flag、接口、依赖或模型调用：复用既有需管理员鉴权 `/admin/voice/*`（serverless `/functions/v1/app/admin/voice/*`）与既有 Provider Usage 有界账本；V1 `/api/talk`、Realtime、教学/证据/Mastery/记忆/歌曲线程未改。默认关闭的 `YAYA_OBSERVABILITY_STORE_V2_ENABLED` 若同时开启，Node 声音实验 usage 随同其他 Provider Usage 写入本机 SQLite；serverless 仍为每 isolate 内存。
- [`functions/voice.mjs`](../../functions/voice.mjs) 复用 `extractProviderUsage`；`createVoiceHandler(getEnv, fetchImpl, options)` 增可选 `onProviderUsage(route, usage)`，仅在上游成功且返回合法 token usage 时上报：`voice_analysis`（文字音色分析）、`voice_create`（创建/复刻）、`voice_status`（查询）、`voice_preview`（试听合成）。缺失、`characters` 等非 token、非法/估算字段不记不估算；回调错误被隔离，响应体/错误/限流/管理员鉴权不变；传给账本的只有规范化 token 对象，不含提示词、音频、URL、原文、ID 或密钥。`functions/handler.mjs` 与 `server/index.mjs` 把回调接到同一账本，`PROVIDER_USAGE_ROUTES` 扩这四个 route；`AdminApp` 通用表自动展示，面板文案补“声音实验”。
- 新增 `tests/voiceProviderUsage.test.mjs` **3/3**：试听回调规范化/响应体无 usage/非 token 不记/回调失败隔离；声音设计三条上游 `voice_analysis→voice_create→voice_status` 仅在真实 usage 时才记；serverless 管理员登录后试听写账本、受保护 overview 可见 `voice_preview` 且不含 Key/Workspace/管理员密码/音频 URL/文本，无 usage 不记。既有 `voice` **10/10**、`providerUsage` **3/3** 等回归；全量结果见下；详见 [声音实验 Provider Usage](v2-voice-provider-usage.md)、[ADR 0075](../adr/0075-phase6-admin-voice-provider-usage.md)，README/回滚手册/预检文档清单同步。
- **未完成/边界**：只在各上游接口确实返回合法 token usage 时才有数据（真实音色创建/查询/试听可能只返回字符、状态或音频 URL，不得声称已实测或账单对账）；未用真实 Key 实测声音实验 usage；Realtime WebRTC 服务端核验、真实账单/价格、跨主机聚合、GPU/显存、客户端/语音首响应、远端 CI 与生产回滚仍未完成，Phase 6 仍未完成。

### Phase 6 切片 O：Realtime 客户端 usage 的 Node 本地可选上报汇聚（未核验，默认关闭）

- 新增独立默认关闭开关 `YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED`（`V2_FEATURE_FLAGS.realtimeUsageReporting`、`/api/config.v2Features.realtimeUsageReporting`）；**必须同时开启 `YAYA_REALTIME_USAGE_V2_ENABLED`**。仅 Node 本地两者同开时创建独立 `server/realtimeClientUsageLedger.mjs` 有界内存账本（默认 400、上限 5000）并注册 `POST /api/realtime/usage`；只开 reporting 仍 404，只开 capture 保持原有本机仅本地捕获且不上报。无新增模型调用、外部媒体、依赖、数据库表或 serverless 路由；V1 `/api/talk`/Realtime 回复、证据/FSRS/Mastery、长期记忆、知识库、歌曲与家长备份边界未改。
- `App` 只有 `recordRealtimeUsage` 本次是新增样本（同一 responseId 去重后返回 true）且 reporting 开启时，才经 `src/lib/realtimeUsageReporting.ts` 异步上报；只发送固定的 9 个 token 计数字段（prompt/completion/total/cached/reasoning/textInput/audioInput/textOutput/audioOutput），**不发送** responseId、at、source、原话、转写、音频或提示词。重复 responseId、缺失/非法 usage、只开 reporting 不上报；网络异常或非 2xx 静默返回 false、不重试、不影响回复/播放/证据与本地捕获。`shared/realtimeUsageV2.ts#buildRealtimeUsageReport/validateRealtimeUsageReport` 做规范化与白名单校验（额外字段/非规范字段 fail-closed）。
- Node 路由沿用既有同源守卫、可选 `APP_PASSPHRASE`、120/min per-IP 限流与 4KB JSON body 上限；顶层只接受 `{usage}`，token 非法/负数/字符串/未知字段/原文/responseId/source 等返回 400，错误口令 401、跨源 403、过大 413，成功 202 `{accepted:true}`，不回显内容。服务端只记**接收时间**与规范计数，不存客户端时间；`realtimeClientUsage` 摘要固定 `source:'realtime_client_reported_usage'`、`reportedBy:'browser_client'`、`verified:false`、`serverVerified:false`、`estimated:false`、`billable:false`，与 `providerUsage` 分开、不写当前 SQLite 可观测库、每 Node 进程内存且冷启动清零。
- 仅需管理员鉴权的 `/api/admin/overview` 在两个 Realtime flag 同开时增加独立顶层 `realtimeClientUsage`；`AdminApp` 仅在 `adminObservability` 面板且有该字段时显示“Realtime 客户端上报汇聚（未核验）”表（calls/输入/输出/总/缓存/推理/音频输入/输出/最后服务端接收时间），并固定标注客户端自报、未向供应商核验、可能重复/遗漏/伪造、缺失不估算、不并入 Provider Usage、不是账单或完整会话用量、不随本机可观测 SQLite 持久化。本机捕获区在有汇总时提示新样本会上报未核验副本；没有时保留“不上传”文案。
- 回滚/文档：两个 Realtime flag 设 0 并重启后路由与 overview 字段都消失，内存数据随进程清理、不接触已有 SQLite；新开关/文档/ADR 0076 已纳入预检与回滚手册（marker `YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED`）。本地回滚演练新增全开时 POST 202、全关重启后 404 两项检查，共 21 项。详见 [Realtime 客户端 usage 汇聚](v2-realtime-usage-server.md)、[ADR 0076](../adr/0076-phase6-realtime-client-usage-aggregation.md)；`v2-realtime-usage-local.md`、`v2-admin-observability.md`、`v2-observability-persistence.md`、README/`.env.example`/回滚手册同步。
- 新增 `tests/realtimeUsageServerAggregation.test.mjs` **4/4**：规范化/白名单/账本有界与未核验标记/无内容；客户端 helper 仅发规范计数且失败不抛错；默认关闭与 reporting 单独开 404；同源/APP 口令/400/413/管理员 401、独立 `realtimeClientUsage` 与 `providerUsage` 分离、响应不含原文/ID/口令/密码。`tests/realtimeUsageV2Ui.spec.ts` **4/4**（新增两 flag 恰好一次上报、仅 9 字段、重复/缺失不再报、上报 500 保持本地记录且无页面错误）；`tests/adminObservabilityV2.spec.ts` **4/4**（新增未核验服务器汇总表文案；既有面板/持久化文案回归）。全量结果见下。
- **未完成/边界**：客户端上报未核验，任何同源客户端可伪造，服务端不向供应商确认，可能重复/遗漏/伪造；不是真实账单、价格、完整会话成本或服务端核验 Realtime usage。仅 Node 本地每进程内存，不跨实例/不写 SQLite/不覆盖 serverless；无新增真实 Realtime 调用、语音首响应、GPU/显存、告警或生产验收。本切片没有重跑真实 Key live smoke；声音实验/真实账单/服务端核验仍未完成；V2.5 Phase 0 审计另见下节，V2.5 P0 尚未完成。

### Phase 6 切片 A：真实 Provider Usage 计量（Node 本地文本模型路由）

- 新增 `shared/providerUsage.mjs`：从上游 OpenAI-compatible 响应真实 `usage` 提取并校验非负整数 token 计数（兼容别名/缓存/推理详情），缺失、非法或只含估算字段时返回 `null`，**不把 `/4` 估算/字符串长度/`providerCalls` 当作账单**。
- `shared/tutorService.mjs` 的 plan/talk/chat/teaching_choice 成功结果对象新增非 HTTP body 的 `providerUsage`；不改响应 body、校验/回退、重试或模型调用次数。无 usage 的 fallback/规则路径不带该字段，不伪造记录。
- 新增 `server/providerUsageLedger.mjs`：Node 进程内有界内存账本（默认 400 样本窗口、累计 total/byRoute、`droppedSamples`、清空），只存路由/规范化计数/时间，不存 prompt、原话、用户/会话 ID；重启清零不落盘。`server/index.mjs` 在这四个成功路由记账，并把 `providerUsage` 汇总加入需管理员认证的 `/api/admin/overview`（`source:'provider_usage',estimated:false`）。这是被动观测，无新 V2 flag/依赖/模型调用。
- 新增 `tests/providerUsage.test.mjs` **3/3**：规范化拒绝估算/坏数据、账本限额/聚合/清空、四成功路径返回真实 usage 且 fallback/无 usage 不臆造、body 不变。详见 [Provider Usage 计量](v2-provider-usage.md)、[ADR 0056](../adr/0056-phase6-provider-usage-accounting.md)。
- **未覆盖（不得宣称 Phase 6 完成）**：仅 Node 本地 plan/talk/chat/teaching_choice 四文本路由（serverless 后续切片已补，见下）；识物 vision/TTS/Realtime/声音实验未捕获、没有真实百炼计费实测、价格/人民币成本、跨实例/持久化聚合、GPU 调度/显存、RAG P50/P95、语音首响应延迟、小流量发布/回滚演练仍未做；所有计数为真 usage 的进程内聚合，但不是实际账单。

### Phase 6 切片 B：本地发布预检与回滚手册

- 新增 `shared/v2ReleasePreflight.mjs#evaluateV2ReleasePreflight` 与 `scripts/v2ReleasePreflight.mjs`：离线只读检查所有 V2 flags 默认关闭与环境变量名、`package.json` 的 test/build/test:ui、CI workflow 的 npm ci/npm test/npm run build/npm run test:ui/Node 24、lockfile、相关架构/ADR/回滚手册存在，以及回滚手册对关键 flag/关闭+重启/V1 `/api/talk` 的说明；输出逐项 checks、failed 与限制声明，失败退出 1。**本地预检通过不证明 GitHub 远端 CI 已跑、发布获批、真实 Provider/GPU/真机已验收。**
- 新增 [发布预检与回滚手册](../releases/v2-release-rollback.md)：列全默认关闭 flag、发布前本地命令、回滚触发条件，以及先关闭所有 V2 flag 并重启→核对 `/api/config` 全 false 与 V1 smoke→必要时回退代码/演练备份恢复→记录事件的步骤；禁用不删除本机数据/导出备份。该切片编写时策略/歌曲是只读建议/元数据；后续 [策略执行切片](#phase-5-切片-c策略执行与自适应难度默认关闭仅-v2-受控回合) 仅在 Tutor V2 受控回合内应用规则策略，不改变这里的回滚要求，歌曲仍不得冒充演唱上线。
- 新增 `tests/v2ReleasePreflight.test.mjs` **3/3**（当前仓库证据通过并带非声明；缺 CI 步骤/default-on flag/缺文档/缺回滚 fail-closed；临时最小仓库离线读取且不改生产数据）；[ADR 0058](../adr/0058-phase6-release-preflight-and-rollback.md)、[发布预检](v2-release-preflight.md)。本地执行 `node scripts/v2ReleasePreflight.mjs` 退出 0。
- **未做/边界**：不是自动部署或自动回滚器；没有远端 GitHub CI 运行结果、流量切分/金丝雀、生产监控告警、真实回滚计时演练、真实百炼账单/延迟/GPU/显存；没有真实设备/用户验收。发布必须另行人工批准并补齐真实运行证据。

### Phase 6 切片 C：serverless 四文本路由 Provider Usage 内存账本

- `functions/handler.mjs#createHandler` 增加每 handler 的 `createProviderUsageLedger()`（支持 `options.providerUsageLedger` 注入）；在 `plan`、`talk`、`chat`（`conversation:true`）、`teaching_choice` 成功返回后，用非响应体 `result.providerUsage` 记录真实 usage；fallback/错误/无 usage 不记、不估算、不伪造，业务 HTTP body 不增加 usage 字段。`/admin/overview` 保持需管理员会话，在原有字段外附加 `providerUsage` 的无内容有界摘要（`source:'provider_usage'`、`estimated:false`、total/byRoute/window；不存 prompt/原话/响应/密钥/ID）。
- Cloudflare `functions/worker.mjs` 改为 isolate 模块级账本并注入每次请求创建的 handler（使同一 isolate 后续管理员 overview 能读到此前用量）；Netlify/Deno 入口的模块级 handler 自然按 warm 实例复用。账本仅在内存，冷启动/扩容到新实例归零，**不跨实例聚合、不落盘、不是实际账单**；未新增 V2 功能开关/依赖/模型调用，未覆盖 vision/TTS/Realtime/声音实验。
- 新增 `tests/serverlessProviderUsage.test.mjs` **3/3**：serverless 四文本路由真实 usage 各记 1 次与 total/byRoute 聚合、未登录 overview 401、登录后摘要不含私有原话/课程文本/Key/密码且 body 无 `providerUsage`；新 handler 从零开始；同一 isolate 注入账本跨两个按请求 handler 共享累计（Cloudflare worker 模式）。既有 `providerUsage` **3/3** 与 `sites-function` 等回归通过。详见 [serverless Provider Usage](v2-provider-usage-serverless.md)、[ADR 0062](../adr/0062-phase6-serverless-provider-usage.md)；`v2-provider-usage.md`、README、预检文档清单与回滚边界同步更新。
- **未完成/边界**：仍只有四文本路由、每进程/isolate 内存窗口；无跨实例/持久化聚合、真实百炼账单/价格、vision/TTS/Realtime 用量、GPU 调度/显存、RAG/首响应 p50/p95 延迟、真实远端 CI/小流量/告警/回滚演练；假 usage/工程测试不是实际账单或真实成本验收。

### Phase 6 切片 D：本机 RAG / Tutor V2 handler 延迟账本（管理员只读）

- 新增 `server/latencyLedger.mjs#createLatencyLedger`：有界进程内账本（默认 400 样本/上限 5000/清空），仅接受 `knowledge_search`/`tutor_v2_turn`、非负有限毫秒（≤10 分钟）与 HTTP 状态；只存 route/毫秒/是否 5xx/时间，不存查询/原话/prompt/响应/ID。`totals` 累计总样本/丢弃/按路由计数，`window` 给出当前窗口的 nearest-rank `p50Ms/p95Ms/maxMs/meanMs` 与 `errorCount`（status≥500）；空路由百分位为 `null`。
- `server/knowledgeProxy.mjs#createKnowledgeSearchHandler` 与 `server/tutorV2Service.mjs#createTutorV2Handler` 增加可选 `onResult({status,durationMs})` 回调（真实 `performance.now()` 包住已有 handler）；回调失败被隔离，不改变响应/异常/路由契约。`server/index.mjs` 在创建两个 handler 时把样本写入同一 ledger，并把 content-free `serverLatency` 汇总加入需管理员认证的 `/api/admin/overview`（`source:'server_latency'`、`unit:'ms'`、`measured:true`、`totals`/`window`）。
- 无新增 V2 flag/依赖/路由/模型调用/持久化；N 个本地 Node 进程各自内存，重启清零，**不跨实例、不落盘**；不包含客户端/网络/语音首响应、浏览器体验、RAG 内部 GPU/embedding/rerank 阶段或真实供应商延迟/账单。
- 新增 `tests/serverLatencyLedger.test.mjs` **3/3**：边界与内容无关/nearest-rank P50/P95/错误计数/窗口淘汰/清空；Knowledge handler 计时回调+响应/异常/回调失败隔离；Tutor V2 handler 正常/异常计时回调与响应不变。详见 [本机延迟账本](v2-server-latency.md)、[ADR 0064](../adr/0064-phase6-local-server-latency-ledger.md)；README、预检文档清单与回滚边界同步。
- **未完成/边界**：不是端到端用户延迟、语音首响应、GPU 调度/显存、真实百炼账单/价格或远端 CI/发布回滚演练；这些仍需真实流量/设备和持久化观测，不能宣称 Phase 6 完成。

### Phase 6 切片 E：本地临时进程回滚演练（非生产）

- 新增 `scripts/v2RollbackDrill.mjs` 与 npm script `rollback:drill`：随机回环端口 + OS 临时目录 + 临时 SQLite + 子进程三阶段演练。①全部 V2 flag 开基线、`/api/config` 全 true、`/api/memory/candidates` 写入 1 条合成哨兵并核对可读、`/api/songs` 可在、记录临时 DB 哈希；②全部 V2 flag 关重启，`/api/config.v2Features` 全 false、memory/tutor/songs/knowledge/obsidian 路由 404、临时 SQLite 存在且哈希不变、V1 `/api/talk` 路由仍在（无 Key 时 503）、V1 config 字段仍在；③仅重开 memory 并核对原候选仍可读（total=1/candidates=1）。输出 JSON checks/limitations/耗时/`temporaryDataCleaned`，失败退出 1，finally 停止临时子进程并只清理自身 temp 目录。
- 不接触仓库 `memory/.data` 或用户数据；测试在演练前后比对仓库 memory DB 存在性/哈希不变。`rollback:drill` 加入本地预检必需 package script，文档/ADR 加入预检清单；[回滚手册](../releases/v2-release-rollback.md) 增补运行方式与边界。
- 新增 `tests/v2RollbackDrill.test.mjs` **1/1**：实际启动三段临时服务并核对 17 项 check 全通过、scope/limitations 非生产、临时数据清理、仓库 memory 未新建/未修改。详见 [本地回滚演练](v2-rollback-drill.md)、[ADR 0065](../adr/0065-phase6-local-rollback-drill.md)。
- **未完成/边界**：只是本地单机临时进程工程演练；不是生产蓝绿/金丝雀、远端配置中心、流量切换、自动回滚器或真实回滚耗时 SLA；`/api/talk` 仅核对路由存在 + 无 Key 503，没有真实模型回复；不覆盖真实供应商/真实用户数据/备份恢复/远端 CI/GPU/语音延迟。

### Phase 6 切片 F：识物 vision 真实 Provider Usage（有则记，缺则不猜）

- 复用现有 `server/providerUsageLedger.mjs` 有界内存账本，`ALLOWED_ROUTES` 增 `vision`（无新开关/独立账本/接口/依赖/模型调用）。Node `server/index.mjs` `/api/identify` 与 serverless `functions/handler.mjs` 识物路径在成功解析识物结果后，对原始上游响应调用 `extractProviderUsage(data)`；只有真实合法 token usage 才记录 `byRoute.vision`，缺失/非法/仅估算/上游错误不记、不按字符/图片大小估算，识物 HTTP body 不增加 usage 字段。
- 仍沿用管理员鉴权 overview 与每进程/isolate 内存窗口（冷启动/扩容清零、不跨实例、不落盘）；账本不存图片、识别原文、prompt/原话/ID/密钥。**TTS `/api/speak`、Realtime/声音实验仍未覆盖**（不把字符/音频 URL/时长当 token），不是实际百炼账单/价格或真实 Provider 验收。
- 新增 `tests/visionProviderUsage.test.mjs` **2/2**：serverless 识物上游真实 usage 只记一次且 token/缓存/推理计数正确、body 无 usage 字段、overview 不含图片/原文/Key/密码；缺失/负数/仅估算 usage 的多次识物不记账。既有 `providerUsage` **3/3**、`sites-function` 与 `guideGate` 回归通过；全量结果见下。详见 [识物 Provider Usage](v2-vision-provider-usage.md)、[ADR 0067](../adr/0067-phase6-vision-provider-usage.md)；`v2-provider-usage*.md`、README、预检文档清单与回滚手册同步。
- **未完成/边界**：只有上游确实返回 token usage 时才有 vision 数据；Node 路径未用真实百炼 Key 实测、serverless 用 fake usage 单测；TTS/Realtime/声音实验、跨实例/持久化、真实账单/价格、GPU/显存/延迟/远端 CI/生产回滚演练仍未完成。

### Phase 6 切片 G：TTS `/api/speak` 真实 token usage（有则记，缺则不猜）

- 复用现有 `server/providerUsageLedger.mjs` 有界内存账本，允许 route 再增 `tts`（无新开关/独立账本/接口/依赖/模型调用）。Node `server/index.mjs` `/api/speak` 与 serverless `functions/handler.mjs` TTS 路径在音频 URL 校验可信后，对原始上游响应调用 `extractProviderUsage`；只有合法真实 token usage 才记 `byRoute.tts`，响应体仍严格为 `{audioUrl}` 无 usage 字段。
- usage 缺失、负数/小数/字符串、只含 `characters/duration_ms` 等非 token 字段、仅估算字段或 total 小于 prompt+completion 时均不记账/不估算；不把 TTS 文本长度/音频 URL/时长/音频大小换算成 token；上游错误/无音频/不可信 URL 不产生成功记录。管理员 overview 沿用鉴权与原账本窗口；不存文本/音频/URL/ID。
- 新增 `tests/ttsProviderUsage.test.mjs` **2/2**：serverless TTS 上游真实 token usage（含 input/output 别名与缓存/推理详情）记入 `byRoute.tts` 一次、token 计数正确、body 只有 `{audioUrl}`、overview 不含 TTS 文本/URL/Key/密码；缺失/非 token/非法/估算 usage 均不记账。既有 `providerUsage` **3/3**、`visionProviderUsage` **2/2**、`sites-function` 回归通过；全量结果见下。详见 [TTS Provider Usage](v2-tts-provider-usage.md)、[ADR 0068](../adr/0068-phase6-tts-provider-usage.md)；README、`v2-provider-usage*.md`、预检文档清单与回滚手册同步。
- **未完成/边界**：只有上游确实返回 token usage 时才有 TTS 数据，且用 fake usage 单测、未接真实百炼 Key 做账单验收；**Realtime WebRTC 会话/声音实验仍未覆盖**（不通过 SDP/时长猜测用量）；跨实例/持久化、真实账单/价格、GPU/显存、客户端/语音首延迟与远端 CI/生产回滚演练仍未完成。

## 最新测试汇总（本轮实际执行）

- **Python POC / RAG PDF 快照**：本切片（Phase 4 规则优先模型兜底 Evaluator）未改 Python/RAG，未重跑（历史 Phase 0 为 Python 52/52、RAG PDF 2/2，不是本轮结果）。
- **全量 Node `node --test tests/*.test.mjs` 661/661 通过**（12.87s；本轮新增 `tutorEvaluatorV2` **5/5**；规则缺口切片 `tutorV2RuleGapsV2` 6/6、`tutorV2EvaluationBaseline` 3/3、`tutorV2` 13/13、`tutorStrategyV2`、`tutorStrategyExecutionV2`、`tutorGenerativeV2`、`tutorSessionPersistence`、`v2Contracts` 等既有回归通过；无跳过/失败）。默认沙箱 Node runner 会 `spawn EPERM`，按既有基线放宽沙箱跑同一命令后 661/661；无代码失败。
- **Playwright：本轮最终全量 `node node_modules/@playwright/test/cli.js test` 184/184 通过（6.5m；Chromium、1 worker，无跳过/重试，退出码 0）**；`tests/tutorV2Ui.spec.ts` 17/17；本轮无 UI 结构/该 spec 改动（只新增后端 flag 与共享类型），V1 备份/对话/退出确认/手机布局等全量回归通过。全量运行在放宽沙箱后执行；无失败。
- 本地预检 `node scripts/v2ReleasePreflight.mjs` **ok=true、139 checks、0 failed（21 个 V2 flag 默认关闭）**；新增 `v2.5-phase4-model-evaluator.md`/ADR 0084 与 `YAYA_TUTOR_EVALUATOR_V2_ENABLED` 回滚 marker 纳入清单（原 134→139：flag 2 项 + marker 1 项 + 文档 2 项）；它不替代真实远端 CI/发布批准。
- `tsc --noEmit` 通过；生产构建 `npm.cmd run build` 退出 0（Vite **1693 modules**；index JS **846.30KB / gzip 265.36KB**，CSS 103.11KB；仍有 >500KB chunk 警告）。
- **本轮没有用真实 Key 重跑 live smoke/主入口 live**：模型 Evaluator 仅注入 fetch/fake usage 的离线工程测试 + 空 Provider 配置真实子进程降级测试，不是真实 Provider 复核质量、真实教材/RAG、真实 ASR/真机、账号越权红队或教学验收；没有真实家庭/生产验收。
- **本地回滚演练 `node scripts/v2RollbackDrill.mjs` 退出 0**：**23 项 checks 全通过**、`temporaryDataCleaned:true`、`scope` 明确非生产；全开/全关现覆盖所有 21 个 V2 flag、`/api/realtime/usage` 404、临时 memory/observability/tutor-session SQLite 哈希不变、仓库 `tutor-sessions/.data` 不新建/不修改、V1 `/api/talk` 无配置 503 证明路由仍注册。**不是生产流量切换、真实 Provider 回复、远端 CI 或回滚 SLA。**
- **固定 20 条离线评测 `node scripts/v2TutorEvaluationBaseline.mjs`**：报告模式退出 0，**20 场景全部 pass / 0 gap、39 checks 通过 / 0 失败（100%）**；`--strict` 也退出 0（修复前 14/20、6 gap、strict 1）；`tests/tutorV2EvaluationBaseline.test.mjs` 3/3 通过；无真实 Provider/网络/密钥读取，临时 SQLite 已清理，仓库默认运行数据未创建。**它不是教学动作准确率、真实教学效果或真实教材/ASR 验收；100% 仅是合成规则/工程场景局部断言。**

## 环境事实

- Node `v24.16.0`；Python `3.10.6`（`.venv-rag-poc/`）；RTX 5060 Ti 16GB；PyTorch `2.9.1+cu128`。
- 模型缓存 `.cache/rag-poc-hf/`：BGE-M3 revision `5617a9f61b028005a4858fdac845db406aefb181`；Reranker revision `953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e`。
- 运行前 `HF_HOME=<repo>/.cache/rag-poc-hf`；首次缓存缺失才用显式 `--allow-model-download` / `--allow-reranker-download`。
- 本机未提交数据在 `rag_poc/.data/`；`.cache/`、`.venv-rag-poc/` 均被 gitignore。V1 历史基线 Node 516 / Playwright 149 / build 766.47KB，不是本检查点新测。

## 下一步（按方案顺序）

1. **Phase 4 收尾已完成**：Mem0 隔离对照已完成且不采用；按 learner 明文备份/替换恢复、`secure_delete`/WAL checkpoint/VACUUM 在线清理与测试已完成；不再把这两项列为待做。备份加密/抗取证安全擦除/多用户强权限仍未做。
2. **Phase 5 后续**：已落地只读策略建议、独立开关的 Tutor V2 策略执行/自适应难度、文字+emoji+项目自绘 SVG 的视觉选项活动、两个项目自编原创故事/情景角色扮演分支、只读家长报告 2.0/跟读文字线索、歌曲授权元数据台账与其 Tutor V2 只读面板（无音频/播放），以及只对实时转写 repeat 做文字重合提示的跟读文字反馈；下一步推进真实摄像头/儿童图像理解与音频多模态、经核验音频授权的播放 Provider/跟唱（若授权允许）与真实发音/声学跟读反馈；执行层与活动只在 Tutor V2 受控演练回合有效，不能假定普通 TTS 可唱歌或使用未授权歌词/录音，不把建议/台账/emoji 活动/固定原创脚本/文字线索/跟读文字反馈/自绘 SVG/面板写成自由生成、真实多模态、发音评分或演唱上线。
3. **Phase 6 后续**：真实 Provider Usage 已覆盖 Node 本地与 serverless 的四个文本路由，以及识物 vision、TTS `/api/speak`、管理员声音实验的上游响应确有合法 token usage 时的可选记账（默认均为每进程/isolate 有界内存账本；另有默认关闭、仅 Node 本地的 SQLite 持久化，同机共享 DB 的进程累计/重启保留，非跨主机或账单）；Realtime `response.done.response.usage` 已做默认关闭的浏览器本地只读捕获（最多 100 条、去重、默认不上传、不是服务端账单），并新增默认关闭、需同时开 capture 的 Node 本地客户端上报汇聚（仅 token 计数、独立 `realtimeClientUsage`、明确未核验、可能重复/遗漏/伪造，不并入 Provider Usage、不是账单、不写 SQLite）；管理员 overview 已有本机 `knowledge_search`/`tutor_v2_turn` handler 的 `serverLatency` P50/P95 窗口，并只在本地 RAG 服务真实返回 `timing_ms` 时展示词面/embedding/vector SQL/rerank/total 阶段窗口（缺失不补零/不估算）；登录后调试台可在默认关闭开关下展示上述汇总与本机 Realtime 汇总；已有本地预检、回滚手册、临时进程开关/数据保留演练与真实 Key 最小 live 烟测（见上，切片 O 未重跑）。还需接服务端核验的 Realtime/尚未返回 token usage 的声音实验用量、跨主机/分布式持久化聚合、真实百炼账单与价格、GPU 调度/显存与 embedding worker 启动/rerank 子阶段、客户端/语音首响应、真实远端 CI 运行/小流量/监控告警/生产回滚演练；本地演练/烟测不能替代以上证据。是否把 V2 从影子/模板升级为权威实时回复需单独评估（流式集成、持久化、真实教材/用户验收），先保留 V1 回归边界。
4. **V2.5 新方案（用户 2026-12-26 提供的外部实施文件）**：以 `cd19c60` 为 Phase 0 审计基线并产出 [v2.5-baseline-audit.md](v2.5-baseline-audit.md)；已完成 **Phase 1A** 默认关闭生成式文本回应层、**Phase 1B** 默认关闭 SQLite 会话持久化/`turnId` 幂等、**Phase 1C** 默认关闭文本主入口灰度（客户端 `tutorMainline` + 既有 V2 `/api/teaching/turn` + V1 自动回退）、**Phase 1D** 默认关闭主入口规则证据自动闭环（仅真实主入口 V2 成功回合的既有规则 `evidenceProposal` 幂等写入既有本机 Evidence，再由既有 LearningEvidence/FSRS 规则派生；详见上节）、**Phase 1E** 默认关闭 Tutor V2 服务端会话能力绑定（每会话随机 `sessionBindingKey`，服务端只存 SHA-256 并首次成功回合绑定，SQLite 同开时持久化到既有会话库的 additive nullable `binding_hash`、`user_version` 保持 1；详见上节），以及本轮 **Phase 4 方向固定 20 条规则/工程评测基线**（离线只读、无新运行时 flag；T01–T15 + 扩展 T16–T20；14 pass / 6 gap、39 checks 31 通过、场景通过率 70%；代码提交 `690a513`；详见上节），因此不再写成“没有固定 20 条工程基线”。2026-12-27 本轮 **Phase 4 方向规则教学缺口修复** 已修复这 6 个规则缺口（无新 flag；固定集 20/20、39/39 checks、`--strict` 0；新增 `tests/tutorV2RuleGapsV2.test.mjs` 6/6；详见上节），但**不是真实教学评测、不是教学动作准确率 ≥85% 通过、不是 V2.5 Phase 1/Phase 4 完成**；仍无账号/家庭/家长强认证（1E 只是每会话 bearer 能力凭据）、完整 Context Builder、流式、多实例高可用/过期清理/备份加密或真实设备/Key live 验收。2026-12-27 本轮新增 **规则优先模型兜底 Evaluator 试点**（`YAYA_TUTOR_EVALUATOR_V2_ENABLED` 默认关闭、须 Tutor；仅开放题 recall/spoken_answer 规则字面未匹配时最多一次模型复核；严格枚举 JSON/8s 超时/取消/低置信回退；模型正确仅 supported 非独立、不写 mastery；`evaluationV2`/`tutor_v2_evaluator` usage；详见上节），但未做真实 Key live/真实模型质量或人工标注。下一步优先：完整 Context Builder、把 errorType/feedbackAction 真正映射到自适应教学动作（目前仅记录为回应元数据）；再推进真实教材/Vault 100 题标注与 RAG conceptIds 过滤、Memory 语义召回+向量删除、真实账号/家庭权限与真实教学评测；不要重写 V1，不要把 Phase 1A–1E、固定工程基线/规则修复或 Phase 6 当成 V2.5 P0/Phase 1 完成。

## 继续实施硬约束

- 先适配再替换；保留 React/TS/Vite、Node/Express、WebRTC/Realtime、guideProvider、ConceptGraph、Evidence、FSRS、PDF 预算、备份与既有测试。
- 知识库、学习证据/Mastery、长期记忆分开；记忆必须可追溯/删除/关闭；不保存原始儿童音视频或每句转写作为记忆。
- 本地 GPU 仅本机索引/检索；不暴露公网，不阻塞语音主链路。
- Token 成本是架构约束：闲聊默认不检索，上下文/记忆/片段限额，规则优先，避免每轮多模型。
- 没有真实教材前，只把合成演示集当工程烟测，不能宣称真实教学效果/盲评通过。

## 新会话开场建议

先读本文件、用户方案文件、根目录 `README.md` 和相关 ADR；核对 `git status` 与最新提交（应至少包含 `3825c24` Mem0 对照、`0b88eef` 备份清理、`3d938a3` 只读策略建议、`d0c215b` Provider Usage、`666c45e` 歌曲授权、`7f680a0` 发布预检、`e9dda35` 策略执行、`fc783ea` 视觉选项活动、`428fd21` 原创故事/角色扮演、`974bf0f` serverless usage、`e86ccd4` 家长报告、`fff202c` 延迟账本、`e362366` rollback drill、`210a20c` 歌曲面板、`9206e2c` vision usage、`d0a99f7` TTS usage、`7411373` 跟读文字反馈、`b2977fd` SVG 图像、`794a211` admin observability、`65fdb64` Realtime 本机 usage、`d84071c` RAG 阶段耗时、`fc4a9a4` live 验证记录、`4954f63` 本地可观测持久化、`c61213f` 管理员声音实验 Provider Usage、`506a7b3` Realtime 客户端 usage 可选未核验汇聚、`679e0a2` V2.5 Phase 0 基线审计、`b8e5d65` V2.5 Phase 1A 生成式 Tutor 前置切片、`ace81e4` V2.5 Phase 1B 会话持久化与幂等、`0c0d172` V2.5 Phase 1C 文本主入口灰度、`9d2aca4` V2.5 Phase 1D 主入口规则证据自动闭环、`8612043` V2.5 Phase 1E 服务端会话能力绑定、`690a513` V2.5 Phase 4 方向固定 20 条规则/工程教学评测基线（离线只读））。Phase 4 已收尾，Phase 5/6 各有多个小切片：不要重做已完成项。用户已提供 V2.5 实施方案（外部文件，审计基线 `c9be0f0`）：**Phase 0 只读基线审计、Phase 1A 生成式文本前置层、Phase 1B SQLite 会话持久化/`turnId` 幂等、Phase 1C 默认关闭文本主入口灰度/V1 自动回退、Phase 1D 默认关闭主入口规则证据自动闭环、Phase 1E 默认关闭服务端会话能力绑定**已完成；另已新增 **Phase 4 方向固定 20 条规则/工程教学评测基线**（离线只读、无新运行时 flag，14/20 pass、6 gap，代码提交 `690a513`，见上节/ADR 0082），它不是真实教学评测。下一新会话从 Phase 1E 之后/Phase 4 继续：优先用独立默认关闭、可回滚的小切片修复基线缺口（T08 拒学误判、T04 连续错误、T02 ASR 不确定/慢速、T01 拆分、T06 已掌握推进、T10 无合法音频门控，先失败测试再实现），再补真实账号/家庭权限、完整 Context Builder、规则 Evaluator 错因分类/模型兜底与真实教学评测，并保留 V1 fallback；不要仅继续堆 Phase 6 观测切片，也不要把 Phase 1A/1B/1C/1D/1E、固定工程基线或 Phase 6 写成 V2.5 P0/Phase 1 完成或真实教学完成。若仍处理 V2 余项，从其余 Phase 5 真实多模态/歌曲音频授权/真实发音跟读反馈或 Phase 6 服务端核验 Realtime/尚未返回 token usage 的声音实验、跨账号账单/价格、客户端与语音首响应、GPU 调度/显存、真实 CI 与生产回滚演练开始。每个小阶段做测试、记录改动/测试/剩余并更新本文件。若上下文/工具输出已较多或产品 Token 成本明显上升，及时开新会话，勿在旧上下文硬撑。
