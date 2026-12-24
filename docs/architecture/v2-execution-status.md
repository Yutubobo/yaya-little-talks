# Yaya Little Talks 2.0 实施检查点

> 更新：2026-12-24（Phase 1 完成后）
> 用户方案：[`Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md`](file:///D:/Users/Downloads/Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md)（仓库外，继续前先读）
> 实施起点：`3b66c6f2b99b832172bb0678411cd840114d54bf`
> 已落盘 main：`0822e0e`（Phase 0）；Phase 1 随后续提交落盘，以 git log 为准。远端：`Yutubobo/yaya-little-talks`

## 当前结论

V1.0 教学核心仍未改动。**Phase 0 和 Phase 1 的本地搜索/生产适配前件已完成**；**Phase 2–6 尚未开始**。已有默认关闭的本地 Knowledge Search API（Python 回环服务 + Node 代理），仍无前端调用、无 Obsidian、无长期记忆。

## 已完成

### Phase 0（commit `0822e0e`）

- 基线、共享契约：`shared/contracts/{tutor,knowledge,memory}.ts`、`shared/featureFlags.mjs`。
- `TutorTurn`、`TeachingSessionState`、`KnowledgeSearchRequest`、`MemoryCandidate` 运行时校验；新服务端 flags 默认关闭。
- 文档：[Phase 0 基线](v2-phase-0-baseline.md)、[ADR 0049](../adr/0049-v2-contracts-isolated-flags.md)。

### Phase 1（RAG POC + 生产前件；后续提交）

- 独立 `rag_poc/`：PDF 快照、切块、BGE-M3、SQLite-vec/FTS5、RRF、引用回查、超时降级、`search`/`ask`、`delete`/`cleanup`/`wipe`。
- 40 题自编合成演示集（20 dev / 20 test，10 无答案），4 份合成资料、9 chunk。**不是真实教材盲评**。
- Knowledge API：`server/knowledgeProxy.mjs` + `POST /api/knowledge/search`（默认 flag 关闭；启用时同源、可选口令、独立限流 30/min、32KB body、1500ms 代理超时）。Python `rag_poc serve` 只绑定 127.0.0.1、独立 token、无 CORS；详见 [Knowledge API](v2-knowledge-api.md)。
- `collection_ids`（默认集合 + 可选集合）、schema v2 自动迁移、`retrieval_events` 非敏感日志（无 query/quote）。
- 可选本地 `BAAI/bge-reranker-v2-m3`：CUDA fp16，revision `953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e`，默认关闭；失败回退 RRF。**本机顺序约束：reranker 必须先于 CUDA embedding worker 加载。**
- 最新实跑（合成 demo test，BGE-M3 + Reranker）：lexical Recall@5 0.5667、vector 0.7667、hybrid 0.8667、hybrid+Reranker 0.9000；四组无答案误报均 0、引用有效 100%；hybrid p95 14.2ms，hybrid+Reranker p95 32.1ms。仍为工程烟测，不是教学效果/真实盲评。
- 当前测试：Python **48/48**、knowledgeProxy **6/6**、V2 契约 **5/5**、PDF 快照 **2/2**、`tsc --noEmit` 通过。没有重跑 V1 全量回归。
- 已知边界：`conceptIds` 非空返回 400（未映射，不静默忽略）；无按 learner 权限/多用户；无前端调用；Reranker 没有独立 killable worker；未有真实教材盲评。

主要入口：[RAG POC 说明](../rag-poc/README.md)、[Knowledge API 说明](v2-knowledge-api.md)、[Phase 0 基线](v2-phase-0-baseline.md)。本机未提交数据在 `rag_poc/.data/`（模型缓存 `.cache/rag-poc-hf/`）。

## 环境事实（本机）

- Node `v24.16.0`；Python `3.10.6` 位于 `.venv-rag-poc/`。
- NVIDIA GeForce RTX 5060 Ti 16GB；PyTorch `2.9.1+cu128`；CUDA 可用。
- `BAAI/bge-m3` revision `5617a9f61b028005a4858fdac845db406aefb181`；Reranker 模型也已缓存于 `.cache/rag-poc-hf/`。
- 运行 RAG/服务前设置 `HF_HOME=<repo>/.cache/rag-poc-hf`；首次未缓存时才用显式 `--allow-model-download` / `--allow-reranker-download`。
- V1 发布清单历史基线：Node 516 / Playwright 149 / build 766.47KB（RC），不是本检查点新测结果。

## 后续（按方案顺序）

1. **Phase 2 Obsidian**：Markdown/YAML frontmatter、标题/标签/双链、白名单目录、增量 hash、删除同步、状态 UI；先作为独立来源适配器。
2. **Phase 3 Tutor Orchestrator 2.0**：结构化 action、知识检索、ConceptGraph/Evidence、曝光/掌握区分、闲聊不触发 RAG；先影子运行再切流量。
3. **Phase 4 长期记忆 MVP**：四类记忆、候选提取/去重/冲突、召回、来源追溯、查看/编辑/删除/清空、跨会话测试；自研 SQLite 结构化服务优先，Mem0 仅隔离对照。
4. **Phase 5–6**：策略/多模态/歌曲与授权、性能成本、Token 监控、备份恢复、全量 CI、feature flag 发布。

## 继续实施时的硬约束

- 先适配再替换；保留 React/TS/Vite、Node/Express、WebRTC/Realtime、guideProvider、ConceptGraph、Evidence、FSRS、PDF 预算、备份与既有测试。
- 知识库、学习证据/Mastery、长期记忆分开；记忆可追溯、可删除、可关闭；不保存原始儿童音视频或每句转写作为长期记忆。
- 本地 GPU 仅本机索引/检索；不暴露公网，不阻塞语音主链路。
- Token 成本是架构约束：闲聊默认不检索，上下文/记忆/片段限额，规则优先，避免每轮多模型。
- 没有真实教材前，只能把合成演示集当工程烟测，不能宣称真实教学效果或盲评通过。

## 新会话开场建议

先读本文件、用户方案文件、根目录 `README.md` 与相关 ADR；核对 `git status` 和最新提交。Phase 0–1 已完成，下一步从 **Phase 2 Obsidian** 开始。每个小阶段做测试、记录改动/测试/剩余并更新本文件；不要重做已完成并验证的 RAG 与 Knowledge API。
