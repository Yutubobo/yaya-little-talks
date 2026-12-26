# Phase 6 切片 N：管理员声音实验真实 Provider Usage（有则记，缺则不猜）

> 2026-12-26。**Phase 6 仍未完成。** 本切片不新增 V2 flag、路由、依赖或模型调用：给既有需管理员鉴权的声音实验 `/admin/voice/*`（serverless 为 `/functions/v1/app/admin/voice/*`）在**上游响应确实返回合法 token `usage`** 时，把规范化 token 计数记入既有 Provider Usage 账本。缺失、非 token、非法或仅估算字段不记，响应体不变；仍不是实际账单。

## 范围与实现

- `functions/voice.mjs` 复用 `shared/providerUsage.mjs#extractProviderUsage`；`createVoiceHandler(getEnv, fetchImpl, options)` 增可选 `options.onProviderUsage(route, usage)` 回调（不传时行为与旧版相同）。只在以下上游调用已成功返回并完成必要结果校验后上报：文字音色分析 → `voice_analysis`、`create_voice` 创建 → `voice_create`、`query_voice` 状态查询 → `voice_status`、试听合成 → `voice_preview`。usage 缺失/只有 `characters` 等非 token 字段/非法不调用回调；回调抛错被隔离，不影响音色响应或真实错误传播；传给回调的只有规范化冻结 token 对象，不含提示词、音频、URL、原文或密钥。
- `functions/handler.mjs`（serverless `createHandler`）与 `server/index.mjs`（Node）创建 voice handler 时注入回调，把 `providerUsageLedger.record({route, usage})` 接到**同一个**已有有界账本；`PROVIDER_USAGE_ROUTES` 增 `voice_analysis/voice_create/voice_status/voice_preview`。Node 若同时显式开启 `YAYA_OBSERVABILITY_STORE_V2_ENABLED`，这些记录随其他 Provider Usage 一起进入本机 SQLite 持久账本；否则/在 serverless 仍是每进程/isolate 内存。管理员 overview 鉴权、限流、音色请求/响应体、错误文案、同源检查与 `AdminApp` 面板机制未改；面板的 Provider Usage 表会自动展示这些 route，文案在“四文本路由/vision/TTS”后补上“声音实验”。
- 只覆盖 admin 声音实验的显式上游调用；`/api/speak` 已由既有切片覆盖。不通过 SDP/时长/音频大小/文本长度估算，不把 `voice_id` 或音频 URL 当 usage，不覆盖 Realtime WebRTC、浏览器本地捕获或外部供应商账单。

## 验证

- 新增 `tests/voiceProviderUsage.test.mjs` **3/3**：试听回调规范化/响应体不增 usage/非 token 与 `characters` 不记/回调抛错不影响响应；design 的 `voice_analysis→voice_create→voice_status` 三条真实 usage 才记、缺失/仅估算不记；serverless 登录后 `/admin/voice/preview` 写共享账本、管理员 overview 出现 `voice_preview` 计数且不含 Key/Workspace/管理员密码/音频 URL/试听文本，无 usage 不写账本。既有 `voice` **10/10**、`providerUsage` **3/3** 等回归通过；全量结果见 [实施检查点](v2-execution-status.md)。

## 未完成 / 边界

- 仅当上游对应接口确实返回合法 token usage 才有数据；真实声音实验的若干接口可能只返回字符、音色状态或音频 URL，届时按设计不记，不能宣称这些接口都已被真实计量或账单对账。未用真实 Key 实测声音实验 usage，更不含 Realtime/WebRTC 服务端核验、真实账单/价格、GPU/显存、客户端/语音首响应或生产监控/CI。
