# Phase 6 切片 A：真实 Provider Usage 计量（Node 本地内存账本）

> 2026-12-25。**Phase 6 仅完成这一小切片；不是成本/发布完成。** 本切片不新增或改变任何模型调用，不改变 V1/V2 回复与预算，仅解析上游实际返回的 usage 字段，避免把本地 `/4` 估算或 `providerCalls` 当作真实 Token 账单。

## 已实现

1. `shared/providerUsage.mjs#normalizeProviderUsage` / `extractProviderUsage`：
   - 只接受非负安全整数计数字段；兼容 OpenAI-compatible 的 `prompt_tokens/completion_tokens/total_tokens`、`input_tokens/output_tokens` 别名，以及已规范化的 camelCase；
   - 实际返回 `prompt_tokens_details.cached_tokens` / `completion_tokens_details.reasoning_tokens` 时保留 `cachedPromptTokens` / `reasoningTokens`（上限分别不超过 prompt/completion；缺失记 0，不推测）；
   - `total_tokens` 低于 prompt+completion、字符串、负数/小数、只含估算字段（如 `estimatedPromptTokens`）或缺失 usage 时返回 `null`，不伪造、不按字符数估算；
   - 结果带 `source:'provider_usage'`，与面向家长的本地估算字段分开。
2. `shared/tutorService.mjs` 的 `runPlanTurn / runTalkTurn / runChatTurn / runTeachingChoiceTurn` 在成功拿到上游 JSON 后提取实际 `providerUsage`，作为**返回值对象的非响应体字段**附加（`result.providerUsage`）；HTTP 响应 body、既有回退/校验行为不变。Fallback、错误、单候选规则直出、上游不返回 usage 时不带该字段，不计入账本；不新增模型调用。
3. `server/providerUsageLedger.mjs` 为 Node 本地进程增加有界内存账本：
   - 只接受 `route`（`plan/talk/chat/teaching_choice`）与规范化 usage，不保存 prompt、孩子原话、用户/会话 ID、课程内容或密钥；
   - 默认最多保留最近 400 条样本窗口（配置上限 5000）、`droppedSamples`、累计 `total` 与 `byRoute` 计数；重启/`clear()` 清零，不落盘；
   - `summary()` 返回 `source:'provider_usage'`、`estimated:false`、自进程启动以来的 `calls/promptTokens/completionTokens/totalTokens/cachedPromptTokens/reasoningTokens`。
4. `server/index.mjs` 在 `/api/plan`、`/api/talk`（`conversation` 记为 `chat`，否则 `talk`）与 `/api/teaching/choose` 的成功处理处记录 `result.providerUsage`，并把 `providerUsage` 汇总加入既有**需要管理员登录**的 `/api/admin/overview` 响应，供本机衡量每路由真实 Provider Usage。未改凭据、限流、同源与 V2 flag 默认关闭。

## 覆盖范围与未完成

- **只覆盖 Node 本地服务的四个文本模型链路**（规划、句卡/自由对话、受约束教学选择）；未覆盖 `functions/handler.mjs` serverless 入口的汇总（该入口的 `run*` 返回值已带 usage，但没有共享进程账本/管理概览字段），未覆盖识物 vision、TTS `/api/speak`、Realtime 音频会话与管控台声音实验的 Provider Usage；也未做供应商账单对账、价格表、按会话/家庭成本、GPU 调度/显存、RAG P50/P95 或语音首响应延迟实测。
- 没有真实 Provider 调用的端到端计费实测（本机未配置百炼）；验证用 fake fetch 的 provider usage 字段，不把假数据当实际账单。管理概览只显示 token 计数，不显示价格/人民币。
- 无新 V2 flag：这是被动计量，不改变任何 V1/V2 回复逻辑或打开任何能力；所有 V2 开关仍默认关闭。没有永久指标存储/跨部署聚合，样本/累计随 Node 进程重启归零。

## 验证

- 新增 `tests/providerUsage.test.mjs` **3/3**：真实/别名/缓存/推理 usage 规范化、拒绝缺失/非法/估算；账本路由/内容无泄漏、窗口边界、累加与清空；Plan/Talk/Chat/TeachingChoice 四个成功路径返回真实 `providerUsage`，fallback 与无 usage 响应不带该字段且响应体不变。
- 全量 Node **572/572**、`tsc --noEmit`、生产构建通过；相关管理概览 Playwright 用例 **2/2** 通过。详见 [实施检查点](v2-execution-status.md)。

## 后续（未完成）

