# ADR 0068：TTS 仅捕获上游真实 token usage，不把字数/时长/音频当 token

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 G / TTS Provider Usage

## 背景

识物与四文本路由已支持真实 usage 记账，但 `/api/speak` 的 TTS 路径仍未接入，管理员看不到该音频调用是否消耗了可用的 token 计量。TTS 常见响应可能只有音频 URL 或非 token 字段（字符数/时长），不能把音频 URL/文本长度/时长/音频大小当 token 或估算供应商费用；Realtime 也没有可直接从 SDP 交换提取的 token usage。

## 决定

1. 现有 `server/providerUsageLedger.mjs` 允许 `tts` route（不新增独立账本/接口/flag/依赖/模型调用）；沿用每进程/isolate 有界内存窗口与管理员鉴权 overview。
2. Node `server/index.mjs` `/api/speak` 与 serverless `functions/handler.mjs` TTS 路径在音频 URL 已校验可信后，对原始上游响应调用 `extractProviderUsage`；只有真实合法 token usage 才记 `providerUsage.record({route:'tts', usage})`，响应体仍只有 `{audioUrl}`，不增加 usage 字段；缺失/非 token/非法/估算 usage 不记。
3. 不将字符数、时长、音频 URL 或 base64 音频当作 token；不改 TTS 音频 URL 安全校验、错误/鉴权/限流或 V1 主链路。Realtime/声音实验不覆盖，不伪造 SDP 会话用量；无真实账单/价格/跨实例/GPU/延迟验收。

## 后果

- 好处：若供应商 TTS 响应带真实 token usage（如兼容 aliases），管理员能看到 `tts` 路由计数，与文本/vision 共享边界；缺失时诚实留空，不引入估算成本或隐私新面。
- 局限：依赖上游字段，fake 测试不是实际百炼账单；多数 TTS 可能不返回 token usage，此切片不为此扩展其他计量；仍是内存、单实例、冷启动清零；Realtime 未覆盖。
