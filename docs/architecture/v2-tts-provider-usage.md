# Phase 6 切片 G：TTS `/api/speak` 上游真实 token usage（有则记、缺则不猜）

> 2026-12-26。**Phase 6 仍未完成。** 本切片在 Node 本地 `/api/speak` 与 serverless `functions/handler.mjs` 的 TTS 路径中，仅当供应商响应确实返回合法 token `usage` 且音频 URL 已校验为可信阿里云 HTTPS URL 时，记入现有有界内存账本的 `tts` 路由；不改变音频 URL 响应、不保存文本/音频/URL/ID、不估算字符/时长/音频大小，也不新增功能开关/依赖/模型调用。

## 范围与实现

- `server/providerUsageLedger.mjs` 的 `ALLOWED_ROUTES` 增加 `tts`，沿用默认 400 样本/上限 5000/清空与管理员 overview 展示；`note` 更新为 local/serverless text-tutor、vision、TTS provider responses（only when token usage present）。
- Node `server/index.mjs` 的 `/api/speak` 在 `normalizeAliyunAudioUrl(rawUrl)` 成功之后调用 `extractProviderUsage(data)`；仅非空时 `providerUsageLedger.record({route:'tts', usage})`，响应仍严格为 `{audioUrl}`，不添加 `providerUsage/provider_usage`。
- Serverless `functions/handler.mjs` 的 `handleSpeak` 同样在验证 audioUrl 后提取 `result.usage` 并调用 `recordProviderUsage('tts',{providerUsage})`；沿用 Cloudflare isolate/Netlify/Deno warm handler 的既有账本与管理员鉴权 overview。
- usage 缺失、负数/小数/字符串、只含 `characters/duration_ms` 等非 token 字段、只含估算字段或 `total < prompt+completion` 时一律返回 `null` 不记账；不把 TTS 文本长度/音频 URL/时长/音频大小换算成 token。上游错误/无音频/不可信 URL/无效 voice 不产生成功记账。
- V1 `/api/talk`/Realtime、识物、TTS 语音 URL 校验/鉴权/限流、所有 V2 默认关闭边界未改。

## 明确未覆盖

- **Realtime WebRTC 音频会话、声音实验/管理台语音仍未覆盖**；Realtime 的真实音频用量需要单独供应商事件/session 结算适配与隐私评估，本片不通过 SDP/候选/时长猜测 token。
- 仍只是每进程/isolate 内存窗口，重启/冷启动/扩容清零、不跨实例、不落盘；不是真实百炼账单、人民币价格、GPU/显存、语音首延迟或真实设备验收。所用 fake usage 仅证明提取/记账路径，不能证明供应商实际总会返回 token usage。

## 验证

- 新增 `tests/ttsProviderUsage.test.mjs` **2/2**：serverless TTS 上游真实 token usage（含 input/output 别名、缓存/推理详情）记入 `providerUsage.byRoute.tts` 一次且 token/缓存/推理计数正确、HTTP body 仍只有 `{audioUrl}`、管理员 overview 不含 TTS 文本/音频 URL/Key/密码；缺失/`characters`/`duration_ms` 非 token/非法/估算 usage 均不记账。
- 既有 `providerUsage` **3/3**、`visionProviderUsage` **2/2**、`sites-function` 回归通过；全量结果见 [实施检查点](v2-execution-status.md)、[ADR 0068](../adr/0068-phase6-tts-provider-usage.md)。