把同一真实 usage 捕获接到 serverless 与 vision/TTS/Realtime（如供应商提供 usage），增加跨入口聚合、成本价格配置、延迟 p50/p95 与资源监控，随后再做 Phase 6 的发布门禁/回滚演练；不能把本切片写成 Phase 6 完成或真实费用已测量。

## 后续切片：serverless 四文本路由（已补）

独立默认不新增功能开关的 serverless 账本切片已落地：`functions/handler.mjs` 的 plan/talk/chat/teaching_choice 把真实 usage 记入 handler/worker isolate 内的同一有界账本，并在需管理员登录的 `/admin/overview` 暴露 `providerUsage`；Cloudflare worker 注入 isolate 级账本。具体边界与测试见 [serverless Provider Usage](v2-provider-usage-serverless.md) 与 [ADR 0062](../adr/0062-phase6-serverless-provider-usage.md)。本片仍只覆盖四文本路由、每实例内存、冷启动清零；vision/TTS/Realtime、跨实例聚合、真实账单与价格、延迟/GPU 仍未完成。

## 后续切片：vision 用量（已补）

识物 `/api/identify` 的 Node 与 serverless 路径现会在上游响应确实返回合法 token `usage` 时记入同一账本 `byRoute.vision`；缺失/非法/估算字段不记。详见 [识物 Provider Usage](v2-vision-provider-usage.md) 与 [ADR 0067](../adr/0067-phase6-vision-provider-usage.md)。TTS `/api/speak`、Realtime/声音实验仍未覆盖；本片仍非真实账单/跨实例聚合或 Phase 6 完成。

## 后续切片：TTS 用量（已补可选捕获）

TTS `/api/speak` 的 Node 与 serverless 路径也在音频 URL 校验成功且上游确有合法 token `usage` 时记入 `byRoute.tts`；缺失/非 token/估算字段不记，不改音频响应。详见 [TTS Provider Usage](v2-tts-provider-usage.md) 与 [ADR 0068](../adr/0068-phase6-tts-provider-usage.md)。Realtime/声音实验仍未覆盖；不把字符/时长/音频当 token，仍非真实账单/跨实例聚合或 Phase 6 完成。

## 后续切片：管理员声音实验用量（已补可选捕获）

管理员声音实验的既有 `functions/voice.mjs` handler 现可在分析/创建/状态/试听上游响应确有合法 token `usage` 时，经可选回调记入同一账本 `voice_analysis`/`voice_create`/`voice_status`/`voice_preview`；缺失、`characters` 等非 token 或非法字段不记，响应与错误边界不变。Node 与 serverless 接入、管理员 overview 与测试见 [声音实验 Provider Usage](v2-voice-provider-usage.md) 与 [ADR 0075](../adr/0075-phase6-admin-voice-provider-usage.md)。Realtime WebRTC 仍未覆盖，仍非账单/跨主机聚合或 Phase 6 完成。

## 后续：V2.5 Phase 1A Tutor V2 生成式文本用量（默认关闭）

新增默认关闭 `YAYA_TUTOR_GENERATIVE_V2_ENABLED` 后，仅 Node 受控 `/api/teaching/turn` 的 `teach`/`demonstrate|explain` 回合可发生一次生成式文本调用；上游成功响应确有合法 token `usage` 时记入同一 Provider Usage 账本新路由 `tutor_v2_generative`（含 Node 可观测 SQLite 持久化若同时开启），缺失/非法不估算，回调失败不影响教学回应，不存 prompt/原话/ID。未覆盖 V1 `/api/talk` 生成（仍记 `chat`/`talk`）。详见 [Phase 1A](v2.5-phase1a-generative-tutor.md) 与 [ADR 0077](../adr/0077-phase1a-tutor-generative-text-adapter.md)。

## 后续：Memory 语义召回 embedding 用量（2026-12-29，默认关闭）

既有 `YAYA_MEMORY_SEMANTIC_V2_ENABLED` 试点在 configured 时使用百炼 embedding；`createBailianEmbedder` 现可把上游成功响应中的合法嵌入 usage（`total_tokens` 及可选 `input_tokens/prompt_tokens`，无输出 token）规范化为 `source:'provider_usage'`，经可选 `onUsage` 回调记入同一 Provider Usage 账本新路由 `memory_semantic`（Node 本地；随既有可选 SQLite 持久化一起聚合）。缺失/非法/越界不记不估算，回调隔离，向量结果与错误边界未改；不存文本/向量/原话/ID。详见 [Memory 语义 usage 记账](v2.5-phase4-memory-semantic-usage-accounting.md) 与 [ADR 0100](../adr/0100-phase4-memory-semantic-provider-usage-accounting.md)。仍非真实账单/价格、未接 serverless/跨实例，也未用真实 Key live。
