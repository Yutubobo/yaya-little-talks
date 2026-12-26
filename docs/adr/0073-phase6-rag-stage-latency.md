# ADR 0073：复制本地 RAG 服务已有真实阶段耗时到内存窗口，仅作本地延迟观测

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 L / RAG internal stage latency

## 背景

本地 RAG 服务已在其响应 `timing_ms` 中计算词面/向量查询的 embedding/SQL/rerank/total 阶段耗时，但 Node knowledgeProxy 只保留总 latencyMs，管理员只能看到整个 `knowledge_search` handler 的 wall-clock，无法区分检索内部阶段。不能从总耗时推算各阶段，也不能声称有 GPU/显存数据（当前没有 GPU 使用/显存/内核指标采集）。把服务已真实返回的数字只读带出，是低成本且不引入新估算的做法。

## 决定

1. `knowledgeProxy` 只从 `poc.timing_ms` 复制有限非负且 ≤10 分钟的五个已有字段为 camelCase 的 `stageTimingsMs`；缺失/非法忽略，全部无效则不附字段、不补零、不估算。响应/日志/账本不存查询、片段、引用或 ID。
2. knowledge handler 只在成功结果携带阶段值时传 `stages` 给既有 `onResult`；`latencyLedger` 保留样本级 `knowledge_search` 阶段，并在 `summary().stages.knowledge_search` 输出各阶段真实有值样本的 samples/P50/P95/max/mean；既有 route wall-clock 形状和 tutor 统计不变。
3. `AdminApp` 既有默认关闭 `adminObservability` 面板仅在阶段样本存在时只读显示该表与边界“本地服务 timing_ms、缺失不补零、内存窗口、不是 GPU/显存/生产延迟”；不新增 flag/接口/依赖/模型/Python 计时改动/持久化。
4. 明确不覆盖 GPU 调度/显存、embedding worker 启动、rerank 内部子阶段、真实百炼延迟、客户端/语音首响应或跨实例；测试使用 fake 上游数值，不是实际 GPU 或生产验收。

## 后果

- 好处：管理员可看到 RAG 本地服务自己报告的真实词面/embedding/vector SQL/rerank/total 分布，缺失诚实留空，无新增隐私或模型成本。
- 限制：仅本地服务有值时的记录，按进程内存窗口、重启清零；不是全链路/生产延迟或 GPU 指标，Phase 6 仍未完成。
