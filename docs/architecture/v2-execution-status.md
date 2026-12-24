# Yaya Little Talks 2.0 实施检查点

> 更新：2026-12-24（Phase 2 后端完成后）
> 用户方案：[`Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md`](file:///D:/Users/Downloads/Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md)（仓库外，继续前先读）
> 实施起点：`3b66c6f2b99b832172bb0678411cd840114d54bf`
> 已落盘 main：`34571b4`（Phase 1）；Phase 2 后端随后续提交落盘，以 git log 为准。远端：`Yutubobo/yaya-little-talks`

## 当前结论

V1.0 教学核心未改动。**Phase 0、Phase 1 已完成；Phase 2（Obsidian）后端完成，但前端/HTTP 状态与索引 UI 未接入；Phase 3–6 未开始。** 当前 Knowledge API 默认关闭，无前端调用，无长期记忆。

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

### Phase 2 Obsidian 后端（后续提交）

- `rag_poc/obsidian.py` + CLI `obsidian` / `obsidian-status`：白名单目录、默认排除 `.obsidian/.git/99-Archive`、YAML frontmatter、仅 `status: approved` 且有 `source_license`、标题/语言/年龄/tags/双链/集合；frontmatter 不进入索引正文。
- schema v3（`sources.kind` 加 markdown/obsidian；`obsidian_vaults`/`obsidian_notes`）；其它 PDF/explanation 来源保留。
- 增量：未变 chunk 复用向量（`reused_vector_count`）、只对变更调用 embedding；每次生成新 generation 并原子切换；删除/未批准/移出白名单后旧内容不再出现在 active 搜索；全部删完可生成空 active generation。非 watcher。
- 测试：Python **52/52**；真实 BGE-M3 CLI 烟测 2 篇自编笔记 → 2 chunk，lexical 返回 `source_type: obsidian` 且引用回查。
- 详细用法/边界：[Obsidian 适配器](v2-obsidian.md)。
- 未做：前端/HTTP 状态与手动索引 UI（状态数据已在 DB）；真实用户 Vault 验收；主题/标签图谱检索。

## 最新测试汇总

- Python POC **52/52**（含 Obsidian、API 服务、Reranker、迁移）；
- Node `knowledgeProxy` **6/6**、V2 契约 **5/5**、PDF 快照 **2/2**；`tsc --noEmit` 通过；V1 全量回归未重跑。

## 环境事实

- Node `v24.16.0`；Python `3.10.6`（`.venv-rag-poc/`）；RTX 5060 Ti 16GB；PyTorch `2.9.1+cu128`。
- 模型缓存 `.cache/rag-poc-hf/`：BGE-M3 revision `5617a9f61b028005a4858fdac845db406aefb181`；Reranker revision `953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e`。
- 运行前 `HF_HOME=<repo>/.cache/rag-poc-hf`；首次缓存缺失才用显式 `--allow-model-download` / `--allow-reranker-download`。
- 本机未提交数据在 `rag_poc/.data/`；`.cache/`、`.venv-rag-poc/` 均被 gitignore。V1 历史基线 Node 516 / Playwright 149 / build 766.47KB，不是本检查点新测。

## 下一步（按方案顺序）

1. **Phase 2 收尾**：把 Obsidian 状态/索引入口接到 V2 前端（flag 后），可加本地 HTTP 状态；保持已验证后端行为优先。
2. **Phase 3 Tutor Orchestrator 2.0**：结构化 action、知识检索、ConceptGraph/Evidence、曝光/掌握区分、闲聊不触发 RAG；先影子/受控开关。
3. **Phase 4 长期记忆 MVP**：四类记忆、候选提取/去重/冲突、召回、来源追溯、查看/编辑/删除/清空、跨会话测试；先自研 SQLite 结构化服务，Mem0 仅隔离对照。
4. **Phase 5–6**：策略/多模态/歌曲授权、性能与 Token 成本、监控、备份恢复、全量 CI、flag 发布。

## 继续实施硬约束

- 先适配再替换；保留 React/TS/Vite、Node/Express、WebRTC/Realtime、guideProvider、ConceptGraph、Evidence、FSRS、PDF 预算、备份与既有测试。
- 知识库、学习证据/Mastery、长期记忆分开；记忆必须可追溯/删除/关闭；不保存原始儿童音视频或每句转写作为记忆。
- 本地 GPU 仅本机索引/检索；不暴露公网，不阻塞语音主链路。
- Token 成本是架构约束：闲聊默认不检索，上下文/记忆/片段限额，规则优先，避免每轮多模型。
- 没有真实教材前，只把合成演示集当工程烟测，不能宣称真实教学效果/盲评通过。

## 新会话开场建议

先读本文件、用户方案文件、根目录 `README.md` 和相关 ADR；核对 `git status` 与最新提交。下一步优先 Phase 2 的状态/索引 UI 收尾，再 Phase 3。每个小阶段做测试、记录改动/测试/剩余并更新本文件；不要重做已完成并验证的 RAG、Knowledge API、Obsidian 后端或 Phase 0 契约。
