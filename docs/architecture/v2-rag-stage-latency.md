# Phase 6 切片 L：RAG 内部阶段延迟（本地服务真实 `timing_ms` 的只读账本）

> 2026-12-26。**不是 GPU 调度/显存/内核延迟，也不是生产端到端延迟。** 本地 RAG 服务 `rag_poc/search.py` 已经在响应 `timing_ms` 里计算 `lexical_ms`、`embedding_ms`、`vector_sql_ms`、`rerank_ms`、`total_ms`；此前 Node `knowledgeProxy` 只保留总 `latencyMs`，丢弃了阶段值。本切片仅把上游已有的真实阶段数（若有）规范化后传回并记入现有 `serverLatency` 有界内存账本，再在管理员观测面板展示；不新增采集、API 路由、独立 flag、依赖、模型、GPU 代码或持久化。

## 范围与实现

- `server/knowledgeProxy.mjs#normalizeStageTimingsMs`：只接受本地 RAG 服务 `poc.timing_ms` 中有限、非负、≤10 分钟的数字并四舍五入到 0.001ms；只复制 `lexical_ms→lexicalMs`、`embedding_ms→embeddingMs`、`vector_sql_ms→vectorSqlMs`、`rerank_ms→rerankMs`、`total_ms→totalMs`。缺失/非法/字符串/负数忽略，全无则响应不带 `stageTimingsMs`，不补零不估算。
- 成功 knowledge 响应新增可选 `stageTimingsMs`（仅当本地服务确有时）；knowledge handler 把同一对象作为 `stages` 传给既有 `onResult`。Node `server/index.mjs` 的 knowledge latency 回调把它传给 `latencyLedger.record(...)`；不把查询、片段、引用、ID 写入账本。
- `server/latencyLedger.mjs` 的 `summary()` 新增 `stages.knowledge_search.{lexical,embedding,vectorSql,rerank,total}`：仅用窗口内实际有该阶段值的 knowledge 样本计算 samples、nearest-rank P50/P95、max、mean；无样本阶段为 0/null。`byRoute.knowledge_search` 的既有 wall-clock handler 统计保持不变；不改变 `tutor_v2_turn`、`errorCount`、5xx 统计。
- `AdminApp` 的既有 `adminObservability` 面板（需管理员登录 + 默认关闭开关）在 `overview.serverLatency.stages.knowledge_search` 有样本时额外显示“RAG 内部阶段（本地服务真实 timing_ms）”表及“缺失不补零/不估算、内存窗口、不是 GPU 调度/显存或生产延迟”边界；无阶段值时该表不渲染，不新增请求。
- `rag_poc/search.py` 原有真实计时逻辑未改（避免改变 Python 行为）；本机 Node 账本只记录本地服务返回的值。仍无 GPU 使用率/显存/调度、embedding worker 启动、rerank 内部子阶段或跨实例/持久化；没有真实 GPU/百炼验收。

## 验证

- `tests/knowledgeProxy.test.mjs` **8/8**（新增阶段白名单/非法丢弃/缺失不补零/ handler 传递 stages）；`tests/serverLatencyLedger.test.mjs` **4/4**（新增阶段窗口、缺失不编造、tutor 不接收阶段）；`tests/adminObservabilityV2.spec.ts` **2/2** 增 RAG 阶段表断言。全量结果见 [实施检查点](v2-execution-status.md)、[ADR 0073](../adr/0073-phase6-rag-stage-latency.md)。仍不包含 GPU/显存或真实生产/跨实例延迟。
