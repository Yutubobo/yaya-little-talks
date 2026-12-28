# Yaya Little Talks 2.0 发布预检与回滚手册（Phase 6 切片 B）

> 2026-12-25。**这是发布前本地预检与回滚手册，不是已获批发布。** 没有运行 GitHub 远端 CI、真实 Provider 计费/延迟、真实移动设备、公网 HTTPS 或全体用户验收。每次实际发布/回滚都须记录操作者、时间、提交、环境开关、结果；不要把本手册当成发布批准。

## 默认关闭开关（回滚基础）

所有 V2 能力默认关闭；禁用开关不删除本机数据、不改变 V1 静态资源/本地备份。

| 能力 | 默认关闭环境变量 | 依赖/说明 |
|---|---|---|
| 本地 Knowledge/RAG | `YAYA_KNOWLEDGE_V2_ENABLED` | 需本机 RAG；不阻塞 V1 语音 |
| Tutor Orchestrator 2.0 | `YAYA_TUTOR_V2_ENABLED` | 影子/受控 `/api/teaching/turn` |
| Tutor V2 生成式文本回应（仅受控回合） | `YAYA_TUTOR_GENERATIVE_V2_ENABLED` | 须同时开 `YAYA_TUTOR_V2_ENABLED`；仅 Node `/api/teaching/turn` 的 `teach`/`demonstrate|explain` 回合最多一次 `TALKER_MODEL` 改写文本，严格 JSON/长度/超时/取消校验并回退规则文案；只改 `responseText/translation`，不改动作/难度/目标/证据/状态，不改 V1 `/api/talk`；禁用即回规则模板 |
| Tutor V2 规则优先模型兜底 Evaluator（默认关闭） | `YAYA_TUTOR_EVALUATOR_V2_ENABLED` | 须同时开 `YAYA_TUTOR_V2_ENABLED`；仅规则字面未匹配的开放题 recall/spoken_answer 最多一次 `TALKER_MODEL` 复核，严格枚举 JSON/8s 超时/取消/低置信回退规则；模型正确只作 supported 非独立证据，不写 mastery；真实 usage 只记 `tutor_v2_evaluator`；无新路由/表/UI；禁用并重启即回纯规则 |
| Tutor V2 会话持久化与 `turnId` 幂等 | `YAYA_TUTOR_SESSION_V2_ENABLED` | 须同时开 `YAYA_TUTOR_V2_ENABLED`；仅 Node `/api/teaching/turn`，本机 SQLite 保存结构化会话、请求哈希与已完成回合，相同 turnId 同请求重放不重跑模型；不存原话，默认关闭不建 DB；禁用回内存 Map、不删已有本机会话 DB，仍非 V1 主入口 |
| Tutor V2 服务端会话能力绑定（默认关闭） | `YAYA_TUTOR_SESSION_BINDING_V2_ENABLED` | 须同时开 `YAYA_TUTOR_V2_ENABLED`；客户端每会话生成 `sessionBindingKey`，服务端只存 SHA-256（同开 TutorSession 时写 SQLite `binding_hash`，旧版 user_version=1 仍可打开），首次成功回合绑定，后续缺失/不匹配 403；能力型绑定不是账号/家庭强认证；无模型/路由变化 |
| Tutor V2 文本主入口灰度（默认关闭） | `YAYA_TUTOR_MAINLINE_V2_ENABLED` | 须同时开 `YAYA_TUTOR_V2_ENABLED`；仅 `liveMode=chat` 的实时文字回合走既有 `/api/teaching/turn`，缺文本/非 429 失败自动回退 V1 `/api/talk`，429 原限流重试；关闭/刷新即回 V1，cards/Realtime 音频/证据/Mastery 未改 |
| Tutor V2 主入口规则证据自动闭环（默认关闭） | `YAYA_TUTOR_EVIDENCE_V2_ENABLED` | 须同时开 `YAYA_TUTOR_V2_ENABLED` + `YAYA_TUTOR_MAINLINE_V2_ENABLED`；仅真实主入口 V2 成功回合把既有规则 `evidenceProposal` 以确定性事件 ID 幂等写入本机 LearningEvidence，Mastery/FSRS 仍由既有规则派生；无模型/路由/表/服务端证据存储；关闭刷新即回“提案只展示”，不删已有证据 |
| 视觉选项活动（文字 + emoji + 7 张自绘本地 SVG） | `YAYA_ACTIVITY_V2_ENABLED` | 须同时开 Tutor；仅 word repeat 待答附三选一，`choice` 不按独立口语/掌握计；无音频/模型调用/外部素材 |
| 原创故事/情景角色扮演 | `YAYA_NARRATIVE_V2_ENABLED` | 须同时开 Tutor；只提供内置原创分支脚本与 `narrative_choice`，不调用模型/不生成自由故事/不写掌握 |
| 家长报告 2.0（跟读文字线索） | `YAYA_PARENT_REPORT_V2_ENABLED` | 只读复用既有报告/证据；不调用模型、不存原话/音频/转写，文字重合不是发音评分，不写 Mastery |
| 跟读文字反馈（非发音评分） | `YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED` | 须同时开 Tutor；仅 `voice_transcript` repeat 尝试附文字重合反馈，不评分发音、不存音频/原话、不写掌握 |
| 管理员观测面板 | `YAYA_ADMIN_OBSERVABILITY_V2_ENABLED` | 仅登录后 `/admin` 调试台展示已有真实 token usage 与 serverLatency 内存汇总；不采集/不估算、不跨实例、不是账单 |
| 本地可观测 SQLite 持久化 | `YAYA_OBSERVABILITY_STORE_V2_ENABLED` | 仅 Node 本地，默认关闭；同机共享同一 DB 的进程累计、重启不清零；只存内容无关 token/延迟数据，仍非跨主机/账单；可 `YAYA_OBSERVABILITY_DB_PATH` 指定本机路径；禁用不删除已有 DB |
| Realtime 本机 usage 捕获 | `YAYA_REALTIME_USAGE_V2_ENABLED` | 默认关闭；仅浏览器收到 `response.done.response.usage` 时在 localStorage 记 token 计数（≤100 条、去重、不上传）；不是账单/跨设备，不存原话/音频 |
| Realtime 客户端 usage 可选 Node 本地汇聚（未核验） | `YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED` | 还须同时开启 `YAYA_REALTIME_USAGE_V2_ENABLED`；仅 Node 本地 `POST /api/realtime/usage` 接规范化 token 计数到独立有界内存窗口；管理员 overview 单列 `realtimeClientUsage`，客户端自报、未向供应商核验、可能重复/遗漏/伪造、不并入 Provider Usage、不是账单、不写 SQLite |
| 只读教学策略建议 | `YAYA_TUTOR_STRATEGY_V2_ENABLED` | 须同时开 Tutor；只附建议，不改台词/难度/掌握 |
| 教学策略执行（仅 V2 演练回合） | `YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED` | 须同时开 Tutor + strategy；仅在 V2 规则回合内下调难度/缩短提示/安排支持性重试，不改证据/Mastery/V1 |
| 原创歌曲授权元数据 | `YAYA_SONGS_V2_ENABLED` | 仅只读元数据与 Tutor V2 面板展示；无音频播放/歌词，不是唱歌上线 |
| 长期记忆 2.0 | `YAYA_MEMORY_V2_ENABLED` | 本机独立 SQLite；导出/恢复/在线清理；不是安全擦除或加密 |
| Memory 语义召回（默认关闭） | `YAYA_MEMORY_SEMANTIC_V2_ENABLED` | 须同时开 Memory；开启且 configured 时用既有 DashScope embedding（非本地 GPU），按需缓存派生 `memory_embeddings`；embed 失败回退词面；关闭并重启即停调用/回原词面，可选表保留但忽略 |
| Obsidian Vault 索引 | `YAYA_OBSIDIAN_V2_ENABLED` | 仅白名单、批准笔记、手动索引 |

