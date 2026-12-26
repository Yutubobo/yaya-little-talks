# Phase 6 切片 C：serverless 入口真实 Provider Usage 内存账本

> 2026-12-26。**Phase 6 仍未完成**。本切片把已有真实 `usage` 捕获接到 serverless 入口 `functions/handler.mjs` 的四个文本模型路由，并在需管理员登录的 `/admin/overview` 中返回同一进程/隔离实例内有界聚合；不新增 V2 功能开关、依赖或模型调用，不改变任何 HTTP 回复字段。

## 范围与实现

- `functions/handler.mjs` 的 `createHandler` 持有一个 `createProviderUsageLedger()`（可通过 `options.providerUsageLedger` 注入）；在 `plan`、`talk`、`chat`（`conversation:true`）、`teaching_choice` 成功返回后用 `result.providerUsage` 记账。规则 fallback、错误或上游未返回 `usage` 不记账、不估算、不伪造。
- `functions/handler.mjs` 的 `adminHandler` overview 在原有配置/模型字段外增加 `providerUsage: providerUsageLedger.summary()`；仍先经过 `/admin/overview` 的配置/管理员会话校验，响应不包含密钥、prompt、儿童原话、会话/用户 ID 或上游响应正文。HTTP 业务 body 不增加 `providerUsage/provider_usage` 字段。
- **Cloudflare worker 隔离账本**：`functions/worker.mjs` 的 `fetch` 会按请求构建 handler；为了让同一 isolate 的后续 `admin/overview` 能读到之前的文本用量，worker 模块级创建并注入一个隔离账本。Netlify/Deno 入口已有模块级 handler，在 warm 实例中自然复用同一账本。
- 复用 `server/providerUsageLedger.mjs` 的有界结构（默认 400 样本窗口、total/byRoute、droppedSamples、`estimated:false`、`source:'provider_usage'`），只存路由/时间/规范化 token 计数；`note` 改为 local/serverless text-tutor 的准确说明。
- 不新增默认开启的 V2 能力：被动计量无 V2 flag，所有 V2 能力仍默认关闭；未改 V1 `/api/talk` 文本生成、回退、限流、鉴权或 `tutorService` 调用次数。

## 安全与隐私边界

- 账本只驻留内存，按 handler/worker isolate 隔离；重启、冷启动、扩容到新 isolate 会归零，**不跨实例聚合、不落盘、不是真实账单**。不同 serverless 实例的 `admin/overview` 只看到各自内存中已发生的成功文本调用。
- 不读取/保存 prompt、儿童原话、输入/输出文本、模型响应、密钥、会话/用户 ID；仅接受规范化的非负整数 token 计数（与 Phase 6 切片 A 相同）。新测试用私有标记断言管理员 overview 原文不含原话、课程内容、Key 或密码。
- 只覆盖四个 serverless 文本模型路由；**不覆盖**识物 vision、TTS `/api/speak`、Realtime WebRTC 会话、声音实验或管理台语音，不提供真实百炼账单、价格/人民币、持久化/跨实例聚合、GPU/显存或延迟监控。

## 验证

- 新增 `tests/serverlessProviderUsage.test.mjs` **3/3**：真实 usage 下 `plan/talk/chat/teaching_choice` 各记 1 次、total/byRoute 聚合正确、无 `providerUsage` body 字段、未登录 overview 401、登录后的 overview 仅含无内容摘要且不含私有原话/密钥/密码；新 handler 账本从零开始；注入同一 isolate 账本时两个按请求 handler 共享累计（Cloudflare worker 模式）。
- 既有 `tests/providerUsage.test.mjs` **3/3**、`tests/sites-function.test.mjs`、访问/管理员/函数回归通过；具体全量测试汇总见 [实施检查点](v2-execution-status.md)。

## 仍未做（不要写成 Phase 6 完成）

- 没有跨 serverless 实例/跨部署的持久化聚合，没有与真实百炼账单对账、没有价格/成本和延迟 p50/p95；vision/TTS/Realtime 与声音实验未计量；没有真实远端 CI、小流量发布、监控告警或真实回滚计时演练。合成/fake usage 测试不是实际账单或真实 Provider 验收。

## 后续更新：识物 vision

serverless 识物路由随后已在原始上游响应含合法 token `usage` 时记入同一账本的 `vision` 路由（缺失/非法不记，body 不变）；见 [识物 Provider Usage](v2-vision-provider-usage.md) 与 [ADR 0067](../adr/0067-phase6-vision-provider-usage.md)。TTS/Realtime/声音实验仍未计量；跨实例、真实账单和发布证据仍未完成。

serverless TTS `/speak` 路由同样会在上游含合法 token `usage` 且音频 URL 可信时记入 `tts` 路由；见 [TTS Provider Usage](v2-tts-provider-usage.md) 与 [ADR 0068](../adr/0068-phase6-tts-provider-usage.md)。Realtime/声音实验仍未计量。
