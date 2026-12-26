# Phase 6 切片 F：识物 vision 真实 Provider Usage（有则记、缺则不猜）

> 2026-12-26。**Phase 6 仍未完成**。本切片把已有真实 `usage` 提取扩展到识物 `/api/identify`（Node 本地与 serverless 共用 `functions/handler.mjs` 的识物路径），只在**已有供应商响应确实包含合法 token usage 且识物结果成功解析**时记入现有有界内存账本；不改识物回复、不保存图片/儿童原话/ID、不估算、不新增模型调用或功能开关。

## 范围与实现

- `server/providerUsageLedger.mjs` 的有界内存账本允许 route 增加 `vision`（仍默认 400 样本/上限 5000/清空），`note` 改为 local/serverless text-tutor or vision；只存规范化 token 计数/时间/route。
- Node `server/index.mjs` 的 `/api/identify` 在收到上游 JSON 并成功 `normalizeIdentification(extractMessageContent(data))` 后调用 `extractProviderUsage(data)`；只有返回规范化 usage 才 `providerUsageLedger.record({route:'vision', usage})`。响应 body 仍只有原有识物/guide 字段，不添加 `providerUsage`/`provider_usage`。
- Serverless `functions/handler.mjs` 的 `identify` 同样在成功识物结果后提取 usage 并调用既有 `recordProviderUsage('vision', {providerUsage})`；Cloudflare worker/Netlify/Deno 的既有账本与 `admin/overview` 可见性沿用切片 A/C，未新增 `/admin` 字段。
- usage 缺失、负数/小数/字符串/不完整、只含 `estimatedPromptTokens/providerCalls` 等估算字段时 `extractProviderUsage` 返回 `null`，不记账、不按字符/图片/内容估算。上游错误、无法解析的识物响应不产生成功记录。
- 密码/鉴权/限流/视觉输出规范化、guide 选择、V1 `/api/talk`/Realtime、TTS `/api/speak` 与所有默认关闭 V2 边界不变。

## 明确未覆盖

- **TTS `/api/speak`、Realtime WebRTC 音频会话、声音实验/管理台语音仍未覆盖**；TTS 通常不返回 token usage，不把音频 URL/字符数/时长当 token，不推测供应商费用。Realtime 的真实音频用量需要单独供应商事件/会话结算适配与隐私评估，尚未实现。
- 仍只是每进程/isolate 内存窗口，重启/冷启动/扩容清零、不跨实例、不落盘；不是真实百炼账单/人民币费用/价格；不算 GPU/显存、客户端/语音首延迟或真实设备验收。

## 验证

- 新增 `tests/visionProviderUsage.test.mjs` **2/2**：serverless 识物上游返回真实 usage 时只记 `providerUsage.byRoute.vision` 一次、token/缓存/推理计数正确、HTTP body 无 usage 字段、管理员 overview 不含图片/识别原文/Key/密码；缺失/非法/仅估算 usage 的多次识物均不记账、不伪造。
- 既有 `tests/providerUsage.test.mjs` **3/3**、`tests/sites-function.test.mjs`、`tests/guideGate.test.mjs` 回归通过；全量结果见 [实施检查点](v2-execution-status.md)、[ADR 0067](../adr/0067-phase6-vision-provider-usage.md)。

## 后续更新：TTS

TTS `/api/speak` 随后已按同样“仅真实 token usage 才记”的边界接入 `byRoute.tts`，见 [TTS Provider Usage](v2-tts-provider-usage.md) 与 [ADR 0068](../adr/0068-phase6-tts-provider-usage.md)；Realtime/声音实验仍未覆盖。