`shared/featureFlags.mjs` 的 `V2_FEATURE_FLAGS` 必须始终默认 false。`/api/config` 的 `v2Features` 只读展示当前值，不代替服务器环境配置。

## 发布前本地预检（必须全通过）

1. 核对 `git status` 干净、记录提交 SHA（当前检查点见 [实施检查点](../architecture/v2-execution-status.md)）。
2. 在仓库根目录运行：

   ```powershell
   npm.cmd test
   npm.cmd run build
   $env:CHROME_PATH = ''
   node node_modules/@playwright/test/cli.js test
   node scripts/v2ReleasePreflight.mjs
   ```

   受限 Windows 沙箱下 Node runner/Playwright 的子进程可能 `spawn EPERM`，按既有基线仅在许可下放宽沙箱运行同一命令；不能修改断言规避失败。
3. 预检脚本只核对本地静态证据（默认关闭、package scripts、CI workflow 的 npm ci/npm test/npm run build/npm run test:ui、Node 24、手册/架构文档/ADR 存在），输出 `ok` 才继续；失败项逐条修复。**它不证明远端 CI 真跑过。**
4. 真实发布前另需实际 GitHub Actions 运行 URL/结果、真实百炼 Key 的 Provider Usage/延迟记录、目标设备与 HTTPS 验收、备份/恢复演练结果；这些当前没有验收证据，不得写成已完成。
5. 若做真实 Provider/真机/小流量验证，先明确试验范围、开关、预算、回滚点与停止条件；先把 `YAYA_*` 设回 0，再升级；不要把开关一次全开。

