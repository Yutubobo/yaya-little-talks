# ADR 0062：serverless 四文本路由复用真实 usage 与有界隔离内存账本

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 C / serverless Provider Usage

## 背景

Phase 6 切片 A 已在 Node 本地 `server/index.mjs` 的 plan/talk/chat/teaching_choice 成功后记录真实 Provider `usage` 到有界内存账本，仅管理员 overview 可见；但 `functions/handler.mjs`（Netlify/Cloudflare/Deno 共用入口）虽从 `tutorService` 收到非响应体的 `providerUsage`，没有记账或管理汇总。需要补齐同一被动计量边界，同时不改变回复、不新增模型调用/功能开关，并诚实说明 serverless 冷启动/多实例导致账本不跨实例。

## 决定

1. `functions/handler.mjs#createHandler` 默认持有 `createProviderUsageLedger()`（支持 `options.providerUsageLedger` 注入），在 plan/talk/chat/teaching_choice 成功结果处 `record({route, usage: result.providerUsage})`；fallback/错误/无 usage 不记录；业务响应 body 不含 usage 计量字段。
2. handler 的 `/admin/overview` 沿用原有管理员配置/会话鉴权，附加 `providerUsage` 的无内容 `summary()`（`source:'provider_usage'`、`estimated:false`、total/byRoute/window）；只存路由与规范化 token 计数，不存 prompt/原话/响应/密钥/ID。
3. `functions/worker.mjs` 创建模块/isolate 级账本并注入每次请求创建的 handler，使同一 isolate 内后续管理员 overview 可观测此前用量；Netlify/Deno 入口模块级 handler 自然复用 warm 实例账本。
4. 不新增 V2 flag、依赖、模型调用、限流/鉴权路径、持久化存储或真实账单功能；不覆盖 vision/TTS/Realtime/声音实验。账本随进程/isolate 冷启动或扩容重置，不是跨实例汇总。

## 后果

- 好处：本地与 serverless 四文本路由都能用真实 token usage 而非估算观测成本；实现复用已有有界账本，回复与 V1/V2 行为不变、默认关闭边界不变；管理员鉴权与隐私边界保持一致。
- 局限/代价：内存隔离账本在冷启动/多实例下不完整，不能当真实账单或全站成本；仍需真实百炼计费对账、价格/成本、延迟/GPU、持久化聚合与发布回滚演练。
