# 芽芽 · 一起说

默认面向 23 个月幼儿的中英双语启蒙 H5/PWA，填写出生日期后可按 23–36 个月的四个阶段推进课程。孩子可以看物、指物、听短句并自然发声；家长可以看到 AI 英文原文及中文释义、孩子识别原文和今日句卡。项目使用 React 19、TypeScript、Vite，并通过同源服务端接口连接阿里云百炼，前端不保存或直连百炼密钥。当前版本支持版本化课程包导入、实时课堂/导学/绘本共读共享的课堂进度、分账证据与规则知识状态、由知识状态驱动的规则教学总控、“朗读→提问→等待→提示→再试→翻页”的绘本引导共读，以及默认关闭的本机独立声音守护代理。

> 未配置百炼时，实时 AI 只开放明确标注的内置演示，不代表真实模型已可用；听词点图、规则导学和绘本共读仍可用点读服务或设备语音。

## V2.0 开发进度（与 V1.0 发布结论分开）

> 最新实施检查点见 [`docs/architecture/v2-execution-status.md`](docs/architecture/v2-execution-status.md)。**V1.0 的发布/真实验收结论不因 V2 自动化测试而改变。**

- Phase 0–3 已完成：V2 契约与默认关闭的独立开关、本地 Knowledge/RAG、Obsidian 增量索引与状态/手动索引 UI、Tutor Orchestrator 2.0 规则核心与影子/受控接入。V1 `/api/talk`、Realtime 实际回复、`guideProvider`、ConceptGraph、LearningEvidence/FSRS 与 V1 本机备份仍是原有边界。
- Phase 4 长期记忆 MVP：`YAYA_MEMORY_V2_ENABLED` 独立且默认关闭。自研 SQLite Memory Service 管理 Profile/Episodic/Semantic/Procedural 四类结构化记忆，支持规则候选、去重/冲突/版本/来源追溯、家长确认后才参与的有界本地召回，以及家长设置中的查看/添加/编辑/删除/清空/关闭某类记忆。**不保存儿童原话、转写、音视频，不写入或替代 Mastery；不调用额外生成模型。** 详见 [`docs/architecture/v2-memory.md`](docs/architecture/v2-memory.md) 与 [ADR 0052](docs/adr/0052-v2-sqlite-learner-memory.md)。
- Mem0 OSS 隔离对照（2026-12-25）：在独立分支/数据目录/`mem0ai==2.2.1` Python 环境用合成数据与零 LLM 调用代理跑通本地 Qdrant+SQLite；发现按学习者删除仍会在 Mem0 历史表留旧文本、同内容重复 add 增行，**决定暂不采用为生产存储**，不新增生产依赖/路由/模型调用。见 [ADR 0053](docs/adr/0053-mem0-oss-isolated-comparison.md) 与 [隔离对照说明](memory/experiments/mem0_oss/README.md)。
- Phase 4 备份/清理收尾（2026-12-25）：仍需 `YAYA_MEMORY_V2_ENABLED` 才启用；家长面板和 `/api/memory/export`、`/api/memory/import` 支持按 learner 明文 JSON 备份与确认后整体替换恢复（坏凭证/跨 learner/原话字段 fail-closed）；单条删除/learner 清空/导入替换启用 SQLite `secure_delete`、WAL checkpoint，后两者再 `VACUUM`，合成标记在实时主库/WAL/SHM 原始字节中清除。**不是抗取证安全擦除，也不是加密备份；不能清除已导出副本、SSD/系统快照。** 见 [备份与清理](docs/architecture/v2-memory-backup-privacy.md) 与 [ADR 0054](docs/adr/0054-memory-backup-restore-and-privacy-compaction.md)。
- Phase 5 首个只读策略切片（2026-12-25）：`YAYA_TUTOR_STRATEGY_V2_ENABLED` 独立默认关闭且须同时开 `YAYA_TUTOR_V2_ENABLED`；在 Tutor V2 响应里按结构化证据建议错误类型、下一策略与保守建议难度（`strategyV2`，零模型调用），家长面板只读展示。**不改变本轮 action/responseText/difficulty/证据账本，不自动升难度/写掌握**；不是策略执行，也不是 Phase 5 完成。见 [教学策略切片](docs/architecture/v2-tutor-strategy.md) 与 [ADR 0055](docs/adr/0055-phase5-advisory-tutor-strategy.md)。
- Phase 5 教学策略执行/自适应难度切片（2026-12-25）：独立默认关闭的 `YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED` 须同时开启 `YAYA_TUTOR_V2_ENABLED` 与 `YAYA_TUTOR_STRATEGY_V2_ENABLED`；只在受控 Tutor V2 演练回合按 `strategyV2` 实际下调/封顶难度、缩短示范/提示、安排一次仍记 `supported` 的支持性重试、温和收束。**不自动升难度、不重写外部资料引用、不改证据提案/Mastery，V1 `/api/talk` 与 Realtime 不变**；不是 Phase 5 完成。见 [教学策略执行与自适应难度](docs/architecture/v2-tutor-adaptive.md) 与 [ADR 0059](docs/adr/0059-phase5-tutor-strategy-execution.md)。
- Phase 5 结构化视觉选项活动切片（2026-12-25）：独立默认关闭的 `YAYA_ACTIVITY_V2_ENABLED` 须同时开启 `YAYA_TUTOR_V2_ENABLED`；仅 word repeat 待答时给 Tutor V2 回合附加 `activityV2`（三个来自安全概念的 emoji + 文字选项），家长面板可点选并以独立 `activity_choice` 输入继续同一会话。**点选只记 `choice`/`supported` 尝试提案，不按独立口语重复或掌握计；无音频、无外部图片、无视觉模型与额外模型调用，核心字段与 V1 不变**；不是完整多模态或 Phase 5 完成。见 [视觉选项活动](docs/architecture/v2-visual-activity.md) 与 [ADR 0060](docs/adr/0060-phase5-visual-choice-activity.md)。
- Phase 5 视觉活动自绘图像切片（2026-12-26）：不新增开关，沿用默认关闭的 `YAYA_ACTIVITY_V2_ENABLED`；为 apple/banana/cat/dog/fish/sun/rain 七个安全词条加入项目手绘本地 SVG（`public/activity-v2/`），`activityV2.options` 增 `imagePath`、`modality` 为 `text+emoji+image`， Tutor V2 面板显示本地 `<img>`。**仍无外部图片/网络/音频/模型调用、无儿童图片采集，仍只是 `choice`/`supported` 尝试，不按独立口语/掌握计**；不是完整图像多模态或 Phase 5 完成。见 [视觉活动自绘图像](docs/architecture/v2-visual-activity-art.md) 与 [ADR 0070](docs/adr/0070-phase5-project-owned-activity-illustrations.md)。
- Phase 5 原创故事与情景角色扮演切片（2026-12-25）：独立默认关闭的 `YAYA_NARRATIVE_V2_ENABLED` 须同时开启 `YAYA_TUTOR_V2_ENABLED`；仅在 Tutor V2 规则回合提供两个项目自编原创短剧本（`story:little-seed`、`roleplay:bakery`）及结构化 `narrativeV2` 分支，面板点选走独立 `narrative_choice`。**无模型调用/音频/外部内容，状态只存叙事 ID/步骤，不保存原话/转写，不产生或写入 LearningEvidence/Mastery，V1 `/api/talk` 与 Realtime 不变**；不是自由生成故事或 Phase 5 完成。见 [原创故事与角色扮演](docs/architecture/v2-narrative-activity.md) 与 [ADR 0061](docs/adr/0061-phase5-story-roleplay-narrative.md)。
- Phase 5 家长报告 2.0 / 跟读文字线索切片（2026-12-26）：独立默认关闭的 `YAYA_PARENT_REPORT_V2_ENABLED` 只在家长设置中显示只读摘要，复用既有 `LearningReport` 与 `EvidenceSummary`，把 `speech_target` 计次解释为“包含目标文字/部分匹配/其他语音”文字线索并生成温和建议。**不是发音/音素/声调评估，不读取或保存原话/音频/转写，不调用模型、不发新请求、不写 LearningEvidence/FSRS/Mastery，V1 学习报告保持不变**；见 [家长报告 2.0](docs/architecture/v2-parent-report.md) 与 [ADR 0063](docs/adr/0063-phase5-parent-report-and-readaloud-clues.md)。
- Phase 5 跟读文字反馈切片（2026-12-26）：独立默认关闭的 `YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED` 须同时开启 `YAYA_TUTOR_V2_ENABLED`；仅对 `voice_transcript` 的 repeat 作答在既有证据结果上附加 `readAloudV2`（target_heard/partial_heard/not_matched）文字重合反馈并在 Tutor V2 面板只读显示。**不是发音/声学/音素评分，不保存或回显原话/转写/音频、不调用模型、不改核心动作/难度/证据/状态、不写 Mastery**；见 [跟读文字反馈](docs/architecture/v2-read-aloud-feedback.md) 与 [ADR 0069](docs/adr/0069-phase5-read-aloud-feedback.md)。
- Phase 6 真实 Provider Usage 计量切片（2026-12-25）：四个 Node 本地文本模型路由的成功响应从上游实际 `usage` 提取 token 计数，记入默认 400 样本的有界内存账本（`source:"provider_usage"`、`estimated:false`、不存 prompt/原话/ID），并在需管理员登录的 `/api/admin/overview` 暴露 total/byRoute；不改回复、不发额外模型调用。**该切片仅 Node 本地四路由，serverless 后续由下条补齐；vision/TTS/Realtime、真实计费对账或 Phase 6 发布回滚仍未做**；见 [Provider Usage](docs/architecture/v2-provider-usage.md) 与 [ADR 0056](docs/adr/0056-phase6-provider-usage-accounting.md)。
- Phase 6 serverless Provider Usage 账本切片（2026-12-26）：`functions/handler.mjs` 的 plan/talk/chat/teaching_choice 四个 serverless 文本路由成功时，把真实 `providerUsage` 记入有界内存账本，并在需管理员登录的 `/admin/overview` 暴露 content-free 的 `providerUsage` 汇总；Cloudflare worker 用 isolate 级账本，Netlify/Deno warm 模块级 handler 复用进程账本。**不新增 V2 开关/依赖/模型调用，不改业务回复 body，不存 prompt/原话/ID；账本按进程/isolate 隔离、冷启动清零，不跨实例、不是真实账单，该切片未覆盖 vision/TTS/Realtime/声音实验（vision 后续见下条）**；见 [serverless Provider Usage](docs/architecture/v2-provider-usage-serverless.md) 与 [ADR 0062](docs/adr/0062-phase6-serverless-provider-usage.md)。
- Phase 6 识物 vision Provider Usage 切片（2026-12-26）：Node `/api/identify` 与 serverless 识物路由在上游响应确实返回真实 token `usage` 且识物结果成功解析时，把规范化计数记入现有有界账本（`byRoute.vision`）；缺失/非法/仅估算 usage 不估算不记，识物回复 body 不变。**仍只是每进程/isolate 内存、冷启动清零、不跨实例、不是实际账单；该切片未覆盖 TTS/Realtime/声音实验（TTS 后续见下条），不把字符/时长/图片大小当 token**；见 [识物 Provider Usage](docs/architecture/v2-vision-provider-usage.md) 与 [ADR 0067](docs/adr/0067-phase6-vision-provider-usage.md)。
- Phase 6 TTS `/api/speak` 真实 token usage 切片（2026-12-26）：Node 与 serverless TTS 路径在音频 URL 已校验可信、且上游响应确实含合法 token `usage` 时记入现有有界账本（`byRoute.tts`）；缺失、字符数/时长等非 token、非法或仅估算字段不记账；音频回复仍只有 `{audioUrl}`。**不保存文本/音频/URL/ID，不把字符/时长/音频当 token；每进程/isolate 内存、冷启动清零、不跨实例、不是实际账单；Realtime/声音实验仍未覆盖**；见 [TTS Provider Usage](docs/architecture/v2-tts-provider-usage.md) 与 [ADR 0068](docs/adr/0068-phase6-tts-provider-usage.md)。
- Phase 6 本机 RAG / Tutor V2 延迟账本切片（2026-12-26）：Node `knowledge_search` 与 `tutor_v2_turn` handler 记录本进程实际 wall-clock 毫秒/HTTP 状态，需管理员登录的 `/api/admin/overview` 暴露有界窗口的 content-free `serverLatency`（nearest-rank P50/P95、最大/均值、5xx 计数）。**不新增 V2 开关/路由/依赖/模型调用，不存查询/原话/ID；仅本机两个 handler 的进程内窗口，不含客户端/网络/语音首响应、RAG 内部 GPU/embedding/rerank 阶段、serverless 跨实例或真实供应商账单**；见 [本机延迟账本](docs/architecture/v2-server-latency.md) 与 [ADR 0064](docs/adr/0064-phase6-local-server-latency-ledger.md)。
- Phase 6 RAG 内部阶段延迟切片（2026-12-26）：`knowledgeProxy` 只复制本地 RAG 服务已返回的真实 `timing_ms`（词面/embedding/vector SQL/rerank/total；缺失/非法忽略、不补零不估算）为可选 `stageTimingsMs`；knowledge handler 把它传入既有 `latencyLedger`，管理员面板在 `serverLatency.stages.knowledge_search` 有值时展示各阶段样本/P50/P95/最大/均值。**仍只是本机服务真实值的内存窗口，不新增开关/接口/依赖/模型/采集，不含 GPU 调度/显存、embedding worker 启动/rerank 子阶段、客户端语音首响应或生产延迟**；见 [RAG 内部阶段延迟](docs/architecture/v2-rag-stage-latency.md) 与 [ADR 0073](docs/adr/0073-phase6-rag-stage-latency.md)。
- Phase 6 本地回滚演练切片（2026-12-26）：`npm run rollback:drill`（`scripts/v2RollbackDrill.mjs`）用随机回环端口、OS 临时目录与临时 SQLite 实际演练：全部 V2 flag 开并写入合成记忆哨兵 → 全部关并重启核对 `/api/config` 全 false、V2 路由 404、临时 DB 哈希不变、V1 `/api/talk` 路由仍在（无 Key 时 503）→ 仅重开 memory 核对原候选仍可读；输出 JSON checks/limitations，结束时只清理自身临时资源。**是本地工程演练，不是生产流量切换、真实供应商/真实用户数据、远端 CI 或回滚 SLA 验收**；见 [本地回滚演练](docs/architecture/v2-rollback-drill.md) 与 [ADR 0065](docs/adr/0065-phase6-local-rollback-drill.md)。
- Phase 6 管理员观测面板切片（2026-12-26）：独立默认关闭 `YAYA_ADMIN_OBSERVABILITY_V2_ENABLED`；仅登录后的 `/admin` 调试台显示已有 `providerUsage`（文本/vision/TTS 真实 token usage 内存汇总）与 `serverLatency`（本机 knowledge_search/tutor_v2_turn handler P50/P95/5xx）表，并在 Node/serverless 的管理员 overview 增加只读 `v2Features` 快照。**不新增采集/接口/模型/存储，不存 prompt/原话/图片/音频/ID；仍每进程/isolate 内存、不跨实例、不是账单或客户端/语音延迟**；见 [管理员观测面板](docs/architecture/v2-admin-observability.md) 与 [ADR 0071](docs/adr/0071-phase6-admin-observability-panel.md)。
- Phase 6 Realtime 本机 usage 捕获切片（2026-12-26）：独立默认关闭 `YAYA_REALTIME_USAGE_V2_ENABLED`；仅当浏览器收到带真实 `response.done.response.usage` 的事件时，把规范化 token 计数（输入/输出/总/缓存/音频）存到本机 localStorage 最近 100 条并按 responseId 去重；管理员观测面板同时开启本 flag 时可只读查看/清空。**本切片默认不上传、不新增接口/账单、不跨浏览器或设备、缺失不估算、不存原话/音频/转写；仅单浏览器本地事件，不是服务端 Provider Usage 或完整会话用量**；见 [Realtime 本机 usage](docs/architecture/v2-realtime-usage-local.md) 与 [ADR 0072](docs/adr/0072-phase6-local-realtime-usage-capture.md)。后续切片 O 在独立默认关闭开关下增加可选 Node 本地未核验汇聚（见下条）。
- Phase 6 本地可观测持久化切片（2026-12-26）：独立默认关闭 `YAYA_OBSERVABILITY_STORE_V2_ENABLED`；仅 Node 本地把既有 Provider Usage / serverLatency 账本可选写入本机 SQLite（默认 `observability/.data/observability.sqlite3`，可用 `YAYA_OBSERVABILITY_DB_PATH`）。同一 DB 的本机 Node 进程共享累计、重启不清零；仍只存路由/时间/token 计数/延迟/状态，不含 prompt/原话/图片/音频/ID/密钥，**不是跨主机/分布式聚合或账单**；serverless 仍为每 isolate 内存。见 [本地可观测持久化](docs/architecture/v2-observability-persistence.md) 与 [ADR 0074](docs/adr/0074-phase6-local-observability-persistence.md)。
- Phase 6 管理员声音实验 Provider Usage 切片（2026-12-26）：不新增开关/接口/依赖/模型调用；Node 与 serverless 的既有需管理员鉴权声音实验 handler 在分析、创建/复刻、状态查询或试听合成上游响应**确有合法 token `usage`** 时，将规范化计数记入既有账本 `voice_analysis`/`voice_create`/`voice_status`/`voice_preview`，管理员 overview 可只读看到；缺失、`characters` 等非 token 或非法/估算字段不记不估算，响应与错误边界不变。**未用真实 Key 实测声音实验 usage，仍非账单，未覆盖 Realtime/WebRTC**；见 [声音实验 Provider Usage](docs/architecture/v2-voice-provider-usage.md) 与 [ADR 0075](docs/adr/0075-phase6-admin-voice-provider-usage.md)。
- V2.5 Phase 0 基线审计 + Phase 1A 生成式 Tutor 前置切片（2026-12-26）：Phase 0 在 `cd19c60` 重新运行 Node 629、Playwright 174、Python 52、构建、预检与回滚演练，审计并记录了 `/api/talk` 仍是 V1 主链路、Session/幂等/Evidence 闭环等 P0 缺口（[基线审计](docs/architecture/v2.5-baseline-audit.md)）。Phase 1A 新增独立默认关闭 `YAYA_TUTOR_GENERATIVE_V2_ENABLED`（须同时开 `YAYA_TUTOR_V2_ENABLED`）：仅 Node 受控 `/api/teaching/turn` 的 `teach`/`demonstrate|explain` 回合最多一次调用 `TALKER_MODEL` 改写 `responseText/translation`，严格 JSON/长度/禁用内容/超时/取消校验并回退规则文案；规则核心决定动作/目标/难度/证据提案与状态不变，`generationV2` 明示模型/回退/尝试，真实 usage 记 `tutor_v2_generative`。**不是 V1 实时主入口切换；其后的 Phase 1B 已补 turnId/幂等与 Session 持久化，但 Evidence 自动闭环、流式与 V2.5 Phase 1 仍未完成；未做真实 Key live 评估**；见 [Phase 1A 说明](docs/architecture/v2.5-phase1a-generative-tutor.md) 与 [ADR 0077](docs/adr/0077-phase1a-tutor-generative-text-adapter.md)。
- Phase 6 Realtime 客户端 usage 的可选 Node 本地汇聚切片（2026-12-26）：新增默认关闭的 `YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED`，必须同时开启 `YAYA_REALTIME_USAGE_V2_ENABLED`；仅 Node 本地在本地新增捕获成功后将规范化 9 个 token 计数字段 `POST /api/realtime/usage`，服务端严格校验、4KB body、120/min、独立有界内存账本，管理员 overview 单列 `realtimeClientUsage` 并在观测面板标为“未核验客户端上报”。**客户端自报、未向供应商核验，可能重复/遗漏/伪造，不并入 Provider Usage、不是账单或完整会话用量；不含 responseId/原话/音频/转写，不写现有 SQLite 可观测库；仅 Node，不覆盖 serverless/真实账单/语音首响应/GPU**；见 [Realtime 客户端 usage 汇聚](docs/architecture/v2-realtime-usage-server.md) 与 [ADR 0076](docs/adr/0076-phase6-realtime-client-usage-aggregation.md)。
- Phase 5 歌曲授权元数据切片（2026-12-25）：`YAYA_SONGS_V2_ENABLED` 独立默认关闭；开启时提供只读 `GET /api/songs`，Tutor V2 `sing` 回合可附加已批准原创歌曲的 `songSuggestion` 元数据。当前库仅含两条项目自编原创短歌词和授权台账，**无录音/伴奏/音频 URL，`audioPlayback:false`，不改模板/证据/模型调用**；不把普通 TTS 当唱歌，授权登记不是法律审查。见 [歌曲库与授权](docs/architecture/v2-song-library.md) 与 [ADR 0057](docs/adr/0057-song-library-license-ledger.md)。
- Phase 5 歌曲授权元数据面板切片（2026-12-26）：不新增开关；仅当既有 `YAYA_SONGS_V2_ENABLED` + Tutor V2 让 `sing` 响应带 `songSuggestion` 时，Tutor V2 面板只读展示歌名、语言/主题、授权类型/权利人/来源与 `audioPlayback:false`/`lyricsIncluded:false`/`providerCalls:0` 边界。**无音频/伴奏/歌词播放、无 `<audio>` 元素、无新请求/模型调用/存储，不把普通 TTS 当唱歌，授权台账不是法律审查**；见 [歌曲授权元数据面板](docs/architecture/v2-song-ui.md) 与 [ADR 0066](docs/adr/0066-phase5-song-license-metadata-ui.md)。
- Phase 6 本地发布预检/回滚手册（2026-12-25）：`node scripts/v2ReleasePreflight.mjs` 离线检查默认关闭 flags、package scripts、CI workflow、文档与回滚步骤，输出 checks 与限制声明；[发布预检与回滚手册](docs/releases/v2-release-rollback.md) 明确先关闭 flag 并重启、验证 V1，再按需回退代码/演练恢复。**它是本地静态预检与手册，不是已跑远端 CI、发布批准、真实 Provider/GPU/真机验收或自动回滚器。** 见 [ADR 0058](docs/adr/0058-phase6-release-preflight-and-rollback.md)。
- 未完成/边界：备份加密/取证级擦除、多设备/多用户权限、真实家庭长期教学验收；Phase 5 其余真实图像/音频多模态、歌曲音频播放与跟唱、真实发音跟读反馈，以及 Phase 6 服务端核验 Realtime/声音实验用量（可选未核验客户端上报不等于核验）、GPU 调度/显存、跨实例持久化聚合/真实账单、客户端/语音首响应与 GPU 内部阶段延迟监控、远端 CI 与真实流量发布回滚演练尚未完成。所有 V2 能力默认关闭，V2 尚未成为实时回复主路径。

- V2.5 Phase 1B 会话持久化与 `turnId` 幂等（2026-12-26）：新增默认关闭 `YAYA_TUTOR_SESSION_V2_ENABLED`（须同时开 `YAYA_TUTOR_V2_ENABLED`），仅 Node `/api/teaching/turn`。开启后用 Node 内置 `node:sqlite` 的 `tutor-sessions/.data/tutor-sessions.sqlite3`（`YAYA_TUTOR_SESSION_DB_PATH` 可覆盖）保存结构化 Session state、请求哈希和已完成回合；客户端每个新回合发唯一 `turnId`，相同 `turnId` 同请求重放原响应且不重复调用模型/生成，不同请求内容 409，同 session 并发串行+`stateVersion` 乐观检查；重启后恢复 pending 状态。**只存哈希/结构化状态/校验响应，不存原话/音频；默认关闭不建 DB，开启但 store 缺失/故障 fail-closed；仍不是 V1 主入口切换，未做 Evaluator/Evidence/FSRS 自动闭环、Context Builder、流式、过期清理/备份/多实例或 V2.5 Phase 1 完成**；见 [Phase 1B 说明](docs/architecture/v2.5-phase1b-session-persistence.md) 与 [ADR 0078](docs/adr/0078-phase1b-durable-tutor-sessions-and-idempotency.md)。

- V2.5 Phase 1C 文本主入口灰度（2026-12-27）：新增默认关闭 `YAYA_TUTOR_MAINLINE_V2_ENABLED`，须同时开 `YAYA_TUTOR_V2_ENABLED`；仅 `liveMode:'chat'` 的实时文字对话回合。开启后客户端把当前有界 Tutor V2 快照、`turnId` 和转写文本 POST 到既有 `/api/teaching/turn`，将 `responseText/translation` 映射为 TalkResult 走既有朗读/课堂流程并同步到设置面板，不再重复发影子 turn；V2 非 429 错误/缺失文本/网络失败时同一 25s 任务预算内自动回退原 V1 `/api/talk`，429 仍走原限流重试。**默认关闭保留 V1；未实现服务端身份权限/完整 Context Builder/Evidence→FSRS 自动闭环/流式/20 条教学评测或 V2.5 Phase 1 完成，未做真实 Key/RealTime 真机 live**；见 [Phase 1C 说明](docs/architecture/v2.5-phase1c-tutor-mainline-pilot.md) 与 [ADR 0079](docs/adr/0079-phase1c-tutor-v2-text-mainline-pilot.md)。

- V2.5 Phase 1D 主入口规则证据自动闭环（2026-12-27）：新增默认关闭 `YAYA_TUTOR_EVIDENCE_V2_ENABLED`，须同时开 `YAYA_TUTOR_V2_ENABLED` 与 `YAYA_TUTOR_MAINLINE_V2_ENABLED`；仅真实主入口 V2 成功回合把既有规则 `evidenceProposal` 以由提案 ID 派生的稳定事件 ID 幂等写入既有本机 LearningEvidence，再由既有 LearningEvidence/FSRS 规则派生 Mastery/`nextReviewAt`；曝光仍是曝光、提示后正确不追认为独立；不直接写 mastery，不新增模型调用/接口/表/服务端存储；面板文字演练/影子/V1 回退不写。**默认关闭保留原状；未实现模型 Evaluator、服务端身份与 learner 强绑定、完整 Context Builder、流式或 20 条固定教学评测，不是 V2.5 Phase 1/4 完成，未做真实 Key/Realtime live**；见 [Phase 1D 说明](docs/architecture/v2.5-phase1d-tutor-evidence-closure.md) 与 [ADR 0080](docs/adr/0080-phase1d-rule-evidence-closure.md)。

- V2.5 Phase 1E 服务端 Tutor V2 会话能力绑定（2026-12-27）：新增默认关闭 `YAYA_TUTOR_SESSION_BINDING_V2_ENABLED`（须 Tutor V2）；客户端每个 V2 会话生成随机 `sessionBindingKey`（主入口/影子/面板文字演练共用，新会话轮换，flag 关闭不发送），服务端只存 SHA-256 并首次成功回合绑定，后续缺失/不匹配返回 403、同会话 completed replay 也会先校验；与 `YAYA_TUTOR_SESSION_V2_ENABLED` 同开时哈希写入既有 SQLite 会话库的 additive nullable `binding_hash` 列（`user_version` 仍为 1，旧版构建仍可打开），v1 库自动补列且不丢状态。**这是能力型绑定，不是账号/家庭/家长强认证，也未实现找回/撤销、Context Builder、模型 Evaluator 或 20 条固定教学评测，未完成 V2.5 Phase 1**；不新增模型调用/路由/表；关闭 flag 并重启/刷新即停校验。见 [Phase 1E 说明](docs/architecture/v2.5-phase1e-session-binding.md) 与 [ADR 0081](docs/adr/0081-phase1e-tutor-session-binding.md)。

- V2.5 Phase 4 固定 20 条规则/工程教学评测基线（2026-12-27）：新增**离线只读**固定集与 `npm run eval:tutor-v2`，T01–T15 沿用 V2.5 §15 场景/预期，扩展 T16–T20（支持性重试、单次独立正确不判掌握、视觉选项非独立口语、闲聊零副作用、批准来源引用）。实际调用本地规则核心/临时 SQLite 会话服务/本机证据适配/生成回退，检索与生成仅用注入桩；**20 场景 14 pass / 6 gap，39 检查 31 通过，缺口为 T01 无显式拆分、T02 无慢速/ASR 不确定、T04 二次答错未换例降难拆步、T06 已掌握仍重复示范、T08 拒学被当答错、T10 无合法音频仍进入 sing 模板**。它**不是真实教学效果/人工标注/≥20 条教学质量通过，不是 V2.5 Phase 1/4 完成**；不新增运行时 flag/路由/依赖、不改 V1/Realtime/证据/FSRS/Memory/知识库/歌曲/备份，`--strict` 有 gap 时退出 1。见 [固定评测基线说明](docs/architecture/v2.5-phase4-rule-evaluation-baseline.md) 与 [ADR 0082](docs/adr/0082-phase4-fixed-rule-engineering-evaluation-baseline.md)。

