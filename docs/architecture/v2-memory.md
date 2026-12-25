# V2 长期记忆 MVP（Phase 4）

> 2026-12-25。`YAYA_MEMORY_V2_ENABLED=1/true` 时才注册 Memory API、Tutor 记忆适配与家长设置面板；默认关闭。自研结构化 SQLite Memory Service，不把 Mem0 或其他外部记忆库作为生产存储，不新增任何模型调用。

## 边界与定位

- **知识库 ≠ 长期记忆 ≠ 掌握状态**：Knowledge/RAG 继续由 `rag_poc` + Knowledge API 管理；长期记忆只保存学习者相关的结构化偏好、事件、经家长确认的陈述与教学策略候选；`LearningEvidence` / ConceptGraph / FSRS 仍是掌握与复习的唯一来源。记忆不写 `mastery/masteryEstimate`，也不能把曝光、尝试或模型推断当成掌握。
- **不保存儿童原始材料**：服务端不为记忆接收原始音频/视频/图片或每句转写；Tutor 规则提取的输入只有结构化的 `evidenceProposal` 与会话/轮次 ID。`structuredData` 限深度、键名、字符串长度与总大小，并拒绝 `transcript/utterance/audio/video/raw_text/conversation/message` 等字段。家长手动输入的记忆内容属于明确录入，不是后台抓取聊天。
- **单设备本地优先**：默认数据库为 `memory/.data/memory.sqlite3`（相对于服务启动目录，`memory/.data/` 已忽略，不提交）；也可用 `YAYA_MEMORY_DB_PATH` 配置本地路径。使用 Node 24 内置 `node:sqlite`（同步 `DatabaseSync`），WAL、外键、2 秒 busy timeout。
- **默认关闭、失败不致教学中断**：开关关闭时路由不存在，`/api/config` 的 `v2Features.memory` 为 `false`，前端不渲染面板且不发任何 Memory 请求；单独调用服务返回 503 `memory_disabled`。启用后 Memory 服务异常只返回 503/降级记录，不改变 V1 `/api/talk`/Realtime 实际回复。
- **当前不做**：多用户/账号权限隔离（沿用单家庭本机+可选 APP_PASSPHRASE，无 per-learner 强认证）、加密落盘/加密备份、自动后台提取任务、实时回复注入（只在 V2 影子回复中附带召回）。独立按 learner 明文备份/恢复与 SQLite 在线清理已由 [备份与清理](v2-memory-backup-privacy.md) 收尾；Mem0 OSS 隔离对照已完成且不采用为生产存储（见 [ADR 0053](../adr/0053-mem0-oss-isolated-comparison.md)）。

## 数据模型（schema v1）

`server/memoryService.mjs` 自建并自动初始化以下表：

- `learner_memories`：一行一条当前/历史记忆。字段含 `id`、`learner_id`、`type`（`profile|episodic|semantic|procedural`）、`content`、`normalized_content`、`structured_data_json`、`source_session_id`、`source_evidence_ids_json`（≤50）、`source_kind`（`parent` 或 `tutor_v2_rule`）、`topic_key`、`dedupe_key`、`confidence`、`importance`、`status`（`candidate|confirmed|superseded`）、`version`、`created_at`、`updated_at`、`last_accessed_at`、`expires_at`。**`candidate` 是待确认记忆，不另建重复的候选内容表。**
- `memory_links`：来源链接（`session` / `evidence` / `turn` / `memory`）。`memory` 链接表示“本条取代了哪条旧记忆”。所有链接只有不透明 ID 与时间。
- `memory_versions`：每次创建、确认、修改、证据合并、取代、冲突解决后的不可变快照，含变更原因；显式删除时级联删除。旧/新冲突版本同时保留（旧行状态 `superseded`，链接指向替代者）。
- `memory_access_events`：每次实际召回命中逐条记录 `learner_id`、`memory_id`、`session_id`、`query_digest`（SHA-256）、`rank`、`at`。**不保存原始查询或儿童原话**，也不在日志中记录查询正文。
- `learner_memory_settings`：按 `learner_id` 保存 `disabled_types`（关闭某类记忆）与更新时间。
- `memory_meta`：schema/policy 版本 `1` / `yaya-memory-v2-rules-v1`；未知 schema 版本拒绝启动该库的读写（fail-closed）。

## 候选、去重、冲突与确认

### 规则提取（无模型）

`shared/memoryV2.ts#extractTutorMemoryCandidates` 只消费 Tutor V2 的结构化 `evidenceProposal`（`id/conceptId/kind/outcome/independent/supported/confidence`）与 `sessionId`：

