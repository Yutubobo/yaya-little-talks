# Phase 6 切片 D：本机 RAG / Tutor V2 回合延迟账本（管理员只读）

> 2026-12-26。**Phase 6 仍未完成**。本切片在 Node 本地服务为 `knowledge_search` 与 `tutor_v2_turn` 两个已有 handler 记录本进程实际 wall-clock 耗时，并在需管理员登录的 `/api/admin/overview` 提供有界窗口的 P50/P95 与错误计数；不新增 V2 功能开关、路由、依赖、模型调用或儿童数据采集，不改变 handler 响应/错误语义。

## 范围与实现

- 新增 `server/latencyLedger.mjs#createLatencyLedger`：有界内存账本（默认 400 样本、上限 5000、`clear()`），只接受 route `knowledge_search|tutor_v2_turn`、非负且有限的 `durationMs`（≤10 分钟）与 HTTP `status`（100–599）。样本只存 route/毫秒/是否 5xx/时间；不存查询、正文、原话、用户/会话 ID、prompt 或响应。
- `server/knowledgeProxy.mjs#createKnowledgeSearchHandler` 增加可选 `onResult({status,durationMs})` 回调，围绕既有 `service.search(req.body)` 的 `performance.now()` 计时；`server/tutorV2Service.mjs#createTutorV2Handler` 同样可选回调，记录 handler 从进入至响应/异常的耗时与状态。回调抛错被隔离，不影响知识/教学响应或异常传播。
- `server/index.mjs` 在创建 Knowledge handler 与注册 `/api/teaching/turn` 时把测量样本写入同一个进程内 latency ledger；`/api/admin/overview`（沿用原管理员会话检查）新增 `serverLatency` 摘要：
  - `source:'server_latency'`、`unit:'ms'`、`measured:true`、说明边界；
  - `totals`：`samples`、`droppedSamples`、`byRoute.{samples,errorCount}`（errorCount 为 status≥500）；
  - `window`：`maxSamples/sampleCount/droppedSamples/lastAt` 与 `byRoute.{samples,errorCount,p50Ms,p95Ms,maxMs,meanMs}`；空 route 的百分位为 `null`。P50/P95 使用 nearest-rank（与项目现有性能摘要一致），统计当前窗口；进程重启/清空归零、不落盘。
- 被动观测不增加 V2 flag（所有 V2 能力仍默认关闭），不覆盖/改变 V1 `/api/talk`、Realtime、Knowledge 代理内容、Tutor V2 核心规则、鉴权或限流。没有真实 provider/GPU/网络成本推断。

## 明确不覆盖 / 边界

- 不是 `rag_poc` 内部的检索/embedding/rerank/GPU 阶段耗时，不是客户端到服务器网络耗时、语音首响应、TTS/Realtime 或浏览器体验延迟，也不是 serverless/跨实例聚合；不能代表真实用户延迟或供应商性能 SLA。
- 没有 GPU 调度/显存、真实百炼账单/价格、RAG 召回质量评测或真实 CI/发布门禁/回滚计时演练；内存样本与假数据烟测都不是生产 SLO 或实际账单。

## 验证

- 新增 `tests/serverLatencyLedger.test.mjs` **3/3**：账本边界/内容无关/nearest-rank P50/P95/错误计数/累计与清空；Knowledge handler 计时回调、响应不变与回调失败/服务异常隔离；Tutor V2 handler 正常/抛错状态与计时回调、响应不变。
- 全量 Node、构建与预检结果（管理员 overview 现有测试/回归）见 [实施检查点](v2-execution-status.md)、[ADR 0064](../adr/0064-phase6-local-server-latency-ledger.md)。

后续切片已把本地 RAG 服务 `timing_ms` 中真实存在的阶段数（若有）复制进现有账本 `stages.knowledge_search` 并在管理员面板显示；缺失不补零、不估算，仍非 GPU/显存或生产延迟，见 [RAG 内部阶段延迟](v2-rag-stage-latency.md) 与 [ADR 0073](../adr/0073-phase6-rag-stage-latency.md)。