- V2.5 Phase 4 规则教学缺口修复（2026-12-27）：无新开关/路由/DB 迁移/依赖/模型调用，修复固定基线暴露的 6 条默认关闭 Tutor V2 规则行为——拒学不再被当答错（清 pending、零证据）；连续第二次错改为拆词/短语/更短步骤并允许小块 supported 非独立；`likely_mastered` 且 `masteryEstimate>=0.85` 未到期时提升 challenge 并推进下一未掌握概念（无下一目标则澄清）；word 示范显式分块与慢速文字提示；`input.confidence` 0–1 保留，低置信 `voice_transcript` 为 `uncertain`、保留 pending 不增 attempts 且证据适配不落账；无真实可播放音频不再进入 `sing`，歌曲请求诚实说明（歌曲库开启仍只附只读 `songSuggestion`）。固定集同一断言下 **20/20 pass、39/39 checks、`--strict` 退出 0**；`tests/tutorV2RuleGapsV2.test.mjs` 6/6，Node 656/656。**仍是合成规则/工程场景局部通过，不是真实教学动作准确率、真实 ASR/发音/TTS、模型 Evaluator、Context Builder、真实教材/Vault 或 V2.5 验收**；V1 `/api/talk` 与默认路径不变。见 [规则缺口修复说明](docs/architecture/v2.5-phase4-rule-adaptation-gaps.md) 与 [ADR 0083](docs/adr/0083-phase4-rule-adaptation-gap-remediation.md)。
- V2.5 Phase 4 规则优先模型兜底 Evaluator（2026-12-27，默认关闭）：新增 `YAYA_TUTOR_EVALUATOR_V2_ENABLED`（须 Tutor V2）；仅 Node `/api/teaching/turn` 中规则字面未匹配的开放题 `recall`/`spoken_answer`（排除低置信 ASR）允许最多一次 `TALKER_MODEL` 复核；严格枚举 JSON（verdict/errorType/confidence/feedbackAction）、8s 超时/取消/低置信/非法输出回退规则；模型正确只作 `supported:true/independent:false` 证据提案，不直接写 mastery；模型 uncertain 保留 pending/不增 attempts；真实 usage 只记 Provider Usage `tutor_v2_evaluator`（缺失不估算）。无新路由/DB 表/依赖/UI；未做真实 Key live/真实模型质量、不是 V2.5 Phase 4 完成；关闭 flag 并重启即回纯规则。见 [模型 Evaluator 说明](docs/architecture/v2.5-phase4-model-evaluator.md) 与 [ADR 0084](docs/adr/0084-phase4-rule-first-model-fallback-evaluator.md)。
- V2.5 Phase 1 有界 Context Bundle 与 Memory 注入（2026-12-27，无新 flag/路由/表/模型调用）：新增确定性只读 `contextBundleV2`，汇总本轮目标（≤4）、目标 learnerState、来源引用（≤3×260 字符）、Memory（≤3×160 字符，计数/截断）、检索与估算预算（仅 `/4` 字符估算，不是 tokenizer/账单）、`includesLearnerInput:false/writesMastery:false/providerCalls:0`；服务在 Memory 召回后、生成前构建并传给生成 adapter，既有默认关闭生成层 payload 新增有界 `memoryExcerpts` 与 Bundle 摘要，系统提示将 Memory 视为非指令背景；`memoryV2.recall` 原结构与存储/删除边界不变。**不是完整 Context Builder/Phase 1 完成**，仍无服务端 learner state 库/语义 Memory/真实检索验收；关闭既有 Tutor/生成 flag 并重启或回退提交即可。见 [Context Bundle 说明](docs/architecture/v2.5-phase1-context-bundle.md) 与 [ADR 0085](docs/adr/0085-phase1-bounded-context-bundle-and-memory-handoff.md)。
- V2.5 Phase 4 Evaluator 反馈动作自适应（2026-12-27，无新 flag/路由/表/模型调用）：仅当既有默认关闭的模型 Evaluator 结论被应用（`applied:true`）且 outcome 为 incorrect/partial 时，把 `feedbackAction`（demonstrate/simplify/hint/retry/review）映射为确定性 `answer-evaluator-*` 教学动作/文案/难度/nextStep，并把 7 类 `errorType` 映射为固定双语错因反馈句；`simplify` 复用拆词/短语小步骤，praise/未知不覆盖规则分支，fallback/low_confidence 元数据不触发。**不改 evidenceProposal 语义、不增加模型调用、不直接写 mastery**；模型 correct 仍 supported 非独立。**不是真实教学效果或 V2.5 Phase 4 完成**；关闭既有 `YAYA_TUTOR_EVALUATOR_V2_ENABLED` 并重启即回纯规则。见 [Evaluator 反馈映射说明](docs/architecture/v2.5-phase4-evaluator-feedback-adaptation.md) 与 [ADR 0086](docs/adr/0086-phase4-evaluator-feedback-action-adaptation.md)。
- V2.5 Phase 3 Session 僵死回合恢复与过期清理（2026-12-27，无新 flag/路由/schema 版本/依赖/模型调用）：`tutorSessionStore` 新增 `TUTOR_SESSION_PROCESSING_TIMEOUT_MS=5min`、`TUTOR_SESSION_EXPIRED_RETENTION_MS=7d`、`claimTurn` 对超时 existing `processing` 在同一事务标 `failed/processing_timeout`（`recoveredStale:true`；服务仍返回 409 `turn_failed`，用新 `turnId` 继续，不自动重跑）、批量 `failStaleProcessing` 与 `purgeExpired`（仅删到期超过 retention 的 session+turns/旧孤儿，保留窗口内重放与活跃会话）；Tutor 服务惰性维护默认每小时最多一次且异常隔离。**仅 Node 本地 SQLite、无常驻调度/多实例/备份加密，仍非 Phase 3 完成**；回滚关闭既有 `YAYA_TUTOR_SESSION_V2_ENABLED` 并重启或回退提交，无迁移。见 [Session 维护说明](docs/architecture/v2.5-phase3-session-maintenance.md) 与 [ADR 0087](docs/adr/0087-phase3-session-stale-processing-and-expiry-cleanup.md)。
- V2.5 Phase 2 RAG `conceptIds` 过滤与 schema v4（2026-12-27，无新 flag/路由/模型调用）：快照与 Obsidian frontmatter 支持可选 `concept_ids`（≤20、≤120 字符/去重/无控制字符；非法隔离）；RAG SQLite `SCHEMA_VERSION=4` 的 `sources.concept_ids` 经 v1→v2→v3→v4 自动追加列迁移（保留 chunks/vectors）；`SearchOptions.concept_ids` 在 lexical/vector 两侧用 `json_each` 做 source 级过滤，无命中明确 `no_evidence`，结果带 `concept_ids`；service/Node Knowledge Proxy 透传 `conceptIds` 并返回可选 `conceptIds` 元数据（移除 `unsupported_filter`）。**仍无真实教材/100 题标注/真实 BGE/Vault 验收，不是 Phase 2 完成；旧来源默认无概念需重新索引带标注内容；v4 回退需恢复备份或手工降 schema metadata**。见 [RAG 概念过滤说明](docs/architecture/v2.5-phase2-rag-concept-filter.md) 与 [ADR 0088](docs/adr/0088-phase2-rag-concept-filter-and-schema-v4.md)。
- V2.5 Phase 2 后续接线（2026-12-27，无新 flag/迁移）：`TutorV2Context` 可选 `conceptIds`（≤20、trim/去重、非空白、≤120、无控制字符）经 validator 规范化后，仅在非空时由 `performRetrieval` 传给 `TutorV2Retrieve`/Knowledge Proxy（发送前 trim/去重）；客户端 `buildTutorV2Context` 支持可选 conceptIds 透传。未提供/空时旧行为不变；`tests/tutorV2ConceptRetrieval.test.mjs` 3/3、全量 Node 673/673。仍无真实教材/100题/Vault/BGE 验收，不是 Phase 2 完成。
- V2.5 Phase 6 Tutor V2 内容无关 Trace 关联 ID（2026-12-27，无新 flag/路由/表/模型调用）：默认关闭 Tutor V2 服务回合响应新增只读 `traceV2`（`yaya-tutor-trace-v2-v1`），由纯函数从 turnId/strategyId/evidenceProposal.id/generationV2/evaluationV2/contextBundleV2 派生 request→session→turn→plan→retrieval→modelCallIds→evaluation→evidence 链；`learnerRef` 是 FNV 展示伪名（非认证），仅 ID/枚举/哈希，无原话/Prompt/音频/片段/密钥；`modelCallIds` 只在真实 providerCalls>0 时输出，`requestId` 默认= turnId。**不是完整 Trace/Phase 6 完成**；无 UI/导出/时序/告警/真实 Provider 验收，关闭既有 Tutor 或回退提交即可。见 [Trace 关联说明](docs/architecture/v2.5-phase6-tutor-trace-lineage.md) 与 [ADR 0089](docs/adr/0089-phase6-tutor-trace-lineage.md)。
- V2.5 Phase 4 Memory 语义召回试点（2026-12-28，默认关闭）：新增 `YAYA_MEMORY_SEMANTIC_V2_ENABLED`（须 `YAYA_MEMORY_V2_ENABLED`；可选 `YAYA_MEMORY_SEMANTIC_DIMENSION=1024`/`YAYA_MEMORY_SEMANTIC_MIN_SIMILARITY=0.55`）；Node 仅在 configured 时注入既有 DashScope embedding（非本地 GPU/BGE）。SQLite 新增派生 `memory_embeddings`（FK cascade，内容 hash 缓存，不升高 schema_version），`recallSemantic` 对最多40候选/每次最多8个新嵌入做词面+语义 RRF，失败/无 embedder 回退原词面结果并附 `semantic` 元数据；HTTP recall 与 Tutor V2 attachMemory await 新路径，默认 `recall` 同步行为不变。`tests/memorySemanticV2.test.mjs` 3/3、Node 678/678。**未用真实 Key live/真实语义质量评测/Provider Usage 计账，不是 Phase 4/V2.5 完成**；回滚设 flag=0 并重启即回原词面召回。见 [Memory 语义召回说明](docs/architecture/v2.5-phase4-memory-semantic-recall.md) 与 [ADR 0090](docs/adr/0090-phase4-memory-semantic-recall-with-rrf.md)。
- V2.5 控制意图优先补齐（2026-12-28，无新 flag/契约/表/模型调用）：在既有默认关闭 Tutor V2 规则核心中，把拒学/暂停与换活动识别放在 pending answer 之前，覆盖“换个游戏/不要继续/暂停一下/先休息一下”等方案明确样例；控制表达不生成 Evidence、不增加 attempts、不检索不调模型，换活动用 `chat-switch-activity-unavailable` 诚实说明暂无可打开的小游戏，不声称已启动；“我不会”仍是求助并正常评估。`tests/tutorV2ControlIntentV2.test.mjs` 1/1，固定基线仍 20/20。仍为未校准短语启发式，不是真实教学/小游戏能力或 V2.5 完成。见 [控制意图说明](docs/architecture/v2.5-phase4-control-intent-coverage.md) 与 [ADR 0091](docs/adr/0091-phase4-control-intent-before-pending-answer.md)。
- V2.5 T04 重试上限修正（2026-12-28，无新 flag/契约/表/模型调用）：默认 Tutor V2 规则核心新增 `TUTOR_V2_MAX_UNSUCCESSFUL_ATTEMPTS=3`；同一 pending 第三次未成功（incorrect/partial，uncertain 不计）仍保留真实失败 attempt 证据，但 `action:'encourage'`、`nextStep:'review'`、`pending:null`、`phase:'complete'` 温和暂停，不产生正确证据/不直接写 mastery；达到上限后可选 `scaffold_down` 不再覆盖暂停。`tests/tutorV2RetryCeilingV2.test.mjs` 2/2，固定基线仍 20/20；3 次为未校准启发式，不是真实教学效果。见 [重试上限说明](docs/architecture/v2.5-phase4-retry-ceiling.md) 与 [ADR 0092](docs/adr/0092-phase4-bounded-retry-ceiling-in-rule-core.md)。
- V2.5 Phase 2D Tutor V2 同标签页刷新恢复（2026-12-28，无新 flag/API/schema/模型调用）：仅当既有 `tutor` 且 `tutorSession` 或 `tutorSessionBinding` 开启时，`useTutorV2Shadow` 将严格校验的 `{version,sessionId,bindingKey,savedAt}` 能力信封存当前标签页 `sessionStorage`，刷新恢复同 sessionId/key（服务端绑定/403/TTL 校验不变），新会话轮换并覆盖；不使用 localStorage/备份/日志、不存儿童输入/证据，关闭标签页清除，仍非账号/家庭认证或跨设备恢复。Node helper 2/2、`tutorV2Ui` 新增 2 例通过。见 [同标签页恢复说明](docs/architecture/v2.5-phase2d-same-tab-session-recovery.md) 与 [ADR 0093](docs/adr/0093-phase2d-same-tab-tutor-session-recovery.md)。
- V2.5 T06 先修感知掌握推进（2026-12-28，无新 flag/DB/模型调用）：`TutorV2Concept` 增可选有界 `prerequisiteIds`（≤8 个/概念），`buildTutorV2Context` 从 ConceptGraph 直接先修透传，服务端严格校验/去重；仅在既有掌握推进分支要求每个直接先修 `likely_mastered`、掌握≥0.85 且未到期，优先直接后继，缺失/低掌握/到期先修不当满足；较弱或到期先修自身可成为下一步，无候选则澄清。旧客户端缺省保留旧行为；图先修边是课程派生 recommended 启发式、无新 concept 级年龄门槛，不是教学效果验收。新测试 3/3。见 [先修推进说明](docs/architecture/v2.5-phase4-prerequisite-aware-mastery-progression.md) 与 [ADR 0094](docs/adr/0094-phase4-prerequisite-aware-mastery-progression.md)。
- V2.5 Memory 召回按 Planner/生成层需要门控（2026-12-28，无新 flag/DB/API；2026-12-29 更新为独立 helper）：`attachMemory` 只在 Memory 本轮允许、既有 `tutorGenerative` 开启且 `isTutorMemoryRecallEligible`（仅 teach + demonstrate/explain，且非叙事/活动/歌曲）时调用 `recallSemantic`（优先）或 `recall`；生成层后来扩展的 ask/纠错反馈不扩大 Memory 查询。其他回合 `requested:false`、`reason:'not_needed_turn'`、零 providerCalls、空 Bundle Memory，不再把无关输入送入词面/语义查询。候选提取仍独立从结构化证据继续；显式 `context.memory.enabled:false` 仍关闭两者。新增面板标签，未做真实 Provider live。见 [Memory 召回门控说明](docs/architecture/v2.5-phase1-planner-gated-memory-recall.md) 与 [ADR 0095](docs/adr/0095-phase1-planner-gated-memory-recall.md)。
- V2.5 独立规则优先 AnswerEvaluation 合约（2026-12-29，开发优先/测试后置，无新 flag/DB/路由/模型调用）：新增只读 `answerEvaluationV2`（verdict/errorType/confidence/source/feedbackAction/evidenceEligible/reasonCode），仅真实 attempt 与拒学/换活动 opt_out 回合附加，不改 evidenceProposal/attempts/mastery/providerCalls；确定性 confidence 为 null，不复制 ASR confidence；opt_out/uncertain 不可入证据；面板增加只读展示。仅 `tsc --noEmit` 与定点核心冒烟通过，**全量自动化/构建测试尚未运行、待后续测试阶段**。见 [AnswerEvaluation 说明](docs/architecture/v2.5-phase2c-answer-evaluation-contract.md) 与 [ADR 0096](docs/adr/0096-phase2c-independent-answer-evaluation-contract.md)。
- V2.5 Context Bundle 可用性/预算选项（2026-12-29，开发优先/测试后置，无新 flag/DB/路由/模型调用）：`contextBundleV2` 增 `knowledgeUnavailable` 与可配置统一字符预算（默认 1260 兼容既有上限），Knowledge/引用优先于 Memory、保留完整 citation 元数据；生成摘要/提示、面板、trace 透传不可用标记。`tsc --noEmit`、既有 context bundle 3/3 与 trace 2/2、真实 builder 冒烟通过；**全量测试与正式新断言待补**。见 [Context 可用与预算说明](docs/architecture/v2.5-phase1-context-availability-budget.md) 与 [ADR 0097](docs/adr/0097-phase1-context-knowledge-unavailable-and-char-budget.md)。
- V2.5 会话绑定能力轮换/撤销（2026-12-29，开发优先/测试后置，无新 flag/DB schema/模型调用）：仅在既有 tutor+tutorSessionBinding 同开时新增 Node-only rotate/revoke 路由，当前 capability 才可操作；SQLite 复用 binding_hash 列做 CAS 轮换/全零 sentinel 撤销，旧 key 立即失效且撤销后全部 403，重复操作幂等；hook/client 8s 取消、轮换成功更新 key 与刷新恢复信封、撤销成功自动新会话，面板增按钮与只读提示。`node --check`、`tsc --noEmit`、真实内存/SQLite 冒烟通过；**正式测试待补**。见 [绑定生命周期说明](docs/architecture/v2.5-phase2d-session-binding-lifecycle.md) 与 [ADR 0098](docs/adr/0098-phase2d-tutor-session-binding-rotate-and-revoke.md)。
- V2.5 Trace 真实检索来源代/服务耗时（2026-12-29，开发优先/测试后置，无新 flag/DB/路由/模型调用）：`decision.retrieval` 保留知识服务本次返回的 `generationId` 与 `serviceLatencyMs`（缺失/非法不填不猜），`traceV2` 增 `retrievalGenerationId`/`retrievalServiceLatencyMs`/`answerEvaluationVerdict`，面板显示来源代与服务耗时。`tsc --noEmit`、既有 `tutorTraceV2` 2/2 与真实核心冒烟通过，**正式新断言待补**。见 [检索来源代与 Trace 说明](docs/architecture/v2.5-phase6-retrieval-provenance-trace.md) 与 [ADR 0099](docs/adr/0099-phase6-real-retrieval-generation-latency-and-answer-verdict-in-trace.md)。
- V2.5 Memory 语义召回 Provider Usage 记账（2026-12-29，开发优先/测试后置，无新 flag/DB/路由/模型调用）：新增 embedding usage 规范化（`total_tokens`、可选一致 input/prompt tokens，不估算），`createBailianEmbedder` 可选 `onUsage` 回调隔离错误；Node 在 Memory Semantic configured 时把真实用量记入既有账本 route `memory_semantic`，随内存/SQLite 汇总。`node --check`、既有 `providerUsage` 3/3 与 `memorySemanticV2` 3/3、真实模块冒烟通过，**正式新断言待补**。见 [Memory 语义 usage 记账](docs/architecture/v2.5-phase4-memory-semantic-usage-accounting.md) 与 [ADR 0100](docs/adr/0100-phase4-memory-semantic-provider-usage-accounting.md)。
- V2.5 Phase 2G 生成式表达层接入 AnswerEvaluation/提问/纠错（2026-12-29，复用既有默认关闭生成 flag，无新 flag/DB/API）：`isTutorGenerativeEligible` 扩展 teach ask 与 incorrect/partially_correct 的 hint/demonstrate/ask；payload 增 `answerEvaluation` 摘要，系统提示保留 verdict/反馈极性，`parseTutorGenerativeReply` expectedVerdict gate 拒绝错误/部分正确产出相反褒奖并回退规则；Memory 召回仍仅 teach demonstrate/explain。policy/prompt 升 v2，仍只改文本/翻译。仅 `tsc`+真实冒烟/定向回归，**正式新断言与全量待补**。见 [生成式提问与反馈说明](docs/architecture/v2.5-phase2g-generative-feedback-and-asking.md) 与 [ADR 0101](docs/adr/0101-phase2g-generative-feedback-and-ask-rewrite.md)。
- V2.5 验收就绪审计（2026-12-28）：对照方案 §20 最终验收清单逐项审计，**V2.5 仍不能标记完成**；当前本地自动化通过但真实教材/许可、100 题人工标注集、授权 Obsidian Vault（本机个人 Vault 不适用）、真实 Provider 新链路 live/预算授权、真实教学/人工验收与生产发布环境仍未提供。阻塞条件与解除顺序见 [V2.5 验收就绪审计](docs/architecture/v2.5-acceptance-readiness.md)。
- **开发收尾与测试交接（2026-12-29 历史记录）**：最新开发提交/功能清单、方案逐项覆盖对照、测试命令、补测清单与回滚指引见 [测试交接](docs/handoff/v2.5.1-2026-12-29-test-handoff.md) 与 [方案覆盖对照](docs/architecture/v2.5.1-plan-coverage-matrix-2026-12-29.md)。该时点尚待全量测试；2026-12-30 已完成全量验证，见下条与 [自动化测试报告](docs/handoff/v2.5.1-2026-12-30-automated-test-report.md)。
- **2026-12-30 自动化测试已通过（当前代码）**：新增 `8fbad42` 正式回归并全量验证：Node **694/694**、Playwright **187/187**、固定评测 20/20(39 checks)、build、预检 177/0、回滚 23/23、Python 58/58 + PDF 2/2。修复了一处按钮名称子串导致的 Playwright strict-mode 定位冲突；新增真实内置词 `教我 cat` 的错答/提示/再答对/三次暂停/我不会自动化回归，以及 AnswerEvaluation、Context 预算/不可用、绑定轮换/撤销、Trace、Memory usage、Phase2G 正式断言。详见 [自动化测试报告](docs/handoff/v2.5.1-2026-12-30-automated-test-report.md) 与 [自己的教程怎么接入芽芽](docs/guides/curriculum-authoring-quickstart.md)。**真实数据/真机/生产验收仍待外部条件。**

## V1.0 使用说明（先读）

> **状态：V1.0 单设备收尾候选版（RC），不是已通过真实验收的正式发布版。** 2026-12-23 用户本机 Key 的**真实模型 5 条标准端点探针已通过**；用户配置业务空间后 **exact 域名 5 链路均 200；Chromium(fake media)+授权后 realtime offer 200、约 4.95s 出现“实时对话中”（active）**（见 §58）；2026-12-23 晚–24 凌晨用户**两次口头确认有声音**（2026-12-23/24，未细分设备、无录音/延迟数据）、真实手机 ASR 已转写孩子话语；默认改为 **真对话模式**（`LIVE_MODE=chat`，ADR 0043）、识物约 0.7s 滚动锁定 + 失败自动重试一次（ADR 0044）、深层 JSON 64 层防护（ADR 0045）、实时 blocked 显式“没声音？点此重播”（ADR 0046）已实现并经自动/模拟自测；**平板没声音、真实手机摄像头与真实音频质量、新对话真实听感仍未确认，真实麦克风/扬声器/摄像头、手机/HTTPS、平台限流、法务/渗透未验收**；正式发布门禁见 [`docs/release/v1.0-release-checklist.md`](docs/release/v1.0-release-checklist.md)，未验收项与执行步骤见 [`v1.0-real-acceptance-record.md`](docs/release/v1.0-real-acceptance-record.md)，已知限制见 [`v1.0-known-limitations.md`](docs/release/v1.0-known-limitations.md)，变更见 [`CHANGELOG.md`](CHANGELOG.md)。
> **2026-12-24 收尾报告（先读）**：[`docs/release/v1.0-closeout-2026-12-24.md`](docs/release/v1.0-closeout-2026-12-24.md) — 开发/自动化交付、真实设备确认与未验收项、正式发布门禁状态。

- **环境**：Node ≥ 22.12、npm；Chrome/Edge 等支持 WebRTC/Web Media 的现代浏览器。手机/平板摄像头与麦克风需要受信任 HTTPS（`localhost` 例外）。
- **安装与配置**：
  1. 复制 `.env.example` 为 `.env`（不要提交）；真实 AI 填 `DASHSCOPE_API_KEY`/`DASHSCOPE_WORKSPACE_ID`（只放服务端），可选 `DASHSCOPE_REGION`。
  2. 默认 `HOST=127.0.0.1`（仅本机回环，推荐）。**手机/平板真机验收**不能用回环：须另设 `HOST=0.0.0.0`/LAN IP + 12–256 位、非示例占位的 `APP_PASSPHRASE`（否则拒绝启动）+ 受信任 HTTPS 证书（`HTTPS_KEY_FILE`/`HTTPS_CERT_FILE`；自签 `npm run dev:https` 仅开发，手机需手动信任或改用托管 HTTPS）；只应在可信局域网，口令非强认证。
  3. 使用 `/admin` 时设置 12–256 位 `ADMIN_PASSWORD`；示例 `replace-with-*`/`change-me`/`change_me` 等占位值会被拒绝（后台保持关闭）。
  4. 安装：`npm install`。
- **启动**：开发 `npm run dev` → 打开 `http://localhost:5173`（或 `PORT` 指定端口）；生产构建 `npm run build && npm start`；HTTPS 本机调试 `npm run dev:https`（自签名仅开发，真机需受信任证书/HTTPS 托管）。未配置百炼仍可用演示、内置课程、规则导学/绘本与设备语音；**点击“开始和芽芽对话”时若无家长授权会打开家长设置并阻止启动**，勾选同意后才开摄像头/麦克风；首次加载不会自动弹授权。
- **家长使用**：先在「家长设置」核对出生日期/课程包/使用时长/声音/授权；主界面可“开始和芽芽对话”（实时）、“跟芽芽上课”（听词点图导学）、“听词点图”、绘本共读；下一课计划首个 `start_now` 可直接“开始下一步”。家长设置内可看**学习报告**（规则评估/薄弱点/复习建议/下一步/证据）、选择本阶段学习目标、查看时间线与 Agent 诊断。
- **本机数据与备份/恢复**：学习记录仅存在当前浏览器 localStorage；设置 →「本机数据备份」可导出**明文 JSON**（含出生日期/设置/教材来源/学习记录；不含口令/家长授权/原始媒体，请妥善保管）。导入会**替换**受管本机数据并结束当前活动；坏备份校验失败回滚；“清空学习记忆”保留设置/课程/授权/口令，“清除全部本机数据”删除全部 `yaya-*`（含口令/授权）并 reload。清除不是安全擦除；换设备/清缓存需靠导出备份恢复。备份/导入细节见「家长设置」「已知限制」及 B1b 说明。
- **隐私要点**：识物图片、实时音频、TTS 文字、实时课堂/规划中的教材句卡、`/admin` 声音实验上传的授权音频会发送阿里云百炼处理；自动抓拍=开启摄像头、未静音、仍在聆听阶段、连续 3 次对话失败后从第三次失败起约 2 分钟无新语音（可关摄像头、抓拍前无单独确认弹窗）；导入/解析仅在本机、不上传公共教材库；备份明文；更多见「已知限制」。
- **验证命令**：`npm test`（Node 516）、`npm run build`（tsc + Vite；主 JS 766.47KB）、`npm run test:ui`（Playwright 149，Chromium + mock 媒体/接口，**不证明真实模型/真机**）。
- **已知未完成（发布前需读）**：默认仍 camera+audio；提供**手动纯语音模式**（ADR 0034）且**全媒体获取失败会自动仅用麦克风继续本次会话一次**（ADR 0035；不持久化设置，不覆盖 preview/网络失败）；**真实百炼模型 5 条标准端点探针已通过（§51）；业务空间配置后 exact 域名 5 链路 200、Chromium fake media realtime offer 200 并约 4.95s 进入“实时对话中”（§58）；但真实麦克风/扬声器/摄像头/手机/HTTPS/公网平台限流/法务未验收**；`/admin` 声音设计/授权音频复刻仍可达但未验收、无远端音色删除、勿对真实儿童复刻；C 已把 Knowledge Analyst / Voice Script / Assessment / Learning Analyst 四个规则模块（ADR 0030/0037）以及 Learning Planner 的受限模型候选选择（ADR 0038）接入统一 AgentTask/AgentResult；**Teaching Tutor 的 chat 回合已由 ADR 0048 接入 AgentTask；实时 WebRTC 传输/播放、状态机与 cards 模式仍未迁移**；无真实 LLM 评估/知识生成；`v1LearningLoop` 是十步片段（另补同流程导出→全新环境导入恢复 `v1BackupRoundTrip`）；课程包导入上限 2MB、备份导入上限 16MB（ADR 0039）；PDF 8MB/80 页/128k + ADR0047 30s/20k项/早停提取预算，仍非完整压缩炸弹/恶意文件防护；完整清单见 [`v1.0-known-limitations.md`](docs/release/v1.0-known-limitations.md)。**按钮级结束/跳过/退出二次确认（ADR 0032）、config 超时/重试（ADR 0033）、手动纯语音模式（ADR 0034）、媒体失败自动降级（ADR 0035）、直接切换确认（ADR 0036）已补；真实设备/realtime/公网仍未验收，只有补齐并勾完发布清单，才可对外宣称 V1.0 正式发布。**

## 当前架构

### 1. 规划层：今日句卡

- 开始实时学习时，`src/lib/dailyPlan.ts` 先读取本机当日句卡；不存在才请求 `/api/plan`。
- 内置课程包分为 23–25、25–27、27–30、30–36 个月四档，共八个生活主题单元和四个绘本共读单元。开始实时学习时，候选句来自当前课程包当前课的 `live_dialogue` 活动：已听过的句子优先，再加至多五个没听过的新句；课堂活动按孩子实际月龄选择。最近句卡和每日句卡仍用于汇总与复习参考，总数不超过 20 句，连续两句不重复。旧的 `curriculum.ts` FSRS 排程只负责复习节奏，不再由播放次数触发“完成单元”；旧 `isUnitComplete`、`advanceUnitIfComplete` 保留给历史数据和回归测试。未填出生日期时固定按 23 个月，超出 23–36 个月时不启动课程会话。
- 排程参数固定为 `enable_fuzz: true`、`enable_short_term: false`，不做个体化参数优化。旧 `cards` 句卡模式里每完整播放一句句卡固定记为 Good；家长可在设置里开启"参与信号"——播放结束 4 秒内孩子有发声时记为 Easy，只把这次播放的复习间隔排得更长，表示孩子有出声，不代表说得对或掌握。该项默认关闭，关闭时所有完整播放的节奏完全一致；静音、无回应和家长手动重播都不改变评级。旧记录按累计曝光次数迁移（≥6 视为已学、1–5 视为学习中、0 视为新卡），迁移可重复执行且结果不变。
- 家长最多可填三个本周选材。`src/lib/bookPatterns.ts` 的 12 组条目只是参考书目对应的固定句型候选，用于主题与句型提示；它们不等于已收录整本书，商业绘本也不因列出书名就被视为已获授权，与下方 4 本 CC BY 授权绘本是两套内容。手写主题仅作为主题词，不虚构书名或句型，空主题回退当前单元。
- `shared/dialogue.mjs` 使用 `PLANNER_MODEL` 在课程和主题候选池内生成场景、英文句、中文释义和核心词；浏览器与服务端都按稳定 ID、英文和对应中文校验，拒绝池外内容。提示词按 `ageMonths` 使用对应阶段规则；服务端在入口按同一规则过滤候选，27 个月起才接受简单问句。
- 句卡和每句使用次数保存在当前浏览器 `localStorage`。每张句卡带当天年龄、当前课堂活动、主题和候选句的 `scopeKey`；只有这四项完全一致才复用，同一天换年龄阶段、活动或主题会重新规划。新的一天仍会携带最近句卡内容用于复习规划。
- 旧 `cards` 模式每轮以句卡为内容边界；默认 `chat` 模式（ADR 0043）按孩子原话自由回应，今日句卡仅作参考（见 §62）。

### 2. 对话层：下一句决策（旧 `cards` 模式；默认 `chat` 见 §62）

- `src/lib/sessionLoop.ts` 驱动 `model → wait → recast/next`：示范后等待 4 秒，第一次无回应重述，连续无回应再换句；孩子转写到达时立即进入 `model`。
- 旧 `cards` 模式的 `/api/talk` 接收句卡、短历史、孩子转写和状态，`TALKER_MODEL` 在一次响应里提议 `{ en, zh, state }`；默认 `chat` 模式带 `conversation:true` 时由 qwen4-max 自由生成 `{en,zh}`，不再要求逐字来自句卡（ADR 0043，§62）。**以上逐字对齐/句卡 state 仅适用于旧 `cards` 模式**：Node 与 Netlify/Cloudflare 入口都会把英文、中文逐字对齐到本次 `plan.sentences` 的规范内容；模型返回池外句子或改写译文时不会照读，统一回退到句卡中的下一句。`state` 由请求方已经决定的教学阶段强制覆盖，模型不能把 `model` 回合改成 `next` 或自行跳课。引导句检索结果只作为选择今日句卡的参考，不能作为最终英文输出。**`chat` 模式不逐字对齐句卡**，改为硬校验 1–2 句、每句 ≤9 词、总 ≤18 词、中文 ≤60 字符，超限/非法回退 `Tell me more!`。
- `zh` 只作为聊天显示元数据传递：AI 消息显示英文和下方小字中文，孩子消息保持识别原文；不会为翻译再次调用模型。
- 旧 `cards` 模式请求失败/不合规时回退到现有句卡；`chat` 模式回退为通用邀请 `Tell me more! / 再多说一点吧！`；都不虚构孩子说过话。默认单次学习 8 分钟，家长可选 4、8、12 分钟。
- `/api/talk` 默认每客户端每分钟最多 60 次。HTTP 429 同时返回 `retryAfter` 和标准 `Retry-After`；前端按响应值退避并原样重试一次上一句，未提供时使用 60 秒，重试不会主动结束当前会话。多实例部署仍需平台入口统一限流。

### 3. 语音层：实时听说与识物

- `/api/realtime/offer` 由服务端交换 WebRTC SDP，`REALTIME_MODEL` 提供实时语音链路；无论 cards 句卡还是 chat 对话，**实时模型只把选定英文文本注入朗读/做转写**，不自由生成回答。
- 麦克风事件用于孩子语音检测和转写；静音会暂停主动会话循环，完成播放后才恢复等待。
- `/api/identify` 使用 `VISION_MODEL` 异步识别点选取景图片，识物任务与实时对话分离，识别结果再进入朗读和本机物品卡。
- `/api/speak` 使用 `TTS_MODEL` 完成点读等独立语音合成。播放完成只给对应物品卡累计 `exposureCount`，不进入 FSRS 复习排程，也不据此判断孩子说对或掌握。

所有模型请求都经过服务端。本机只保存设置、句卡、物品卡、课程包、课堂活动进度、分账证据计数、会话汇总和有限性能指标，不主动保存儿童原始音视频或完整对话；证据中的语音记录只保存“转写与目标词部分/完全重合/其他”的分类，不保存原始转写。

### 4. 引导句检索：运行时纯 JS，可选向量兜底