### 离线固定教学评测基线（只读，不是发布门禁）

```powershell
npm.cmd run eval:tutor-v2
# 等价：node scripts/v2TutorEvaluationBaseline.mjs
node scripts/v2TutorEvaluationBaseline.mjs --strict
```

该脚本不注册路由、不被运行中的前端/服务端导入、不读取密钥/不发网络请求，不新增运行时开关；它用固定 20 条规则/工程场景调用本地规则核心、临时 SQLite 会话存储、证据适配与生成回退桩。**默认退出 0 仅表示报告完成；首次基线为 14 pass / 6 gap（`--strict` 退出 1），[规则缺口修复切片](../architecture/v2.5-phase4-rule-adaptation-gaps.md) 后同一固定集为 20 pass / 0 gap、39/39 checks，`--strict` 退出 0。** 它不是真实教学效果/人工标注通过，也不替代上面的发布门禁；不运行或删除该离线脚本不涉及数据回滚。详见 [固定评测基线说明](../architecture/v2.5-phase4-rule-evaluation-baseline.md)。

## 本地回滚演练（脚本烟测，不接触真实数据）

```powershell
npm.cmd run rollback:drill
# 等价：node scripts/v2RollbackDrill.mjs
```

脚本只使用随机回环端口、OS 临时目录与临时 memory/observability SQLite 进程：全开 V2 flags 并写 1 条合成记忆哨兵 → 全关重启核对 `/api/config` 全 false、V2 路由 404、临时 memory 与 observability DB 字节哈希不变、V1 `/api/talk` 路由仍在（无 Key 时 503）→ 仅重开 memory 核对原候选仍可读；结束时只清理自身临时目录。输出 JSON checks/limitations，全部通过退出 0。详见 [本地回滚演练文档](../architecture/v2-rollback-drill.md)。**它是本地工程演练，不是生产流量切换、真实 Provider 回复、真实用户数据/备份、远端 CI 或回滚 SLA 验收。**

## 回滚触发条件（任一优先）

- `/api/talk`、Realtime 实际回复、证据/Mastery 或 V1 本机备份回归；
- 未授权歌词/音频、错误歌曲播放、把 TTS 当唱歌、内容安全/隐私问题；
- 长期记忆导入/删除异常、无法解释的掌握状态变化、备份校验失败；
- 额外模型调用/成本异常、延迟或 5xx 明显升高、管理员认证/口令绕过；
- 真实用户/家长报告严重不适龄内容或意外音频。出现儿童安全事件立即关闭相关开关并停止发布，保留结构化审计，不在公共日志粘贴原话/转写。

## 回滚步骤（目标：数分钟内恢复到 V1 基线；先停流量再修代码）

