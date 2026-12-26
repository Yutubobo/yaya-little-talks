# Phase 6 切片 J：管理员真实用量与服务端延迟观测面板（默认关闭，仅调试台）

> 2026-12-26。**Phase 6 仍未完成。** 本切片新增默认关闭开关 `YAYA_ADMIN_OBSERVABILITY_V2_ENABLED`（`v2Features.adminObservability`），仅在管理员登录后的 `/admin` 调试台展示已有 `providerUsage` 与 `serverLatency` 汇总；不新增采集、接口、依赖、模型调用、持久化或儿童数据，所有数值仍是每进程/isolate 内存窗口，不是真实账单/客户端延迟。

## 范围与实现

- `shared/featureFlags.mjs` 增 `adminObservability: YAYA_ADMIN_OBSERVABILITY_V2_ENABLED`（默认 false）；`/api/config.v2Features` 按既有机制只读暴露；Node `server/index.mjs` 与 serverless `functions/handler.mjs` 的需管理员鉴权 `/admin/overview` 响应新增只读 `v2Features` 布尔快照（不再需要额外公开配置请求；不泄漏密钥/配置值）。回滚手册/本地预检纳入该 flag；无独立管理 API/存储。
- `AdminApp` 在 `overview.v2Features.adminObservability===true` 时仅在调试台新增 `data-testid="admin-observability"` 面板：
  - **Provider Usage** 表：按路由显示 calls、prompt/completion/total tokens、cachedPromptTokens、reasoningTokens（来自已有 `providerUsage.byRoute`；包括文本四路由与真实上游含 usage 的 vision/TTS）。
  - **服务端 handler 延迟** 表：按路由显示 samples、P50/P95、最大、5xx（来自已有 `serverLatency.window.byRoute`；仅本地 Node 的 `knowledge_search`/`tutor_v2_turn`，serverless 无该字段时显示空态）。
  - 明确说明“真实 token usage 才记、缺失不估算；每进程/isolate 内存、冷启动清零、不跨实例、不是账单；serverLatency 仅本机 handler wall-clock，不是客户端/语音首响应；不保存 prompt/原话/图片/音频/ID”。
- 开关关闭（默认）时面板不渲染；原有管理员配置、性能面板、登录/会话/Cookie/鉴权、V1 `/api/talk`/Realtime、LearningEvidence/Mastery、知识与长期记忆边界未改。`providerUsage/serverLatency` 字段仍只在原有需管理员登录的 overview 返回。

## 验证

- 新增 `tests/adminOverviewFeatures.test.mjs` **1/1**：serverless 管理员登录后 overview 的 `v2Features.adminObservability` 默认 false、环境开启后 true，其他 flag 仍 false，响应不含 API Key/管理员密码。
- 新增 `tests/adminObservabilityV2.spec.ts` **2/2**：默认关闭面板隐藏；mock 管理员 overview 开启时显示 `chat/vision/tts` 真实用量行与 `tutor_v2_turn/knowledge_search` P50/P95/5xx 行及边界文案。不能伪造数据被写入服务端：测试仅 mock 展示层，服务端账本行为由既有用/延迟测试约束。全量结果见 [实施检查点](v2-execution-status.md)、[ADR 0071](../adr/0071-phase6-admin-observability-panel.md)。

## 仍未做

- 不新增 TTS/Realtime/声音实验用量、跨实例持久化聚合、真实百炼账单/价格、GPU/显存、客户端/语音首响应延迟或真实远端 CI/生产回滚；面板只展示已有内存窗口，不是生产监控告警/SLA 或 Phase 6 完成。

后续补丁：`serverLatency.stages.knowledge_search` 有本地服务真实阶段值时，面板增加只读 RAG 阶段表（缺失不补零/不估算，仍非 GPU/显存）；Realtime 本机 usage 在 `realtimeUsage` 开关下显示本机汇总。见 [RAG 内部阶段延迟](v2-rag-stage-latency.md) 与 [Realtime 本机 usage](v2-realtime-usage-local.md)。

后续补丁 2：管理员声音实验的上游响应确有合法 token usage 时，现有 `providerUsage` 账本会增加 `voice_analysis`/`voice_create`/`voice_status`/`voice_preview` 行，面板通用表格直接展示；文案补“声音实验”。缺失/字符数/非法 usage 仍不记不估算，仍非真实账单或 Realtime 覆盖。见 [声音实验 Provider Usage](v2-voice-provider-usage.md) 与 [ADR 0075](../adr/0075-phase6-admin-voice-provider-usage.md)。

后续补丁 3（切片 O）：同时开启 `realtimeUsage` 与独立默认关闭的 `realtimeUsageReporting` 时，Node 本地 overview 增顶层 `realtimeClientUsage`。面板标题改为“Provider 真实用量与观测（V2 管理员）”，在既有本机捕获下新增“Realtime 客户端上报汇聚（未核验）”独立表；说明客户端自报、未向供应商核验、可能重复/遗漏/伪造、不并入 Provider Usage、不是账单或完整会话用量、仅当前 Node 进程内存、不随 SQLite 持久化。它只在 `realtimeClientUsage` 存在时渲染；未开启时面板布局/既有文案不变。实现/边界见 [Realtime 客户端 usage 汇聚](v2-realtime-usage-server.md) 与 [ADR 0076](../adr/0076-phase6-realtime-client-usage-aggregation.md)。