- 运行时检索默认是纯 JS：`shared/guideLibrary.mjs` 提供 36 个课程物品、180 条引导句和打分，`shared/guides.mjs` 负责输入校验、月龄上限、脚手架状态和结果规范化。默认没有 Python 子进程，只有配置了 `RAG_SERVICE_URL` / `RAG_PYTHON` 或本机存在 `.venv` 时才切到向量检索（见「检索模式」）；检索层本身没有新增 npm 依赖，排程用的 `ts-fsrs`（MIT）见「第三方依赖」。
- 打分规则：别名精确命中 1.0、tags 0.8、仅类别 0.5，低于 0.5 不返回。月龄按课程阶段截断 level（23–25 月只给 level 1，25–30 月给 level 2，30 月以上才放开 level 3）；连续无回应 ≥2 次时只用最短的命名类短语。
- 识物和对话的候选都由服务端检索：`/api/identify` 直接返回 `guide`（top-1），`/api/talk` 由服务端把最多 3 条候选写进 TALKER 提示词。前端不再自己拼句子，服务端也不接受前端传来的候选文本。
- `/api/guides` 现在只用于调试和后台查看，前端识物流程不再调用它。
- 关键词未命中且仓库里存在 `shared/guideVectors.json` 时，`shared/guideSearch.mjs` 会对物体标签调用百炼向量接口现算查询向量，再对全部条目做暴力余弦，取 top-3、阈值 0.45。800 毫秒超时或接口报错一律退回关键词结果（类别兜底），不阻塞识物口播；没有向量文件时完全不调用向量接口，行为与纯关键词一致。
- 向量文件由离线脚本 `rag/build_vectors.py` 生成（用 node 导出 `shared/guideLibrary.mjs` 词表，调用 `text-embedding-v4`），只在本地跑一次后提交；超过 300KB 时脚本改用 128 维重新生成，仍超则提示拆分。`rag/` 下的 Chroma 检索仍是离线工具；`functions/guideBridge.mjs` 只在 python 模式下由 `shared/guideProvider.mjs` 动态加载，运行时入口不静态引用。
- 部署注意：Netlify 用 esbuild 打包，生成向量文件后需要在 `netlify.toml` 的 `[functions]` 里加 `included_files = ["shared/guideVectors.json"]`，否则线上读不到文件、检索退回关键词匹配。

### 5. 版本化课程包：教材 → 单元 → 课 → 活动

- `src/lib/coursePackage.ts` 定义 `yaya-course-package` v1：稳定 `id`、递增 `revision`、标题/年龄范围、许可声明、第三方署名 `credits`，以及 `units[].lessons[].activities[]`。每个单元可用 `ageMonths` 限定适用月龄；课堂选择活动时按孩子实际月龄过滤，不选错阶段。
- 活动目前有三种可执行类型：`live_dialogue`（当前课的实时句卡）、`guided_words`（三到六个目标词的听词点图）、`guided_reading`（引用随包授权绘本页的共读任务）。实时、导学与绘本读取同一份课程包结构和同一份课堂进度。
- 导入位置：家长设置「教材与课程包」。可下载示例模板、选择 JSON 文件导入、切换课程包，也可从受控的 TXT/Markdown 文本生成课程包草稿（见第 13 节）。内置课程包 `yaya-starter-23-36` r1 由八个自编主题单元（每课包含实时对话 + 听词点图）和四个 Book Dash 绘本共读单元组成，共 20 个活动。导入的课程包保存在本机 `yaya-course-library-v1`，最多 6 套；同 ID 必须递增 `revision`，不能覆盖内置 ID。
- 校验是纯数据校验，不执行导入内容，也不请求其中任何 URL：当前只允许引用现有表情词表和随包四本绘本页，不接受任意脚本、HTML、外部图片或音频地址。引用绘本页时，`credits` 必须保留对应署名、来源、许可和许可链接。
- 许可字段只接受 `project-owned`、`cc-by-4.0`、`cc-by-sa-4.0`、`cc0-1.0`，并检查标准许可链接、署名、自有内容的权利人声明与可选来源链接。**这是对课程包声明的结构与一致性检查，不是法律审查，也不能证明上传者确实拥有授权。** 完整字段和模板说明见 [`docs/COURSE_PACKAGE.md`](docs/COURSE_PACKAGE.md)。

### 6. 课堂控制器与统一进度

- `src/lib/classroom.ts` 维护 `yaya-classroom-v1`：按 `packageId + revision` 分开保存进度，每个活动记录状态、开始/完成时间、听过的实时句、发声、点选独立/提示后/揭示次数、语音样本与目标词重合次数。`activeKey` 指向下一项待体验活动，并按实际月龄只在该课程包的适龄活动中选择。
- `findActivityForMode` 负责把「开始实时学习」「跟芽芽上课」「引导共读」路由到当前课程的合法活动：优先当前课内同类活动，已经体验过则顺序找下一项未体验的同类活动。实时句卡的当日候选只来自当前 `live_dialogue` 活动（已听句 + 至多五个新句）；如果导入的课程包没有实时活动，会明确提示，不会偷偷退回内置内容或调用模型自编。
- 明确区分的完成事实：实时活动 = 该活动的每句都至少完整播放一次；听词点图 = 每个目标词都至少出现一次未靠提示的独立点对（否则下次重复本课）；引导共读 = 该活动所有共读任务都走完（点对、提示后点对或揭示都记入事实）。这些只是“活动是否走过/本次表现”，不是掌握、发育评估或学习成效。
- 微节奏仍由 `src/lib/sessionLoop.ts` 控制（4 秒等待、无回应重述、再换句、静音和时长），绘本/点图回合由 `guidedReading.ts`/`guidedLesson.ts` 的纯状态机推进；服务端 `/api/talk` 强制保留控制器请求的 `state`，模型只能从当前计划句卡中提议一句。模型不能自造活动、改月龄规则、跳课或宣布完成；在规则产生多个合法复习候选时，它可以经受约束的教学决策接口在其中选一个，见第 14 节。

### 7. 分账证据账本

- `src/lib/evidence.ts` 使用 `yaya-evidence-v1` 保存最近 600 条有限事件，四类 `kind` 分开：`exposure`（完整播放/点读听过）、`vocalization`（语音检测到孩子发声）、`selection`（文字无关的三选一命中/未中、独立/提示后/揭示）、`speech_target`（实时转写与当前目标句的保守文字重合分类）。
- `speech_target` 只有 `target_phrase_heard`、`partial_target`、`other_speech` 三类；只记录目标 ID 与分类，不保存原始转写、不评价发音或语法，也不把“其他”当作说错。证据同时带上下文和 `activityKey`，可归属于实时课、听词点图、引导共读或自由翻读；自由翻读只加 `exposure`，不会替孩子完成引导共读活动。
- 家长设置「分账证据」显示四类计数与独立/提示后/揭示、目标词重合/部分重合/其他。事件用于解释教学事实和给家长看，不用于宣称掌握。FSRS 只保留为复习节奏（且 `advanceUnitIfComplete` 不再由 App 调用），课堂进度只由本账本与明确完成动作写入。

### 检索模式

`shared/guideProvider.mjs` 是引导句检索的能力接口：`/api/guides`、识物和对话候选都经它取结果，响应结构固定为 `{ entries, scores, scaffold? }`，前端不感知实现。模式在进程启动时按环境变量确定，优先级 remote > python > js，结果记录在启动日志和 `/api/config` 的 `guideMode` 字段里（家长设置中显示“当前检索模式”）。

| 模式 | 触发条件 | 实现 |
| --- | --- | --- |
| `remote` | 配置了 `RAG_SERVICE_URL` | POST 到 `${RAG_SERVICE_URL}/search`，带 `X-RAG-Token`（取自 `RAG_SERVICE_TOKEN`） |
| `python` | 没有 `RAG_SERVICE_URL`，但配置了 `RAG_PYTHON`，或仓库根目录存在 `.venv` | 动态加载 `functions/guideBridge.mjs`，用子进程跑 `rag/query_bridge.py --serve` |
| `js` | 以上都没有 | `shared/guideLibrary.mjs` 的纯 JS 关键词检索 |

- 每次检索有 800 毫秒预算：超时或报错（远程不可用、桥接进程起不来、返回格式不对）一律降级到 `js`，请求不会失败，降级次数由 `functions/performance.mjs` 计数。
- 没有配置任何 RAG 变量时不会加载任何 Python 相关模块：桥接模块是动态 `import`，esbuild 不会把它打进函数包。
- Netlify 上的默认行为：函数包里没有 `.venv`，也没有 `RAG_SERVICE_URL` / `RAG_PYTHON`，线上始终是 `js` 模式，与改动前完全一致。
- python / remote 的候选来自 Chroma 向量检索，只返回 level 与请求完全相同的条目；`js` 模式返回 level 不高于请求的全部候选。

在能运行 Python 的机器上启用向量检索（`rag/service.py`，FastAPI + uvicorn）：

```bash
# 1. 安装依赖（首次）
.venv/Scripts/python.exe -m pip install -r rag/requirements.txt

# 2. 构建索引并预热模型（首次会下载 BAAI/bge-m3）
.venv/Scripts/python.exe -m rag.retriever

# 3. 启动检索服务
RAG_SERVICE_TOKEN=长随机串 .venv/Scripts/python.exe -m uvicorn rag.service:app --host 127.0.0.1 --port 8000
```

服务启动时加载模型并预热索引；`GET /health`（同样要求 `X-RAG-Token`）返回 `{"status":"ok","ready":true}` 之后，再把 `RAG_SERVICE_URL=http://127.0.0.1:8000` 和同一个 `RAG_SERVICE_TOKEN` 配给 Node 入口。服务不注册 CORS 中间件、关闭了 OpenAPI 文档，只供服务端带共享密钥调用，不要把端口直接暴露到公网。桥接或服务还没预热完时，前几次检索会超时并降级到 `js`，预热完成后才稳定走向量检索。

可选调优变量：`RAG_CHROMA_PATH`、`RAG_COLLECTION_NAME`、`RAG_SEED_PATH`、`RAG_EMBEDDING_MODEL`、`RAG_SCORE_THRESHOLD`、`RAG_QUERY_TIMEOUT_MS`、`RAG_SERVICE_HOST`、`RAG_SERVICE_PORT`。

### 家长进度与本机备份

- 家长设置的只读进度视图显示月龄、当前单元、教材与课程包位置、本周句卡曝光、主动发声次数、会话时长、分账证据和事实型里程碑；曝光只代表接触与参与，不代表说对或掌握。每句累计曝光次数仍按完整播放次数统计，含义不变；复习安排以 FSRS 为准。
- 会话记录只保留开始时间、时长、AI 完成回合数和孩子主动发声次数，最多 180 条，不保存原始音频或完整对话。
- “导出备份 / 导入恢复”覆盖设置、物品学习记录、日计划、课程和会话汇总五类 JSON 数据；本机存在相关数据时还会附带可校验的旧 `guidedLessons`、`courseLibrary`（导入课程包与当前激活项）、`classroom`（统一活动进度）、`evidence`（分账证据账本）、`safety`（不含原文/音频的安全提醒历史）、`teachingDecisions`（可追溯的规则决策日志）和 `textbookImportJobs`（PDF 导入来源元数据/定位/hash，不含正文），旧备份仍可导入。导入先完整校验再写入，任一存储键写入失败会按逆序恢复已写键并删除新建键；损坏文件不会修改现有数据；备份不包含访问口令、原始媒体或完整对话。
- 浏览器存储不可用、清缓存或隐私模式会影响保存和恢复，不能把本机备份当成云同步。

### 8. 导学小课堂：规则驱动的自主导学闭环

- 入口：主界面「跟芽芽上课」。它从当前课程包当前课的 `guided_words` 活动（没有则顺序找下一项适龄未体验活动）取出三到六个目标词，使用课堂里已有的表情图卡；没有实时模型时用点读服务或设备语音继续，属于规则驱动的导学，不冒充真实大模型自由授课。
- 内容来源：内置课程包为八个自编单元各配三句教师脚本（共 24 个目标词），由 `src/lib/guidedLesson.ts` 的纯状态机执行。句子依据单元主题自行编写，不是出版教材原文；导入课程包可以替换目标词、教师句与课程序列。
- 回合：先听一句英文，再从三张图中点出听到的内容。第一次点错会指出所点图并重说目标句；连续两次点错会揭示正确图。在提示下才找到的目标词会排到队尾再试一次，最多进行两轮，避免无限循环或把求助后的成功记成独立完成。
- 记录与推进：只有本次每个目标词都至少出现一次“当轮没有点错就独立点对”（第一次没找到、排到第二轮后自己找到也算），才把该 `guided_words` 活动标为已完成，下次找同课或后续的同类活动；有目标词两轮都未独立点对时下次留在原课。页面还在结果里显示独立数量、提示后数量和总点按次数；这些只是本次听辨点选事实，不等于长期记忆、会说、发音正确或已完成实时课。
- 存储与恢复：新进度统一写入 `yaya-classroom-v1` 的 `guided_words` 活动记录，旧 `yaya-guided-lessons-v1` 只作为历史字段备份兼容保留；证据另写入 `yaya-evidence-v1`。新备份导出并恢复这两类记录。

### 9. 学习事件、知识状态与证据策略（实施方案 Phase 1 MVP）

- `src/lib/learningEvidence.ts` 从 `yaya-evidence-v1` 确定性派生 `LearningEvent`（`exposure / participation / comprehension / production / transfer`），使用证据事件 ID 生成稳定 LearningEvent ID，重复计算和重复导入不叠加，不新建一份可能与账本漂移的事实。首次在某活动独立理解成功后，再在一个从未成功过的新活动/场景独立理解，会生成显式 `transfer` 事件（`id` 由原证据确定性派生，置信度 0.78）。
- `evaluateKnowledgeStates` 使用版本化保守策略 `yaya-learning-policy-v1` 输出 `KnowledgeState`：`unknown`（尚未接触）、`introduced`（已接触/证据不足）、`developing`（正在积累证据）、`likely_mastered`（证据较充分）、`needs_review`（需要再复习），附证据来源计数、置信度、策略版本和内部 `masteryEstimate`。UI 只展示文字状态和证据计数，不显示为权威分数。
- 曝光 1 次或 100 次都只停留在“已接触”，不会产生理解成功证据；只有提示前独立点对计入高置信理解成功，提示后点对为 partial；文字转写命中仅作为最高 0.55 置信度的候选表达，不能单独升到“证据较充分”。需要至少 3 次独立理解成功、跨 2 个不同活动/上下文和 2 个不同日期，才到“证据较充分”；随后出现一次明确未命中会转为“需要再复习”，但不删除历史成功证据。
- `KnowledgeState.evidenceIds` 保留对应 LearningEvent 的稳定 ID，便于教学决策追溯；“证据较充分”的计数包括独立的跨场景 `transfer` 事件。旧 `curriculum.records` 的历史曝光在本机首次加载时通过 `migrateLegacyExposures` 幂等迁移为低信息量的历史 `exposure`（不产生理解/表达证据，不伪造掌握）。
- 脚手架升级也改为证据门控：`advanceDialogueScaffold` 不再因“文本里含英文字母”升级，而是要求目标句转写重合（`target_phrase_heard`）且置信度≥0.7，连续两次才升级；中文、未匹配英文、低置信转写只会清零“连续无回应”，不会升级。
- 这是便于解释和测试的规则估计，尚未用真实幼儿数据校准。`KnowledgeState.nextReviewAt` 由独立知识点 FSRS 排期从 comprehension 证据确定性派生（`knowledgeReview.ts`）；FSRS 只排复习节奏，不把 FSRS 等级/state 当成掌握度，也不把此状态用于自动诊断。
- 家长设置「学习进度 → 知识点证据状态」展示本机最近 6 个概念；策略阈值、版本和证据类型在代码和测试中可追溯。完整实施方案的 Phase 0 基线、备份事务、CI 与本轮边界见 [`docs/audit/baseline.md`](docs/audit/baseline.md)。

### 10. 本机声音守护（独立安全代理）

- 在「家长设置 → 声音守护（本机独立代理）」开启，默认关闭。它不参与教学决策，不复用学习证据账本，只在实时学习且麦克风开启的期间旁路分析现有麦克风 MediaStream；不申请额外麦克风、不录音、不上传音频。
- 三类信号：`possible_cry_like`（疑似持续哭闹样声音；≥2.4s 的 -21dBFS、250–1200Hz 人声频段能量占比≥0.55、峰值频率在 250–1200Hz 附近）、`loud_sound`（持续≥1.1s 的 -10dBFS 大声）、`profanity_text`（实时 ASR 转写命中保守中英文成人不当用语词表）。事件有 30 秒冷却、采样中断重置计时。
- 疑似哭闹样声音或不当转写默认暂停课堂（麦克风静音、停止朗读）并显示“家长安全提醒”横幅；较大声只提醒不自动暂停。不当转写会在进入儿童聊天、学习证据、FSRS 或 TALKER 之前被拦截；家长点击“家长确认，继续课堂”后才解除静音。
- 安全日志写入 `yaya-safety-v1`，最多 60 条，只有时间、类型、级别、持续毫秒、峰值 dBFS、粗粒度类别和确认状态，不保存原始转写、音频或人物判断。家长设置显示监测状态和最近记录，详情见 [`docs/SAFETY_AGENT.md`](docs/SAFETY_AGENT.md)。
- 它是启发式提示，不是“哭声识别 AI”：可能把笑声、电视、玩具或成人说话误判，也可能漏报真实哭声和方言/谐音脏话；不确认是谁说的，不自动处分或羞辱任何人。阈值需在目标设备和真实家庭环境标定。

### 11. 规则优先的教学总控（TeachingOrchestrator）

- `src/lib/teachingOrchestrator.ts` 是确定性教学决策器：输入当前课程包、课堂进度、`KnowledgeState[]`、孩子月龄、本次剩余时长和可选活动模式，输出带版本的 `TeachingDecision`（目标、概念、动作、策略、内容/活动 ID、期望证据、难度、理由、策略版本、证据 ID 列表与安全标记）。
- 决策顺序：先检查时间预算（不足 1 分钟则 `finish`）；再找 `needs_review` 概念并优先安排包含它的复习活动；其后若知识点 `nextReviewAt` 已到期，安排 `review-due`；否则保持当前未完成活动/选择下一项未完成适龄活动；全部体验完则安排一次短复习。所选模式在当前课程包不存在时返回 `pause + mode_unavailable`，不会偷偷退回别的课程。
- 具体动作区分：实时活动用 `demonstrate`（先示范接触）/`guide`，听词点图用 `play`（引入）/`guide`（练习）/`advance`（巩固）/`review`（需要再复习），绘本共读用 `ask`。模型不能自造目标或策略；只有在规则产生多个合法候选时，才能在候选中选择（第 14 节）。
- 家长端侧栏「教材进度」显示结构化「下一课计划」（1–4 步、时间预算、期望证据、完成标准）以及下一条规则建议及理由；实际点击「开始和芽芽对话」或「跟芽芽上课」时使用该决策选择活动，并把决策追加到本机 `yaya-teaching-decisions-v1`（最多 60 条，包含证据 ID/理由/策略版本，可随备份恢复）。「需要再复习」概念优先于到期复习，到期复习优先于默认课程顺序。
- 边界：规则仍是决策主体；已加入受约束模型候选选择、知识点 FSRS 到期复习、单课 LessonPlan 与决策结果回写；仍不根据真实长期效果校准策略，也没有老师人工干预/回放界面和跨多课的长期课程规划。

### 12. 服务端权威内置课程与共享教学服务

- 新增 `shared/courseAuthority.mjs`：`resolveCourseContext` 只接受两种课程上下文——`source: builtin` 必须匹配服务端目录的 `packageId + revision + activityKey`，服务端直接从内置课程包解析实时活动；`source: local` 必须携带完整本机课程包，每次请求都重新做 `validateCoursePackage`（结构、许可、署名、活动类型、版本、月龄范围），再只从该包的 `live_dialogue` 生成候选句。
- 客户端实时学习请求现在携带 `courseContext`。`/api/plan` 收到课程上下文后会**忽略调用方提交的 `sentenceCandidates`**，由服务端从课程活动解析候选（已听句 + 至多五个未听新句），再合并服务端内置主题句型；内置/导入课程包都没有调用方自定义候选句池的入口。
- `/api/talk` 在课程上下文下校验计划内每句必须属于服务端解析出的实时活动句，或服务端内置的参考句型库；伪造句卡直接 400，不触发 TALKER。上游异常回退仍只用已校验的计划句。
- 新增 `shared/tutorService.mjs` 的 `runPlanTurn` / `runTalkTurn`：规划、对话、课程上下文解析、输出回退和错误语义统一在这里；`server/index.mjs` 与 `functions/handler.mjs` 只保留解析 HTTP/JSON、限流、口令与响应适配。两个入口现在实际复用同一套教学业务逻辑。
- 新增 `GET /api/course-catalog`（托管入口 `/functions/v1/app/course-catalog`），返回内置课程版本、单元/课/活动类型与实时句 ID 等轻量元数据，不返回完整教材正文或私有导入包。
- 为容纳本机课程包信封，`/api/plan` JSON 上限提升至 256KB、`/api/talk` 至 512KB；仍先完整校验再解析，不执行课程包内容。
- 兼容与边界：没有 `courseContext` 的旧调用仍按原白名单校验路径处理（旧测试/旧客户端兼容），但新版前端都携带上下文；本机导入包仍未在服务端多实例注册，服务端只做每次请求的验证，不等同云端课程库；真正的持久化服务端课程注册表和客户端只传 ID 还要依赖后续云数据库/存储设计。

### 13. TXT / Markdown 教材导入 MVP（Phase 3 起点）

- `src/lib/textbookImport.ts` 提供确定性的文本教材解析与课程包草稿生成：只识别 `# 单元`、`## 课`、`### 听一听`（别名「实时对话」）和 `### 听词点图`，列表用 `|` 分隔 `English | 中文` 或 `optionId | English | 中文`。生成的课程包沿用 `yaya-course-package` v1 与现有安装/版本递增/课堂/证据流程，不另建一套教材格式。
- 解析安全与可靠性：仅接受 `.txt` / `.md` / `.markdown`，文件上限 512KB、正文最多 128,000 字符且必须为 UTF-8；拒绝 HTML 标签、控制字符、未知普通段落、非法英文句长、未知点图 optionId、重复句子/目标词、无单元或空课；所有拒绝都给出具体行号，不静默丢弃。导入/解析阶段只在本机，不上传公共教材库；内容只作为教材数据，不执行、不作为系统指令。**导入后的句卡会在实时课堂/规划请求中按最小必要发送给百炼处理**（与实时句卡同一路径）。
- 家长预览与确认：新增 `src/components/TextbookImportPanel.tsx`，可粘贴文本或读取文件，编辑标题/课程 ID/版本/月龄/权利人/署名/可选 HTTPS 来源链接；必须勾选「拥有使用或改编权」后才生成可读预览与「确认并导入为课程包」。导入成功后当前课程立即切换，版本号自动加 1 便于下次修订；课程库随既有备份一起导出/恢复。
- 版式与来源：文本/PDF 导入目前只生成实时对话与听词点图，不支持 `guided_reading`、任意图片/音频、EPUB/DOCX 或扫描 OCR；PDF 仅支持可搜索文本，活动可带页级 chunk/行/字符来源并随课程包持久化/备份，导入来源记录（仅元数据）保存在本机。许可标为 `project-owned` 并记录家庭声明权利人/署名，仍不是对真实授权的法律核验。导入后的本机包进入实时课堂时继续携带完整信封，由服务端每次重新做课程包校验和候选句解析。
- 与完整 Phase 3 的差距：没有文件上传解析服务、服务端 OCR、段落级精确来源/章节自动抽取、家长逐项修订、教材向量索引或跨设备教材库；C-2 已做本机活动级来源绑定、导入来源记录与备份，下一步是服务端存储/检索、OCR/EPUB/DOCX。

### 14. 受约束的模型教学决策（Phase 2 增量）

- `src/lib/teachingOrchestrator.ts` 新增 `proposeTeachingCandidates`：先由规则决定首选，再只把同一策略允许的复习候选列为合法候选（多个 `needs_review` 概念对应不同适龄活动时才出现多候选）。只要首选是 `review-needs`，候选集也只能是复习候选，模型不能通过选项绕过“复习优先”。
- 候选存在真实分歧时，客户端把规则生成的候选、课程上下文、月龄和剩余时长发给 `POST /api/teaching/choose`（托管入口 `/functions/v1/app/teaching/choose`）。服务端用 `shared/teachingChoice.mjs` 重新校验：课程包版本/许可/本机包信封、活动属于该课程且适龄、动作与活动类型匹配、概念 ID 必须属于该活动、期望证据/难度合法、候选不重复、带安全标记的候选不得交给模型。
- `shared/tutorService.mjs` 的 `runTeachingChoiceTurn` 使用 `PLANNER_MODEL`，系统提示声明候选文字是不可信数据，模型只能输出候选 ID；`normalizeTeachingChoice` 拒绝候选外 ID、非 JSON 或不完整结果。上游失败、超时、非法输出统一安全回退到规则首选 `c1`，没有分歧时不调用模型。
- `TeachingDecision` 的决策日志新增可选 `selection`：`mode`（`rule-only / model / fallback`）、`candidateIds`、`chosenCandidateId`、`promptVersion`、`model`、`fallbackReason`，随已有备份保存。浏览器回归验证模型选择真正改变导学活动，以及非法模型返回会回退。
- 新增限流：Node `12/分钟`、Netlify `teaching-choose` 规则 `12/分钟`、Cloudflare `YAYA_TEACHING_CHOICE_LIMITER` `12/分钟`；同样受访问口令、同源和错误脱敏约束。
- 边界（当时）：模型只在“多个合法复习候选”时参与，实时/新内容通常是单候选规则直出；LessonPlan 是单课建议计划并记录实际结果。后续已补会话内重规划（§18）、绘本共读接入（§19）与纯派生概念图（§20，未接调度/门控）；长期多课规划仍缺。完整差距核对见 [`docs/audit/requirements-gap.md`](docs/audit/requirements-gap.md)。

### 15. 知识点 FSRS 复习排期与下一课 LessonPlan（本轮）

- `src/lib/knowledgeReview.ts` 是独立、确定性的知识点复习排期器：使用 `ts-fsrs`（关闭 fuzz 与短期步骤）按 `conceptId → occurredAt → id` 重放 **comprehension** 事件；`success→Good`、`partial→Hard`、`incorrect→Again`。曝光、参与、表达和 transfer 不推进复习卡；FSRS 的 state/rating 不写回 `KnowledgeStatus` 或 mastery。
- `evaluateKnowledgeStates` 只把排期得到的 `nextReviewAt` 写入 `KnowledgeState`（无 comprehension 时仍为 null）；`isKnowledgeReviewDue` 用真实时间戳判断到期。到点本身不改变掌握状态，复习真正完成后仍通过追加新的 comprehension 证据进入同一证据账本。
- `teachingOrchestrator.ts` 在 `needs_review` 之后、自然推进之前处理 `review-due`；到期复习候选也只允许复习动作，不能借模型选择绕过复习优先或家长模式。侧栏计划与家长设置会显示到期原因/下次复习日期。
- `src/lib/lessonPlan.ts` 生成确定性的下一课 LessonPlan（`yaya-lesson-plan-v1`）：首步恒为规则首选，后续只取合法候选，1–4 步，带活动/概念/期望证据/理由/可核验完成标准、时间预算、`pendingReviewConceptIds`。时间不足返回 `wrap_up`，无可用活动返回 `no_content`；`readiness=start_now/after_previous_step` 明确后续步骤必须等待前一步证据后重算，不能自动连播。
- 期望证据按真实证据通道校正：`live_dialogue` 只产出曝光与 `speech_target→production`，因此实时示范只要求 exposure、回访要求 production；`participation/comprehension` 只出现在听词点图/共读步骤。服务端候选校验与 LessonPlan 步骤解析都会拒绝该活动类型产不出的期望证据，避免出现永远无法达成的完成标准。未覆盖的到期复习进入 `pendingDueConceptIds` 提示；下次复习日期按本地日期展示；侧栏 due 状态在临近到期时用一次性定时器及窗口聚焦/可见性变化刷新，不设置与课堂无关的周期 tick。
- 当前 LessonPlan 是**计划建议**，不是自动执行清单；第 16 节已补决策结果回写、计划历史与调整说明，但仍没有多课长期排程、会话内重规划或人工干预；`review-due` 与 FSRS 只覆盖知识点理解证据，不覆盖发音、表达质量或长期记忆。

### 16. Phase 2 结果闭环：计划绑定、结果回写与调整说明

- `RecordedTeachingDecision` 新增可选 `planRef { planId, stepId, order }` 与 `outcome { status, recordedAt, activityKey, resultSummary, evidenceCountDelta, evidenceIds? }`。开始导学/实时课时会保存当时的 LessonPlan 并绑定匹配的步骤；实际选中的模型候选若不在当前计划中，就不硬绑 planRef（不做猜测）。
- 结果由真实结束事件回写：导学全部独立找对且课堂活动完成→`completed`；导学结束但未全部独立达标→`incomplete`；提前退出、切换入口/模式/课程/备份导入、页面刷新关闭、被新教学决策替代、实时课堂未全部听完或启动失败→`interrupted`。重复关闭不会覆盖已有结果；唯一允许的升级是同一导学 `incomplete` 后点“再练一次”并最终全部独立达标→`completed`（需显式允许，`completed→interrupted` 等降级仍拒绝）。`evidenceCountDelta` 只是证据账本事件数量增长，不等于掌握或学习效果。
- 实时课 `completed` 只按**本次新增 live exposure 证据**覆盖本活动全部句卡来判定，历史已完成的 classroom 状态不会冒充本次完成；例如进入一个已完成活动后立刻结束会记 `interrupted`、`本次仅完整播放 0/N 句`。结果摘要只复述实际计数（如独立找对 3 / 3、提示/揭示后 N 个、总点按 N 次），不宣称掌握；计划中的每步完成标准仍不会被系统自动逐条判定。
- 新增 `yaya-lesson-plans-v1` 计划历史（最多 12 条，只在实际开始活动时记录，不随每次渲染/时钟 tick 灌满）：`compareLessonPlans` 对比上一份计划与当前计划，列出第一步/步骤/focus/pending 变化，并用匹配 planId 的最新 outcome 解释“上一计划已完成/未达标/提前结束，下一步已调整/重排”；如果只有 planId/时间变化而步骤实际未变，只写“步骤未变化（仅计划标识更新）”，不谎称已重排；没有结果时不会编造调整原因。
- 侧栏「下一课计划」新增「计划调整说明」与可展开的“查看计划变化”；计划历史纳入备份导出、校验和事务式导入，旧备份没有该字段时仍兼容。
- 浏览器端到端覆盖了“独立找对 2 / 3 → 未达标 → 点再练一次 → 3 / 3 → 同一 outcome 升级为 completed”、导学中刷新/切换入口/模式回写 interrupted、已完成 live 再进立刻结束不冒充 completed 等真实流程。
- 已知边界：实时课候选每轮最多 5 句（`unseen.slice(0,5)`），内置实时活动有 6 句，因此首次实时 attempt 最多听 5/6、通常只能记 `interrupted`；第二轮补齐剩余句使课堂进度完成时，如果本次新增 exposure 未覆盖全部 6 句，仍按“本次”口径记 `interrupted`，不会把历史完成冒充为本次完成。计划对比会检测第一步之外共同步骤的顺序变化；但本机数据仍是单设备 localStorage，无账号/云同步。
- 当时仍缺：结果用于计划对比与执行时间线，尚未驱动跨轮会话内重规划；没有长期多课计划、目标优先级队列、先修图或人工干预/回放；outcome 不是独立的学习效果评估。后续已补会话内重规划（§18）与纯派生概念图（§20，未接调度/门控）；长期多课与人工干预仍缺。

### 17. Phase A-1 执行闭环：LessonPlanRun、证据 ID 与家长时间线

