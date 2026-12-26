# ADR 0067：识物 vision 仅在上游返回真实 usage 时记入现有内存账本

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 F / vision Provider Usage

## 背景

已有 Provider Usage 账本覆盖 Node 与 serverless 四文本路由；识物 `/api/identify` 走独立多模态模型请求，上游响应可能包含 OpenAI-compatible token `usage`，但目前未捕获，管理员概览看不到识物成本。也不能假设 TTS/Realtime 同样有 token usage，更不能按图片大小/字符数或价格估算替代真实计数。

## 决定

1. 现有 `server/providerUsageLedger.mjs` 允许 `vision` route，不新增单独账本/接口/flag/依赖/模型调用；沿用有界内存窗口与无内容聚合。
2. Node `server/index.mjs` 与 serverless `functions/handler.mjs` 在识物结果成功规范化后，对原始上游响应调用 `extractProviderUsage(data)`；只有合法真实 usage 才记 `providerUsage.record({route:'vision', usage})`，缺失/非法/仅估算字段不记录；识物 HTTP 回复 body 与错误/回退语义不变。
3. 账本只存 route/规范化 token 计数/时间，不存图片、识别文本、prompt、儿童原话/ID 或密钥；沿用管理员鉴权 overview。TTS `/api/speak`、Realtime 音频会话/声音实验不覆盖，不把其他指标伪装成 token usage；真实账单/价格/跨实例持久化/GPU/延迟仍未做。

## 后果

- 好处：上游确为识物返回真实 token usage 时，管理员可看到 vision 路由的调用与 token 聚合，与文本路由同一边界且不改变用户体验/隐私面；缺失时诚实留空。
- 限制：依赖供应商响应字段（fake 测试只证明解析/记账，不是实际账单/真实 Provider 验收）；每实例内存、冷启动清零，不跨实例；TTS/Realtime 仍需后续独立适配。