1. **先关闭所有 V2 开关并重启应用**（环境变量设为 `0` 或移除；本机 PowerShell 示例）：

   ```powershell
   $env:YAYA_KNOWLEDGE_V2_ENABLED = '0'
   $env:YAYA_TUTOR_V2_ENABLED = '0'
   $env:YAYA_TUTOR_GENERATIVE_V2_ENABLED = '0'
   $env:YAYA_TUTOR_EVALUATOR_V2_ENABLED = '0'
   $env:YAYA_TUTOR_SESSION_V2_ENABLED = '0'
   $env:YAYA_TUTOR_SESSION_BINDING_V2_ENABLED = '0'
   $env:YAYA_TUTOR_MAINLINE_V2_ENABLED = '0'
   $env:YAYA_TUTOR_EVIDENCE_V2_ENABLED = '0'
   $env:YAYA_ACTIVITY_V2_ENABLED = '0'
   $env:YAYA_NARRATIVE_V2_ENABLED = '0'
   $env:YAYA_PARENT_REPORT_V2_ENABLED = '0'
   $env:YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED = '0'
   $env:YAYA_ADMIN_OBSERVABILITY_V2_ENABLED = '0'
   $env:YAYA_OBSERVABILITY_STORE_V2_ENABLED = '0'
   $env:YAYA_REALTIME_USAGE_V2_ENABLED = '0'
   $env:YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED = '0'
   $env:YAYA_TUTOR_STRATEGY_V2_ENABLED = '0'
   $env:YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED = '0'
   $env:YAYA_SONGS_V2_ENABLED = '0'
   $env:YAYA_MEMORY_V2_ENABLED = '0'
   $env:YAYA_MEMORY_SEMANTIC_V2_ENABLED = '0'
   $env:YAYA_OBSIDIAN_V2_ENABLED = '0'
   # 重启实际运行的 Node/PaaS 进程（按部署平台操作）；关闭 flag 后需重启才生效。
   ```

   不执行数据删除、不清空本机数据、不删除 V1 备份；禁用可观测持久化只让 Node 回到内存账本，已有 `observability/.data` 仍保留在本机。禁用记忆只会不再注册 Memory 路由/不挂载面板，已有 `memory/.data` 仍在本机。
2. 验证 `/api/config` 的 `v2Features` 全为 false；检查 V1 `/api/talk`、Realtime 建连/回复、导学/绘本、V1 备份导出导入与关键认证/限流 smoke。确认无 V2 新路由（默认应 404）且 `/api/admin/overview` 不含额外未授权字段。
3. 若问题来自新提交而非开关配置：保留当前 SHA/日志/预检输出，按部署平台回退到上一个已验证版本（记录目标 SHA，例如本手册编写前的 V1 Phase 4 检查点 `ea9330a` 不是生产已验收发布，不能把回退目标写成它已上线）；重新执行第 2 步。回退代码不回滚用户本地数据。
4. 若发现记忆/备份结构损坏：保持 `YAYA_MEMORY_V2_ENABLED=0`，保留实时 SQLite 及 WAL/SHM 现场；从已校验的明文导出在独立 learner/临时实例演练恢复，再按 PRIVACY/备份负责人决定是否替换。不要把损坏备份导入生产，不擅自删除用户数据；在线清理不是取证级擦除。
5. 记录回滚事件：触发信号、开始/完成时间、提交 SHA、被关闭的开关、验证结果、用户数据影响、后续修复负责人。恢复发布必须重新小流量/回归与批准，不因一次回滚自动重开所有 flag。

## 发布与回滚的已知边界