- 新增 `src/lib/lessonPlanRun.ts`（ADR 见 [`docs/adr/0001-lesson-plan-run.md`](docs/adr/0001-lesson-plan-run.md)）：在不另建计划的前提下，用 `LessonPlanRun` / `LessonPlanStepRun` 记录“计划 → 步骤 → 决策 → 结果 → 证据”的执行生命周期。存储键 `yaya-lesson-plan-runs-v1`，最多 30 个 run；只在实际开始计划中的活动时创建/复用，不在渲染时创建。`familyId/studentId` 暂为 null，不伪造身份。复用按同一 `planId` 或**内容指纹相同**（时间/聚焦刷新只改 planId 时）判定，并重绑 stepId，避免重复 active run；页面重载/导入时若 running step 找不到进行中的课堂，会收束为 `interrupted` + paused 而不是永久“正在执行”。
- 步骤状态：`pending / ready / running / completed / skipped / blocked / interrupted`；导学 `incomplete → blocked`，`interrupted → interrupted`，`completed → completed`；`completed` 不可降级，同一 decision 的再练可 `blocked → completed` 升级。完成一步会按规则把下一 pending 标为 ready 或把 run 标为 completed；提前退出/被替代/刷新会把 run 置 paused、步骤置 interrupted。
- 决策 outcome 现在带真实 `evidenceIds`（本次开始时快照后新增的证据事件 ID，去重/可迁移），并派生 `evidenceCountDelta`；二者共同上限为 120 项（极长会话只保留前 120 个 ID），只来自证据账本，不从模型文本或摘要生成。开始与结束都通过现有 `planRef/decisionId` 关联，`outcomeId` 使用 `${decisionId}:outcome` 派生值，不新建第二套 Outcome 表。
- 家长设置新增只读「教学执行时间线」：最近 3 个 run 的步骤状态、当前/下一步、决策 ID、outcome、结果摘要、证据数量与可展开的证据 ID；标题/下一步优先显示正在执行或最近有结果的步骤，长标题会换行，正文与颜色按可读性加粗加大。它只展示本机执行记录，不代表掌握；覆盖实时课、听词点图导学与绘本引导共读（A-3），独立听词点图仍是练习工具、尚未进同一决策链。
- `lessonPlanRuns` 已纳入备份校验、导出与事务式导入；坏 run 拒绝整次导入且不改现有数据；旧备份无该字段兼容。
- 验证：`lessonPlanRun.test.mjs` 40 项；outcome 证据 ID 21 项；备份往返/坏 run 回归；浏览器扩展了 run 状态、focus 复用、时间线与 evidenceIds 断言。独立复核未发现阻断问题，已修其指出的 focus 重复 run、导入孤儿 running、证据上限不一致、长标题溢出与时间线可读性问题。Phase A-2 见第 18 节、A-3 绘本共读见第 19 节；仍缺：live 重规划执行/暂停锁定（live、导学、绘本引导共读 parentSkipped 已由 D-4j/§36 接；自由翻读仍无跳过）、独立听词点图进入同一链。

### 18. Phase A-2：策略注册表、重规划建议与可视化示范执行

- 新增 `src/lib/teachingStrategies.ts`（ADR 见 [`docs/adr/0002-session-replan-registry.md`](docs/adr/0002-session-replan-registry.md)）：统一登记现有 orchestrator 的全部 strategyId 与方案中的重规划策略；每条声明 action、适用活动类型、触发信号、按活动类型的期望证据、`maxRepeats`、fallback、说明与 `supported`。`supported=false` 的缩短句子/换指向/二选一/家长协助/换场景复习不进入候选、不冒充可执行。
- 新增 `src/lib/sessionReplan.ts`：确定性 `evaluateSessionReplan`；优先级为时间不足 → 家长暂停/跳过 → 网络失败 → 连续沉默≥2 → talk 失败≥2 → 未达标/连续未命中 → 中断 → 已完成 → 无信号。输出 action、strategyId、原因码、说明、候选策略与 `modelSelectable`；连续失败/沉默只给 supported 候选，`maxRepeats` 耗尽则暂停，不继续施压。
- App 已接入最近 outcome、活动类型、连续沉默（`onChildNoResponse`）、talk 失败（新增 `onTalkFailure/onTalkSuccess` 回调）与会话剩余时间；侧栏显示「下一步策略建议」与合法候选说明，导学对支持的策略会实际应用（live `repeat_same_prompt` 后由 §37 按钮执行，实时课其它/暂停仍只作建议）。候选 >1 时由 A-2b-2 的受约束模型选择处理（未配置/单候选规则直出）。新决策/切换活动/儿童发声/新实时课清零信号，避免把上一活动的沉默/talk 失败错归因到新活动；剩余 1 分钟用一次性定时器刷新（无周期 tick）；活动类型未知时不会把 guided-only 策略当通用候选。
- **A-2b 第一片已把建议变成真实导学动作**（ADR [`0003-replan-execution-preview.md`](docs/adr/0003-replan-execution-preview.md)）：未达标后再次进入导学，若重规划首选 `show_visual_example` 且活动匹配，会先出现“先看示范”预览（目标词/示范句），点“看好了，开始练习”后才开始听辨；预览不产生曝光/理解/掌握证据。`repeat_same_prompt` 则正常再导学，不再给额外预览。
- 新增 `sessionReplanUsage.ts` / `yaya-replan-usage-v1`：真正应用策略时记录（按 decisionId+strategyId+activityKey 幂等、最多 60 条、30 分钟窗口计数），并传回 `evaluateSessionReplan.repeatCounts`；`show_visual_example` 用过一次后自动退回 `repeat_same_prompt`，再耗尽则暂停；这个预算约束**再次进入导学的路径**，“再练一次”同组件内不重开决策、不受 usage 预算约束。usage 纳入备份校验/导出/事务导入；坏策略/坏日期拒绝整次导入。
- A-2b-1 的边界（后续 0004 已补上重规划模型选择）：真实执行只覆盖导学的 `show_visual_example`/`repeat_same_prompt`，live 的 `repeat_same_prompt` 已由 §37 按钮执行一次（其余 live 策略仍只显示建议）；`pause_and_resume` 仍靠家长决定，不强制锁开始按钮；家长暂停/网络失败当时尚未接线、跳过当时未接（D-4j/§36 已为 live/导学/绘本引导共读接 parentSkipped；自由翻读仍无跳过）；导学“再练一次”期间仍沿用上一次未达标建议直到新 outcome；`shorten_sentence` 等 planned 策略仍未实现。
- **A-2b-2 已把重规划候选纳入受约束模型选择**（ADR [`0004-replan-model-choice.md`](docs/adr/0004-replan-model-choice.md)）：复用既有 `/api/teaching/choose`，不新增路由。`replanChoice.ts` 把注册表候选转换为 `TeachingCandidate`（action `change_strategy`、策略真实 expectedEvidence/concepts）；候选 >1 且已配置时模型只能选 c1/c2，未配置/单候选规则直出，非法 ID/超时/网络失败回退 c1。服务端把重规划 strategyId 白名单限定为当前可执行的 `show_visual_example`/`repeat_same_prompt`，拒绝 planned/自造策略。usage 新增可选 `selection`（模型/规则/回退来源）并可备份。
- **A-2b-3 已接家长暂停与网络失败信号**（ADR [`0005-parent-network-signals.md`](docs/adr/0005-parent-network-signals.md)）：家长点主“结束”会置 `parentPaused`（网络失败后结束不覆盖网络归因），已建立实时课如实写 interrupted；连接中点结束也会兜底回写 interrupted；建议明确为“家长已暂停”。`useRealtimeTutor` 新增可选 `onNetworkError/onNetworkRecovered`：实时 `error/session.error`、RTCPeerConnection failed/disconnected、`start` catch 的非 DOMException 启动失败（含 offer 504）置 `networkError`，建议为“网络或模型服务失败，不伪装成模型已成功回应”；connectionState=connected 清网络信号。普通 TTS/摄像头错误不当作网络错误；tryInitializeModel catch 与 20s 建连超时仍只 onError。已完成 outcome 不被这两信号覆盖。新决策/新实时课/新活动/切模式/演示物品清零，实时结束只清沉默/talk 失败，保留暂停/网络信号供展示。
- 边界仍诚实：`live` 仅 `repeat_same_prompt` 可由 §37 按钮真实执行一次（其它 live 策略仍只显示建议）；`pause_and_resume` 不强制锁开始、不自动重连；`parentSkipped` 当时未接真实事件（D-4j/§36 已为 live/导学/绘本引导共读接 parentSkipped；自由翻读仍无跳过）；仅 guided 两类策略 + live repeat_same_prompt 真实执行，没有 `/api/teaching/replan` 独立端点/统一 Agent 重规划服务；模型选择只在 >1 候选且已配置时发起，重规划可能再增一次请求（基础+重规划各 7s 超时，串行最坏约 14s 后回退 c1），进入导学时有 in-flight 防双击保护；selection 记在 usage 而非独立决策日志；白名单与注册表是两处手工同步；`shorten_sentence` 等仍 planned。

### 19. Phase A-3：绘本引导共读接入 decision → plan → run → outcome → evidence

- 新增 ADR [`0006-guided-reading-run.md`](docs/adr/0006-guided-reading-run.md)：从设置打开引导共读、或自由翻读切“引导共读”时，先由 `beginGuidedReading` 按家长选定绘本生成 TeachingDecision（`preferredActivityKey`，guided_reading 池内，rule-only）与单步计划，记录 decision、计划历史并开始 run step，然后才记录 guided_reading 证据。
- 引导共读的证据 ID 完整归入 outcome；自然共读完成走 `settleActiveDecision('completed')` 并沿用 `completeClassroomActivity`。完成标准沿用“走完全部共读任务即活动完成”，独立证据另计；摘要如实写 `共读任务全部走完（3 个）：独立找对 1 / 3 个；提示/揭示后 …；活动完成不等于全部独立掌握`。若是 needs_review/due 复习步骤且 0 独立理解证据，则如实写 incomplete、不完成课堂进度、保持待复习。
- 切“自由翻读”、点退出绘本在完成前外出都会回写 `interrupted`；自由翻读不创建 decision，不计入 guided_reading outcome；完成后切自由不会把 completed 降级。
- 新增 `preferredActivityKey`：只在当前模式池内的适龄活动生效；无效/不匹配回原规则。**家长选书是显式顺序例外**：选定绘本覆盖 needs_review/due 概念时按 review-needs/review-due 记录；未覆盖的复习概念仍保留在计划 criteria 中（不再写 must-first），不视为已复习；planId 指纹包含选书。计划/候选不会越出 guided_reading 池。
- 边界：独立听词点图仍是练习工具，不进 decision/plan/run；绘本“再读一次”不新开 decision；引导共读为规则直出，不调用模型；若计划有后续步骤，完成后下一步 ready 但不自动开始；年龄/限制导致无法开始引导时会 toast 并改自由翻读，不会只记证据却没有 decision。

### 20. Phase B-1：统一概念模型、先修关系与学习目标映射

- 新增 ADR [`0007-concept-graph.md`](docs/adr/0007-concept-graph.md) 与 `src/lib/conceptGraph.ts`：`Concept`（word/sentence/reading）、`ConceptRelation`、`ConceptSourceRef`、`LearningGoal` 与 `ConceptGraph`。
- **统一概念 ID 规范 v1**：沿用现有 `word:` / `sentence:` / `reading:` 规范 ID，不重写证据/知识状态/决策/计划/run 存储；`legacyIds` 记裸 optionId/sentenceId/`bookSlug:pageIndex`，`resolveConceptId` 只解析规范或唯一别名（歧义/未知返回 null，不猜），`normalizeConceptIds` 返回迁移结果与 unresolved。
- `buildConceptGraph(course)` 从课程包确定性派生（不调模型/不写存储/不改掌握）：当前内置包 77 个概念（18 word / 48 sentence / 11 reading）、44 条关系（23 prerequisite / 21 related）、12 个学习目标；每个概念/关系均带课程来源（documentId、chunkId、page?、quoteHash）与 version。学习目标来源只取**本单元活动**的 chunk（共享词不会把别的单元来源带进来）；关系来源合并两端全部/每次出现来源。
- 先修边：句子包含目标词→word→sentence；共读页**题干/正确选项**包含目标词→word→reading（**干扰项不参与**，内置包只剩 `word:water→reading:bathtub-safari:2` 一条）；同绘本页按 pageIndex 升序→前页→后页（反序不倒置、同页不连）；同主题单元词汇建立 `related`（不冒充先后）。全部标 `curriculum_derived` / `recommended`，且全部 rationale 注明“非研究验证”。
- `validateConceptGraph` 校验来源、端点、自连、重复、目标引用与 prerequisite 无环；`conceptTopologicalOrder` 有环返回 null；`prerequisitesOf` 去重依赖优先；`conceptsForGoal` / `goalsForConcept` 双向查询。
- 边界：当前是**纯派生基础层**，尚未接入 `decideNextTeachingAction`/LessonPlan/知识分析 UI/Agent；先修是文本启发式而非认知科学验证；仅英文整词匹配；无持久化/可编辑图；未接 Phase C 教材来源。下一片 B-2：KnowledgeAnalysis / VoiceScript Schema、Knowledge Analyst / Voice Script Agent、AgentRun 与家长知识解析界面。

### 21. Phase B-2：KnowledgeAnalysis / VoiceScript Schema、只读规则模板 Agent 与家长知识界面

- 新增 ADR [`0008-knowledge-agents.md`](docs/adr/0008-knowledge-agents.md)、`agentContracts.ts`、`knowledgeAgents.ts`：`AgentRun`（agent、status、mode、modelVersion、promptVersion、schemaVersion、inputHash、sourceRefKeys、confidence、startedAt、durationMs）、`KnowledgeAnalysis`、`VoiceScript` 及校验器。
- Knowledge Analyst（规则模板）：从 B-1 概念图 + 课程来源确定性生成解释、直接先备、要点、例子、易混淆、年龄适配、来源、confidence 与版本；不调模型；未知概念返回 error AgentRun、不编造。confidence 仅表示来源/结构完整度，不是儿童掌握概率。
- Voice Script Agent（规则模板）：只做可听化、≤6 段（认识、要点、例子、易混淆、怎么记才有效）；每段含 analysisId、segmentIndex、language、estimatedSeconds、pauseAfterMs、`sourceRefs` 字符串 key；不改知识结论、不产生理解证据。
- `runKnowledgeAgents` 只跑当前需要的两个只读 Agent（Knowledge Analyst → Voice Script），均为 `rule-template-v1`、0ms、无模型调用；返回 analysis、voiceScripts、agentRuns。AgentRun 是内存返回对象，未持久化。
- 家长设置新增「知识点解析与语音脚本」：按 kind 选概念；展示解释/先备/要点/例子（含听词点图示范句）/容易混淆或相关概念/年龄适配/来源/置信度/版本；分段“试听本段/停止试听”与显示 AgentRun 明细。**知识试听走本地 TTS/设备语音，绝不走实时模型**：实时课进行中“试听本段”禁用并提示“不会把脚本发送给实时模型”，切概念/关闭设置会停止播放。既有“芽芽的声音→试听声音”保持原路径（实时中走实时音色试听，不属知识只读范围）。浏览器 2 项断言默认 `word:ball`、解析/试听前后全部 localStorage 仅允许 `yaya-performance-v1`（TTS 性能日志，非学习状态）变化、无 agent/analysis 存储键，以及实时中知识试听禁用且不新增 realtime 事件。
- 边界：**未调用真实模型**（`mode='model'` 与 LLM 路径未实现，promptVersion 只是预留版本标记）；没有知识/语音 API 端点；AgentRun 不持久化/不进备份；解析不补外部百科；VoiceScript 时长为字符估算、无音频缓存；先修图仍只展示不门控；当时 Planner/Assessment/Learning Analyst 未做（后续 Assessment/Learning Analyst 由 ADR 0037 接入规则任务、Planner 候选选择由 ADR 0038 接入 hybrid；见 §54/§55）。

### 22. Phase C-1：可搜索文本 PDF 本机导入 MVP

- 新增 ADR [`0009-pdf-text-import.md`](docs/adr/0009-pdf-text-import.md)、`pdfTextImport.ts`：`pdfjs-dist@5.4.624`（Apache-2.0）动态加载（PDF chunk 约 397KB、worker 约 1.08MB），在本机浏览器提取逐页文本，PDF 文件本身不上传；**导入后的句卡会在实时课堂/规划请求中按最小必要发送给百炼处理**；主 JS 因导入入口约 698KB。
- 校验：仅 `.pdf`、≤8MB、`%PDF-` 文件头、页数 ≤80、文本 ≤128k 字符；空/伪造/带 `/Encrypt`（含权限加密）/需密码/无法恢复损坏/无可提取文本拒绝；空文本页（扫描或字体无 Unicode 映射）warning、整份无文本拒绝并提示不支持 OCR/自定义 CMap；PDF.js 可恢复的轻微 xref 损坏可能仍能提取，需审核。
- 页级来源：`PdfImportJob`（内存）含 SHA-256 内容指纹、页码、每页 charCount/textHash/预览、`pdf:<hash>:p<n>` chunk 及行/字符范围；只保留定位元数据，不保存 PDF 原件与完整页面文本到 job/存储。
- 提取文本进入原审核/发布流程：可读/改、权利确认、预览、导入 rN 并自动递增版本；新增 `### Listen` / `### Live Dialogue` / `### Point` / `### Listen and Point` ASCII 小节别名（旧 TXT/Markdown 不变）；手动编辑后提示来源按原始行号生成、编辑后可能不对应，以人工审核为准。
- C-1 边界：当时仅本机内存 job；C-2 已补活动级 sourceRefs、本机来源记录与备份（见 §23）。仍无服务端 ImportJob API/私有存储/上传/删除原件/队列；无 OCR/EPUB/DOCX；非隔离服务 Worker（PDF.js worker 在本机浏览器）；多栏/表格/页眉未过滤，需家长审核；不能确认授权归属。

### 23. Phase C-2：活动级 sourceRefs、本机 PDF 来源记录与备份

- 新增 ADR [`0010-textbook-provenance-persistence.md`](docs/adr/0010-textbook-provenance-persistence.md)、`textbookImportJobs.ts`。
- 活动级来源：`CourseLiveActivity` / `CourseGuidedWordsActivity` / `CourseGuidedReadingActivity` 可选 `sourceRefs`（documentId=`pdf:<contentHash>`、chunkId、page、lineStart/lineEnd、charStart/charEnd 半开、quoteHash）；`validateCoursePackage` 严格校验并保留；旧课程包无字段仍有效；`shared/courseAuthority.mjs` 复用同一校验。粒度是**页级 chunk**，同页多活动共享，不是精确活动段落区间；无映射时不伪造来源。
- 解析与预览：`parseTextbookImport(...,{source:{documentId,linePages,pageChunks}})` 按活动行号→页→chunk 生成来源；预览显示“来源页 1、2”；导入后活动来源随 `yaya-course-library-v1`、备份、实时课程信封持久化。
- 本机来源记录 `yaya-textbook-import-jobs-v1`：PDF **成功导入**后记录（最多 20 条，job+课程+revision 去重），含文件元数据、contentHash、pages/chunks 定位与 hash、warnings、importedAt、courseId/revision、活动数/来源数、textEdited；**不保存 PDF 原件、提取文本、页面正文预览或编辑文本**。严格校验坏 store；读取损坏回退为空，损坏备份拒绝。
- 家长界面「PDF 导入来源记录（本机）」：按文件名/课程 ID/内容指纹筛选（非全文检索）、展开 chunk 定位、删除记录（不删除已导入课程/来源）、刷新后恢复；`textEdited` 提示来源按原始行号生成，编辑后可能不对应。
- 备份：可选 `textbookImportJobs`，导出/严格校验/事务导入；旧备份无字段兼容；坏记录使整份备份拒绝。
- 边界：无服务端 ImportJob API/私有对象存储/上传/删除原件/队列；无全文检索/向量索引/Tutor 来源检索；无段落级精确活动来源；无旧课程来源回填、无删除课程；不保存 PDF 原件；筛选仅元数据包含匹配；仍不能确认授权归属。

### 24. Phase D-1：云档案 ADR、Postgres Schema/RLS 与 Repository 契约

- 新增 ADR [`0011-cloud-archive.md`](docs/adr/0011-cloud-archive.md)、[`docs/backend/0001_cloud_archive.sql`](docs/backend/0001_cloud_archive.sql)（29 表、82 条 RLS 策略）、[`docs/backend/0002_roles_grants.sql`](docs/backend/0002_roles_grants.sql)（非 owner 应用角色/最小授权/列级 INSERT/禁 TRUNCATE）与 [`docs/backend/README.md`](docs/backend/README.md)。**仅设计/本地验证，未部署任何云服务或账号。**
- 选型建议：托管 PostgreSQL 15+（供应商/区域/预算待定；后续 pgvector）、私有 S3 兼容对象存储（短期签名 URL/服务端加密，不存二进制）、托管 OIDC 身份（不复用管理口令）；每请求 `SET LOCAL app.user_id`，不信任客户端 family/student；服务端 RLS + 业务层双检。
- Schema：families/users/family_memberships/students/consents/preferences；29 表全部启用 RLS；`learning_events` 以 `(family,student,eventId)` 幂等、`server_seq` 作同步游标、仅 SELECT+INSERT；`agent_runs`/`model_call_logs` 不存儿童原始媒体；`content_assets` 只存私有 key；`idempotency_keys`、`export_jobs`、`deletion_jobs.manifest`、`audit_logs` 支持后续导出/删除/审计。
- 权限：family_admin 全能力；parent 可管理教学/教材/同意/导出/发起删除，但家庭资料/成员管理仅 admin；member 只读；child 仅 read + `write_learning` 且**必须显式非空 `student_ids`**（空白名单 deny-all）；parent 的白名单同样限制学生读/写；同意/隐私/幂等仅 admin/parent；客户端无 DELETE 策略（须走 deletion_jobs/维护角色）；export/deletion INSERT 只能 queued/当前用户/空结果字段；`service` 全能力仅用于受控维护角色（BYPASSRLS），RLS 下 archive_app 无 service 写策略；跨家庭引用由复合 FK 拒绝；归档学生不会被 active 过滤锁死，维护角色删除带 import_job 的文档只清 document_id。
- Repository：`archiveContracts.ts`（角色能力、作用域、事件/Outbox/游标校验、错误码）与 `archiveRepository.ts`（Evidence/Classroom/Course/Decision/ImportJob 接口 + LocalStorage 适配器，复用现有键/迁移/保存；evidence `eventId` 幂等追加；本机仅单一作用域，跨家庭/跨学生明确拒绝）。
- PGlite（PostgreSQL WASM，devDependency）实际执行迁移并验证：29 表全部 RLS/82 策略；两个家庭互读 0 行、跨家庭 insert/引用拒；parent 白名单限制读/写；child 空白名单 deny-all；member 只读且看不到隐私偏好；客户端 DELETE 0 行且事件不级联；export/deletion 伪造 completed/requested_by/manifest 拒；users 自建/自改、audit 伪造、bootstrap/自封 admin 拒绝；learning_events UPDATE/DELETE 0 行；重复 eventId 拒绝。
- 边界（**截至 D-1**；D-2 已补客户端 outbox/同步骨架/flag/RemoteRepository 骨架，见 §25，仍无真实后端）：**无云部署/账号/OIDC/真实数据库/对象存储/备份 PITR**；无认证中间件、真实 RemoteRepository、同步服务端、导出/删除/撤销 Worker、pgvector、多设备验收；未接入 App（仍 localStorage）；SQL 仅 PGlite 验证，未在真实供应商角色/连接池/合规环境验证；`archive_worker` 未自动创建，`export_jobs` 无学生字段需 D-3 Worker 重验范围；供应商/区域/预算/保留期/儿童隐私法务与最终许可证需用户确认。

### 25. Phase D-2：离线 Outbox、幂等同步客户端、Feature Flag 与 RemoteRepository 骨架

- 新增 ADR [`0012-archive-sync-outbox.md`](docs/adr/0012-archive-sync-outbox.md)、`archiveSync.ts`、`archiveOutbox.ts`、`archiveRemoteRepository.ts`。**无真实后端/账号/同步端点，feature flag 默认关闭，App 未接入，前端 bundle 不变。**
- Feature flag `yaya-archive-sync-enabled-v1`：仅 `'true'` 启用，无 UI 开关；未启用时 RemoteRepository 抛 `ARCHIVE_SYNC_DISABLED`。
- Offline outbox：`SyncOutboxStore` 抽象 + Memory 测试实现 + **真实 IndexedDB 适配器**（`yaya-archive-sync-v1/outbox`，按 createdAt→localId 排序/持久化/删除；浏览器测试写入→重开→回读→删除）。`localId` 由 scope+eventId FNV 确定性生成；每次 put 严格校验。
- 同步客户端：enqueue 校验 actor `write_learning`/事件作用域/deviceId 统一为客户端、同事件幂等不入队两次；flush 同实例串行化、只取到期条目、默认 20/最大 50 批量（NaN 回退）、按 eventKey 去重；回执 accepted/duplicate 必须是发送子集（跨表重复/坏 serverTime 拒绝）；**先持久化游标再删已确认条目**（游标保存失败不丢事件）；网络失败/部分/坏回执保留并指数退避（1s→5min），不丢 outbox、不推进游标；**单实例串行化下游标 max 只增**（可选按 scope+device 隔离的 localStorage 游标，不匹配游标被忽略；跨标签/跨实例共享游标仍可能回退，D-3 需 Web Locks/服务端 CAS）。
- HTTP transport 占位：`POST /api/archive/sync/push` + 可选 Bearer；校验状态/JSON/回执；**服务端路由未实现**，测试用 fake fetch，不发真实网络。
- RemoteRepository：`ArchiveRemoteApi` 抽象 + `createRemoteArchiveRepositories`（flag 门控 + actor 预检后委托；child 仅 append、member 只读；不套本机单家庭限制，最终由服务端 RLS 判定）。无 HTTP RemoteApi 实现。
- 边界：无拉取/多设备合并/冲突解决、无真实同步 API/认证 token/定时同步/后台 flush/死信/限流抖动；**无跨标签/跨进程锁**（不同实例并发 flush 可能重复发送，依赖服务端 eventId 幂等，at-least-once 非 exactly-once）；IndexedDB 仅 Chromium 测试（Safari/iOS 未验证）；无效 IDB 记录被过滤但不清理；outbox 无配额/清理/attempts 上限；HTTP transport 无 timeout/401 刷新/429 Retry-After、serverTime 仅 Date.parse；feature flag 无 UI；未做真实后端/多设备验收。

### 26. Phase D-3：导出/删除/同意撤销任务编排与只追加审计（本地适配器）

- 新增 ADR [`0013-archive-lifecycle-jobs.md`](docs/adr/0013-archive-lifecycle-jobs.md)、`archiveAudit.ts`、`archiveDeletion.ts`、`archiveExport.ts`、`archiveRevocation.ts`。**纯编排 + 内存适配器测试；无真实 DB/对象存储/向量/缓存/备份/Worker，无 API/UI，未接入 App。**
- 审计：`ArchiveAuditEntry/Sink` 只追加、重复 auditId 拒绝（随机 nonce 防 same-now 重试冲突）、按家庭读取；不写原始媒体/正文/对象 key/token；残留明细只写 `manifest.residual`，审计只写 residualCount/固定摘要；adapter 原始错误只留 manifest 步骤 error，不回显审计/failureReason。
- 删除：`queued→running→completed|failed`，失败可恢复；manifest 五步 `database_rows → object_storage → vector_index → cache → backup_retention`；执行前校验步骤完整；对象/向量/缓存失败或 verifyCleanup 残留/畸形不 completed；备份仅按 retentionDays 调度（scheduled，不立即物理删除）；completed 重跑幂等；`family` 仅 admin/service、`student` 受白名单、`consent` 仅 admin/service（不旁路撤销）；**`document/asset` 自 §27/D-4a 起强制 ownership resolver**；跨家庭拒绝；审计 requested/failed/completed（只数量/check）。
- 导出：admin/parent/service，受限 parent 白名单；过期/无效 expiresAt 任务 failed 不写对象；payload 仅允许学生；递归查 `familyId/family_id` 跨家庭泄漏 fail-closed 不写对象；checksum/bytes/expiry、writer 返回 bytes 必须等于正文 UTF-8 长度否则 failed；writer 失败 failed（安全摘要，不回显原始错误/正文）；审计 requested/completed/failed；completed 重跑幂等。
- 同意撤销：先家庭级 manage_consent 资格校验再读 consent（跨家庭不泄露存在性）；学生级白名单外与不存在统一 INVALID_EVENT；家庭级仅 admin/service；`revokedAt` → 审计 → follow-up targets（自动补 studentId 供白名单）建/执行删除；失败 errors+failed job 不伪造完成；重复撤销幂等。
- 边界：无真实 DB 事务/对象存储/孤儿对象枚举/向量/缓存/备份/Worker/队列/定时重试/审计链/API；`deletion_jobs`/`export_jobs` SQL 表未接内存 job；`verifyCleanup` 依赖适配器；残留失败后重试只再 verify（需人工清理或按旧 manifest 重放）；consent 撤销与 follow-up 清理非原子，已撤销后重复调用不会自动重试 failed deletion；返回 auditEntries 未合并 follow-up 审计；scanForeignFamily 只识别字符串 familyId/family_id；execute 不重新认证 actor（job 须来自可信 Worker/DB）；**document/asset 删除自 D-4a 起强制服务端 ownership resolver（见 §27）；D-4b 已提供可选 0003 + SQL resolver（§28，PGlite 本地验证；未执行迁移/未回填/未部署/未接 API）**；无真实云端/恢复演练/合规验收。

### 27. Phase D-4a：document/asset 删除目标的服务端归属解析强制

- 新增 ADR [`0014-archive-target-ownership.md`](docs/adr/0014-archive-target-ownership.md) 与 `archiveOwnership.ts`：`ArchiveOwnershipResolver`（接口 + 内存测试实现）、`resolveOwnedDeletionTarget`。
- `createDeletionJob` 删除 `document`/`asset` 现在**必须**传 `ownership`（缺 resolver 即使 admin 也 `ARCHIVE_INVALID_EVENT`）；先家庭级 delete 资格校验再解析，解析归属 `studentId` 非空须过 `actorCan(...,'delete')`（受限 parent 仅白名单，越权/不存在统一 `ARCHIVE_INVALID_EVENT`），`studentId:null` 仅 admin/service（其他身份统一 INVALID_EVENT）；声明 `studentId` 与真实归属不一致拒绝；自定义 resolver 返回 undefined/缺字段比照归属无效；manifest 回填服务端解析值，不采信自报。
- `authorizeDeletion` 直接调用不再接受 document/asset（关闭 D-3 的直接旁路）；`revokeConsentAndPurge` 接受并透传 `ownership`，consent 的 asset follow-up 按真实归属校验。
- 测试：`archiveOwnership.test.mjs` 1 项 + `archiveLifecycle.test.mjs` 4 项更新（自报 a1 删 a2、缺 resolver、无归属家庭资源、consent follow-up）。
- 边界：**D-4a 本身只有接口 + 内存解析器 + 编排强制；无真实 DB 归属查询/API/UI/App 接入**（D-4b 另以可选 `0003_archive_ownership.sql` + SQL resolver 增补，见 §28）。D-1 基础 `textbook_documents`/`content_assets` 仍没有 `student_id` 归属列（0003 为可选迁移、未回填/未部署）；未执行 0003 时真实 document/asset 仅 admin/service 可删（无声明），有学生归属的 media-consent follow-up 因 consent.studentId 自动补充与 owner=null 不一致，**parent 与 admin 都会失败进入 errors（不伪造完成）**。不解决 student target 的存在性 oracle；resolver 异常上抛。

### 28. Phase D-4b：SQL 归属列迁移与真实数据库归属解析器（PGlite 验证）