1. **Episodic**：每有一个证据提案，生成一条“某概念发生接触/尝试及结构化结果”的事件候选；不把它写成“已掌握”，并带 `notMastery: true`。去重键由 `sessionId + proposal.id` 哈希生成，同一提案重复处理只合并/去重，不重复膨胀。
2. **Procedural**：仅在“提示后重试得到正确回应”（`kind=attempt, outcome=correct, supported=true, independent=false`）时，另生成一条“先提示再重试”的教学策略**候选**，文本明确“仅作候选，需家长确认与多轮验证”。
3. **Profile / Semantic 不自动推断**：没有稳定证据时不从一句话提取长期偏好或“已学会”的语义陈述；这两类可由家长在面板手动录入或由受控 API 提交结构化候选。避免把曝光/模型猜测写成事实或掌握。

`evidenceProposal` 的置信度只作为事件的证据元数据保存；不是成绩，也不写入 `masteryEstimate`。

### 写入策略

- **默认全部是候选**：API / 面板录入先写 `candidate`；Tutor 规则提取同样只写候选。**召回只查 `confirmed`**，所以未经家长确认的候选不会进入下一次上下文。
- **去重**：同一 learner 下按 `dedupe_key`（默认 `type + 规范化内容` 的哈希；规则提取用稳定 ID 哈希）查活跃行。完全相同的证据/来源重复提交返回 `duplicate`，不增加版本或置信度；有**新的来源链接/证据**才合并（`merged`），置信度用 `1 - (1-a)(1-b)`（上限 0.99）并追加版本 `corroborated`，不会仅凭同一证据重复提交抬高置信度。
- **冲突**：只有显式 `topicKey` 相同、类型相同且规范化内容不同的活跃行才判冲突（不同主题/类型不硬合并）。新内容仍保存为 `candidate` 并返回 `conflictWith`；**未确认/未明确解决时不能取代旧确认记忆**。确认冲突候选必须 `status=confirmed` 且 `resolveConflict=true`；成功后将冲突旧行标为 `superseded`、保留旧内容/来源/版本，并在新行增加 `memory` 来源链接。直接确认解析冲突会返回 409 `memory_conflict`；只给 `resolveConflict=true` 而不确认，返回 400 `resolve_requires_confirmation`。
- **父/家长确认**：通过 PATCH 将 `candidate → confirmed`；审核后的记忆才可被召回。面板提供“确认”以及冲突后的“确认并替代冲突项”。
- **编辑**：可改类型、内容、`structuredData`、置信度、重要性、过期时间；只更新当前行与新增版本，保留原来源链接；对已确认行编辑成冲突内容同样需要解析确认，重复内容返回 409 `duplicate_memory`。
- **删除/清空**：单条显式 DELETE 是硬删除（当前行、版本、链接、访问事件级联删除）；DELETE learner 清空该 learner 的所有记忆表与设置，非其他 learner。**删除新的冲突赢家不会自动复活旧 `superseded` 记忆**，避免静默恢复旧结论。被取代记录只通过列表筛选/详情查看，永不参与召回。
- **关闭某类**：`PUT .../settings` 保存 `disabledTypes`。关闭后该类型的候选提交返回 `type_disabled` 且不写入；已确认的该类记忆立即不参与召回；已有记录仍可在管理列表查看/编辑/删除，重新打开后可再次召回。
- **过期**：`expiresAt` 已过期的候选跳过（`skipped_expired`），已确认的过期记忆不参与召回。

## 有界相关召回

`POST /api/memory/recall` 仅做本地、确定性的词面 + 结构化数据匹配：

- 只取该 learner 的 `confirmed`、未过期、未被关闭类型，可选 `types` 子集；不查候选、不查 superseded。
- `shared/memoryV2.ts#scoreMemoryMatch` 将英数词、中文单字/二元词组等转为 token（过滤常见停用词），只按查询与记忆正文/结构化值/主题键的重合计分；没有重合或覆盖度不足返回 `no_match`。不调用 embedding、LLM 或额外模型。
- 输入上限：`query` 1–500 字符，`limit` 1–5（默认 3），`maxChars` 120–1200（默认 600）；按分数/重要性/置信度/更新时间排序，限制条数与字符预算，返回 `truncatedByBudget`。`estimatedPromptTokens = ceil(usedChars/4)` 只是预留上限估算，不是 Provider Usage；`providerCalls` 恒为 0。
- 召回后只更新 `lastAccessedAt` 并写入查询摘要/命中事件，不改 `updatedAt`、记忆内容和学习证据。

## API（启用后）

所有 `/api/memory/*` 经过原 `/api` 同源检查、可选 `APP_PASSPHRASE`、60/min 独立限流与路由级 JSON 上限；关闭时全部 404。错误统一 `{ error: { code, message, details? } }`，不返回本机数据库路径。

