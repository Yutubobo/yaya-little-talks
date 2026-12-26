# ADR 0064：本机 RAG 与 Tutor V2 handler 先用有界进程延迟账本观测

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 D / 本机服务延迟可观测性

## 背景

Phase 6 需要 RAG 延迟/性能观测，但当前没有真实 GPU/百炼流量、跨实例持久化指标或客户端语音首响应遥测。已有 `knowledge_search` 代理测量了上游调用耗时，`/api/teaching/turn` handler 也有同步响应链，但没有面向管理员的进程内 P50/P95。直接引入指标数据库/外部 APM 会扩大依赖和隐私面，也容易把本机测量误称真实用户体验/成本。

## 决定

1. 新增 `server/latencyLedger.mjs` 有界内容无关内存账本（默认 400 样本、上限 5000、可清空），route 限定 `knowledge_search|tutor_v2_turn`，只保存毫秒/状态是否 5xx/时间，不存查询/原话/ID/prompt/响应；非法输入忽略。
2. `createKnowledgeSearchHandler` 与 `createTutorV2Handler` 增加可选 `onResult` 计时回调，测量 handler 实际 wall-clock 与状态；观测回调失败被隔离，不改变响应、异常传播或原有调用签名。`server/index.mjs` 注入同一账本并将 `serverLatency` 加入需管理员登录的 `/api/admin/overview`，报告 totals/window/byRoute 的 nearest-rank P50/P95、最大/均值、错误计数。
3. 不新增 V2 flag/依赖/路由/模型调用/持久化；不测 GPU/embedding/rerank 内部阶段、客户端/网络/语音首响应、serverless/跨实例或真实账单。所有能力默认关闭边界、V1 `/api/talk`/Realtime 与隐私边界不变。

## 后果

- 好处：管理员可看到本机 RAG 与 Tutor V2 规则回合的真实服务端耗时分布，为后续优化/发布前基线提供可复核、低隐私风险的证据；没有额外模型成本或依赖。
- 代价/局限：仅本进程内存窗口、冷启动清零，不跨实例/不持久化；不覆盖客户端/语音/GPU/供应商阶段，不能宣称真实用户 SLO、真实账单或 Phase 6 完成。