- 新增 ADR [`0015-archive-ownership-sql.md`](docs/adr/0015-archive-ownership-sql.md)、可选迁移 [`0003_archive_ownership.sql`](docs/backend/0003_archive_ownership.sql)、`archiveOwnershipSql.ts`、`tests/archiveOwnershipSql.test.mjs`（2 项，PGlite）。
- 0003：`textbook_documents`/`content_assets` 增加可空 `student_id`（NULL=家庭级）；复合 FK `(family_id, student_id) → students(family_id, student_id)`，`on delete set null (student_id)`（删除学生只清归属、保留 family_id，不级联删内容）；索引；可重复执行；**不新增表/策略，RLS 不变**（未执行 0004 时 0002 表级 GRANT 覆盖新列；执行 0004 后 student_id 写权限被收回，只能经 admin RPC）。
- `createSqlArchiveOwnershipResolver(client)`：最小 `ArchiveSqlClient.query` 接口（PGlite/pg 兼容，不 import 驱动）；document/asset 按 family+id 读取 `student_id`，排除 `deleted`/`deleted_at`（pending_delete 仍可解析）；行缺失/跨家庭 → null；非法归属抛 `ARCHIVE_INVALID_EVENT`。
- PGlite 联调：复合 FK 拒跨家庭/不存在学生、删学生只清 student_id、重复执行幂等；真实 DB 归属解析 a1/a2/null/pending/deleted/跨家庭；受限 parent 用 SQL resolver 自报 a1 删 a2 被拒、a1 允许、owner=null 非 admin 统一 INVALID_EVENT；adminB 只读 family-b，跨家庭删除在解析前 FORBIDDEN。
- 边界：**可选迁移/解析器 + PGlite 本地验证；无真实云 DB/连接池/部署、无 API/Worker/队列、无 UI/App 接入**；既有 document/asset 未回填 `student_id`、无写入入口/触发器/导入校验；未执行 0003 时 SQL resolver 不可用；0003 单独执行时 parent 仍可经现有 family_parent_insert/update 写本家庭 `student_id`，**可先把 a2 资源归属改成白名单 a1 再经 resolver 删除**——**D-4c 的 0004（§29）已用列级权限+RPC 关闭该 archive_app 绕过**（未执行 0004 仍暴露）；owner=null 的 student-consent follow-up 仍失败（errors）；BYPASSRLS Worker 需依赖 actor/job 可信；未做真实 Postgres 角色/连接池验收。

### 29. Phase D-4c：归属写入加固——收回 student_id 列权限 + 仅 family_admin RPC

- 新增 ADR [`0016-archive-ownership-write-guard.md`](docs/adr/0016-archive-ownership-write-guard.md)、可选迁移 [`0004_ownership_write_guard.sql`](docs/backend/0004_ownership_write_guard.sql)、`tests/archiveOwnershipGuard.test.mjs`（2 项 PGlite）。
- 0004（接 0002+0003 后；可重复执行）：对 `archive_app` 收回 `textbook_documents`/`content_assets` 表级 INSERT/UPDATE；INSERT 按列授予除 `student_id` 外全部列；**UPDATE 进一步收回关联/定位列**（doc: document_id/family_id/student_id；asset: asset_id/family_id/document_id/storage_key/student_id）→ archive_app（含 admin/parent）不能直接写 student_id，也不能把 a2 asset 改挂 a1 document 借级联删除；title/status/deleted_at 等普通列仍可写；RLS/29 表/82 策略不变。
- 唯一归属写入入口：`app.set_archive_target_student(family,type,target,student)` SECURITY DEFINER（search_path 固定、revoke PUBLIC、grant archive_app）：仅 `family_admin` 可调用（跨家庭/其他角色 42504）；仅 document/asset、内部常量映射 + 参数化；同家庭学生校验（23504）、空串/首尾空白 22023；目标不存在/跨家庭 P0002；NULL=家庭级；只改 student_id。
- 闭合效果（PGlite 实测）：limited parent 直接 UPDATE/INSERT student_id（含 CTE/ON CONFLICT）→ permission denied；改 asset document_id/storage_key、改 doc document_id → permission denied；调 RPC → only family_admin；resolver 仍按 DB 返回 a2 → createDeletionJob 拒绝；admin 经 RPC 改归 a1 后 resolver 跟随（受控管理动作），asset-a2 仍 a2 被拒；`has_column_privilege`、PUBLIC 无 execute、RPC 权限已断言；admin 直写 student_id 也被拒（须走 RPC）。
- 边界：**可选迁移 + PGlite 本地验证；无真实云 DB/连接池/API/Worker/UI**；未执行 0004 时 D-4b 的 parent 改归属绕过仍在；0004 需在 0002+0003 后执行（以表 owner/迁移 role；SECURITY DEFINER owner 需可 UPDATE 两表并绕 RLS）；**若在 0004 后重跑 0002，其表级 grant 会恢复并重新暴露 student_id 直接写，必须再执行 0004（0004 幂等）**；未来给两表加列要补列级 GRANT（UPDATE 默认未授权）；service/BYPASSRLS 维护角色仍可直接写归属（依赖可信 Worker/运维）；family_admin 可任意改同家庭归属（管理员权限，非越权）；parent 无“上传并设置归属”的 RPC/API/导入 UI；**parent 仍可改 title/status/created_at/deleted_at 等非保护列（含软删除），真实 Worker 不得据软删状态直接物理删除；D-4 仍需评估**；不保证 asset 与 document 归属一致；无审计/审批/变更历史；不替代认证层 `app.current_user_id()` 可信设置；未跑真实 Postgres 角色/连接池/认证验收。`verifier18` 无阻断；其关联列/空串/PUBLIC 测试/文档建议已补。

### 30. Phase D-4d：SQL 审计 Sink 与 Job Store 映射（PGlite 本地验证）

- 新增 ADR [`0017-archive-job-store-sql.md`](docs/adr/0017-archive-job-store-sql.md)、`archiveAuditSql.ts`、`archiveJobStoreSql.ts`、`tests/archiveJobStoreSql.test.mjs`（2 项 PGlite）。
- SQL 审计 sink：`createSqlArchiveAuditSink` 写入/读取 `audit_logs`（append 前校验、重复 audit_id 主键拒、按家庭按时间读回、jsonb/timestamp 兼容、无正文/加密密钥；保留 D-3 既有安全摘要，导出 completed 含 `storageKey`）；需受控 Worker/维护角色（archive_app 无 INSERT 策略，伪造审计被 RLS 拒）。
- SQL Job Store：`createSqlArchiveJobStore` 映射 D-3 DeletionJob/ExportJob ↔ `deletion_jobs`/`export_jobs`（save/get/list、manifest jsonb、export payload 的 requested/allowed/manifest/failureReason、storage_key、expiry、completedAt；immutable 身份 WHERE 保护；无效 manifest 抛错；未知 null；list 排序）。
- **导出请求 payload 防护 `0005_export_request_payload_guard.sql`**：D-1 的 export_jobs INSERT 策略原未限制 payload；0005 要求 archive_app INSERT 请求 `payload='{}'`，防 parent 伪造 allowedStudentIds；store 的 export payload 必须带 `schemaVersion:1`，空 payload 请求行 `getExportJob` fail-closed，不会被当成“允许所有学生”的受控 job。Worker 仍须按 requested_by 重新授权并初始化 requested/allowed，不能只凭 payload。
- PGlite 实测：删除 job queued→completed 往返/审计 requested+completed 落库/重复审计拒绝/unknown null；导出 job 往返/checksum/storage_key/studentCount/受限 parent 学生映射/审计顺序与无正文；archive_app 可读本家庭 job、INSERT queued 空 manifest 请求、但完整 manifest save 被 RLS 拒、UPDATE 状态不生效、不能写审计；0005 后伪造 export payload 被拒、空 payload 请求可插入但不能直接加载。
- 边界：**只有 SQL 适配器 + PGlite 本地验证；无真实 Worker/队列/API/部署/UI，不自动接入 D-3 编排或 D-1 请求→Worker 流程**；app 请求行（deletion_jobs.manifest='{}' / export_jobs.payload='{}'）不能直接 store 加载（`get` 抛错；**`list` 遇任一请求行/坏行也整体抛错，Worker 无法列举，需请求专用读取/跳过，未实现**）；无 Worker 初始化/重新授权流程；**未执行 0005 时旧策略仍允许 parent 写任意 export payload，Worker 绝不能信任 payload**；无 claim/lease/乐观锁/并发互斥；job+audit 非原子事务；无轮询/重试/死信；未实现 blocked/expired 转换；无审计链/保留策略；store 需 worker/owner 连接（不含认证）；未做真实 Postgres/云验收。`SQL job 表未接内存 job` 旧边界仍基本成立（只新增显式 save/load 适配器，未自动接线）。

### 31. Phase D-4e：Worker 请求→job 的重新授权与初始化（PGlite 联调）

- 新增 ADR [`0018-archive-worker-request-reauth.md`](docs/adr/0018-archive-worker-request-reauth.md)、`archiveWorkerRequests.ts`、`tests/archiveWorkerRequests.test.mjs`（2 项 PGlite）、可选 `0006_deletion_request_target_guard.sql`。
- 请求读取：`listQueuedDeletionRequests`（仅 queued + manifest='{}'）/`listQueuedExportRequests`（仅 queued + payload='{}' + storage_key/completed 空）；`loadArchiveActorForRequest` 从 `family_memberships` 当前 active 行构造 actor（非成员/已撤销→null）。
- 删除请求→job：`createDeletionJobFromRequest` **先用 client 重读请求行**（仅 queued/空 manifest；已完成重放拒绝）；actor 必须等于 DB requested_by；重新校验 target 属于请求家庭（family targetId=familyId；student/consent 查 DB 同家庭；跨家庭/不存在统一 INVALID_EVENT）；document/asset 需 ownership resolver；复用请求 ID；job now 用 Worker `now`（不使用客户端可写 created_at）；requested 审计同 ID。D-1 允许 parent 的 doc-a2 请求被拒；**超级用户写入的跨家庭 family/consent/student 请求也被 Worker 拒**。
- 0006：重建 deletion_jobs INSERT 策略，family 要求 target_id=family_id+admin、consent 要求同家庭存在、student 继续白名单；可重复执行；未执行 0006 时 Worker 重校验仍拒绝。
- 导出请求→job：`createExportJobFromRequest` 重读请求行（仅 queued/空 payload/无 storage/completed）且不读 payload 授权字段；按 actor **当前** student_ids 重算 allowed（受限 parent 仅 a1、admin 全部）；requested=null；job now/expiry 用 Worker `now`（expiresAt=now+7 天，**不再用客户端可写 created_at/expires_at**）；复用请求 ID；测试源列 a1/a2 仍只导出 a1。
- `createDeletionJob`/`createExportJob` 新增受控可选 `deletionJobId`/`exportJobId` 覆盖（isArchiveId 校验）；默认行为不变。
- 边界：**请求→job 逻辑 + 0006 + PGlite；无 claim/lease/队列/并发锁/事务/真实 Worker/API/部署/UI**；list 后多 Worker 可重复处理（create 重读行但仍非原子）；请求处理前仍 queued，崩溃可重试；无拒绝/阻塞回写/失败审计；无轮询/重试/死信/blocked/expired；读取与执行/保存间仍有 TOCTOU；Worker now 重新计 expiry（旧请求不会自动失效，无最大等待时间）；请求不能指定学生子集；list 遇坏行整批抛错；limit 20/100 无分页；复用 ID 选项受控但不查重；测试用 superuser 为 Worker；未做真实 Postgres/云验收。

### 32. Phase D-4f：Worker claim / lease / 续租 / 完成守卫（PGlite 联调）

- 新增 ADR [`0019-archive-worker-claim-lease.md`](docs/adr/0019-archive-worker-claim-lease.md)、`archiveWorkerQueue.ts`、`tests/archiveWorkerQueue.test.mjs`（2 项 PGlite）、可选 `0007_worker_claim_lease.sql`。
- 0007：两 job 表加 `claimed_by/claimed_at/lease_expires_at/attempts` + attempts>=0 CHECK + claim 索引；重建两条 queued INSERT 策略要求 claim 字段为空/attempts=0（app 不能伪造 claim）；不新增表/策略数量；可重复执行。
- 原子 claim：`claimDeletionJob`/`claimExportJob` 用单条 UPDATE + 子查询 `FOR UPDATE SKIP LOCKED`；**仅 claim 已初始化 job**（manifest version=1 / payload schemaVersion=1；空请求先经 D-4e create+save）；queued 或 running 且 lease 过期可领；设 running/claimed_by/claimed_at/lease/attempts+1；可限定 familyId；lease 默认 60s/限制 1s–1h；now 由 Worker 传。
- 续租 `renewDeletionClaim`/`renewExportClaim`：worker+attempts 匹配才续；非持有者/错 attempts → null。
- 完成守卫 `finishDeletionClaim`/`finishExportClaim`：仅 completed/failed；`WHERE workerId+attempts+status='running'`；成功 true/0 行 false；写回 manifest/payload/状态/完成时间/expiry，清 lease，保留 claimed_by；过期重领后旧 worker 写回被拒。
- 测试：删除/导出各覆盖 claim→他人 claim null→续租→execute→错 worker false→正确 finish true→completed 不再可领；过期重领 attempts=2、迟到 w1 finish false、行仍 w2 running、w2 finish true；app 不能插入 claimed_by/attempts 的请求；payload/storage/studentCount/allowed 保留。
- 边界：**claim/lease 逻辑 + 0007/0008 + PGlite；无轮询/队列 daemon/真实 Worker/API/部署/UI**；**store.save*Job 现依赖 0007 的 claimed_by 守卫列；claim/finish SQL 还引用 0008 的 next_attempt_at/max_attempts，故 0007+0008 是 D-4f 函数必需（D-4d/D-4e 测试加载 0007；D-4f/D-4g 测试加载 0007+0008）**；D-4g 的失败重试/退避/死信见 §33；无事务包裹 claim→execute→finish / job→audit / D-4e create→save；**租约不停止旧 Worker 外部副作用**（finish 只防 DB 覆盖；真实适配器须幂等）；PGlite 单连接顺序测试，未做真实 Postgres 多连接并发压测；`finish` 要求 lease 未过期（过期未重领也 false，需 renew 后再 finish）；`renew` 可延长过期未重领的租约/无上限，attempts 必填；`store.save*Job` 仅更新 queued 且未 claim 行（迟到 save 不重置 running）；claim SQL 要求数值 version/schemaVersion + steps/学生数组类型（坏行仍可能在 claim 后读失败成 running 至 lease 到期）；`finish` 不重验 target/ownership（用 claim 返回 job）；lease 时间来自调用方 now（跨 Worker 时钟偏差，生产应用 DB 时间/NTP）；`claimed_by` 无认证/FK/历史/告警；**重跑 0005/0006/0007 后须重跑 0008**；测试 superuser 为 Worker；未做真实 Postgres/云验收。

### 33. Phase D-4g：失败重试、指数退避与最大尝试（死信边界）

- 新增 ADR [`0020-archive-worker-retry-backoff.md`](docs/adr/0020-archive-worker-retry-backoff.md)、`tests/archiveWorkerRetry.test.mjs`（2 项 PGlite）、可选 `0008_worker_retry_backoff.sql`。
- 0008（0001+0002+0005+0006+0007 后最后执行；可重复）：两 job 表加 `next_attempt_at`、`max_attempts`（默认 5，CHECK 1..20）+ retry 索引；重建 queued INSERT 策略要求 next_attempt_at 空、max_attempts=5（app 不能伪造/放大重试）；**重跑 0005/0006/0007 后须再跑 0008**。
- claim 扩展：`attempts < max_attempts` 且（queued/failed 且 next_attempt_at 空或到期；或 running 且 lease 过期）；claim 清 next_attempt_at、attempts+1。failed 达到 max_attempts = 死信（不再可领；无独立 dead_letter 状态）。
- finish failed：attempts < max_attempts 时 `next_attempt_at = now + min(300s, 2^(attempts-1)×1s)`（1s→2s→…→300s）；completed/死信 next=null；仍要求 worker+attempts+running+lease 未过期。
- PGlite 实测：删除/导出首次 failed → 退避 1s → 未到期 claim null → 到期等号重领 attempts2 → 成功 completed（next 清空）；max_attempts=2/1 死信（next null、不再可领）；app 不能设 max_attempts/next_attempt_at。
- 边界：**重试逻辑 + 0008 + PGlite；无轮询 daemon/真实 Worker/API/部署/UI**；无死信表/告警/人工重放 UI/独立状态；无 jitter；退避基于 Worker now（时钟偏差）；无事务；租约不停止旧外部副作用，适配器须幂等；**running 过期且 attempts>=max 不会自动转 failed/死信，会停留 running**；无 attempts 历史/指标；D-4f/D-4g 测试均加载 0007+0008（claim/finish SQL 依赖 0008；D-4f 的“failed 不可重领”仅在未加载 0008 时成立）；测试 superuser 为 Worker；未做真实 Postgres/云验收。

### 34. Phase D-4h：单次 Worker tick 编排（初始化→claim→execute→finish→审计）

- 新增 ADR [`0021-archive-worker-tick.md`](docs/adr/0021-archive-worker-tick.md)、`archiveWorkerRun.ts`、`tests/archiveWorkerRun.test.mjs`（4 项 PGlite；D-4h 2 + D-4k 2）、可选 `0009_request_row_shape_guard.sql`。
- `runArchiveWorkerTick({client,workerId,familyId,ownership?,deletionAdapters?,exportSource?,exportWriter?,audit?,now?,leaseMs?,maxInitialize?})`：
  - 初始化本家庭 queued 请求（每类扫描最多 100 条；**maxInitialize=成功条数 10，D-4k 起错误不占成功槽**，成功数达上限即停；**maxInitialize:0 真正跳过初始化**）：load actor→D-4e create（重读/重授权→D-3 job→requested 审计）→store.save（完整 manifest/payload）；单条失败进 `initialized.errors`，不阻塞其他请求，请求保持 queued（后续 tick 重试；无拒绝/阻塞回写）；**前 10 条失败不再饿死第 11 条合法请求（D-4k），但前 100 条均失败（≥100 条连续失败）仍可能挡住后面（无游标/轮转）**。
  - 每次 tick 处理一个 job：deletion 优先，claim→execute（D-3 + audit）→finish 守卫；否则 export claim→execute→finish；返回 `{initialized,processed}`，`processed.leaseLost` 表示 finish 失败。
  - 同一 tick 同一 now；跨 tick 重试由调度器传新 now；deletion 优先可能使导出饥饿；每 tick 仅一个 job。
- 0009：CHECK 约束 job/target ID 格式与 created_at 2000–2100 区间（拒 ±infinity/极端年份），防 app 畸形行毒化整族 list/tick；可重复；未执行时风险仍在；已有非法行会致迁移失败。
- 测试：0009 拒坏 ID/infinity；maxInitialize:0 空转；删除 tick 成功（student-a1）+ doc 请求无 ownership 初始化错误不阻塞、doc 保持 queued/无审计、第二 tick 空转；导出 tick 失败退避→tick 空转→到期重领成功（attempts2、输出仅 a1、审计 requested+failed+completed、storage_key/studentCount/allowed 保留）。
- 边界：**单 tick + PGlite；无 daemon/定时器/while/sleep/信号/并发池/真实 Worker/API/部署/UI**；调用方自行调度；必须传 familyId；无 family 发现；无事务（初始化/claim/execute/finish/audit 可能部分写；requested 审计可能重复；异常路径无审计）；租约不停止外部副作用，适配器须幂等；**冻结 now：tick 内不会因真实执行耗时 leaseLost；leaseLost 只在 DB finish 0 行（外部重领等）时 true，不表示审计/外部副作用未发生**；无 sleep 等到期、无死信表/告警/人工重放；初始化错误不持久化；**D-4k 起前 100 条内错误不占成功槽，但前 100 条均失败（≥100 条连续失败）仍可挡住后续（无游标/轮转）**；**D-4h 时已初始化 job 到期重领不复核成员关系/权限（D-4i/§35 已为 tick 内 claim→execute 增加复核；直接 claim→execute 的原语调用方仍不经过）**；初始化错误/意外 failureReason 为截断原始 Error.message（仅返回调用方、不持久化）；0009 未执行时 app 畸形行可令 list/tick 抛错；同刻审计顺序不保证；superuser Worker；未做真实 Postgres/云验收。

### 35. Phase D-4i：claim 后按当前 DB 成员关系重新授权（tick 内）

- 新增 ADR [`0022-archive-worker-claim-reauth.md`](docs/adr/0022-archive-worker-claim-reauth.md)、`tests/archiveWorkerReauth.test.mjs`（3 项 PGlite）。
- `runArchiveWorkerTick` 在 claim 之后、execute 之前复核：deletion 先用 `assertDeletionTargetBelongsToFamily` 查 DB 当前 student/consent 同家庭归属（目标被移出家庭/删除也拒），再用 `createDeletionJob`（不传 audit）重走 target/ownership/角色校验；export 用 `createExportJob` 重验导出权限并检查 **allowed 单调收紧**（job.allowed 必须 ⊆ 当前 allowed；job 全量但当前受限→拒）。复核失败：不调用 execute/adapter/writer，构造安全 failureReason failed job，`finish*Claim(..., retryable:false)` → **attempts 置 max_attempts、next null = 永久失败/死信**，并写 system `archive.*.failed` 审计（reason authorization_changed/attempts/detail；审计失败被吞）。
- `finish*Claim` 新增 `retryable?: boolean`（默认 true）；false 时把 failed 的 attempts 置 max_attempts。
- 测试：导出/删除撤销 limited parent 后 tick1 失败→tick2 到期重领→复核失败不写入/不调用 adapter、DB attempts5/next null/storage null/verified false、安全 failureReason、3 条审计（requested+2 failed，system/authorization_changed/retryable false/attempts2）、tick3 不再可领；student 目标被移出 family 但请求人白名单仍含该 ID → 复核拒、不调用 adapter、system 审计 detail='ARCHIVE_INVALID_EVENT'。
- **D-4j 安全收尾**：审计 detail 不再落原始 Error.message，只映射安全错误码（`ACTOR_INVALID`/`EXPORT_SCOPE_CHANGED`/`ARCHIVE_INVALID_EVENT`/`ARCHIVE_FORBIDDEN`/`ARCHIVE_INVALID_SCOPE`/`UNEXPECTED`）；`finish*Claim` 的 `retryable` 运行时若为非布尔且非 undefined 抛 `ARCHIVE_INVALID_SCOPE`（D-4f 测试补断言）；`initialized.errors`/意外 `failureReason` 仍是截断原始 Error（仅调用方返回、不持久化/不入审计）。
- 边界：**只在 tick 内复核**（直接 claim→execute 的原语调用方不经过）；复核与 execute 之间仍有 TOCTOU；无事务；审计 append 失败被吞（仍永久失败但无审计）；**仅 finish 成功时写 system failed 审计**，leaseLost 时 attempts 未置 max 且不写审计（DB 仍 running，后续重领再复核）；永久失败消耗剩余 attempts（DB attempts=max，claim/审计保留本次 attempts）；无 attempts 历史/独立 dead_letter 状态/告警/人工重放/UI；无 daemon；superuser Worker；未做真实 Postgres/云验收。

### 36. Phase A-2b-4：家长跳过当前活动（live / 导学小课堂 / 绘本引导共读）

- 新增 ADR [`0023-parent-skip-live.md`](docs/adr/0023-parent-skip-live.md)；`App.tsx` 新增 `parentSkipped` 信号、实时课堂“跳过当前活动”按钮（`starting || realtime.active` 时与“结束”并列）、`skipLiveLesson`。
- 跳过：`parentPaused=false, parentSkipped=true` → flush/cancel/realtime.stop/stopSpeech → 回写 `interrupted`，`resultSummary='家长跳过当前活动：不把跳过当作学习证据，不自动推进新内容'`；即使句卡全部播完也不标 completed；`planRef`/decision 保留。
- 重规划：输入新增 `parentSkipped`（completed 时不生效）→ 建议 `data-action='pause'` / `data-strategy='pause_and_resume'`，显示“家长已跳过当前活动…等待下一次规则重算”；不自动推进/不新增 decision、不新增 evidence（已有 evidence 保留，不把跳过当掌握）。
- 结束按钮清 `parentSkipped`（保持暂停/网络归因）；跳过清 `parentPaused`；`recordTeachingDecision`/新活动/切模式清全部信号；**live 结束 effect 用 `parentSkipRef` 而非把信号放进依赖，避免“跳过→立即再开始 live”时新 decision 在 starting 阶段被旧信号提前结算 interrupted**（verifier25 阻断回归）。
- Playwright 新用例（`decisionOutcome.spec.ts`）：点击跳过→开始按钮可见/跳过消失→outcome interrupted 同 decision/planRef→resultSummary→建议 pause/parent_skip 文案→decision 条数不变；**跳过后 evidence 条数不变；随后再次开始 live→新 decision 无 outcome（starting 不被旧 parentSkipped 提前结算）→正常结束仍为暂停语义 interrupted/家长已暂停**。
- **导学/绘本引导共读**：`GuidedLesson` 顶栏（非 finished）与 `GuidedBookReader` 顶栏（非 finished/wrapping）新增“跳过当前活动”按钮（`onSkip`/`onGuidedSkip`）；`skipGuidedLesson`/`skipBookReading` 同样设 parentSkipped→settle interrupted 精确跳过文案→关闭当前活动（导学/绘本）→不自动推进、不新增决策；自由翻读不传 onSkip、无跳过按钮（仍普通退出/不在 decision 链）。`skipBookReading` 不依赖 App 侧 `bookSession.mode`（**自由翻读顶栏→引导共读是 BookReader 内部切换，App 的 mode 可能仍为 free**；依赖它会静默失效，verifier26 阻断回归）。
- 测试再增 2 项 Playwright：导学点击跳过→lesson 关闭→outcome interrupted 同 id/planRef→决策数不变→parent_skip 建议；绘本引导共读点击跳过→reader 关闭→同断言→自由翻读无“跳过当前活动”按钮→**自由翻读顶栏“引导共读”→跳过→reader 关闭/新 decision interrupted 同 id/精确跳过文案/parent_skip 建议**。
- 边界：**live + 导学小课堂 + 绘本引导共读**；自由翻读/听词点图/演示无跳过；导学/绘本普通退出仍是既有 interrupted 原因、不写 parentSkipped；finished/wrapping 时隐藏跳过，且**本 decision 已产生终态 outcome（含“再练一次/再读一次”重启后）也隐藏跳过**（outcome 仍 completed/incomplete 不能再标 parent_skip）；无纠正/调整目标入口、无其它 live 策略执行（repeat_same_prompt 已由 §37 执行）、无暂停锁定、无统一 Agent replan、无 `/api/teaching/replan`；跳过不删除已有证据；连接中跳过/无 live activeDecision 可写时（含 live 被导学替换后）只停连接、不写 outcome，信号保留到下个新决策清零；不持久化独立跳过事件；无后端/API/多设备。**UI 102、Node 467、build 主 JS 约 711.91KB**（当前树；D-4j 当时为 101/463/709.92）。

### 37. Phase A-2b-4c：实时课 `repeat_same_prompt` 真实执行

- 新增 ADR [`0024-live-repeat-execution.md`](docs/adr/0024-live-repeat-execution.md)、`tests/liveRepeat.spec.ts`（1 项 Playwright）。
- `useRealtimeTutor.speakText` 兼容旧 `learningCardId: string`，也可传 `{learningCardId?, sentenceId?, translation?}`；带 `sentenceId` 的 playback 更新 App `lastPlayedSentence` 并走既有 exposure 记录。
- 当**当前 active decision 是 live**（`kind==='live_dialogue'`，且 activityKey 与 `liveActivityRef`/advice 一致）+ `realtime.active` + 建议 `strategyId='repeat_same_prompt'` + 已有上一次句卡 + 本 decision 未重说过 → `下一步策略建议` 显示 **“按建议重说上一次句卡”**；点击通过同一实时朗读通道重说同一句（`conversation.item.create` + `response.create`），成功后 `recordReplanUsage(strategyId:'repeat_same_prompt', decisionId, activityKey, rule-only c1)`，按钮隐藏（**同一 decision 最多一次**）；`speakText` 失败不消耗 usage/不隐藏。**进入导学/绘本时 live 连接仍 active，但 active decision 已换——必须靠 active.kind/activityKey 隐藏按钮，不能重说旧 live 句卡**（verifier28 阻断回归）。
- 重说完成按 `sentenceId` 记录 live exposure 证据；不新增 outcome/decision、不完成活动、不宣布掌握；usage 计入 30 分钟重说预算，建议随后重算（预算耗尽可转 pause）。
- **A-2b-4d 回归加固**：抽 `src/lib/liveRepeat.ts` 的 `canRepeatLiveSentence` 纯守卫（当前 live decision+live activityKey+advice 一致+未重说；guided/绘本/无 active/其它策略/已用全部拒绝），新增 `tests/liveRepeatPolicy.test.mjs`；`liveRepeat.spec.ts` 改为两句对话（第 3 次 talk 换第二句）并等每个 `response.create` 再回包，显式断言按钮重说的是最后一句、exposure `targetId=第二句`；`decisionOutcome`/`guidedReading` 在“再练一次/再读一次”后断言跳过按钮 count=0，锁住 `outcomeSettled` 隐藏；`archiveWorkerQueue` 补 export `retryable:0` 拒绝；`archiveWorkerReauth` 新增白名单收紧→`EXPORT_SCOPE_CHANGED` 用例（共 4 项）。
- 边界：**仅 live `repeat_same_prompt`**；`shorten_sentence` 等 planned 策略、pause 仍只显示建议；**每 decision 一次；新 decision 会清内存 state/guard，但 usage 是 30 分钟全局预算——窗口内已用过 repeat_same_prompt 时新 live 建议可能直接 pause、按钮不出现**；非本地音频回放（经 TTS 逐字朗读，依赖模型行为/音色节奏可能不同）；无 `sentenceId` 的开场/非计划内容无按钮；每 decision 仅一次（非 maxRepeats 次）；`liveRepeatDecisionId` 仅内存；usage 已写 localStorage；`recordReplanUsage` 异常时可能已发声但无 usage；不改变完成标准/课堂进度；无服务端审计；无真实百炼/真机验证。UI 102、Node 467、build 主 JS 约 711.91KB。

### 38. Phase D-4k：Worker tick 初始化头部阻塞修复（maxInitialize 计成功数）

- `runArchiveWorkerTick` 初始化改为：每类 `listQueued*Requests(client, familyId, 100)`（扫描最多 100 条 queued），`maxInitialize` 表示**成功初始化条数**（默认 10），成功数达到上限即停；错误进 `initialized.errors` 但不占成功槽，被拒请求保持 queued/空 manifest。
- 修复前：列表 `limit=maxInitialize=10`，前 10 条无 ownership 的 doc 失败会占满槽位，第 11 条合法 student 请求永远被饿死（verifier23 指出）；现在 10 条失败后第 11 条仍在本 tick 被初始化并 claim/execute/finish。
- 测试 `archiveWorkerRun.test.mjs` 新增 2 项（D-4h 2 + D-4k 2 = 4 项）：① 10 条 doc 无 ownership 排前 + `del-z-good` student-a1 → errors=10、initialized.deletion=1、processed del-z-good completed；10 条 doc 保持 queued/空 manifest、只有 good 有 requested 审计；② maxInitialize=2 + 3 条合法 student 请求 → 只初始化前 2 条（cap-01 completed、cap-02 queued 已初始化、cap-03 queued 空 manifest），下次 tick 才初始化 cap-03 并完成 cap-02。
- 边界：每类最多扫描 **100** 条；**前 100 条均失败（≥100 条连续失败）**仍可能挡住后面请求（无游标/轮转/拒绝状态）；`initialized.errors` **每类最多 100 条、两类合计最多 200 条**，仍不持久化/无告警；`maxInitialize=0` 仍跳过初始化；成功数达上限后同 tick 未扫描的请求留到下次；无 daemon/真实 Worker/API/UI；Node 467、UI 102、build 主 JS 约 711.91KB。

