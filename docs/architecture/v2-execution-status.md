# Yaya Little Talks 2.0 实施检查点

> 更新：2026-12-24（本会话结束前的检查点）
> 用户方案：[`Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md`](file:///D:/Users/Downloads/Yaya_Little_Talks_2.0_AI_Teaching_Architecture.md)（方案文件在仓库外，继续实施前先读）
> 本次实施起点：`3b66c6f2b99b832172bb0678411cd840114d54bf`（RAG POC 第一阶段）
> 当前 main：`ddfafeae1b1ff967a4ad8be5caff3a5ca0d064f9`，已推送到 GitHub `Yutubobo/yaya-little-talks`

## 当前结论

V1.0 教学核心仍未改动。**Phase 0 已完成**（基线、共享契约、默认关闭的服务端 feature flags、生命周期审计，见 [Phase 0 基线](v2-phase-0-baseline.md)）；**Phase 2–6 尚未开始**。RAG 部分只完成了独立的本地 CLI/索引 POC，不是已接入生产的 Knowledge API，也没有界面、Reranker、集合/权限或 Obsidian。

## 已完成并提交

commit `3b66c6f`：

- 独立 `rag_poc/`：PDF 快照、校验、切块、BGE-M3 本地 embedding、SQLite-vec + FTS5、generation 原子切换。

commit `ddfafea`（Phase 1 的 POC 主体；文档编写时它尚未完成）：

- `search` CLI（hybrid/lexical/vector）、稳定 worker 与超时回退、引用回查、过滤、每来源上限、RRF。
- `ask` 交互命令；`delete` / `cleanup` / `wipe`。
- 40 题自编合成演示集（20 dev / 20 test，10 无答案）、评测 harness 与演示报告；4 份合成资料、9 个 chunk。
- 当前 POC 通过：Python 40/40、Node 2/2。没有重跑 V1 全量回归。
- 2026-12-24 演示 test（合成数据，非盲测真实语料）：lexical Recall@5 0.5667 → vector 0.7667 → hybrid 0.8667；hybrid nDCG@5 0.7793、无答案误报 0、引用有效 100%、热查询 p95 14.5ms；唯一未命中 `t13`。这是工程烟测，不是真实教材质量结论。

主要入口见 [RAG POC 说明](../rag-poc/README.md)，本机未提交的演示报告在 `rag_poc/.data/demo-v1-eval-report.json`。

## 环境事实（本机）

- Node `v24.16.0`；Python `3.10.6` 位于仓库 `.venv-rag-poc/`。
- NVIDIA GeForce RTX 5060 Ti 16GB；PyTorch `2.9.1+cu128`；CUDA 可用。
- 本地模型缓存 `BAAI/bge-m3`：`.cache/rag-poc-hf/`，revision `5617a9f61b028005a4858fdac845db406aefb181`；未提交。
- 运行 RAG CLI 前设置 `HF_HOME=<repo>/.cache/rag-poc-hf`。
- V1 发布清单记录基线：Node 516 / Playwright 149 / build 766.47KB（RC）；这是历史文档事实，不是本检查点新测结果。

## 方案中仍待做（按建议顺序）

1. **Phase 1 的生产前件（未完成）**：正式本地 Knowledge Search API（Node/Express 侧适配、独立的 Python 服务或受控子进程，本地回环）、collections/permissions、Reranker 对比（`BAAI/bge-reranker-v2-m3`，按需）、检索事件/耗时日志；不要把 CLI 直接当生产接口。现有 RAG POC 的 Python 模块在 `rag_poc/`，不要覆盖旧 `rag/` 和 `shared/guideProvider.mjs`。
3. **Phase 2 Obsidian**：Markdown/YAML/标题/标签/双链、白名单目录、增量 hash、删除同步、状态 UI。
4. **Phase 3 Tutor Orchestrator 2.0**：结构化 action、知识检索、ConceptGraph/Evidence、曝光/掌握区分、闲聊不触发 RAG；先影子运行再切流量。
5. **Phase 4 长期记忆 MVP**：四类记忆、候选提取/去重/冲突、召回、来源追溯、查看/编辑/删除/清空、跨会话测试；先自研 SQLite 结构化服务，Mem0 仅隔离对照。
6. **Phase 5–6**：策略/多模态/歌曲与授权、性能成本、Token 监控、备份恢复、全量 CI 和 feature flag 发布。

## 继续实施时的硬约束

- 先适配再替换；保留 React/TS/Vite、Node/Express、WebRTC/Realtime、guideProvider、ConceptGraph、Evidence、FSRS、PDF 预算、备份和现有测试。
- 不把知识库、学习证据/Mastery 和长期记忆混成一份数据；记忆必须可追溯、可删除、可关闭；不保存原始儿童音视频或每句转写作为长期记忆。
- 本地 GPU 只服务本机索引/检索；不暴露公网，不阻塞语音主链路。
- Token 成本是架构约束：默认闲聊不检索，上下文/记忆/片段限额，规则优先，避免每轮多模型。
- 没有用户真实教材前，只能把合成演示集当工程烟测，不能宣称真实教学效果或真实盲评通过。

## 新会话开场建议

先读本文件、用户方案文件和根目录 `README.md` 的约束；核对 `git status`（当前 main 应为 `d99fd21` 或 Phase 0 后续提交）。Phase 0 已完成，下一步优先补 Knowledge API 或 Phase 2 Obsidian；每个小阶段做测试、记录改动和剩余；不要重做已完成并验证的 RAG POC 或 Phase 0 契约。
