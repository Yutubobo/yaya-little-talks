# Yaya Little Talks 2.0 实施检查点

> 更新：2026-12-25（Phase 3 规则核心/影子接入完成后）
> 用户方案：[`Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md`](file:///D:/Users/Downloads/Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md)（仓库外，继续前先读）
> 实施起点：`3b66c6f2b99b832172bb0678411cd840114d54bf`
> 已落盘 main：`34571b4`（Phase 1）、`a2d7e13`（Phase 2 后端）、`31980b1`（Phase 2 UI/HTTP 收尾）、`7142de0`（Phase 3 规则核心/影子接入）。远端：`Yutubobo/yaya-little-talks`

## 当前结论

V1.0 教学核心未改动。**Phase 0、Phase 1、Phase 2 已完成；Phase 3 的规则核心、受控 API、影子语音/文字演练与 LearningEvidence 提案适配已完成；Phase 4–6 未开始。** 所有 V2 开关默认关闭；V2 还不是实时回复主路径，无长期记忆。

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

## 最新测试汇总

- Python POC **52/52**（本次未改 Python；含 Obsidian、API 服务、Reranker、迁移）。
- **全量 Node `npm test` 550/550 通过**（含新增 `tutorV2` 13、`tutorV2Evidence` 4、`obsidianProxy` 6；既有 knowledgeProxy/契约/教学/证据/归档/安全回归全部通过）。
- Playwright 完整 **155/155 通过（5.9 分钟）**，含新增 `obsidianUi` **3/3**、`tutorV2Ui` **3/3** 及既有 V1 回归。
- `tsc --noEmit` 通过；生产构建通过（Vite 1682 modules，index JS 783.65KB / gzip 248.44KB，略高于 V1 历史 766.47KB 基线；构建有 >500KB chunk 警告）。
- 真实 HTTP smoke（本机开发服务）：`/api/config v2Features.tutor=true`；闲聊 `/api/teaching/turn` 200/chat/no retrieval/0 provider calls；教学 `word:cat` 200/teach/demonstrate/pending repeat。

## 环境事实

- Node `v24.16.0`；Python `3.10.6`（`.venv-rag-poc/`）；RTX 5060 Ti 16GB；PyTorch `2.9.1+cu128`。
- 模型缓存 `.cache/rag-poc-hf/`：BGE-M3 revision `5617a9f61b028005a4858fdac845db406aefb181`；Reranker revision `953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e`。
- 运行前 `HF_HOME=<repo>/.cache/rag-poc-hf`；首次缓存缺失才用显式 `--allow-model-download` / `--allow-reranker-download`。
- 本机未提交数据在 `rag_poc/.data/`；`.cache/`、`.venv-rag-poc/` 均被 gitignore。V1 历史基线 Node 516 / Playwright 149 / build 766.47KB，不是本检查点新测。

## 下一步（按方案顺序）

1. **Phase 4 长期记忆 MVP**：四类记忆、候选提取/去重/冲突、召回、来源追溯、查看/编辑/删除/清空、跨会话测试；先自研 SQLite 结构化服务，Mem0 仅隔离对照。消费 Phase 3 的 `evidenceProposal`/结构化会话时不要重复保存原话或复制 Mastery。
2. **Phase 5–6**：策略/多模态/歌曲授权、性能与 Token 成本、监控、备份恢复、全量 CI、flag 发布；同时决定是否把 V2 从影子/模板升级为受控权威回复（需流式集成、持久化与真实教材验收）。

## 继续实施硬约束

- 先适配再替换；保留 React/TS/Vite、Node/Express、WebRTC/Realtime、guideProvider、ConceptGraph、Evidence、FSRS、PDF 预算、备份与既有测试。
- 知识库、学习证据/Mastery、长期记忆分开；记忆必须可追溯/删除/关闭；不保存原始儿童音视频或每句转写作为记忆。
- 本地 GPU 仅本机索引/检索；不暴露公网，不阻塞语音主链路。
- Token 成本是架构约束：闲聊默认不检索，上下文/记忆/片段限额，规则优先，避免每轮多模型。
- 没有真实教材前，只把合成演示集当工程烟测，不能宣称真实教学效果/盲评通过。

## 新会话开场建议

先读本文件、用户方案文件、根目录 `README.md` 和相关 ADR；核对 `git status` 与最新提交。下一步从 Phase 4 开始。每个小阶段做测试、记录改动/测试/剩余并更新本文件；不要重做已完成并验证的 RAG、Knowledge API、Obsidian 后端/UI、Phase 0 契约或 Phase 3 规则核心。