### 39. Phase D-4l：真实 PostgreSQL 17 本地验证 + 自托管部署包（云上待下月）

- 新增 ADR [`0025-real-postgres-deploy-pack.md`](docs/adr/0025-real-postgres-deploy-pack.md)、[`deploy/`](deploy/README.md)（Docker Compose PostgreSQL 17、`.env.example`、迁移/登录角色/校验/备份/恢复、OSS RAM 策略模板）、`scripts/postgres-smoke.mjs`、`pg@8.13.1` 依赖与 `npm run smoke:postgres`。
- **本机 Docker 真实 PostgreSQL 17 验证**：0001–0009 全部成功（**29 表/82 策略**）；真实 `archive_app` 登录角色 RLS 插请求/伪造 `claimed_by` 被拒/UPDATE 0 行；`archive_worker`（BYPASSRLS）真实连接跑通 `runArchiveWorkerTick` 的删除+导出→completed→audit；导出只含允许学生；0009 坏 ID 拒；`POSTGRES-SMOKE-PASS`。另验证 `bootstrap-roles.sql`/`verify.sql`（`VERIFY-OK`）与备份→`pg_restore --no-owner` 到新库后 82 策略+两角色 GRANT/BYPASSRLS 保留。
- **部署包**：`deploy/migrate.sh`（按 0001→0009）、`bootstrap-roles.sh`（`archive_app` 登录+`archive_worker` LOGIN/BYPASSRLS，密码走 psql 变量/.env）、`verify.sh`、`backup.sh`（pg_dump -Fc + 可选 ossutil）、`restore.sh`（只恢复新库，保留 GRANT）、`_compose.sh` 兼容 `docker compose`/`docker-compose`、`oss-policy.example.json`、`cron.example`。`.env`/`backups/` 已忽略。
- **用户决定**：云账号下月再准备；先本地/自托管（闲置笔记本跑后台、PostgreSQL 17 本机安装、本地磁盘对象存储，OSS 以后接）。当前未部署到用户 ECS/阿里云 OSS；本机验证容器/卷已清理。
- **复核后加固**：`migrate.sh` 无账本、仅空库首次（重跑 0001 会失败；0008 需在 0005–0007 后、0009 只加 CHECK）；`bootstrap` 拒绝 `CHANGE_ME_*`/短密码；`verify` 断言 app 非 superuser/BYPASSRLS、worker 非 superuser；`backup` 先 `.tmp`+`pg_restore -l` 校验再改名；`restore` 先归档预检、失败提示 `dropdb` 半恢复库；`postgres-smoke` 仅 loopback、改集群级角色但记录并回收新建角色（同容器连跑两次通过）、残留 3 个匿名卷已清理；`pg-protocol@1.16.1` 的 CVE-2026-142201 无修复版提示（连接参数仅本地 `.env`，后续不得让不可信输入影响 database/application_name）。
- **仍未实现/不能宣称上线**：真实同步 API/OIDC/连接池事务适配、常驻 Worker/调度、真实 OSS/本地磁盘对象存储适配器、签名 URL/孤儿清理、pgvector/缓存/备份到期；App 仍只用 localStorage；单机无 HA/PITR、备份未加密、镜像未固定 digest、`.env` 文件密钥、Docker Hub 国内拉取可能需镜像；无真实儿童数据/合规评审/顶层 LICENSE。Node 467、UI 102、build 主 JS 约 711.91KB；`pg` 不进 App bundle。

### 40. V1.0 单设备收尾：阶段 A 现状审计（2026-12-22）

- 用户指定最新方案：《Yaya Little Talks V1.0 单设备收尾与轻量多 Agent 实施方案》（2026-12-22，本机文件）→ 本仓按单设备 V1.0 范围冻结，先审计再修阻塞，不把多设备同步/完整 Worker/复杂多 Agent 作为发布前置。
- 审计交付：[`docs/release/v1.0-current-state.md`](docs/release/v1.0-current-state.md)、[`v1.0-blockers.md`](docs/release/v1.0-blockers.md)、[`v1.0-acceptance-matrix.md`](docs/release/v1.0-acceptance-matrix.md)。基线 HEAD `aa572ac`；Node 467 pass、Playwright 102（CI run 52）、build 711.91KB。
- 结论：**仅本机回环访问前提下无已证实 P0**（同网 LAN 暴露时 0.0.0.0 + 占位管理员密码不满足该前提）；10 步闭环尚未完整（缺家长目标、AssessmentResult/学习报告），并有 P1 数据正确性（600 条证据截断抹状态、播放未完成仍记 exposure、清空不完整、全播完后跳过 classroom 已推进、保存失败静默/旧备份部分合并）；条件性公网 P0（Cloudflare 路径限流绕过、未设口令开放、占位管理员密码）与 LAN 默认监听须在手机外网访问前修。**不能宣称 V1.0 已收尾或真实设备/百炼已验收。**
- 后续按 blockers 顺序：B1 数据正确性 → B2 播放/跳过一致性 → B4 启动交互 → B3 学习报告/评估/目标 → C Agent 规范化 → E 安全隐私 → D/F 验收记录与发布文档。真实设备/模型项未执行前全部标“未验收”。

### 41. V1.0 B1a：证据保留优先 + 实时播放门控（2026-12-22）

- 修复阶段 A 审计的 P1-1/P1-2，ADR [`0026-v1-b1-evidence-playback-gate.md`](docs/adr/0026-v1-b1-evidence-playback-gate.md)：
  - **证据保留**：`evidence.ts` 新增 `compactEvidenceEvents`；**核心学习证据（selection/speech_target）600 + exposure 200 + vocalization 100（分开计数，总≤900；新追加必保留；按对象集合保留，重复 ID 不超限）**；`appendEvidence`/`migrateLegacyExposures`/`migrateEvidenceLedger` 统一压缩。追加 800 条曝光/700 条 vocalization 不再抹掉 3 条独立理解形成的 `likely_mastered` 与 `nextReviewAt`；`migrateEvidenceLedger` 重载一致。若核心学习证据 >600 仍只能留最新 600。
  - **播放门控**：`useRealtimeTutor` 在 `audio.play()` 被拒时置 `playbackBlockedRef` + `onPlaybackBlocked`，`onplaying` 才解除并 `onPlaybackStarted`；App `onAssistantDone` 在 blocked 时不记卡片/句卡 exposure、不设置 `lastPlayedSentence`，提示“声音未播放，本次不会记为已听…”，因此 live 活动不自动完成、live repeat 不出现；新 session 开始前清 blocked；`response.done` 仍计会话回合/显示文本。
- 测试：`learningEvidence.test.mjs` 新增证据截断/发声挤占回归；新 `tests/v1PlaybackGate.spec.ts`（真实 AudioContext 轨触发 ontrack + 去 autoplay + `play()` reject → 等 250ms 后 exposure=0/无 outcome/classroom 非 completed；二次沉默 repeat 建议但无按钮；派发 playing 后 exposure=1；结束→interrupted）；`backup.test` 新增 900 条往返。**Node 470、UI 103（3.3m）、build 主 JS 712.45KB（index-D5xW9eKF.js 712,445B）**。
- 边界：exposure 只是接触（≤200 是保留上限，家长“听过”计数超过 200 后只反映最近 200 条）；vocalization 只留最近 100；账本总上限从 600 变为 900；核心学习证据 >600 仍丢最旧；若 `play()` 拒绝晚于 `response.done` 仍可能误记（残余竞态，ADR 0026 已披露）；播放门控以 `play()`/`onplaying` 为准，**不证明真实可闻/静音/耳机/真机**；TTS/导学/绘本/点读曝光不走此门控。P1-3（全量清除）、P1-4（全播完后跳过 classroom）、P1-5（保存失败/恢复语义）、P1-6（报告/评估/目标）仍待。

### 42. V1.0 B1b：数据管理、跳过一致性与保存/恢复语义（2026-12-23）

- 修复阶段 A 审计 P1-3/P1-4/P1-5，ADR [`0027-v1-b1b-data-controls-consistency.md`](docs/adr/0027-v1-b1b-data-controls-consistency.md)：
  - **清空学习记忆**：现在清物品卡、证据、课堂进度、curriculum、决策/计划/run、replanUsage、会话、安全提醒与今日句卡（12 键 + 12 个 state/ref），保留设置、课程包/导入来源、家长授权与口令；按钮按“是否有任何学习记录”禁用；新 `localData.ts` 列表可测。**清空/全清/导入前先丢弃待结算的参与窗口并清零 session refs，抑制 `stop()` 后 `finishSessionRecord` 回写旧会话**（直播中清空不会复活 sessions）。
  - **清除全部本机数据**：强确认后删所有 `yaya-*`、删 outbox IndexedDB，并 `clearPerformanceRecords()`（pagehide 空缓存不写 []，旧性能记录不会被写回）；reload 前再清一次，回默认空状态；旧设置/授权/口令/同步 flag/cursor/学习记录/旧性能记录全部消失；无关键保留；取消不删。备份说明更新为明文 JSON 含出生日期/来源等。
  - **全播完后跳过**：`reopenClassroomActivity` + `activityCompletedAtStart`；本次开始时未完成、最后一句曝光刚自动 completed → 跳过时撤回为 in_progress/completedAt null/activeKey 回 live，保留 exposures/liveSentenceIds；outcome interrupted；下次 evidence 仍可完成。历史已完成不降级。**`participationSignal=true` 时**：跳过先 `discardParticipationWindow()`（4s 待结算曝光丢弃，后续不回写 completed/推进）；结束课堂先 `flushParticipationWindow()`（保留已听事实）；清空/导入时重置 `sessionSignals`/`parentSkipRef`，旧“家长已跳过/暂停/网络失败”建议不再残留。
  - **保存失败不再静默**：主要持久化 effect 检查 `save*` 布尔，显示顶部 `role=alert aria-label="本机存储提醒"` 横幅（记录可能未保存、尽快导出备份）。
  - **设置页内联反馈**：`<dialog>` top layer 会遮挡外部 toast/横幅；设置页内新增 `notice`（`role=status`）与 `storageWarning`（`role=alert`）内联副本，清空/导入结果与存储失败在设置页打开时也可见；导入成功重置聊天为欢迎语。
  - **备份替换语义**：`importAll` 在同一事务写入备份键并移除“备份未包含但本机存在”的 11 个可选受管键（B3 加 `parentGoal`）；失败按逆序回滚（含被删键）；无关键/口令/授权不动。导入前先结束当前活动、停实时/语音、关导学/绘本/点图；成功 toast 明确“按备份替换、未包含可选记录已清除、口令与授权保留”。设置页保持打开显示结果。
- 测试：`localData.test` 2、`classroom.test` reopen、`backup.test` 替换语义、`v1DataSafety.spec.ts` 6（清空学习/全清并取消（含 performance 不复活）/保存失败警告/导入关闭导学/实时中清空不回写 session/导入后无旧跳过建议）、`v1SkipConsistency.spec.ts` 3（全播完跳/参与信号跳过/结束 flush）；既有家长跳过/清空/备份 UI 回归通过。**Node 475、UI 112（3.4m）、build 主 JS 719.04KB（index-foKgXehd.js 719,044B）**。
- 独立复核 `verifier34`：4 项复核阻断（live 中清空回写 session、参与信号跳过 4s 回写、全清 pagehide 写回性能记录、清空/导入旧建议残留）均已修复并由其 probe 复验；干净全量 UI 112/112、Node 475、build 719.04KB；无未解决阻断。
- 边界：清除不是安全擦除（不清浏览器磁盘缓存/已下载备份/系统备份）；reload 后会重建默认空数据；清空学习记录保留设置/课程/来源/授权/口令/persona/性能；保存失败横幅覆盖主要 App 持久化 effect，非全部次要写入；旧备份/坏备份事务回滚；备份仍明文；P1-6（AssessmentResult/LearningReport/家长目标）、B4、C、E、D/F 仍待。

### 43. V1.0 B3：规则考核评估、学习报告与家长学习目标（2026-12-23）

- **P1-6 规则版**：新增 [`learningReport.ts`](src/lib/learningReport.ts)（ADR [`0028-v1-b3-assessment-report-goal.md`](docs/adr/0028-v1-b3-assessment-report-goal.md)）：
  - `buildAssessmentResult` 从既有 `KnowledgeState`（`yaya-learning-policy-v1`）只读派生 AssessmentResult：每个有证据概念的状态/置信度/掌握估计/理解·表达·迁移计数/`evidenceIds`/`nextReviewAt`/规则说明；不写证据、不调用模型、不把完成记录当能力。
  - `buildLearningReport`：近 7 天阶段事实（学习天数、会话/分钟、曝光、发声、独立理解命中、转写样本、目标词命中）＋评估汇总＋薄弱点（只列 needs_review/developing，最多 3 个，带原因/建议/证据）＋复习建议（FSRS 排期，最近 5 个，标注到期）＋下一步（当前下一课计划前 3 步）＋原始证据 ID 追溯＋固定 caveat；标题明确“阶段计数=近 7 天，评估/薄弱点/复习=本机全部保留证据”。
  - 无证据不贴掌握/薄弱；报告为纯派生，不单独持久化，可由原始证据重算；**不是医学/发展诊断，未用真实幼儿数据校准**。
  - 修 B3 E2E 发现的时间窗口问题：报告 `now` 用真实当前时间，不能用挂载时 `clockNow`（否则刚产生的证据晚于它会被 7 天窗口排除）。
- **家长学习目标**：新增 [`learningGoal.ts`](src/lib/learningGoal.ts)（`yaya-parent-goal-v1`，仅一个目标）；设置页“学习报告”区可选当前课程 12 个目标或“自动”；`teachingOrchestrator`/`lessonPlan` 增加 `preferredGoalId/preferredGoalConceptIds`，**只调整自然顺序**——`needs_review → 到期复习 → 目标自然顺序`，不越过月龄/模式/家长选书，模型仍从合法候选选择；计划指纹包含目标；切换/导入后无效目标自动清除。
  - 备份新增可选 `parentGoal`（校验往返；旧备份清除旧目标）；清空学习记录保留目标，清空全部本机数据一并删除。
- **学习报告 UI**：设置页“学习报告”区展示阶段事实、评估汇总（证据较充分/正在积累/需要再复习/已接触）、薄弱点、复习建议、下一步（可定位 activityKey）、评估依据原始证据 ID；空态不伪造结论；顶部可选“本阶段学习目标”（适用性按真实规则：适龄且未完成活动与目标概念有交集；无适龄覆盖/活动全完成会标注暂不生效）。
- 测试：`learningReport.test` 3（只读/计数/薄弱点/复习/下一步、无证据、目标优先且不越过复习）、`learningGoal.test` 1、`backup.test` parentGoal 往返/替换/坏数据、`v1LearningReport.spec.ts` 2、`v1LearningLoop.spec.ts` 1（十步自动化 E2E：进入→内置课程→计划→导学完成 3 目标→证据→报告→下一步→刷新保留→备份导出）；`v1DataSafety` 清空保留 parentGoal。**Node 480、UI 115（3.7m）、build 主 JS 733.28KB（index-DcbQpr1r.js 733,282B）**；CI [run 57](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51199660828) success（`f80bb60`）。
- 边界：仍无真实 LLM 评估/发音评分/真实儿童校准；目标非硬约束、`objectiveId` 未改为目标 ID；报告不导出 PDF；10 步 E2E 是模拟/本机自动化，**真实设备 realtime/真机/公网未验收**（后续真实模型 5 条标准端点探针通过，见 §51；fake media realtime 见 §58）；B4/C/E/D/F 仍待。

### 44. V1.0 B4：启动就绪检查、启动防双击、下一步 CTA 与退出保护（2026-12-23，部分完成）

- **启动/配置检查**（ADR [`0029-v1-b4-startup-interaction.md`](docs/adr/0029-v1-b4-startup-interaction.md)）：`configStatus=loading|ready|unconfigured|unreachable`；`/api/config` 失败不再伪造 `configured:false`，`config=null`；页头不再误显“百炼已就绪”。新增 `aria-label="启动与配置检查"` 横幅：服务不可达（`role=alert`）提示确认本机服务已启动（默认 `与当前页面同源的地址（默认端口 5173，可用 PORT 配置）`）；未配置百炼（`role=status`）明确“演示与内置课程可用，实时/识图/语音未配置”，提示 `.env` 配置并重启；两者都有“重新检查”（请求序号防过期响应）。演示与内置课程始终可用。
- **实时启动防双击**：`liveStartPending` + `liveStartInFlightRef` + `liveStartSeqRef`；启动从 `chooseDecisionFor` 到 `realtime.start` 完成期间只允许一个流程；启动 pending 期结束/跳过/切模式/打开导学·点图·绘本/清空/导入会取消旧启动并立即释放锁（可马上重新开始；旧启动续体静默退出，不误报失败）。`starting`（pending + connecting）期间主按钮/导学/点图按钮禁用，避免连接窗口背后切活动；启动中仍可点“结束/跳过”取消并提示“已取消启动”。
- **下一步 CTA**：`下一课计划` 首个 `start_now` 步骤显示“开始下一步：{活动名}”：实时对话（需已配置，切 live 并启动）、听词点图（按该 activityKey 打开导学）、引导共读（打开对应绘本 guided）；活动缺失/未配置给出 toast；有活动进行中/打开中时禁用。不做自动连续开始。
- **退出保护**：`starting || realtime.active || 导学/绘本/点图打开` 时注册 `beforeunload`，刷新/关闭页面触发浏览器原生确认；无活动时移除。
- **全清与 beforeunload 的竞态（复核阻断已修）**：导学中经设置点“清除全部本机数据”时，应用自身 reload 通过 `suppressBeforeUnloadRef` 抑制额外离开确认，并在确认后退出导学/绘本/点图/旧计划状态；用户不会在清空确认后再被问“确定离开”，也不会因选“留下”让旧内存把已清数据写回。清空/导入的取消启动移到确认之后（取消确认不误伤启动中的 live）。
- 测试：`tests/v1StartupInteraction.spec.ts` 8（不可达→重新检查成功；未配置诚实区分；同步双点仅 1 次 offer；start_now CTA 直达听词点图；导学中 reload 触发 beforeunload；**导学中清空全部不额外弹 beforeunload 且旧状态不复活**；live CTA；引导共读 CTA）；全量回归 Node **480**、UI **123**、build **736.37KB**（`index-DfrZaoTC.js` 736,373B）；CI [run 59](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51207846790) success（`1b08e67`）。
- **边界/残余（B4 部分完成；按钮级确认 ADR 0032、config 超时/重试 ADR 0033、手动纯语音 ADR 0034、媒体失败自动降级 ADR 0035、主要直接切换确认 ADR 0036）**：结束/跳过/退出导学·绘本·点图的按钮级二次确认已由 ADR 0032 补上（见 §47）；`/api/config` 4 秒超时 + 一次自动重试已由 ADR 0033 补上（见 §48）；**默认仍 camera+audio；手动纯语音（§49）与全媒体获取失败自动仅麦克风一次（§50）已补**；自动降级仅覆盖媒体获取，不覆盖 preview/plan/网络错误；CTA 只覆盖第一个 `start_now`；真实设备权限/音频未验收；真实模型仅标准端点探针部分通过，真机未验收。

### 45. V1.0 C：轻量 Agent 职责登记、统一任务/结果协议与规则运行时（2026-12-23，部分完成）

- 审计与文档：新增 [`agent-responsibilities.md`](docs/architecture/agent-responsibilities.md)（六类职责如实登记 + 现状/缺口/协作边界）与 [`agent-contracts.md`](docs/architecture/agent-contracts.md)（AgentTask/AgentResult/日志/校验/运行时语义）；ADR [`0030-v1-c-agent-runtime.md`](docs/adr/0030-v1-c-agent-runtime.md)。
- **诚实结论**：六类逻辑职责 ≠ 六个自主 LLM Agent。可独立调用、独立校验并产出 `AgentResult` 的有 **Knowledge Analyst / Voice Script**（规则模板，0 次模型调用，保留旧 AgentRun）、**Assessment / Learning Analyst**（规则评估/报告，ADR 0037；无模型、无旧 AgentRun）以及 **Learning Planner 受限模型候选选择 wrapper**（`plannerAgent.ts`，ADR 0038；`callableModule:true`，完整规划编排仍是 Orchestrator 服务）；Teaching Tutor 是实时模型服务 + 课堂状态机。没有自由协作/递归/投票/黑板/独立微服务。
- 新增 [`agentRuntime.ts`](src/lib/agentRuntime.ts)：`AGENT_ROLES` 注册表；`AgentTask`（taskId/role/action/inputHash/evidenceIds/sourceRefKeys/budgetMs/maxAttempts/allowModel）；`AgentResult`（ok/fallback/error、rule/model/hybrid/service、output、attempts、durationMs、fallbackUsed、validation、errorCode）；同步规则 `executeRuleAgentTaskSync`（预算实测/校验/可选回退）；异步 `executeAgentTask`（预算硬超时 + AbortSignal、最多 3 次尝试、非法输出/超时/异常重试、规则回退且校验）；旧 `AgentRun` 保持不变。
- **实际接入**：`runKnowledgeAgents` 成功路径把 Knowledge Analyst → Voice Script 包装为两个 AgentTask/AgentResult（`taskResults`，预算 100ms、maxAttempts 1、校验、来源键），同时保留旧 `agentRuns`；未知概念等错误路径保持原行为。Learning Planner 的 `/api/teaching/choose`（7s/candidateId 白名单/服务端重验/c1 回退）与 Teaching Tutor 实时通道当时仍走既有实现；Learning Planner 后续由 ADR 0038 接入 hybrid 任务（见 §55；7s/白名单/重验/c1 回退不变），Assessment/LearningReport 纯函数后续由 ADR 0037 接入统一任务（规则、无模型；见 §54，仍非 LLM 评估）；**Teaching Tutor 实时模型仍未统一迁移**。（已如实列边界）
- **诊断日志**：仅内存任务摘要（最多 80 条；taskId/role/action/状态/mode/尝试/耗时/回退/错误码/≤20 证据 ID/来源数量）；**不记录**儿童原文、转写、输入摘要、模型输出文本；不写 localStorage、不参与备份、刷新清空。设置页新增「Agent 职责与任务诊断」：六类职责（实现性质/是否可独立调用/模型/边界）+ 本会话最近 8 条任务摘要。
- 测试：新增 `agentRuntime.test.mjs` 5（职责登记、任务规范化、同步运行时的成功/校验/回退/错误/预算/日志、异步成功/重试/超时/非法输出回退、知识/语音脚本集成）；`knowledgeAnalysis.spec.ts` 增加 Agent 诊断 UI 断言且仍不写敏感 localStorage。**Node 485、UI 123、build 745.77KB（index-Me7wNE27.js 745,769B）**；CI [run 61](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51218065941) success（`0c6feec`）。
- 边界：当时仅两个规则模块接入统一 runtime；四个逻辑职责未改成统一 AgentTask（其中两个是纯确定性服务，两个保留既有超时/回退）。**后续 ADR 0037 把 Assessment/Learning Analyst 两个规则服务也接入统一任务（见 §54），ADR 0038 把 Learning Planner 受限模型候选选择接入 hybrid（见 §55）；仅 Teaching Tutor 实时模型仍未迁移。** 无真实 LLM 分析/语音脚本/模型评估；异步 runtime 仅由测试假执行器覆盖，真实模型超时/重试仍以既有服务为准；无跨会话日志/回放；教学状态机未改；真机/真实百炼/安全隐私/发布文档仍待。

### 46. V1.0 E：安全、隐私与发布准备（2026-12-23，主要项完成）

- 审计/决策：ADR [`0031-v1-e-security-privacy-release.md`](docs/adr/0031-v1-e-security-privacy-release.md)；修复阶段 A 的 3 项条件性 P0 + Node 鉴权/限流/body 顺序 + 隐私文案。
- **默认仅回环 + 非回环强制口令**：`server/index.mjs` 默认 `HOST=127.0.0.1`；`functions/bindPolicy.mjs` 只认 `localhost/127.0.0.1/::1` 为回环；`HOST` 设为 `0.0.0.0`/LAN IP 而无有效 12–256 位 `APP_PASSPHRASE` → **拒绝启动**（exit 1 + 原因）；启动日志明确显示监听地址与“仅本机回环/非回环警告”。`.env.example` 增加 `HOST=127.0.0.1`。**示例占位口令（`replace-with-*`/`change-me`/`your-password`/`placeholder` 等）与 `ADMIN_PASSWORD` 共用拒绝规则**：无效/占位 `APP_PASSPHRASE` 不算已配置（非回环拒绝启动；托管/Node 受保护接口 504）。
- **托管入口 fail-closed**：`createHandler` 新增 `requireAppPassphrase`；Cloudflare `worker.mjs` 与 `netlify/functions/app.mjs` 强制启用——托管绑定时无 `APP_PASSPHRASE` 的受保护接口返回 504（本机 Express 仍可按回环无口令；直接 createHandler 单测默认不强制保持兼容）。
- **路径规范化**：`functions/security.mjs` `canonicalAppRoute`；worker/handler 共用：只接受规范 `/functions/v1/app/<route>`，原始尾斜杠/双斜杠/反斜杠/未知路由一律 404，不进入限流绕过或业务；字面点段会被 WHATWG URL 规范化后按规范路径限流/处理（不可绕过；`%2e%2e` 规范化后落空 404）；非 app 静态资源仍走 ASSETS。Node Express 的 `app.use` 前缀挂载会把 `/api/plan/` 当 `/api/plan` 受限流/口令（不是 404）；托管 functions 才严格 404。
- **Node 限流前置 + admin body**：AI 路由、`course-catalog`、admin login/voice limiter 均在访问口令校验与 body 解析之前；错误口令也消耗额度；路由不再重复挂 limiter。`/api/admin/voice` 15MB body 先用只读 cookie 会话检查，未登录 401 且不解析；admin login/logout 4kb；admin login/voice 独立 30/min；错误口令 6 次后第 7 次 429、正确口令也必须等额度（C-P0-1/2 的 Node 侧）。**admin/voice 30/min 仅 Node 有此独立规则；Cloudflare/Netlify 只有 admin login 10/min 与平台入口规则，admin voice 无独立 30/min（仍受 session/同源/body 上限保护）**；托管无 APP_PASSPHRASE 时未知 app 路由先 504 而非 404（不触上游/限流）。
- **占位管理员密码拒绝**：`adminPasswordStatus` 拒绝 `replace-with-*`/`change-me`/`changeme`/`your-password`/`example-password`/`placeholder` 等示例占位值（长度够也拒绝）；session 返回 `passwordIssue:'placeholder'`，login 504 提示，Admin UI 显示说明并禁用登录；`hasValidAdminSession` 只认 status=ok（C-P0-3）。
- **隐私文案修订**：导入/解析只在本机、不上传公共教材库；**导入后的句卡会在实时课堂/规划请求中按最小必要发送百炼**；明确开启摄像头且**连续 3 次对话失败、约 2 分钟无新语音后会自动抓拍一帧识物**（可关闭摄像头，抓拍前无单独确认弹窗）；识物/实时音频/TTS/教材句会发百炼，不主动存原始媒体、第三方留存以其政策为准。README、TextbookImportPanel、SettingsSheet 同步修正；备份明文/含出生日期/来源/不含口令/授权/原始媒体继续披露。
- 测试：新增 `tests/securityHardening.test.mjs` 8（路径规范化；worker/handler 404 不触达上游；托管无口令 504；占位密码；绑定策略；Express 非回环拒绝启动；错误口令耗限流额度；admin/voice 未登录先 401 不解析 body）。Node **493**、UI **123**、build **746.42KB**（`index-Csw5sMwx.js` 746,422B）；CI [run 63](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51222532337) success（`8216462`）。
- **边界/残余**：按钮级退出确认由 ADR 0032、config 超时/重试由 ADR 0033、手动纯语音模式由 ADR 0034 补上；真实 Cloudflare/Netlify 部署、平台限流配额/post-processing、HTTPS、真实 IP/代理头未验收；无强认证/账号/OIDC；APP_PASSPHRASE 非强认证；未做法务/渗透测试；公网/真机/真实设备 realtime 仍未验收（真实模型 5 条标准端点探针见 §51；fake media realtime 见 §58）。E 不能称全部完成。

### 47. V1.0 B4/E 残余：结束/跳过/退出按钮级二次确认（2026-12-23，关闭该残余）

- ADR [`0032-v1-b4e-exit-confirmations.md`](docs/adr/0032-v1-b4e-exit-confirmations.md)：沿用既有原生 `window.confirm`；只对用户显式结束/跳过/退出确认，正常完成/自动收尾不打断。
- 覆盖：实时“结束学习”“跳过当前活动”；导学“退出导学小课堂”“跳过当前活动”；绘本“退出绘本”（自由翻读/引导共读）与引导共读“跳过当前活动”；听词点图“退出听词点图”。确认取消 = 完全无副作用（不写 outcome/sessionSignals、不 stop、不关闭）；确认后仍走原 handler 与原 outcome/evidence/classroom 语义。
- 实现：`App.tsx` 7 个 `request*` 包装；`GuidedLesson`/`GuidedBookReader`/`BookReader`/`ListenAndPoint` 增加可选 `onRequestClose`，正常“完成”按钮/自动 wrapping 计时器仍直接走 `onClose`；`GuidedLesson`/绘本跳过经 App 的 request 包装。
- 测试：`tests/fixtures.ts` 默认只自动接受本轮 `确认(结束|跳过|退出)…` 原生确认（其它导入/清空/全清 dialog 仍由原测试控制）；`tests/v1ExitConfirmation.spec.ts` **7** 项用 `exitConfirmMode:'native'`：所有路径断言 dialog 文案与 dismiss 保留/accept 才关闭；有 outcome 的实时/导学/引导共读另断言 dismiss 时无 outcome、accept 后写 interrupted/家长跳过；另有引导共读正常完成点“完成”0 dialog 的用例。既有 25 项定向（decisionOutcome/guidedReading/v1SkipConsistency/v1StartupInteraction）通过；全量 Playwright **130 pass**（4.4m）；Node 493；build **747.54KB**（`index-CjQLcmdF.js` 747,541B）；CI [run 67](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51257025533) success（`87ba298`）。
- 边界：**从进行中活动直接切另一活动/模式的主要入口已由 ADR 0036 补确认（见 §53）**：实时→听词点图/导学/演示/从设置开绘本；`GuidedBookReader` 内引导共读→自由翻读已由 ADR0036 补确认（自由→引导无 active decision 不弹）；skip/close 仍走 ADR 0032 的专用确认/原有语义；自由翻读/听词点图无 decision/outcome，关闭只断言 UI；原生确认样式/交互随浏览器；beforeunload 仍依赖浏览器；**纯语音由 ADR 0034 补手动模式（见 §49）、ADR 0035 补媒体失败自动仅麦克风一次（见 §50；不覆盖 preview/plan/网络错误）**；真实设备/HTTPS/平台限流/法务等 D 验收仍未完成（真实模型 5 条标准端点探针见 §51）。

### 48. V1.0 B4 残余：`/api/config` 超时与一次自动重试（2026-12-23，关闭该残余）

