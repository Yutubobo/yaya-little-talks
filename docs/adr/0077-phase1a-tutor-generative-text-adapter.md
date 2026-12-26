# ADR 0077：Tutor V2 Phase 1A 默认关闭生成式文本回应层

> 状态：已采纳（2026-12-26）。范围：V2.5 Phase 1A 前置切片；默认关闭。

## 背景

V2 Tutor 的规则核心已能确定性选动作、目标、难度、期望证据和提案，但目前只返回固定模板，`/api/talk` 默认 `chat` 仍走 V1 `runChatTurn`。V2.5 的 P0 要求真实教学主链路，同时要求规则优先、模型按需、失败回退、预算可控、Evidence/Mastery 边界不被模型越过。一次性替换主入口会混合生成、持久化和权限风险，因此先做独立、默认关闭、可验证的生成式表达层。

## 决策

1. 新增独立默认关闭 flag `YAYA_TUTOR_GENERATIVE_V2_ENABLED`（`tutorGenerative`），必须同时开 `tutor`。只对既有 Node `POST /api/teaching/turn` 中 `intent:'teach'` 且 `action:'demonstrate'|'explain'` 的回合生效；其他动作/叙事/活动/歌曲不调用模型，规则文案/证据提案/状态不变。
2. 规则核心继续作为唯一 Planner/Evaluator：生成层仅改写 `responseText`/`translation`；不得自行修改 action、difficulty、target、expectedEvidence、sourceRefs、decision、state 或 evidenceProposal。模型输出必须通过 `shared/tutorGenerativeV2.ts` 的严格 JSON/长度/词数/禁用内容校验；不合格、超时、取消、上游错误或未配置都回退规则文案，最多一次调用、不重试。
3. 新 `server/tutorGenerativeV2.mjs` 复用既有 OpenAI-compatible Chat Completions 协议、`TALKER_MODEL` 与 `extractProviderUsage`；构建的上下文仅含当前回合的目标/规则/最多 3 条片段，不含历史、全部概念或持久数据。真实 usage 记入现有 Provider Usage 账本新路由 `tutor_v2_generative`；缺失不估算，回调失败隔离。
4. 响应用可选 `generationV2` 明示模型/回退/尝试次数，并让 `decision.token.providerCalls` 如实反映本轮尝试次数；仍保留 `shadow:true`，不声称是 V1 实时主路径。管理员仅通过现有 `/api/teaching/turn` 结果与 `TutorV2Panel` 只读展示，不新增存储或权限旁路。
5. 回滚只需把 `YAYA_TUTOR_GENERATIVE_V2_ENABLED=0` 并重启：不删除数据、不改变 V1/证据/FSRS/Mastery/Memory/知识库；规则模板继续。默认关闭，未新开模型调用路径。

## 被否决的替代方案

- 直接把 `/api/talk` 切到生成式 Tutor：会同时引入主链路兼容、Session/幂等/评测不足与 V1 回归风险，故不采用。
- 让模型自由决定动作/难度/证据：违反“Planner/规则权威”和掌握边界，故不采用。
- 每轮无条件调用多个模型或无限重试：Token/延迟不可控，且故障回退复杂，故不采用。
- 把原始 prompt/模型输出持久化用于“后续评估”：与最小化儿童数据/现有存储边界冲突；本轮只保留结构化元数据与真实 usage 计数。

## 后果与边界

- 获得可独立验证、默认关闭、可按 flag 回退的生成式文本层，为 Phase 1 后续 Context Builder/真实主入口提供基础；**不等于 Phase 1 或 V2.5 完成**。
- 仍需后续切片实现 `turnId`/幂等、Session 持久化/恢复/并发、服务端 learner/session 强绑定、Evaluator/Evidence/FSRS 自动闭环、真实主入口切换、20 条教学评测与真实教材/Vault/账号验收。
- 模型输出仍可能有事实/语义误差；本轮只做确定性格式/明显违规/长度与过度声称拦截，不是完整安全分类器或儿童教学效果证明。无真实 Key live 验证、无真实儿童数据。
- 详细实现/边界/测试见 [Phase 1A 生成式 Tutor](../architecture/v2.5-phase1a-generative-tutor.md)。