- 全量 Node/Playwright/生产构建已有本地 CI 配置（`.github/workflows/ci.yml`），但本轮未确认远端运行结果，也不能证明真实设备/真实模型。
- Phase 5 的只读建议、执行层、视觉选项活动（文字+emoji+7 张自绘 SVG）、原创故事/角色扮演、家长报告 2.0 与跟读文字反馈均默认关闭；其中策略执行/视觉活动/叙事/跟读反馈只在 Tutor V2 演练回合内生效（执行层还须同时开 Tutor + strategy，视觉活动须同时开 Tutor 且只是文字+emoji+本地自绘图像三选一，叙事须同时开 Tutor 且只有内置原创固定脚本，跟读反馈须同时开 Tutor 且仅对 `voice_transcript` repeat 给文字重合提示）；歌曲仍只是元数据台账（`audioPlayback:false`），只读面板只展示授权元数据、无音频/歌词。`YAYA_ADMIN_OBSERVABILITY_V2_ENABLED` 只管登录后调试台展示已有内存汇总（不是账单/跨实例监控）；`YAYA_REALTIME_USAGE_V2_ENABLED` 只是浏览器本地捕获 response.usage（默认不上传、不验证、不跨设备、不是账单，需同时在管理员观测面板开启时才显示本机汇总）；`YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED` 须同时开 capture，仅 Node 本地把浏览器新增记录后的规范化计数作为**未核验客户端上报**单独汇聚，可能重复/遗漏/伪造、不并入 Provider Usage、不是服务端核验/账单、不写 SQLite；打开 `YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED` 不是 V1 实时策略上线，打开 `YAYA_ACTIVITY_V2_ENABLED` 不是真实图像/音频/发音评分上线，打开 `YAYA_NARRATIVE_V2_ENABLED` 不是自由生成故事/语音表演上线，打开 `YAYA_PARENT_REPORT_V2_ENABLED` / `YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED` 也不是真实发音评估，打开 `YAYA_SONGS_V2_ENABLED` 也不是唱歌上线。不得在发布说明中宣称未完成的能力。
- Phase 6 真实 Provider Usage 现在覆盖 Node 本地与 serverless 的四文本路由，以及识物 vision、TTS `/api/speak`、声音实验在上游确实返回真实 token `usage` 时；均只是每进程/isolate 的有界内存账本（冷启动/扩容清零，不跨实例；Node 的 Provider Usage/serverLatency 可另由默认关闭 SQLite 持久化）；管理员 overview 的 `serverLatency` 测本机 `knowledge_search`/`tutor_v2_turn` handler，且只在本地 RAG 服务真实返回 `timing_ms` 时展示词面/embedding/vector SQL/rerank/total 阶段窗口（缺失不补零/不估算）；Realtime 仅浏览器本地只读捕获（默认不上传），另有默认关闭的 Node 本地客户端上报汇聚（未核验自报、可能重复/遗漏/伪造，不是服务端核验/账单，不写 SQLite）；不含客户端/语音首响应、GPU 调度/显存或跨实例。服务端核验 Realtime/声音实验用量、跨实例持久化聚合、真实账单/价格、GPU/显存、真实用户延迟与全量远端 CI 仍待做，不能以默认关闭当作已完成。
- 默认关闭的 `YAYA_OBSERVABILITY_STORE_V2_ENABLED` 仅让 Node 本地 Provider Usage/serverLatency 可选落到本机 SQLite（同机共享同一 DB 的进程、重启保留），仍不是跨主机/分布式/跨 isolate 聚合或账单；关闭后回内存账本，既有本地观测 DB 不自动删除。serverless 不启用该 store；相关边界与测试见 [本地可观测持久化](../architecture/v2-observability-persistence.md)。
- 管理员声音实验的 Provider Usage 复用既有默认关闭的管理员观测面板与账本（无独立开关）：只有上游分析/创建/状态/试听响应确有合法 token usage 才记 `voice_analysis`/`voice_create`/`voice_status`/`voice_preview`，缺失、字符数、非法/估算不记不估算；不覆盖 Realtime WebRTC，不是账单。见 [声音实验 Provider Usage](../architecture/v2-voice-provider-usage.md)。
- V2.5 Phase 1A 的 `YAYA_TUTOR_GENERATIVE_V2_ENABLED`（默认关闭，须 Tutor V2）只在受控 `/api/teaching/turn` 的合格 teach 回合允许一次 `TALKER_MODEL` 文本改写，严格校验/12s 超时/取消后回退规则文案；规则核心仍定动作/目标/难度/证据提案/状态，`generationV2` 明示尝试/回退/Provider 调用，真实 usage 只记 `tutor_v2_generative`，不存 prompt/原话。**不是 V1 实时主路径切换，未实现 Evidence 自动闭环，未完成 V2.5 Phase 1**；关闭并重启即回规则文案，无需删除数据。见 [Phase 1A](../architecture/v2.5-phase1a-generative-tutor.md) 与 [ADR 0077](../adr/0077-phase1a-tutor-generative-text-adapter.md)。
- V2.5 Phase 1B 的 `YAYA_TUTOR_SESSION_V2_ENABLED`（默认关闭，须 Tutor V2）仅 Node 本地 SQLite 保存结构化 Tutor V2 会话、请求哈希和已完成回合；客户端每个新回合带唯一 `turnId`，同哈希重放不重跑模型，同 id 不同内容 409，同 session 同进程串行+SQLite 乐观版本检查，重启恢复 pending；DB 默认 `tutor-sessions/.data/tutor-sessions.sqlite3`（`YAYA_TUTOR_SESSION_DB_PATH` 覆盖），不存原话/音频/完整历史。**仍不是 V1 主入口切换，未实现 Evaluator/Evidence/FSRS 自动闭环、完整 Context Builder、流式、生产身份权限/多实例高可用/过期清理/备份加密，未完成 V2.5 Phase 1**；禁用回内存 Map 并重启，不删除已有本机会话库。见 [Phase 1B](../architecture/v2.5-phase1b-session-persistence.md) 与 [ADR 0078](../adr/0078-phase1b-durable-tutor-sessions-and-idempotency.md)。
- V2.5 Phase 1C 的 `YAYA_TUTOR_MAINLINE_V2_ENABLED`（默认关闭，须 Tutor V2）只对 `liveMode:'chat'` 的实时文字回合生效：客户端用既有 `/api/teaching/turn` 与当前有界 context/`turnId` 生成 `responseText/translation`，映射为既有朗读/课堂流程；不再另发影子 turn，且 V2 非 429 错误/缺双语文本/网络问题在同一 25s 预算内回退原 V1 `/api/talk`，429 仍按原限流等待重试。**不是服务端身份/强 learner 绑定、完整 Context Builder、Evidence/FSRS 自动闭环、流式或 V2.5 Phase 1 完成；cards 模式/Realtime 音频播放/证据与 Mastery 未改**；关闭 flag 并刷新/重启即回 V1 主路径，不需要删除任何数据。见 [Phase 1C](../architecture/v2.5-phase1c-tutor-mainline-pilot.md) 与 [ADR 0079](../adr/0079-phase1c-tutor-v2-text-mainline-pilot.md)。
- V2.5 Phase 1D 的 `YAYA_TUTOR_EVIDENCE_V2_ENABLED`（默认关闭，须 Tutor V2 + Phase 1C 主入口）只对真实主入口 V2 成功回合把既有规则 `evidenceProposal` 幂等写入本机 `yaya-evidence-v1`，再由既有 LearningEvidence/FSRS 规则派生 Mastery/`nextReviewAt`；**不直接写 Mastery、不新增模型 Evaluator/模型调用/路由/表/服务端证据存储；不覆盖文字演练、影子或 V1 回退；仍非身份/learner 强绑定、完整 Context Builder、20 条固定教学评测或 V2.5 Phase 1/4 完成**。关闭 flag 并刷新即停写（已写入的是普通本机学习证据，不自动删除）。见 [Phase 1D](../architecture/v2.5-phase1d-tutor-evidence-closure.md) 与 [ADR 0080](../adr/0080-phase1d-rule-evidence-closure.md)。
- V2.5 Phase 1E 的 `YAYA_TUTOR_SESSION_BINDING_V2_ENABLED`（默认关闭，须 Tutor V2）是**每会话随机能力凭据**的服务端绑定：只有同时知道 learnerId/sessionId 与该凭据的客户端才能继续或重放同一会话；服务端仅存 SHA-256（内存 Map 或 TutorSession SQLite 的 nullable `binding_hash` 列，旧版代码仍可以 `user_version=1` 打开同一个 DB），客户端每会话/新会话生成并轮换，缺省 flag 时不发送、不校验。**不是账号/家庭/家长强认证，也不是端到端加密；凭据在请求体内经现有同源/APP_PASSPHRASE/HTTPS 边界传输，不写入 state/response/prompt；没有找回/撤销 UI、跨设备同步、20 条评测或 V2.5 Phase 1 完成**。关闭 flag 并重启/刷新即停校验（旧 `binding_hash` 列保留但被忽略，仍可重新启用）；无需删数据。见 [Phase 1E](../architecture/v2.5-phase1e-session-binding.md) 与 [ADR 0081](../adr/0081-phase1e-tutor-session-binding.md)。
- V2.5 Phase 4 方向的固定 20 条规则/工程教学评测基线（2026-12-27）是**离线只读开发工具，无新运行时 flag/路由/schema/依赖**：`npm run eval:tutor-v2` 实际走本地规则核心、临时 SQLite 会话/证据/生成回退探针，T01–T15 按方案 §15 加 T16–T20 保护边界；首次 14 pass / 6 gap（39 检查 31 通过），**不是真实教学效果、人工标注、教学动作准确率或 V2.5 Phase 1/4 完成**。不运行/移除脚本即可，无数据迁移；现有 20 个 V2 flag 仍须全设 0 并重启，V1 `/api/talk` 保留。见 [固定评测基线](../architecture/v2.5-phase4-rule-evaluation-baseline.md) 与 [ADR 0082](../adr/0082-phase4-fixed-rule-engineering-evaluation-baseline.md)。
- V2.5 Phase 4 方向规则教学缺口修复（2026-12-27）**无新运行时 flag/路由/schema/依赖/模型调用**：在既有默认关闭的 `YAYA_TUTOR_V2_ENABLED` 规则核心内修复固定集 6 个缺口（拒学清 pending/零证据；第二次错拆词/短语小步骤、小块 supported 非独立；`likely_mastered` 且 mastery>=0.85 未到期推进下一目标；单词分块/慢速文字提示；`input.confidence` 低置信 `voice_transcript`→`outcome:'uncertain'` 且不写账；无真实音频不进入 `sing`，歌曲元数据仅只读）。固定集改为 **20/20 pass、39/39 checks、`--strict` 退出 0**，仍只是合成规则/工程口径。回滚：关闭既有 `YAYA_TUTOR_V2_ENABLED` 并重启即回 V1；或回退本切片代码/测试/文档提交，无数据迁移/删除；V1 `/api/talk`、Realtime、Evidence/FSRS 派生、Memory、Knowledge/Obsidian、歌曲授权与备份边界保留。见 [规则缺口修复说明](../architecture/v2.5-phase4-rule-adaptation-gaps.md) 与 [ADR 0083](../adr/0083-phase4-rule-adaptation-gap-remediation.md)。
- V2.5 Phase 4 方向规则优先模型兜底 Evaluator（2026-12-27，默认关闭）：新增 `YAYA_TUTOR_EVALUATOR_V2_ENABLED`（须 `YAYA_TUTOR_V2_ENABLED`），仅 Node `/api/teaching/turn` 中规则字面未匹配的开放题 `recall`/`spoken_answer` 允许最多一次 `TALKER_MODEL` 复核；严格枚举 JSON/8s 超时/取消/低置信回退规则；模型正确只产生 supported 非独立证据提案，不直接写 mastery；不覆盖 repeat/choice/低置信 ASR。真实 usage 只记 `tutor_v2_evaluator`；无新路由/表/依赖/UI；**未做真实 Key live 或模型质量验收，不是 V2.5 Phase 4 完成**。回滚设 `YAYA_TUTOR_EVALUATOR_V2_ENABLED=0` 并重启（或回退代码），无需删除/迁移数据；V1 `/api/talk` 保留。见 [模型 Evaluator 说明](../architecture/v2.5-phase4-model-evaluator.md) 与 [ADR 0084](../adr/0084-phase4-rule-first-model-fallback-evaluator.md)。
- V2.5 Phase 1 有界 Context Bundle 与 Memory 注入（2026-12-27，**无新运行时 flag/路由/表/依赖/模型调用**）：仅 Tutor V2 服务回合新增只读 `contextBundleV2`（目标/learnerState、≤3×260 来源引用、≤3×160 Memory、检索/计数截断、字符/4 估算预算、不含原话）；既有默认关闭生成层 payload 新增有界 `memoryExcerpts` 与 Bundle 摘要。不是完整 Context Builder/Phase 1 完成；关闭既有 `YAYA_TUTOR_GENERATIVE_V2_ENABLED`/`YAYA_TUTOR_V2_ENABLED` 并重启或回退提交即可，无数据删除/迁移。见 [Context Bundle 说明](../architecture/v2.5-phase1-context-bundle.md) 与 [ADR 0085](../adr/0085-phase1-bounded-context-bundle-and-memory-handoff.md)。
- V2.5 Phase 4 模型 Evaluator 反馈动作自适应（2026-12-27，**无新 flag/路由/表/依赖/模型调用**）：仅既有默认关闭的 Evaluator `applied:true` 且 outcome 为 incorrect/partial 时，将 feedbackAction（demonstrate/simplify/hint/retry/review）和 7 类 errorType 映射为确定性 `answer-evaluator-*` 动作/固定双语文案；不改 evidence 语义/不写 mastery、fallback metadata 不触发。不是真实教学效果或 Phase 4 完成；回滚设 `YAYA_TUTOR_EVALUATOR_V2_ENABLED=0` 并重启（或回退提交），无数据迁移。见 [Evaluator 反馈映射说明](../architecture/v2.5-phase4-evaluator-feedback-adaptation.md) 与 [ADR 0086](../adr/0086-phase4-evaluator-feedback-action-adaptation.md)。
- V2.5 Phase 3 Session 僵死 processing 超时与过期清理（2026-12-27，**无新 flag/路由/schema 版本/依赖/模型调用**）：既有 `tutorSessionStore` 在 `claimTurn` 对超过 5 分钟的 processing 行标 `failed/processing_timeout`（不自动重跑，409 `turn_failed` 后用新 turnId），并新增请求触发的惰性 `purgeExpired`（仅删到期超过 7 天保留窗口的 session/turns）；不改 `user_version=1`。仍不是 Phase 3 完成；关闭既有 `YAYA_TUTOR_SESSION_V2_ENABLED` 并重启即回内存 Map（不删已有 DB，不再自动清理），或回退提交；已清理数据不可恢复（依赖已有备份）。见 [Session 维护说明](../architecture/v2.5-phase3-session-maintenance.md) 与 [ADR 0087](../adr/0087-phase3-session-stale-processing-and-expiry-cleanup.md)。
- V2.5 Phase 2 RAG `conceptIds` 过滤/schema v4（2026-12-27，**无新 flag/路由/模型调用**）：RAG POC 本地 SQLite `SCHEMA_VERSION=4` 仅给 `sources` 追加 `concept_ids TEXT NOT NULL DEFAULT '[]'`（v1→v4 自动迁移，不改 chunks/vectors）；snapshot/Obsidian frontmatter 支持 `concept_ids`；SearchOptions/Service/Node Knowledge Proxy 透传并过滤（不再 `unsupported_filter`），无匹配 `no_evidence`。**升级前先备份 RAG DB；回退 v3 旧代码需恢复备份或停服备份后手工将 `meta.schema_version`/`PRAGMA user_version` 降为 3（旧代码忽略新列，未自动化）；不删除来源/切片/向量**。仍无真实教材/100题/Vault 验收，非 Phase 2 完成。见 [RAG 概念过滤说明](../architecture/v2.5-phase2-rag-concept-filter.md) 与 [ADR 0088](../adr/0088-phase2-rag-concept-filter-and-schema-v4.md)。
- V2.5 Phase 6 Tutor V2 内容无关 Trace 关联（2026-12-27，**无新 flag/路由/schema/依赖/模型调用**）：仅 Tutor V2 服务响应新增只读 `traceV2`（request/turn/plan/retrieval/modelCallIds/evaluation/evidence ID 与 FNV learnerRef 伪名，无原话/密钥/敏感正文）；不是完整 Trace/Phase 6 完成；无 UI/导出/时序/告警。关闭既有 Tutor V2 并重启或回退提交即可，已有 `traceV2` 被旧代码忽略。见 [Trace 说明](../architecture/v2.5-phase6-tutor-trace-lineage.md) 与 [ADR 0089](../adr/0089-phase6-tutor-trace-lineage.md)。
- V2.5 Phase 4 Memory 语义召回试点（2026-12-28，**默认关闭，新 flag**）：`YAYA_MEMORY_SEMANTIC_V2_ENABLED`（须 `YAYA_MEMORY_V2_ENABLED`；可选 env `YAYA_MEMORY_SEMANTIC_DIMENSION=1024`、`YAYA_MEMORY_SEMANTIC_MIN_SIMILARITY=0.55`）。Node 仅在 Memory+Semantic 同开且 configured 时注入既有 DashScope embedding；SQLite 仅新增派生 `memory_embeddings`（FK cascade，删记忆随删向量，向后兼容旧表）；新异步 `recallSemantic` 做词面+语义 RRF（最多40候选/每次最多8新嵌入，失败回退词面并标 semantic 元数据），HTTP recall/Tutor attachMemory await 该路径；原同步 `recall` 与 flag 关闭行为不变。**未用真实 Key live、未做真实语义质量/GPU/BGE验收、未接入 Provider Usage 账本，不是 Phase 4/V2.5 完成**。回滚设 `YAYA_MEMORY_SEMANTIC_V2_ENABLED=0` 并重启即回原词面/结构化召回（不删表/无需迁移，旧代码忽略附加表/可选字段）；关闭 Memory flag 回 Memory 未启用。见 [Memory 语义召回说明](../architecture/v2.5-phase4-memory-semantic-recall.md) 与 [ADR 0090](../adr/0090-phase4-memory-semantic-recall-with-rrf.md)。