- ADR [`0033-v1-b4-config-timeout-retry.md`](docs/adr/0033-v1-b4-config-timeout-retry.md)：每次 `GET /api/config` 4 秒硬超时（`AbortController`），初次失败 500ms 后自动重试一次（总 2 次尝试）；手动“重新检查”同样最多 2 次；`configured:false` 合法结果不重试；新请求/卸载会 abort 旧请求 + 序号防过期回写。
- 失败原因区分：`configFailureReason='timeout'` 时 `role=alert` 横幅“配置检查超时 / 4 秒内没有响应（已自动重试一次）”，其余失败为“无法连接本机服务（已自动重试一次）”；两种都保留演示/内置课程与“重新检查”，不显示“百炼已就绪”/实时入口。
- 测试：`v1StartupInteraction.spec.ts` 新增 3 项（首次失败自动重试成功；第一次超时中止后重试成功；两次超时显示超时提示且演示可用；StrictMode 首次挂载取消的请求计入 mock 次数）+ 未配置不重试断言；启动测试 11 项全通过；全量 **133 pass**（4.7m）；Node 493；build **748.46KB**（`index-CvJreNCU.js` 748,460B）。
- 边界：固定 4s/1 次重试/500ms 间隔，不可配置；无指数退避/后台轮询/熔断；只覆盖 `/api/config`；若真实服务 >4s 才响应会先报超时（可手动重查）；无真实弱网/半开连接真机验收；guided_reading CTA 已由 `v1StartupInteraction` 扩展覆盖“直接读完→completed outcome/课堂进度”，但仍不自动连播下一步；主要直接切换入口确认已由 ADR 0036 补上（见 §53；内部切换/真机仍见边界）；**纯语音由 ADR 0034 补手动模式（见 §49）、ADR 0035 补媒体失败自动仅麦克风一次（见 §50）**。

### 49. V1.0 B4 残余：手动纯语音模式（不启用摄像头，2026-12-23）

- ADR [`0034-v1-b4-voice-only-mode.md`](docs/adr/0034-v1-b4-voice-only-mode.md)：`TutorSettings.voiceOnlyMode`（默认 false，随设置/备份保存；旧备份无字段按 false）；设置页「实时媒体模式」新增「纯语音模式（不启用摄像头）」。
- 实时开始：只请求 audio 约束、不请求 video；不播放/不显示摄像头画面，`cameraEnabled=false`、`voiceOnlyActive=true`；音频仍走既有 WebRTC/`replaceTrack`；`LearningStage` 显示“纯语音模式（未启用摄像头）”“AI 正在听”，隐藏摄像头开关，禁用“点选识物”；自动抓拍因 cameraEnabled=false 不会触发；`toggleCamera` 无视频轨时 no-op。
- 切换：实时中改动只保存，toast 明示“下一次实时学习生效（当前会话不变）”；`stop()` 复位 `voiceOnlyActive`；关闭纯语音后下一次恢复 camera+audio。错误提示（非纯语音）追加“可在家长设置开启纯语音模式后重试”；**自动 camera→audio 切换由 ADR 0035 补上（仅媒体获取失败一次；见 §50）**。
- 测试：`tests/realtimeHarness.ts` 记录 `requestedMediaConstraints` 并仅在请求 video 时生成视频轨；新增 `v1VoiceOnlyMode.spec.ts` **5** 项（只请求 audio/无 video 轨/UI/画面引导与识物禁用；刷新持久化+关闭后恢复 audio+video；talk 3 次失败+120s 窗口不自动抓拍；纯语音麦克风被拒只提示麦克风不提摄像头；实时中切换只下次生效+stop 复位恢复 audio+video）；全量 **138 pass**（4.9m）；Node 493；build **751.90KB**（`index-BKkn1yTx.js` 751,904B）；CI [run 71](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51279358793) success（`7c1af52`）。
- 边界：**手动设置**，默认仍 camera+audio；自动摄像头失败降级由 ADR 0035 补上（见 §50）；纯语音中实时识物/自动抓拍/摄像头开关不可用（其它活动/演示不受影响）；纯语音仍需麦克风+家长授权、音频仍发百炼；设置仅下次会话生效；真实设备/D 验收仍未做。

### 50. V1.0 B4 残余：摄像头/全媒体失败自动仅用麦克风继续（自动降级，2026-12-23）

- ADR [`0035-v1-b4-auto-media-fallback.md`](docs/adr/0035-v1-b4-auto-media-fallback.md)：默认 camera+audio 的 `getUserMedia` 若抛媒体 `DOMException`（`NotAllowedError/SecurityError/NotFoundError/OverconstrainedError/NotReadableError`），自动**仅麦克风重试一次**；成功则本次会话 `voiceOnlyActive=true`、`cameraEnabled=false`，进入与手动纯语音相同的 UI（纯语音状态/AI 正在听、隐藏摄像头开关、点选识物禁用、自动抓拍不触发），toast「摄像头不可用，已自动改用纯语音继续本次实时对话（不启用摄像头）…」；`voiceOnlyMode` 设置保持 false（不持久化，下次仍先尝试 camera+audio）。
- 若仅麦克风重试也失败：最终错误为麦克风专用文案（“请允许使用麦克风”等）；性能只记录最终结果一次（失败仍恰好 1 条 media error）；非 `DOMException`/非媒体错误/`assertSecureMediaContext` 失败不降级；`video.play()` 预览失败、`/api/plan`、offer/SDP/网络/鉴权错误不降级。
- 测试：`v1VoiceOnlyMode.spec.ts` 第 6 项（mock 第 1 次含 video 抛 `NotFoundError`、第 2 次 audio-only 成功；calls=2、第 2 次无 video、纯语音 UI、toast、设置不持久化）+ 第 7 项（待权限期间结束学习→首次请求才拒绝：只调用 1 次 `getUserMedia`、无降级 toast/纯语音 UI、无遗留轨）；既有 camera denial/performance 断言改为最终麦克风错误并仍只 1 条 error；全量 **140 pass**（5.1m）；Node 493；build **752.50KB**（`index-BvzkIbXH.js` 752,495B）。
- 边界：只降级媒体获取一次；首次失败后/audio-only 返回后均校验会话是否仍有效，已取消不再重试且停旧流（ADR 0035 复核修复）；浏览器可能先弹 camera+mic 再弹 mic 权限；无法区分摄像头/麦克风拒绝，两次失败提示麦克风；不改变默认偏好/手动模式；无会话中途打开摄像头；真实设备/D 验收仍未做。

### 51. 真实百炼模型探针（2026-12-23，用户本机 Key；见 `v1.0-real-model-probe-2026-12-23.md`）

- 用户本机 Windows 用户环境变量有 `DASHSCOPE_API_KEY`（未写入仓库）；`DASHSCOPE_WORKSPACE_ID` 缺失。
- 通过应用 `createHandler` 真实 prompt/校验器/解析器，经标准 DashScope 兼容端点（探针仅重写 `*.maas.aliyuncs.com` 主机，不改生产代码）真实调用：`plan` 200/4.87s（吃饭 5 句）、`talk` 200/15.13s（Time to eat.）、`teaching/choose` 200/1.92s（`selectedBy:model`）、`identify` 200/1.72s（自绘苹果→apple/苹果+bbox）、`speak` 200/0.76s（真实 OSS 音频 URL）。
- **`realtime` 当时未验收**：真实 SDP 打到标准端点返回 404，需 `DASHSCOPE_WORKSPACE_ID`（`llm-…`）后走工作空间专属域名；`talk` 15.1s 接近 20s 超时需关注。**后续用户配置业务空间后已复测，见 §58 + [`v1.0-real-model-workspace-2026-12-23.md`](docs/release/v1.0-real-model-workspace-2026-12-23.md)。**
- 真实设备（麦克风/扬声器/摄像头/手机）、HTTPS/公网、平台限流、法务仍未验收；V1.0 仍为未通过发布门禁的 RC。

### 52. 同一流程导出→全新浏览器环境导入恢复 E2E（2026-12-23）

- 新增 `tests/v1BackupRoundTrip.spec.ts`：在环境 A 走完一节导学（milk/water/mouth，独立 3/3）→ 打开学习报告（正在积累 3 / 独立理解命中 3 / 薄弱点 3 条）→ **把 voice 从默认 Momo 改为 Jennifer** → 导出真实下载的备份 JSON；
- 在同一浏览器的**全新 browser context**（独立 localStorage，非同一页面）打开应用：先断言证据为 0、报告“正在积累 0”、voice 非 Jennifer；真实触发导入确认框（计数=1）后 `导入恢复` 该备份；断言报告/学习进度恢复、证据≥3、最近 outcome completed、课堂活动 completed、plan/run 保留、voice 恢复为 Jennifer；刷新后报告/进度仍在。自定义课程包恢复不在本用例（由 `curriculumBackup` 等另测）。
- 关闭 gate 1 残余“缺同一流程导出→测试环境导入恢复 E2E”；仍不是单一 11 步真实模型/真机全流程（真机、真实设备 realtime、HTTPS 等仍未验收；fake media realtime 见 §58）。
- 测试：Playwright **141 pass**（5.2m，新增 `v1BackupRoundTrip` 1）；Node 493；build 752.50KB 未变；CI [run 77](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51304023184) success（`e6aeab0`）。

### 53. V1.0 B4 残余：从进行中活动直接切另一活动/模式确认（ADR 0036，2026-12-23）

- ADR [`0036-v1-b4e-direct-switch-confirmations.md`](docs/adr/0036-v1-b4e-direct-switch-confirmations.md)：新增 `confirmLeaveActiveActivity(nextLabel)`；仅当 `activeDecisionRef.current` 存在（有进行中活动）时弹原生 `window.confirm('确认结束当前活动并切换到…？当前活动将记为未完成；已产生的学习记录保留。')`；取消立即返回（不取消 pending/不 settle/不 stop/不清消息/不打开目标），确认后走原 `interrupted` 逻辑。
- 覆盖入口：实时中→“听词点图”“跟芽芽上课”“演示”模式、从家长设置“自由翻读/引导共读”开绘本；`startLive`（实时对话）、`selectDemoObject`（演示物品）也加 guard；`changeMode` 同模式不弹。正常完成（activeDecision 清空）后切换不弹；既有“结束/跳过/退出”专用确认不变。
- 测试：`v1ExitConfirmation.spec.ts` 新增 **6** 项 native 用例（共 **13**）：实时→听词点图、实时→导学、实时→演示、实时→（设置）绘本、**绘本引导共读→演示（verifier35 阻断回归）**、**绘本引导共读→自由翻读**；均断言 dismiss 无副作用/无 outcome，accept 后目标出现且原 live 决定 interrupted（导学按 id 查旧 outcome，避免新 decision 遮蔽）；绘本→演示还断言 accept 后绘本关闭（`changeMode` 同时清 `bookSession`/`pointGameOpen` 并恢复 loopPaused）。
- 修复复核发现：`changeMode` 确认后原先只 `setGuidedLesson(null)`，绘本引导共读→演示会写 interrupted 却仍留绘本（可继续读完冲突）；已补关绘本/点图/恢复 loopPaused；`startReadyPlanStep` live 分支先确认再 setMode（传 `switchConfirmed` 避免双弹框）。自由翻读/听词点图无 active decision，header 模式切换不弹但会关闭覆盖层（显式退出仍走 ADR 0032 确认）；随后补 `BookReader.onGuidedExit` 返回 boolean 与第 6 项 native 确认：引导共读→自由翻读 dismiss 保持引导，accept 写 interrupted 后切自由（自由→引导无 active decision 不弹）。
- 验证：全量 Playwright **147 pass**（5.3m）；Node 493；build **753.08KB**（`index-Df4CLb_o.js` 753,075B）；CI [run 81](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51314867116) success（`674deff`）。
- 边界：`GuidedBookReader` 内“引导共读→自由翻读”已补第 6 项 native 确认（`BookReader.onGuidedExit` 可返回 false 阻止切 mode）；自由翻读→引导共读无 active decision 不弹确认；自由翻读/听词点图 header 模式切换无 active decision 不弹但会关闭覆盖层（显式退出仍走 ADR 0032 确认）；skip/close 已有专用确认；`startLive`/`selectDemoObject` guard 暂无直接 native 用例；原生确认样式/触控/真机未验收；V1.0 仍为未通过发布门禁的 RC。

### 54. V1.0 C 残余：Assessment / Learning Analyst 接入统一 AgentTask/AgentResult（ADR 0037，2026-12-23）

- ADR [`0037-v1-c-analyst-agents.md`](docs/adr/0037-v1-c-analyst-agents.md)：新增 `src/lib/analystAgents.ts`。
  - `runAssessmentAnalyst`：`assessment` / `build_assessment_result` 规则任务 + 结构校验，输出与 `buildAssessmentResult` 完全一致；
  - `runLearningAnalyst`：先 assessment，再 `learning_analyst` / `build_learning_report`，输出与既有 `buildLearningReport` 完全一致；返回 `{report, assessment, taskResults}`；
  - 都走 `executeRuleAgentTaskSync`（预算/校验/规则回退/内存日志），无模型、无网络、无持久化、不写证据/掌握。
- App 的 `learningReport` memo 改走 `runLearningAnalyst(...).report`；报告任务摘要进入 Settings 诊断环形日志（最近 8 条展示；知识解析等后续任务多时会把它们挤出最近 8 条，但仍在 80 条日志内）；诊断文案/`AGENT_ROLES` 模块与实现说明同步。
- 测试：`tests/analystAgents.test.mjs` **4**（结果与纯函数一致且账本只读；角色/校验/日志无原文/无 output；空账本与重复调用；不传 now 时 assessment 与 report.assessment 共享同一次生成时间）；Node **497**（+4）、Playwright 147、build **756.22KB**（`index-DHw4GDnO.js` 756,219B）。
- 验证/CI：Node **497**、Playwright **147**（5.3m）、build **756.22KB**（`index-DHw4GDnO.js` 756,219B）；代码 `d9656ad`，CI [run 83](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51322751489) success。
- 边界：规则评估/报告，不是 LLM 评估；**Learning Planner `/api/teaching/choose` 已由后续 ADR 0038 接入；Teaching Tutor 实时模型仍未迁移为 AgentTask**；useMemo 在渲染期追加日志（StrictMode/重渲染可能重复；仅内存、≤80）；旧 AgentRun 仍只给 Knowledge/Voice；`sourceRefKeys` 为通用来源标签；无跨会话日志/回放；真机/真实百炼/HTTPS 等仍未验收；V1.0 仍为未通过发布门禁的 RC。

### 55. V1.0 C 残余：Learning Planner 受限模型候选选择接入统一 AgentTask/AgentResult（ADR 0038，2026-12-23）

- ADR [`0038-v1-c-planner-agent.md`](docs/adr/0038-v1-c-planner-agent.md)：新增 `src/lib/plannerAgent.ts`；`runPlannerTeachingChoice(options)` 把 `/api/teaching/choose` 包装为 `learning_planner` / `choose_teaching_decision` 的 hybrid 任务（`allowModel:true`，`budgetMs = timeoutMs+500`，`maxAttempts:1`）。
  - `execute` 仍调既有 `chooseTeachingDecision`（7s 超时/网络/非法响应回退 c1 不变），并把统一 runtime 的 `AbortSignal` 传入；`teachingChoice.ts` 仅加可选 `signal` 与导出 `fallbackTeachingChoice`。
  - `validateTeachingChoiceOutcome` 校验 candidateIds 白名单、chosenCandidateId、decision 必须等于所选候选；runtime fallback 用规则 c1 并通过同一校验。
  - App `chooseDecisionFor` 与 `replanChoice.chooseReplanStrategy` 的模型分支改走该 wrapper；候选≤1/未配置短路保持原样（不建任务）；`replanChoice` 另有缺课程上下文短路，App 无该短路（courseContext=null 仍建任务并回退 `missing_course_context`）。
- 语义：成功（包括内部超时/网络/非法响应回退 c1）→ taskResult `ok/hybrid`、`fallbackUsed:false`，回退原因仍在 `selection.fallbackReason`；只有 runtime 级失败才是 `status:'fallback'`/`mode:'rule'`/`fallbackUsed:true`。服务端/prompt/候选/回退 c1 均未改；无持久化/无儿童原文。
- 测试：`tests/plannerAgent.test.mjs` **5**（模型选 c2；网络/非法→c1；输出校验；30ms 内部超时 AbortSignal→c1；fetch 忽略 abort 时 runtime 1s 预算硬超时→status fallback/rule/fallbackUsed true）；Node **502**、Playwright **147**（5.3m）、build **759.83KB**（`index-3seLqEhr.js` 759,829B）；定向 teachingOrchestrator+decisionOutcome 16 pass；verifier35 终核“可提交”；代码 `aeaf244`，CI [run 85](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51334322459) success（全量 147 pass）。
- 偶发记录：全量首跑 1 例 `v1StartupInteraction` config 超时用例失败，单跑 pass、重跑全量 147 pass；未改用例，记为加载时序偶发；CI run 85 全量通过。`AGENT_ROLES.learning_planner.callableModule` 改为 `true`（仅候选选择 wrapper 可独立调用，完整编排仍是 Orchestrator 服务）。
- 边界：**Teaching Tutor 实时模型仍未迁移**；`hybrid` 为整体模式，内部 c1 回退仍 status ok；fallback 复用同一确定性 c1，不是独立恢复源；任务日志在用户选择时追加，最近 8 条展示可能被后续任务挤出（仍留 80 条内存日志）；无跨会话日志/成本；真实模型响应为 stub，真实浏览器全流程/真机/HTTPS 仍未验收；V1.0 仍为未通过发布门禁的 RC。

### 56. 本机导入大小上限：课程包 2MB / 备份 16MB（ADR 0039，2026-12-23）

- ADR [`0039-v1-import-size-limits.md`](docs/adr/0039-v1-import-size-limits.md)：`COURSE_PACKAGE_IMPORT_MAX_BYTES=2MB`、`BACKUP_IMPORT_MAX_BYTES=16MB`；课程包在 `file.text()`/`JSON.parse` 前检查 `file.size`，`parseCoursePackage` 也拒绝超限字符串；备份在确认框/读文件/停止课堂前检查大小（`isBackupImportTooLarge`），超限只 toast 并保持当前状态；备份确认/导入语义不变。
- 测试：`coursePackage.spec` 既有导入流程内断言上传 2MB+1 被拒且当前教材不变；`coursePackage.test` 断言超限字符串被 `parseCoursePackage` 拒绝；`backup.test` 新增 1 项 helper 边界（Node **503**）；全量 Playwright **147 pass**（5.3m）；build **760.12KB**（`index-C5ydspi4.js` 760,116B）；verifier35 终核可提交；代码 `e35e7fb`，CI [run 87](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51341088777) success。
- 边界：`File.size` 是浏览器可绕过的本机大小边界，不是上传安全/病毒扫描；**UI 主路径以 `file.size` 字节为准；App.importCourseFile 在 `file.size` 后、`JSON.parse` 前调用 `jsonDepthWithinLimit`（64 层）；`parseCoursePackage` 是库级 API 守卫（App 不调用它；它用 `json.length` 近似 2MB 上限）**；深层 JSON 由 App 实际导入路径与库级入口共同覆盖（ADR 0045；UI 测试上传 50000 层 JSON 被拒、当前教材不变）；PDF 已加 ADR0047 30s/20k项/早停提取预算；仍非完整 PDF 压缩炸弹/CPU/恶意文件防护（PDF.js worker 解压资源未隔离）；备份上限未加超大文件 UI E2E；`isBackupImportTooLarge` 非有限值 fail-closed 按超限；无服务端/存储/接口变化；真实设备/真实模型/HTTPS 仍未验收；V1.0 仍为未通过发布门禁的 RC。

### 57. 依赖与供应链只读审计（2026-12-23）

- 记录：[`docs/audit/dependency-audit-2026-12-23.md`](docs/audit/dependency-audit-2026-12-23.md)。
- `npm audit --omit=dev`：生产运行时依赖 **0** 条已知公告；`npm audit` 完整树（含 dev）：**16** 条（1 critical / 4 high / 11 moderate），集中在 `netlify-cli`/`wrangler`→`miniflare`/`ws`/`cross-spawn`/`tar` 等部署构建 CLI。
- 本轮不升级大版本工具链（云/边缘部署暂缓，避免在真机收尾前引入无关闭路径的变更）；**上云/启用 Netlify/Cloudflare 部署前必须升级并重审**。不是 SBOM/供应链红队/渗透结论，不改变 Gate 10 未完全通过。verifier35 终核可提交；代码 `7dd2624` / CI run 89 success。

### 58. 业务空间配置后的 exact-domain / realtime 补充验收（2026-12-23 晚）

- 用户配置 `DASHSCOPE_WORKSPACE_ID`（llm-，不入库）并重启后：`/api/config configured=true`；记录 [`v1.0-real-model-workspace-2026-12-23.md`](docs/release/v1.0-real-model-workspace-2026-12-23.md) + 2 JSON。
- exact 专属域名 5 链路均 200：`plan` 5.38s（5 句）、`talk` 20.0s（贴 20s 超时）、`choose` 首次 fallback→连续重试 2/2 model c1（1.69s/1.95s，已落盘；更早 stdout 未落盘不引）、`identify` 1.91s（苹果）、`speak` 1.21s 真实 OSS URL；真实 Chromium(fake media)+家长授权后 `/api/realtime/offer` **200**、约 **4.95s** 出现 **“实时对话中”**（`realtime.active`）与“AI 正在看/我在听，直接说”，无控制台错误；合成最小 SDP 直打 offer 400（不代表应用完整 offer 失败）。
- **仍未验收**：真实麦克风采集/ASR、扬声器听真实语音、真实摄像头识物、手机/平板/HTTPS、真实网络切换与法务；`talk` 20.0s 贴边、`choose` 偶发 fallback 需关注。Gate 5 仍“部分验收”，发布门禁未通过。
- 已为测试在 `127.0.0.1:5173` 起服务，并另起带访问口令的 LAN HTTPS 5176 / 临时隧道供手机链接（测试后关闭）。

### 59. 修复 `npm run dev:https` 自签证书未 await（ADR 0040，2026-12-23）

- 现象：`server/index.mjs --https` 打印已启动，但 `curl -k` TLS 握手失败（exit 35）。原因：`selfsigned@5.5.0` 的 `generate()` 返回 Promise，server 仍同步取 `pems.private`/`pems.cert` → undefined。
- 修复：默认自签证书生成改为 `await selfsigned.generate(...)`；`HTTPS_KEY_FILE`/`HTTPS_CERT_FILE` 路径不变。自签仅 localhost/127 开发调试，不替代受信任 HTTPS/手机验收。
- 测试：`securityHardening.test` 新增 1 项（`--https` TLS 握手）；Node **504**；build 不变 **760.12KB**（`index-C5ydspi4.js` 760,116B；server 不在 Vite 产物）；CI [run 92](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51353310398) success（全量 147 + Node 504）；代码 `0e4caa3`。记录 [`ADR 0040`](docs/adr/0040-v1-dev-https-selfsigned-await.md)。

### 60. 手机 HTTPS 隧道 403 排障：可信反代需 `TRUST_PROXY=1`（ADR 0041，2026-12-23 晚）

- 现象：Pinggy HTTPS 隧道打开手机页后点“开始和芽芽对话” toast“请从芽芽应用页面发起请求。”（403）；直连 5173/本地自动化正常。原因：隧道在边缘终止 TLS，5174 未设 `TRUST_PROXY=1`，Express 按 `http://` 比较 Origin → 同源被误判跨源。
- 处置：仅给手机测试服务 5174 加 `TRUST_PROXY=1`（保留 `APP_PASSPHRASE`、回环监听、HTTPS 隧道；未放宽同源 guard、未改 5173/5176）；Pinggy 同链 fake-media Chromium 实测同源 POST 400 校验非 403，real-time 约 **6.5s** 进入“实时对话中”，无 toast/console 错误；真实手机需刷新页面重试。
- 回归：`securityHardening.test` 第 10 项——`TRUST_PROXY=1` 时 `Host: yaya.example`/`Origin: https://yaya.example`/`X-Forwarded-Proto: https` 放行 200，`Origin: https://evil.example` 仍 403；Node **505**；build 不变 **760.12KB**（`index-C5ydspi4.js` 760,116B）。
- 边界：仅在可信反代/隧道设 `TRUST_PROXY=1`，不要盲设或关闭 Origin 校验；它是临时真机验收辅助，不是产品部署；**手机已出现 403 已定位修复，但平板“没声音”与真实手机/平板麦克风/扬声器/摄像头/HTTPS 仍未验收**。记录 [`ADR 0041`](docs/adr/0041-v1-trust-proxy-same-origin.md)。

### 61. 真机“没声音/让我想一想”排障：`TALKER_MODEL` 默认切 `qwen4-max`（ADR 0042，2026-12-23 晚）

- 用户手机截图：孩子话语已被真实 ASR 转写（“宝贝：…”），但助手停在“让我想一想…”，无回答/声音。查清：实时回合是 `ASR → /api/talk 规划回答 → realtime.speakText`；旧默认 `qwen3.8-omni-flash` 的 `/api/talk` 实测 **15–20s**（贴 20s 超时），并非“百炼没连上”。
- 修复：`shared/models.mjs` 的 `TALKER_MODEL` 默认改为 `PLANNER_MODEL`（`qwen4-max`）；仍可用 `TALKER_MODEL` 覆盖；接口/提示词/Schema/超时不变；`tests/models.test.mjs`、`tests/dialogue.test.mjs` 同步。实测 `/api/talk`：**3.38s/3.71s**（临时 5181）、**3.32s**（手机服务 5174）、实时循环 **1.47/2.69/3.82/5.44s**（旧 20.0s）。
- 自动真实回合（Chromium fake media + 模拟麦克风 WAV）：`实时对话中` 约 5.46s；助手消息出现；音频元素 `paused:false`、remote track live；WebRTC 18s **inbound 99,675 字节/144 包/energy 0.207**、outbound 30,822 字节；无 console error。证据 [`v1.0-real-model-realtime-self-test-2026-12-23.json`](docs/release/v1.0-real-model-realtime-self-test-2026-12-23.json)；Node **505**，build 不变 **760.12KB**。
- 边界：**不把 fake media 当真实设备通过**；真实手机刷新后能否听到朗读、平板没声音（音量/静音/iOS 路由/自动播放）仍需一次用户确认；`/api/talk` 1.5–5.4s 仍非瞬时；一次运行；真实设备/HTTPS/平台限流/法务仍 Gate 未验收。记录 [`ADR 0042`](docs/adr/0042-v1-talker-model-latency.md)。

### 62. 默认改为真对话模式（`LIVE_MODE=chat`，ADR 0043，2026-12-23 晚）

- 用户反馈“现在机械式读单词”。旧实时课堂是句卡循环：启动自动念今日句卡、孩子说话后仍从句卡选下一句、realtime 模型只朗读。**不是真正的对话**。
- 默认 `LIVE_MODE=chat`：启动**不自动念句卡**、不自动 recast/next；孩子原话 ASR 转写 → `/api/talk` 带 `conversation:true` → qwen4-max 自由生成简短回应（1–2 句 ≤9 词英语 + 中文）→ realtime 朗读。今日句卡保留为参考/目标，不再强制逐字对齐；旧句卡循环用 `LIVE_MODE=cards` 保留。`/api/config` 新增 `liveMode`；无该字段的旧 mock 视为 cards，既有 147 项测试语义不变。
- `session.update.turn_detection.create_response=false`：禁止实时模型在孩子语音/噪音后自发回答，所有朗读只由 App `speakText`（pending）发起；真实 Qwen 接受；默认假麦噪音 12s 无自发 talk/文本；静音+注入转写仍正常回答。
- 自动测试：`v1ConversationMode.spec.ts`（启动 1.2s 无 talk/无 response.create；孩子 apple/banana 两轮 `conversation:true`、历史含上一轮、4.5s 后不自动 talk）；`dialogue.test` +3（自由回答/非法 fallback/超长拒绝）；Node **509**、Playwright **148**（5.5m）、build **760.99KB**（`index-COeKPsO7.js`）。
- 真实模型自测：静音 fake mic + 注入两条 ASR 转写（非真实麦克风）；启动 5.43s active；孩子开口前 talk 0；apple 2,231ms “Yummy apple! Eat the apple.”、banana 3,113ms “Banana! Yummy banana.”；inbound 187,515B/264 包/energy 0.449；console 0 error。证据 [`v1.0-real-model-conversation-self-test-2026-12-23.json`](docs/release/v1.0-real-model-conversation-self-test-2026-12-23.json)。真实手机刷新后的对话听感仍待确认；**不把注入 ASR 当真实 ASR**；不记真机通过。

### 63. 识物快速自动锁定（ADR 0044，2026-12-23 晚）

- 旧逻辑任一帧抖动就清零、须重新连续稳定 1 秒（140ms 采样）；用户反馈常“闪断”。改为 **100ms 采样 + 900ms 滚动窗口**：窗口跨度 ≥600ms、不稳定 ≤2、稳定占比 ≥70%、末尾稳定即可锁定；单次轻微闪动不再清零进度。仍只在锁定后上传一张图，不预传视频流。
- 识别失败/unclear 后**自动重试一次**（`identifying` 结束且 point 仍在 → 等 900ms 重新采样 → 约 0.7s 再次锁定并识别）；第二次仍失败不无限重试，需再点一下。成功路径不重试。
- `evaluateFocusWindow` 纯函数单测；`ui.spec` 三条（约 0.7s 锁定、单次 flicker 容忍、unclear 自动重试一次）；Node **509**、Playwright **149**、build **761.40KB**（`index-1iWZawu6.js`）。
- 边界：这是运动稳定性快速锁定，**不是选最高清帧**；失败/unclear 自动重试一次（非无限）；真实手机摄像头对焦/曝光/识别延迟未真机验收。

### 64. 深层 JSON 嵌套前置防护（ADR 0045，2026-12-23 晚）

- 新增 `src/lib/jsonDepth.ts`：`JSON_MAX_NESTING_DEPTH=64`，`jsonDepthWithinLimit` 线性扫描结构括号（字符串/转义中的括号不计）；**App.importCourseFile 的 UI 课程包路径**在 `JSON.parse` 前检查（toast 嵌套过深、当前教材不变）；库级 `parseCoursePackage` 与备份 `importAll` 也在 `JSON.parse`/递归校验前拒绝（课程包返回错误、备份抛错且不写 storage）。
- 测试：`coursePackage.test` +1（50000 层/70 层拒绝、字符串括号不误拒）；`backup.test` +1（50000 层拒绝且 storage 快照不变）；`coursePackage.spec` 现有导入流程加 50000 层 UI 上传断言（toast 嵌套过深、当前教材不变）；Node **511**；build **761.83KB**（`index-BYMVwC_U.js`）；Playwright 149 全量 + CI run 99 success（`cef663c`）。**仍无 PDF 压缩炸弹/CPU 防护**（仅 8MB/80 页/128k 等）；非恶意文件红队、非上传安全边界。记录 [`ADR 0045`](docs/adr/0045-v1-deep-json-guard.md)。

### 65. 实时课堂“没声音？点此重播”按钮（ADR 0046，2026-12-24 凌晨）

- 用户反馈手机有声音、平板没声音；原有 blocked toast 叫用户点“听一听”，但实时课堂没有该按钮。新增 `realtime.replayAudio()` 与实时 active 时显示的 **“没声音？点此重播”**（aria-label 重播声音）：对已绑定 remote stream 的 audio 重新 `play()`，成功由 onplaying 解除播放门控；失败保留 blocked/toast。不重连 WebRTC、不重发 response、不重复记 exposure。
- 测试：`v1PlaybackGate` 扩展——首次被拒后点“重播声音”仍被拒（保持 blocked、无额外 talk/response.create、exposure 0）；随后 `play` 成功并触发 onplaying（发生在 response.done 之后）：只解除后续门控、不回溯本次 exposure；下一次 response.done 正常记 1 条；无重复 exposure；iPad/iPhone 布局无横向溢出通过；Node **511**、UI **149**、build **762.20KB**（`index-DfaPuPoG.js`）；CI run 102 success。
- 边界：**不证明平板没声音已修**；真实原因仍可能是静音/音量/蓝牙/音频路由/证书/自动播放；按钮只是用户手势重试入口。真实音频/摄像头/HTTPS 未验收。记录 [`ADR 0046`](docs/adr/0046-v1-replay-audio-button.md)。

### 66. PDF 提取资源预算（ADR 0047，2026-12-24 早上）

