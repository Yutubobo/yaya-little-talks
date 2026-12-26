# ADR 0075：管理员声音实验复用真实 Provider Usage 账本（有则记，缺则不猜）

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 N / admin voice-lab provider usage

## 背景

Node 与 serverless 的 Provider Usage 已覆盖四文本路由、识物 vision 与 TTS `/api/speak`，但管理员声音实验（音色设计/复刻/状态/试听）仍完全未覆盖。声音实验走 `functions/voice.mjs` 的独立 handler，无法直接共享 index/handler 的账本。新增独立开关或模型调用没有必要，且把字符数/音频时长/URL 当 token 会伪造账单。

## 决定

1. 不改功能开关、路由、依赖或模型调用；`createVoiceHandler` 增加可选 `options.onProviderUsage(route, usage)`，只在相关上游成功且返回合法 token usage 时上报规范化 usage；回调异常隔离，响应体/错误/限流/鉴权不变。
2. 新增账本 route 名 `voice_analysis`（文字分析）、`voice_create`（创建/复刻提交）、`voice_status`（查询）、`voice_preview`（试听合成）；Node `server/index.mjs` 与 serverless `functions/handler.mjs` 接到各自现有 `providerUsageLedger.record`。Node 可随现有默认关闭的 observabilityStore 持久化；serverless 仍为每 isolate 内存。
3. 不记录提示词、音频、URL、原文、ID 或密钥；无 usage/只有 characters/非法字段不记、不估算。`AdminApp` 既有 `adminObservability` 面板自动显示新 route 并更新“声音实验”文案；accounting 仍只在管理员鉴权 overview 后可见。
4. 测试覆盖真实 usage、缺失/非 token、回调异常、payload 不泄漏与 serverless admin 端到端；文档/预检清单/回滚边界同步，明确未覆盖 Realtime/账单与真实声音实验 usage 实测。

## 后果

- 好处：声音实验的上游 token 数据（若有）与既有账本统一、无需新增模型成本或 UI 接口；缺失时诚实无记录。
- 限制：仅部分上游接口可能返回 token usage，字符/时长/音色数据不算 token；仍非实际账单、Realtime 服务端核验、跨主机聚合或 Phase 6 完成。
