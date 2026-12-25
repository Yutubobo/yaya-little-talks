# ADR 0051：Tutor Orchestrator 2.0 先规则核心、影子状态与证据提案

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 3

## 背景

现有 V1 已具备 ConceptGraph、LearningEvidence、FSRS、Realtime 语音与 `/api/talk` 自由对话；V2 Phase 3 要增加结构化 action、知识检索、可解释的下一步与曝光/掌握区分。把所有现有实时对话立即换成一个新生成模型会增加回归、延迟和 Token 成本，并且影子预测与实际台词不一致时可能污染证据。

## 决定

1. 用 `shared/tutorV2.ts` 的纯规则状态机实现统一 `TeachingSessionState` 与 `TutorTurn` 超集：意图路由、目标概念选择、待回答状态、评估/提示/收束、可解释的 `decision.why`。不引入 LangGraph，也不为每个功能调用一次大模型。
2. `server/tutorV2Service.mjs` 提供默认关闭的 `POST /api/teaching/turn` 与进程内有界内存会话（最多 200 个），只存 ID/枚举/理由摘要，不保存儿童原话/转写/音视频。客户端 `useTutorV2Shadow` 把同一 V2 `sessionId` 用于真实语音转写（非阻塞影子观察）与家长设置文字演练；V1 `/api/talk` 与 Realtime 朗读仍为 Phase 3 主回复路径。
3. 只有明确 `teach` 才尝试一次本地 KnowledgeService 检索（≤5，默认 3）并可回查引用；闲聊、复习、练习、回答评估、澄清一律不检索。知识服务失败或关闭时只降级到 ConceptGraph/澄清，不编造。
4. 核心只输出 `evidenceProposal`（exposure 或 attempt 的 outcome/independent/supported/confidence），从不写 mastery。客户端的 `applyTutorEvidenceProposal` 可把 word/sentence/reading 提案映射到既有 LearningEvidence 账本；影子模式不自动调用它。Mastery 继续由既有 `deriveKnowledgeStates`/FSRS 规则派生。
5. `context` 由客户端从既有 ConceptGraph 和 KnowledgeState 生成有界快照；服务端不信任额外字段并严格校验。`remainingTokenBudget` 只是每轮 2400 装配上限的估算，`providerCalls` 如实为 0，不把估算当真实 Provider Usage。

## 后果

- 好处：无额外生成 Token；可解释、可回放测试；不改变 V1 实时回复与证据账本，先观察匹配度与边界，再决定是否把 V2 切为权威路径。
- 代价：当前回复是规则模板而非生产级生成；会话仅进程内存、不跨重启；外部知识 `explain` 之后没有稳定的待回答评估；要成为真正主路径还需流式集成、持久化、真实教材/用户验收与延迟/成本实测。