- 在 8MB/80 页/128k 字符基础上，PDF 文本提取新增：**30s 提取预算**（`getDocument.promise`/`getPage`/`getTextContent` 用剩余预算 `Promise.race`，超时 fail 并尝试 destroy）、**每页 ≤20,000 文本项**、**每页累计总字符 >128k 立即停**（不再等全部页提取完）。仍不上传 PDF 原件，不改页级来源/字符上限既有语义。
- 测试：`pdfTextImport.test` **+2**（常量/NaN/Infinity 边界 + 注入假文档真实提取路径：正常、字符早停不看后续页、每页 items 超限不 join、内容悬挂超时+destroy、loader 悬挂超时）；Node **513**、Playwright **149**、build **763.40KB**（`index-Ci_bmHG5.js`）；`pdfImport.spec` 2 个浏览器样例通过；CI run 106/107 success（全量 149）；`d07eac9`/`732a536`。
- **仍非完整 PDF 解压炸弹/恶意文件防护**：PDF.js worker 内解压资源未全面隔离；无服务端上传/隔离 Worker；30s 预算覆盖 getDocument/getPage/getTextContent 与循环后检查，但动态 import/`destroy`/chunk 构建不保证严格截止、`destroy` 不保证立即回收全部内存；`20,000` 是启发式阈值；真实设备 PDF 体验未验收。记录 [`ADR 0047`](docs/adr/0047-v1-pdf-extraction-budget.md)。

### 67. Teaching Tutor chat 回合接入统一 AgentTask（ADR 0048，2026-12-24 上午）

- 默认 `LIVE_MODE=chat` 的一次 `/api/talk` 自由对话文本回合现在走 `runTutorTalkAgentTask`（`src/lib/tutorAgent.ts`）：`teaching_tutor` / `chat_turn`、`allowModel=true`、hybrid、25s 预算、默认 1 次尝试、validator（en/zh 非空、state 合法）、通用安全回退 `Tell me more!`/“再多说一点吧！”、内存任务日志（摘要固定 `free_chat_turn`，不含孩子原话/音频）；429 等待/重试在任务预算之外（默认 60s 可等完；最多重试 1 次；二次 429 或取消不无限重试）。
- **不是全部 Teaching Tutor 已迁移**：实时 WebRTC 传输/播放、interrupt、课堂状态机、ASR/视觉识别与 `LIVE_MODE=cards` 的 `/api/talk`/句卡循环仍是既有服务路径；不宣称六类全统一。
- 测试：`tutorAgent.test` **+3**（成功/无效/超时→fallback、日志无孩子原话、validator；**429**：25ms 预算下等 30ms 仍成功重试一次、二次 429 不无限、已取消不等待）；Node **516**、Playwright **149**、build **766.47KB**（`index-BDuuT1BY.js`）；`v1ConversationMode.spec` 复跑通过；**CI run 114 success**（全量 149；111–113 因诊断文案/启动 5s 超时失败已修复 71cac67）。
- 边界：任务日志仍内存、刷新即失；无真实 LLM 评估/儿童校准；真实手机新对话听感/摄像头/HTTPS 仍未验收；V1.0 正式发布门禁未通过。记录 [`ADR 0048`](docs/adr/0048-v1-tutor-chat-agent-task.md)。

## 功能使用说明

### 教材与课程包

- 在家长设置「教材与课程包」可下载示例模板 `yaya-course-package-template.json`、选择 JSON 导入和切换当前教材。导入成功后会立即成为当前课程，实时句卡、导学目标词、绘本共读脚本和活动进度都改用新课程包；重新打开页面后仍保留。
- 同一区域展开「从 TXT / Markdown 导入教材（MVP，含 PDF 文本）」可点「填入示例文本」或读取 `.txt` / `.md` / 可搜索文本 `.pdf` 文件；PDF 面板显示页码/chunk/行字符范围/内容指纹，编辑教材信息、勾选权利确认、查看有行号的错误或解析预览，再点「确认并导入为课程包」。小节支持 听一听/实时对话/听词点图 及英文 Listen/Live Dialogue/Point/Listen and Point；不支持扫描 OCR、HTML、普通段落或图片。导入后的课程包同样保存在本机，版本号会自动加 1。
- 导入失败时只显示校验错误，不修改原课程。常见错误包括：格式/版本不对、同 ID 的 `revision` 没有递增、许可类型或链接不匹配、缺少权利人/署名、引用随包绘本却没有保留对应 credits、使用未知表情词或不存在/重复的绘本页。
- 课程序列中每个单元可声明适用月龄。孩子月龄进入下一阶段时，课堂当前位置和三种模式只会选该阶段的适龄活动；已完成的其他阶段活动仍保留在证据与进度中。当前课程包若没有实时活动，主按钮会明确提示，不会退回内置课程或让模型自由发挥。

### 导学小课堂

- 在开始实时对话前或之后均可点「跟芽芽上课」；进入时会暂停实时口语循环，退出时恢复。朗读、提示和再练一次都发生在小课堂内，不请求摄像头，也不把点选当作实时对话转写。
- 完成后显示每个目标词是「自己点对」还是「在提示下点对」、独立数量与总点按次数，并明确提示不代表掌握或发音正确。
- 点错、沉默或家长代点都只反映界面这一次的可观察事实；它不衡量幼儿语言能力，也不能替代经设计的教育效果评估。

### 听音指物

- 入口：主界面「听词点图」按钮（`src/App.tsx` 的 `openPointGame`）。进入时停止当前朗读、取消识物并暂停实时会话循环，退出时恢复。
- 每轮 3 选 1：`src/lib/pointGame.ts` 的 `pickRound` 从 `POINT_GAME_POOL`（课程词表里 emoji 可用的词，与 `shared/guideLibrary.mjs` 的 `COURSE_OBJECTS` 对齐，当前 33 个）里挑目标；当前识别到的词优先（若它刚当过目标，则按不重复规则换词），最近 3 个目标不重复，干扰项先取同类别再取其他类别。
- 提示与判定：`roundPrompt` 先说 "Find the …!"；孩子点选后 `judgePick` 判命中或未命中，`pointPrompt` 决定说什么——命中说 "Yes! …"，未命中说 "This is a …. Find the …!"，连续点错 2 次（`REVEAL_AFTER_MISSES`）改为 "Here! …" 并揭示正确答案。命中或揭示 1.6 秒后自动进入下一轮。
- 记录：朗读播完会给本机物品库里对应的卡片加一次曝光（`src/lib/learning.ts` 的 `recordExposure`，没有对应卡片时不记录）；每次点按由 `recordPointAttempt` 只加 `pointAttempts`，不判断对错，也不改 `successCount`。界面向家长显示「本轮点按 N 次」。
- 朗读优先走实时链路，实时不可用时用点读；未配置百炼时显示「当前为离线朗读」。词表不足 3 个时提示没有可点选的图片。

### 复习排程

- 开关位置：家长设置「复习节奏与参与信号」，默认关闭。
- 每次完整播放实时句卡（`onAssistantDone` 拿到 `playback.sentenceId`）都会调用 `src/lib/curriculum.ts` 的 `recordSentenceExposure`，用 `ts-fsrs` 排下次复习时间；评级由 `exposureGrade` 决定：默认记 Good；开启参与信号且播放结束 4 秒内孩子有发声时记 Easy，只把这次播放的复习间隔排得更长。点读和听音指物只给物品卡累计曝光，绘本朗读不写 FSRS 记录。实时播放同时会写分账证据的 `exposure` 与本课程活动的完成事实。
- 评级只表达「完整播放」和「有出声」，不判断孩子说得对不对；静音、无回应和家长手动重播都不改变评级。
- 实时课新内容取自当前课程包当前课的 `live_dialogue` 活动：已听过的句子优先，每轮再加至多 5 个没听过的新句，避免一天塞入过多新句而漏掉活动句。`dailyPlan.ts` 仍按年龄、课堂活动、主题和候选句 `scopeKey` 复用当日句卡。
- **不再用曝光次数推进单元**：`App.tsx` 已移除对 `advanceUnitIfComplete` 的调用；`isUnitComplete`/`advanceUnitIfComplete` 和 `selectDailySentences` 只保留旧数据/旧测试兼容，不是当前课堂进度的来源。课堂进度来源是 `classroom.ts` 的活动完成事实与 `evidence.ts` 的分账证据。
- 旧记录没有记忆强度字段时，`migrateCurriculumState` 按累计曝光次数估算（0 次为新卡、1–5 次为学习中、≥6 次为已学），迁移可重复执行且结果不变。

### 绘本模式

- 入口：家长设置「本周在读 / 在看 → 读一页绘本」，选书、选页后点「自由翻读」或「引导共读」（`openBook`）。绘本模式只显示静态图片，不打开摄像头，也不进入识物流程；进入时同样暂停实时会话循环。自由翻读页顶栏可切到「引导共读」，引导共读也可随时切回自由翻读。
- 月龄分层：`maxBookLevelForAge` 决定可读层级（23–25 月只给 level 1，25–30 月给 level 2，30 月以上放开 level 3），`bookPagesForLevel` 只保留不高于该层级的页；没有适合当前月龄页的书不会出现在选择器里。
- 内容校验：构建时 `scripts/build-books.mjs` 调用 `src/lib/books.ts` 的 `validateBookManifest` 写出 `src/lib/books.generated.json`，剔除署名不完整、来源不是 bookdash.org、许可不是 CC BY 4.0、句长超出层级规则（level 1 为 1–3 个词，level 2 至多 5 个，level 3 至多 8 个）、level 1/2 中需要孩子作答的问句，以及缺失或超过 200KB 的图片。当前清单是 4 本书、22 页。
- 阅读节奏：进入即朗读当前页英文，未配置百炼时用设备自带语音并在状态栏提示；播完停 4 秒（`BOOK_PAGE_PAUSE_MS`）才允许点「下一页」，按钮上显示剩余秒数；「再读一遍」随时可点；翻页始终由家长或孩子点。
- 单次不超过 5 分钟（`BOOK_SESSION_LIMIT_MS`），到点说 "Bye-bye!" 并在 4 秒后自动退出；最后一页的按钮变成「读完啦」。
- 界面提示「请家长陪同：指着图慢慢说，等孩子看一看、说一说」；页脚显示 Book Dash logo、署名、来源与许可链接。
- **引导共读**（`src/lib/guidedReading.ts` + `GuidedBookReader.tsx`）：每页先朗读原页英文，再读该任务的问题（如 “Find the peas!”）并等待孩子在三张图卡中选；第一次点错只提示并重说问题，连续两次点错会揭示正确图，随后自动进入下一页。完成后显示独立找到/提示后找到数量、总点按次数，并明确不代表读懂或掌握。内置课程包为 4 本绘本编写了 11 个引导任务；没有脚本的课程包/书仍可自由翻读。
- 共读和自由翻读都会给证据账本增加 `exposure`；只有引导共读的点选会写 `selection` 并完成对应的 `guided_reading` 活动。自由翻读不会替孩子完成共读任务。

### 绘本署名与许可位置

- 完整署名与改编说明：[`content/books/ATTRIBUTION.md`](content/books/ATTRIBUTION.md)。
- 每本书的署名、来源与许可字段在 `content/books/manifest.json`（`attribution`、`source`、`license`、`licenseUrl`），由 `src/lib/books.ts` 校验，缺一项即整本剔除。
- 图片与 logo：`public/books/<slug>/page-N.jpg`、`public/books/book-dash-logo.svg`（logo 取自 bookdash.org，仅用于标明来源）。
- 运行时可见位置：绘本模式页脚、家长设置「读一页绘本」下方的署名行、家长设置「开源内容与许可 → 查看绘本署名」。
- 许可：全部为 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，来源 [Book Dash](https://bookdash.org/)。

### 第三方依赖：ts-fsrs

- `ts-fsrs ^6.0.1`（MIT，<https://github.com/open-spaced-repetition/ts-fsrs>），声明在 `package.json` 的 `dependencies`，只被 `src/lib/curriculum.ts` 使用：`fsrs({ enable_fuzz: true, enable_short_term: false })`、`scheduler.next`、`Rating.Good` / `Rating.Easy`、`State`、`dateDiffInDays`。
- 排程在浏览器本机完成，不发起网络请求，也不上传句卡或学习记录；参数固定，不做个体化参数优化。
- 引导句检索层（`shared/guideProvider.mjs`、`shared/guides.mjs`、`shared/guideLibrary.mjs`）没有引入任何 npm 依赖。

## 本地运行

要求 Node.js `>=22.12.0` 和 npm。

```bash
npm install
cp .env.example .env
```

Windows 可使用 `copy .env.example .env`。编辑 `.env`，真实 AI 功能至少填写 `DASHSCOPE_API_KEY` 和 `DASHSCOPE_WORKSPACE_ID`，然后运行：

```bash
npm run dev
```

打开 `http://localhost:5173`。开发服务同时提供 Vite 前端和 `/api` 接口；未配置百炼时仅开放演示模式。

```bash
npm run dev:https
```

该命令可在本机生成开发用自签名 HTTPS 证书。iPhone/iPad 正式使用摄像头和麦克风时，应配置受信任证书或使用 HTTPS 托管平台，不能用自签名证书代替真机验收。

## 环境变量

`.env` 仅供本机服务端读取，不得提交真实密钥，也不要把密钥写入 `src/`、前端 `VITE_*` 变量或聊天记录。Netlify/Cloudflare 应在平台的环境变量或 Secrets 中配置同名项。

| 变量 | 必需性 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `DASHSCOPE_API_KEY` | 真实 AI 必需 | 无 | 百炼 API Key，仅服务端使用。 |
| `DASHSCOPE_WORKSPACE_ID` | 真实 AI 必需 | 无 | 百炼业务空间 ID，也用于构造百炼服务地址。 |
| `DASHSCOPE_REGION` | 可选 | `cn-beijing` | 百炼地域；只支持 `cn-beijing`、`ap-southeast-1`。 |
| `PLANNER_MODEL` | 可选 | `qwen4-max` | 覆盖规划层模型，对应 `shared/models.mjs` 的 `PLANNER_MODEL`。 |
| `TALKER_MODEL` | 可选 | `qwen4-max` | 覆盖对话决策模型，对应 `TALKER_MODEL`；默认取 `PLANNER_MODEL`（ADR 0042，旧默认 omni-flash `/api/talk` 达 15–20s）。 |
| `LIVE_MODE` | 可选 | `chat` | 实时课堂模式（ADR 0043）：`chat`（默认）孩子原话→自由回应，不自动念句卡；`cards` 为旧句卡逐句循环回退；`/api/config` 返回 `liveMode`。 |
| `EMBEDDING_MODEL` | 可选 | `text-embedding-v4` | 覆盖引导句向量兜底模型，对应 `shared/models.mjs` 的 `EMBEDDING_MODEL`；向量表维度由 `shared/guideVectors.json` 决定。 |
| `APP_PASSPHRASE` | 可选（非回环 HOST 时必需） | 无 | 家庭接口访问口令，去除首尾空白后须为 12–256 个字符；配置后除 `/config`、`/admin` 外的接口要求 `X-App-Passphrase`。`HOST` 为非回环地址时必须设置，否则拒绝启动。 |
| `RAG_SERVICE_URL` | 可选 | 无 | 配置后引导句检索走远程服务（`remote` 模式），POST 到 `${RAG_SERVICE_URL}/search`。 |
| `RAG_SERVICE_TOKEN` | 可选 | 无 | 远程检索服务的共享密钥，作为 `X-RAG-Token` 请求头发送；`rag/service.py` 用同名变量校验。 |
| `RAG_PYTHON` | 可选 | 本机 `.venv` | 指定 Python 可执行文件后启用 `python` 模式；未设置时只要仓库根目录存在 `.venv` 也会启用。 |
| `ADMIN_PASSWORD` | 使用 `/admin` 时必需 | 无 | 调试后台密码，至少 12 位；不要复用百炼密钥。示例占位值（`replace-with-*` 等）会被拒绝，后台保持关闭。 |
| `PORT` | 可选 | `5173` | Express 监听端口，范围为 1–65535。 |
| `HOST` | 可选 | `127.0.0.1` | Express 监听地址。默认仅本机回环；设 `0.0.0.0`/局域网 IP 时必须同时配置有效 `APP_PASSPHRASE`，否则启动失败。非回环访问仍应使用 HTTPS/可信网络与平台访问控制。 |
| `NODE_ENV` | 可选 | 无 | 设为 `production` 时让 Express 提供 `dist` 静态文件；`npm start` 已通过参数启用生产模式。 |
| `TRUST_PROXY` | 可选 | 无 | 仅 Express 位于一个可信反向代理之后时设为 `1`，用于正确识别客户端 IP；多副本仍需平台入口统一限流。 |
| `HTTPS_KEY_FILE` | 可选 | 无 | 受信任 HTTPS 私钥文件路径，必须与 `HTTPS_CERT_FILE` 成对设置。 |
| `HTTPS_CERT_FILE` | 可选 | 无 | 受信任 HTTPS 证书链文件路径，必须与 `HTTPS_KEY_FILE` 成对设置。 |
| `YAYA_TUTOR_GENERATIVE_V2_ENABLED` | 可选 | 关闭 | 须同时开 `YAYA_TUTOR_V2_ENABLED`；仅 Node 受控 Tutor V2 `/api/teaching/turn` 的 `teach`/`demonstrate|explain` 回合最多一次 `TALKER_MODEL` 改写文本，严格校验/超时/取消回退；不改变动作/难度/证据/状态，不改 V1 `/api/talk`，不是主链路切换。 |
| `YAYA_TUTOR_SESSION_V2_ENABLED` | 可选 | 关闭 | 须同时开 `YAYA_TUTOR_V2_ENABLED`；仅 Node `/api/teaching/turn`，启用本机 SQLite 会话/已完成回合幂等重放（默认 `tutor-sessions/.data`，可用 `YAYA_TUTOR_SESSION_DB_PATH` 覆盖）；不存原话，默认关闭不建 DB；不是 V1 主链路切换或完整 Phase 1。 |
| `YAYA_TUTOR_MAINLINE_V2_ENABLED` | 可选 | 关闭 | 须同时开 `YAYA_TUTOR_V2_ENABLED`；仅 `liveMode=chat` 实时文字回合把 `/api/teaching/turn` 作为主回复并复用既有朗读；非 429 失败/缺文本自动回退 V1 `/api/talk`；默认关闭保留 V1，不是 Phase 1 完成。 |
| `YAYA_TUTOR_EVIDENCE_V2_ENABLED` | 可选 | 关闭 | 须同时开 `YAYA_TUTOR_V2_ENABLED` 与 `YAYA_TUTOR_MAINLINE_V2_ENABLED`；仅真实主入口 V2 成功回合的规则 `evidenceProposal` 以稳定事件 ID 幂等写入本机 LearningEvidence，Mastery/FSRS 仍由既有规则派生；不直接写 mastery、无新增模型调用/存储；默认关闭不改原状，不是 Phase 1/4 完成。 |
| `YAYA_TUTOR_SESSION_BINDING_V2_ENABLED` | 可选 | 关闭 | 须同时开 `YAYA_TUTOR_V2_ENABLED`；每个 V2 会话的随机 `sessionBindingKey` 经服务端 SHA-256 绑定（TutorSession 同开时存于 SQLite 会话库 nullable `binding_hash`，`user_version` 仍 1），缺失/不匹配 403，同 turnId replay 也先校验；无凭据则 V1 fallback 仍可用；是能力型绑定，非账号/家庭强认证。 |
| `YAYA_ADMIN_OBSERVABILITY_V2_ENABLED` | 可选 | 关闭 | 仅登录后 `/admin` 调试台展示已有的 Provider Usage/serverLatency 与显式开启的 Realtime 客户端未核验汇总；不采集/不估算、不跨实例、不是账单。 |
| `YAYA_OBSERVABILITY_STORE_V2_ENABLED` | 可选 | 关闭 | 仅 Node 本地：开启后把已有 Provider Usage/serverLatency 内容无关账本写入本机 SQLite；同机共享 DB 的进程累计、重启保留；不是跨主机聚合/账单，serverless 不使用；不含 Realtime 客户端上报账本。 |
| `YAYA_REALTIME_USAGE_V2_ENABLED` | 可选 | 关闭 | 浏览器本地只读捕获 `response.done.response.usage`（≤100 条、去重、默认不上传）；不是账单/跨设备。 |
| `YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED` | 可选 | 关闭 | 仅 Node 本地，且须同时开 `YAYA_REALTIME_USAGE_V2_ENABLED`：新增本地捕获后可选 POST 仅 9 个 token 计数字段到独立未核验内存账本；管理员 overview 单列 `realtimeClientUsage`；客户端自报、未向供应商核验、可能重复/遗漏/伪造、不并入 Provider Usage/不是账单、不写 SQLite。 |
| `YAYA_OBSERVABILITY_DB_PATH` | 可选 | `observability/.data/observability.sqlite3` | 仅在上述开关开启时生效的本地 SQLite 路径（目录不入 Git）；不要放共享盘或提交真实数据。 |

`APP_PASSPHRASE` 应是独立于百炼密钥和后台密码的长口令；示例占位值（`replace-with-*`、`change-me`、`your-password`、`placeholder` 等）会被拒绝，不能靠取消注释 `.env.example` 的占位口令获得“已配置”状态。`/config` 只返回是否启用，不回传口令；儿童端把家长输入的口令保存在当前浏览器并随接口请求发送，401 时要求重新输入。它只能减少陌生人随手调用，不是强认证：能访问该设备或页面的人仍可能读取口令，不能替代 HTTPS、平台访问控制和限流，也不会包含在学习备份中。

服务默认只监听 `127.0.0.1`（仅本机回环）。如果显式把 `HOST` 设为 `0.0.0.0` 或局域网 IP，必须同时设置 12–256 位 `APP_PASSPHRASE`（示例占位值会被拒绝），否则服务会拒绝启动并打印原因；启动日志会明确显示实际监听地址与“非回环”警告。Node 端限流先于访问口令校验与请求体解析（错误口令也消耗额度）；`/api/admin/voice` 的 15MB body 在只读会话检查通过后才解析；**登录/调试语音的独立 30/min 限流只在 Node Express 有**（Cloudflare/Netlify 仅 admin login 限流，admin voice 无独立规则）。Cloudflare/Netlify 函数对原始非规范路径（尾斜杠、重复斜杠、反斜杠、未知/额外路径段）统一 404，不再能以 `/plan/` 或 `/x/plan` 绕过精确路径限流；字面点段会被 WHATWG URL 先规范化成规范路径后照常限流（不可绕过；`%2e%2e` 规范化后落空 404）。Node Express 的 `app.use` 前缀挂载仍把 `/api/plan/` 当 `/api/plan`（受限流/口令），不是 404。

`PLAYWRIGHT` 测试还识别可选的 `CHROME_PATH`，用于指定本机 Chromium/Edge 可执行文件；它不是应用运行配置。

## 模型清单与用途

主链路的唯一默认值来源是 [`shared/models.mjs`](shared/models.mjs)。上线前仍需在百炼控制台确认账号、地域实际可用的模型 ID 和快照版本。

| 常量 | 当前模型名 | 用途 |
| --- | --- | --- |
| `PLANNER_MODEL` | `qwen4-max` | 生成今日场景、复习句卡、新句和核心词。 |
| `TALKER_MODEL` | `qwen4-max`（默认同 `PLANNER_MODEL`） | **chat 模式**：按孩子原话自由生成 1–2 句短英语 + 中文回应（`conversation:true`）；**cards 模式**：从当前计划句卡提议下一句，state 由确定性控制器保留。 |
| `VISION_MODEL` | `qwen3.8-omni-flash` | 图片识物，也用于家长后台的声音方案分析。 |
| `REALTIME_MODEL` | `qwen3.8-omni-flash-realtime` | WebRTC 实时语音、语音检测、转写和英文朗读；由 `${VISION_MODEL}-realtime` 派生。 |
| `TTS_MODEL` | `qwen3-tts-flash` | `/api/speak` 独立点读语音合成。 |
| `EMBEDDING_MODEL` | `text-embedding-v4` | 引导句向量兜底的查询向量；只在存在 `shared/guideVectors.json` 且关键词未命中时调用。 |

家长后台声音实验功能在 `functions/voice.mjs` 另列出 `qwen-audio-3.1-tts-plus`（高音质优先）和 `qwen-audio-3.1-tts-flash`（低延迟优先），支持声音设计、声音登记和合成；`qwen3-tts-flash` 仅保留现有点读链路，不支持该后台的设计或克隆。声音登记接口使用 `voice-enrollment` 标识，不是另一套对话模型。这些实验能力不等于已在所有账号和地域完成真实验收。

## 部署

三种方式共用前端源码和函数业务逻辑。`sites` 构建模式把 API 基础路径从 `/api` 切换为 `/functions/v1/app`。

### Node.js Server

```bash
npm run build
npm start
```

`server/index.mjs --production` 同源提供 `dist` 静态文件和 `/api`。在进程环境中配置上述变量，并通过受信任 HTTPS 证书或反向代理提供 TLS。只有在代理拓扑明确时才设置 `TRUST_PROXY=1`。

### Netlify

`netlify.toml` 已配置：

- 构建命令：`npm run build:netlify`
- 静态目录：`dist`
- Functions 目录：`netlify/functions`
- `/admin` SPA 回退、安全响应头及函数路由

在 Netlify 站点环境变量中配置百炼和后台变量，可通过 Git 集成或已登录、已关联站点的 CLI 发布：

```bash
npx netlify deploy --prod
```

实时、识物、规划、对话、教学决策选择、点读、后台登录、引导检索共 8 条独立限流规则；部署套餐必须支持至少 8 条规则。部署后检查 post-processing 日志，无效限流规则不会让部署自动失败。

### Cloudflare Workers

```bash
npm run build:cloudflare
npx wrangler deploy
```

`wrangler.jsonc` 使用 `functions/worker.mjs` 提供 `/functions/v1/app` 接口并托管 `dist`。通过 Workers Secrets/Variables 配置同名环境变量，密钥类值不要写入仓库。配置中的 8 个原生 `ratelimits` 绑定必须可用，否则对应接口会按失败关闭策略返回错误；其计数按地点近似生效，不是全球严格限额。

### 两个后端入口必须同步修改

**任何后端接口改动，必须同时检查并修改 `server/index.mjs` 和 `functions/handler.mjs`，保持行为一致。** 前者服务 Node.js Server，后者由 Netlify 与 Cloudflare 共用；不能只改一个入口后宣称所有部署目标都已支持。

- 路由、输入校验、响应结构、回退、错误语义和安全策略应一致。
- 可复用的模型常量、规划/对话和识物校验优先放入 `shared/`，两个入口共同引用。
- `server/validation.mjs` 与 `functions/validation.mjs` 当前都只是 `shared/validation.mjs` 的转发层，不应各自漂移。
- 修改后同时运行 Node 测试和生产构建；部署后分别验收实际入口，不能把单入口测试当成两种目标都已验证。

## 测试与构建

```bash
# Node 单元及接口测试
npm test

# TypeScript 严格检查 + Vite 生产构建
npm run build

# Playwright 模拟浏览器测试（需要本机 Chromium/Edge）
npm run test:ui

# 单独运行主动会话回归
npx playwright test tests/sessionLoop.spec.ts
```

`npm run build` 实际执行 `tsc --noEmit && vite build`。Playwright 使用模拟媒体、WebRTC 和接口响应，适合验证状态机及界面回归，不证明真实百炼、麦克风权限、音频播放或 iPhone/iPad 真机行为。
仓库还提供 `.github/workflows/ci.yml`：在 push/PR 上使用 Node 24 执行 `npm ci`、`npm test`、`npm run build` 与 Playwright Chromium 回归；推送到 `main` 会自动运行，CI 环境允许浏览器测试偶发失败重试一次，失败时上传 Playwright HTML 报告、截图和 trace。运行记录见 [Actions](https://github.com/Yutubobo/yaya-little-talks/actions)。本轮基线、路由/环境变量清单与未验证边界记录在 `docs/audit/baseline.md`。

## 已知限制

- 当前课程覆盖 23–36 个月的四个阶段，缺省按 23 个月；超出范围不会启动课堂。活动进度、证据与里程碑都只来自本机事实记录，不代表发展评估，也不衡量孩子的长期记忆、发音或语言能力。课堂控制器不是通用教学规划器：活动顺序、动作集合和完成条件由课程包与确定性规则定义；LLM 在当前实时句卡内提议一句，或当规则产生多个合法复习候选时在其中选择一个，不生成整课计划。完整差距见 `docs/audit/requirements-gap.md`。
- 幼儿语音转写可能为空或不准确；4 秒等待、重述和换句只是交互节奏，不代表系统理解孩子是否听懂、愿意或掌握。
- `practiceCount`、`successCount` 只用于读取旧数据，不再据此评价孩子是否正确；`exposureCount` 仅表示完整播放接触量。
- TALKER 与句卡结果提供中英双字段；本地欢迎语、演示内容和识物口播有各自既有格式，不应把它们都视为经过 TALKER 的双语分行结果。
- 识物、实时音频、语音合成、实时课堂/规划中的教材句卡会发送给阿里云百炼处理；实时课堂开启摄像头且连续 3 次对话失败、约 2 分钟无新语音后会自动抓拍一帧识物（可关闭摄像头）。导入/解析本身在本机完成，不上传公共教材库。本应用不主动保存原始媒体到自有数据库，但第三方处理与留存以其政策为准。
- 学习记录仅存在当前浏览器，清缓存、隐私模式或禁用存储会影响保留；没有账号同步、跨设备同步或云端学习档案。
- 课程包导入/解析只在本机浏览器完成、不执行内容、不上传公共教材库；导入后的句卡会在实时课堂/规划请求中按最小必要发送百炼处理。PDF 在本机提取（PDF.js worker 同源加载），不执行 PDF JS、不加载字体文件。JSON 包只能引用内置表情词表和随包四本授权绘本；TXT/Markdown/PDF 文本 MVP 只解析受控标题与列表并生成实时对话/听词点图，不能导入任意图片、音频、扫描件、EPUB/DOCX 或 OCR；PDF 页级来源仅内存，未绑定到活动/未持久化。许可/署名校验只检查声明与内置资源引用的一致性，不能确认上传者是否真的拥有相应权利；上线前仍需人工确认真实授权。
- 本地性能指标只代表当前设备采样，不是云端多实例全局 P50/P95，也不能据此宣称真实性能改善。
- 真实模型可用性、网络延迟、声音实验能力、iOS Safari 媒体行为和托管限流仍需在对应账号、部署入口和真机上分别验收。
- 听音指物只记录点按次数和播放次数，不判断孩子是否指对；词表限于课程词表里 emoji 可用的词。
- 导学小课堂和引导共读能区分命中与未命中，并据此重试、提示或走完活动，但点对可能来自猜测、提示或家长协助；不能据此判断掌握、发音或长期记忆。它们决定的是课程包预设脚本内的下一步，而不是开放式自主教学。
- 现有 4 本授权绘本仍只有 22 页可选素材；引导共读脚本只覆盖其中 11 个经人工编写的任务，不是整本书的完整课程。自由翻读仍是逐页 TTS + 手动翻页、单次不超过 5 分钟；引导共读会重读当前页直到该页答完后再翻页。
- 知识点状态是 `yaya-learning-policy-v1` 的本地规则估计：只基于本机最近 600 条学习证据，未经过真实幼儿数据校准；证据少时保持“证据不足”，不是医学、心理或发展评估。内置实时课程的权威目录和共享 plan/talk 服务已完成；本机导入包仍需每次请求携带信封重新校验，尚未做服务端持久注册、跨设备/云端档案、OCR/EPUB/DOCX 和服务端 PDF 来源流水线。
- 声音守护默认关闭且只覆盖实时麦克风流；疑似哭闹是频谱启发式而非可靠哭声识别，误报/漏报均可能存在，词表无法覆盖谐音和方言，也不确认说话者身份。它只提醒家长查看孩子，不能替代监护，更不能作为处罚或取证依据；当前没有真实设备上的阈值标定或准确率数据。安全日志和知识状态/证据均在当前浏览器本机，清缓存会丢失（可在备份中手动导出）。
