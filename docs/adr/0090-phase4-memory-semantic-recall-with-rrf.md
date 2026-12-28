# ADR 0090：V2.5 Phase 4 Memory 语义召回（独立默认关闭 Flag、向量缓存、RRF 与级联清理）

> 状态：已采纳（2026-12-28）。范围：默认关闭的 Memory 语义召回试点；新增 1 个 flag、3 个可选 env、1 个派生 SQLite 表；无新路由/依赖/迁移版本/模型文本调用。

## 背景

V2.5 §7 要求 Memory 在 learner 隔离、结构化过滤、关键词召回后增加语义召回并与词面做 RRF，最多注入 3 条且有命中原因；既有实现只有 `scoreMemoryMatch` 词面/结构化，默认无 embedding，也没有向量缓存/删除后清理。直接替换为向量检索或引入新向量库会超出最小改造、引入新存储与依赖。本轮采用独立 opt-in 的异步语义召回，保留词面事实路径。

## 决策

1. 新增 `memorySemantic: YAYA_MEMORY_SEMANTIC_V2_ENABLED`（须 Memory）；Node 服务仅在 Memory+Semantic 同开且 configured 时注入既有 `createBailianEmbedder`（DashScope embedding，默认 dimension 1024/相似度阈值 0.55，可由 env 覆盖）。无 embedder/flag off 回退原 `recall`，不调用网络。
2. Memory SQLite 增加派生 `memory_embeddings(memory_id → learner_memories ON DELETE CASCADE, model, content_hash, dimension, vector BLOB, updated_at, PK(memory_id,model))`；`schema_version` 保持 '1'（additive，旧代码忽略）。内容 hash 不匹配重算覆盖，删除/清空/恢复替换随 FK 级联或懒重建，备份不包含向量。
3. 新异步 `recallSemantic(input,{signal})`：同 learner/确认/类型/过期过滤后取最多 40 个候选；查询 1 次 embed，缓存按 model+hash 复用，每次最多新嵌入 8 个；词面 `scoreMemoryMatch` 与语义余弦≥阈值双路 RRF(k=60)，沿用预算/访问事件/lastAccessed，返回 `semantic` 元数据与 `providerCalls` 次数（失败/非法也计入已发起调用）；embed 失败回退词面并标 `embedding_unavailable`。既有同步 `recall` 不变。
4. HTTP recall handler 与 Tutor V2 attachMemory 改用 `recallSemantic`（await；memoryService 无该方法时兼容旧 `recall`）；handler 的 `sendResult` 支持 Promise 并保留 503/头保护；`memoryV2.providerCalls` 反映计数。
5. 新增 3 项语义/缓存/删除/回退/flag 测试；更新 contracts(preflight 22 flags)、rollback marker、`.env.example`、README、检查点、说明/ADR 0090。

## 未采用替代方案

- 直接默认启用 DashScope embedding 或替换词面召回：隐私 opt-in/成本/外网依赖与质量未校准；不采用，必须显式 flag + Memory 同开。
- 引入外部向量数据库/ANN/本地 BGE Worker 接入：超出本切片，现有 SQLite 派生表+有界候选足以验证 RRF/删除语义；不采用。
- 把向量写入主表/备份：派生长矢量不应污染事实备份；不采用，按需重建。

## 后果与边界

- 开启后可补齐隐藏同义表达召回、保留词面命中原因/learner 隔离/预算，删除向量随记忆删除；默认关闭不改变旧行为/调用/存储。
- 使用外部 DashScope embedding（非本地 GPU/BGE），未用真实 Key live、未校准模型维度/阈值、未测真实误召回率/语义集/成本；只处理最多 40 个候选、每次最多 8 个新嵌入，不是 ANN/跨设备同步。没有接入 Provider Usage 账本/价格。完整 Memory 评测、真实账号强权限、跨设备与隐私强度仍未完成，不宣称 V2.5 Phase 4 完成。
- 回滚：关闭 `YAYA_MEMORY_SEMANTIC_V2_ENABLED` 并重启即回原词面召回（可选表保留但忽略）；删除/迁移非必需；代码回退忽略新增表/可选响应字段。关闭 Memory flag 回 Memory 未启用。