| 方法与路径 | 用途 | 主要输入/边界 |
|---|---|---|
| `GET /api/memory/summary?learnerId=` | 计数、类型、已关闭类型 | 返回 schema/policy、total/active/candidate/confirmed/superseded 与 `byType/confirmedByType` |
| `GET /api/memory/items?learnerId=&type=&status=&limit=` | 管理列表 | `status`: active/candidate/confirmed/superseded/all；limit 1–100 默认 50；列表包含关闭类型供管理 |
| `GET /api/memory/items/:id?learnerId=` | 单条详情 | 返回当前内容、版本快照、链接与 `supersededBy`（如有） |
| `POST /api/memory/candidates` | 录入/规则提交候选 | `{learnerId, sessionId?, sourceSessionId?, candidates:[1..10]}`；body ≤32KB；返回逐条 outcome 与 counts |
| `POST /api/memory/recall` | 有界召回/面板测试 | body ≤8KB；见上限与评分 |
| `PATCH /api/memory/items/:id` | 确认/编辑/解决冲突 | body ≤8KB；仅允许白名单字段；learnerId 必须匹配；不匹配返回 404 |
| `DELETE /api/memory/items/:id?learnerId=` | 硬删除单条 | 级联清理版本/链接/访问事件 |
| `DELETE /api/memory/learners/:learnerId` | 清空学习者记忆 | 硬删除全部记忆数据并重置类型开关；不影响知识库、Mastery、V1 localStorage 备份 |
| `PUT /api/memory/learners/:learnerId/settings` | 关闭/重新开启类型 | `{disabledTypes:[...]}`；body ≤4KB |
| `GET /api/memory/export?learnerId=` | 导出该 learner 的明文 JSON 备份 | 含四类记忆全状态、版本、链接、类型开关、摘要访问事件；≤1,000,000 字节；不含其他 learner/路径 |
| `POST /api/memory/import` | 校验后替换该 learner 的记忆 | `{learnerId,mode:"replace",backup}`；仅 replace，严格校验完整性/字段/版本/限额，失败不改原数据；body 路由上限 2MB |

单条删除与清空/导入替换会执行 SQLite `secure_delete` 与 WAL checkpoint，后两者再执行 `VACUUM` 并汇报 `privacyCompaction`；这不是抗取证安全擦除，具体范围/残留测试和限制见 [长期记忆导出、恢复与删除清理](v2-memory-backup-privacy.md) 与 [ADR 0054](../adr/0054-memory-backup-restore-and-privacy-compaction.md)。

候选校验（`validateMemoryCandidateSubmitRequest`）沿用 Phase 0 `validateMemoryCandidate` 并补充：内容去控制字符/≤1000、置信度/重要性 0–1、`structuredData` 结构化白名单式限制（序列化 ≤2048 字符、≤20 顶层键、有限深度/数组、拒绝原始材料字段）、`sourceEvidenceIds` 为不透明 ID（≤50 去重）、`topicKey`/`dedupeKey` 长度/字符集、`expiresAt` 合法 ISO。拒绝不持久化请求内容，也不回显原值。

## Tutor V2 受控/影子接入

仅当 `YAYA_TUTOR_V2_ENABLED=1` 且 `YAYA_MEMORY_V2_ENABLED=1` 时，`server/tutorV2Service.mjs` 注入 `memoryService`：

- 在规则核心返回**之后**做一次有界召回（查询由本轮文本与目标概念 ID 临时组成，不落库；记忆服务只写查询摘要），并在本轮 `evidenceProposal` 存在时运行规则候选提取。`context.memory.enabled=false` 可显式关闭本轮召回与提取；`context.memory.limit` 1–5（默认 3）。
- `TutorV2TurnResponse.memoryV2`（可选扩展，仅记忆开启时出现）：`recall` 记录 requested/used/reason/resultCount/estimatedPromptTokens/maxChars/items，`extraction` 记录 attempted/reason/accepted/merged/duplicate/conflict/skipped/memoryIds，另有 `providerCalls: 0`、`shadowOnly: true`。召回命中的 ID 写入本轮 `state.memoryIds`（≤5），仅属该进程内的有界 V2 会话状态。
- **只写候选**（`sourceKind='tutor_v2_rule'`），不自动确认、不自动注入 V1 回复、不写 LearningEvidence/Mastery。提取记录 `session/evidence/turn` 链接；无原始话术字段。
- 任何记忆服务失败/关闭都只记录 `upstream_error`/`memory_disabled`，教学回合仍返回 200，Tutor 规则行为不变；没有 `memoryService` 时响应形状与 Phase 3 一致（不出现 `memoryV2`）。
- 家长设置“Tutor Orchestrator 2.0（影子模式）”结果区会显示本轮召回/候选提取摘要与命中的已确认记忆；真实 `/api/talk` 与 Realtime 实际台词仍由 V1 决定。

## 家长面板与验证

`src/components/MemoryV2Panel.tsx` 仅在 `config.v2Features.memory` 为真时挂载；默认关闭时不请求任何 Memory 路由。面板提供：四类计数、总览；按类型/状态筛选；四类“关闭……”复选框；新增候选（类型/内容/置信度/重要性）；候选“确认”/冲突“确认并替代冲突项”；编辑内容/类型/置信度/重要性；单条删除与带二次确认的清空；来源会话、证据 ID、来源类型、版本与结构化数据；召回测试（输入查询查看实际命中的已确认记忆或“未命中/不注入”）；**导出明文备份/选择 JSON 备份并确认后替换恢复当前 learner**。界面明确标注绝不把曝光/记忆当掌握，并说明备份/删除清理的边界。

验证（本轮实际执行，结果汇总还会写入 [实施检查点](v2-execution-status.md)）：

- `tests/memoryV2.test.mjs` **9/9**：默认关闭/不建库/所有方法 fail-closed；四类候选→确认→跨会话重开召回；去重回绝不膨胀、新来源合并、冲突确认/取代/版本历史、删除赢家不复活旧记忆；编辑/过期/硬删除级联/关闭类型/清空隔离；输入边界/原始转写字段拒绝/访问事件仅摘要；规则提取仅候选且 `notMastery`；Tutor 跨会话召回、候选写入、不存原话、显式关闭与故障降级；Tutor 请求限制；通过真实 Express handlers 的 HTTP 管理面。
- `tests/memoryV2Ui.spec.ts` **3/3**：关闭默认隐藏且零请求；新增→确认→编辑→召回→关闭某类→删除→清空；冲突确认需显式替代并保留旧版本查看。
- 本机真实 HTTP smoke（临时端口/临时 DB，已清理）：`/api/config v2Features.memory=true`；候选创建→确认→`POST /api/memory/recall` 中文查询命中；`POST /api/teaching/turn` 教学返回 200/demonstrate 并提取 1 条 episodic 候选（providerCalls=0）；新会话闲聊“我喜欢短时学习”召回已确认记忆并写入 `state.memoryIds`；跨站 Origin 403；清空后计数归零。
- 新增 `tests/memoryV2BackupPrivacy.test.mjs` **5/5**：导出/导入默认关闭且不建库；对候选/确认/取代/版本/链接/类型关闭/访问事件做跨实例全状态往返并保留其他 learner；篡改/错误 learner/错误版本/未知/原始转写字段/坏引用/超限等 fail-closed 不改原数据；单条删除/learner 清空/导入替换后的原始数据库/WAL/SHM 标记扫描、checkpoint/VACUUM 状态；真实 Express handlers HTTP 导出→删除→恢复。`tests/memoryV2Ui.spec.ts` **4/4** 新增导出下载→清空→上传备份→确认恢复。
- 明确未验证/不宣称：真实家庭/儿童长期使用效果、真实教材、备份加密、磁盘/SSD取证级安全擦除、加密落盘。

## 仍未做（不要把边界写成已完成）

- **Mem0 OSS 隔离对照已完成但不采用**：独立分支/依赖环境/数据目录用 `mem0ai==2.2.1` 本地 Qdrant+SQLite 做合成工程对照、零 LLM 调用；发现按学习者删除仍保留历史旧文本、重复 add 增行等问题。见 [ADR 0053](../adr/0053-mem0-oss-isolated-comparison.md) 与 [隔离对照说明](../../memory/experiments/mem0_oss/README.md)。生产仍只使用自研 SQLite MVP，未新增生产依赖/模型调用。
- 按 learner 明文 JSON 备份/替换恢复与 SQLite 在线清理已实现并测试；**仍未做**：备份加密/口令保护、自动/异地备份、过期/保留策略、跨 schema/policy 版本迁移、恢复为其他 learner 或合并、取证级安全擦除、加密落盘与多用户强隔离。实时库/WAL 清理不能覆盖 SSD 残留、系统快照或已导出副本；`privacyCompaction` busy/failed 时不宣称清理完成。V1 本机备份仍不包含此数据库。
- 没有真实用户长期跨会话召回率/无关注入率/Token 使用测量；`estimatedPromptTokens` 不是 Provider Usage。没有把 V2 升级为实时回复主路径，也没有给 V1 增加额外模型调用。
- 规则召回是轻量词面/结构化重合，不是语义检索；中文多义、同义改写可能漏召回或仅召回相关但非最佳记忆。真实标注测试集与语义 embedding 评估是后续工作。
