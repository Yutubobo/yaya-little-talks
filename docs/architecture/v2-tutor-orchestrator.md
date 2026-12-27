# V2 Tutor Orchestrator 2.0（Phase 3：规则核心 + 影子/受控接入）

> 2026-12-25。`YAYA_TUTOR_V2_ENABLED=1` 时才注册 `POST /api/teaching/turn` 与家长设置教学演练面板；默认关闭。V1 教学核心、`/api/talk`、Realtime 播放与 LearningEvidence 主账本未被替换。

## 链路与边界

```text
实时语音转写 ──┐  (非阻塞影子观察；V1 /api/talk 仍决定实际回复)
                ├─ useTutorV2Shadow（同一 sessionId、同一 learnerId）
家长设置文字演练 ┘  └→ POST /api/teaching/turn
                        → server/tutorV2Service.mjs（最多 200 个内存会话，只存结构化状态）
                        → shared/tutorV2.ts 规则状态机
                             ├─ ConceptGraph 快照（概念/标签/掌握状态摘要）
                             ├─ 可选 KnowledgeService.search（仅 teach；本地、可回查引用）
                             └─ 证据提案（不写 mastery）
```

- **Phase 3 是影子与受控入口，不是把自由对话切换为 V2。** 语音和文字共用同一个 V2 会话状态；实际 Realtime 朗读仍走现有 V1 链路，V2 不改变 V1 台词，也不产生第二份掌握数据。
- V2 规则核心**不调用任何生成模型**：`decision.token.providerCalls === 0`。只有明确的 `teach` 回合才尝试本地知识检索；`chat`、`review`、`practice`、`answer`、`clarify` 均不检索。闲聊/故事/歌曲走未授权音频不涉及的轻量原创模板，不写教学证据。
- 会话状态仅保存在 Node 进程内（最多 200 个，超出时淘汰最旧；不在磁盘/备份/localStorage 保存）。只保存结构化 intent/phase、目标概念 ID、证据提案 ID、chunk ID、待回答项与理由摘要；**不保存孩子原话、转写、音频或图片**。服务重启或点击“新会话”会开启新 V2 会话；不声称跨重启恢复，也不属于 Phase 4 长期记忆。

## API 合约（Phase 3 实际字段）

`POST /api/teaching/turn`；开关关闭时路由不存在，启用时经过现有 `/api` 同源校验、可选 `APP_PASSPHRASE`、30/min 限流与 64KB JSON 上限。

```jsonc
{
  "learnerId": "local-learner",
  "sessionId": "tutor-v2-…",
  "input": { "type": "text | voice_transcript", "text": "教我 apple" },
  "mode": "interactive | chat | practice | review",
  "context": {
    "courseId": "…", "conceptId": "word:cat", "ageMonths": 36,
    "concepts": [{ "conceptId": "word:cat", "title": "Cat", "kind": "word", "labels": { "en": "cat", "zh": "猫" } }],
    "knowledgeStates": [{ "conceptId": "word:cat", "status": "developing", "masteryEstimate": 0.2, "evidenceCount": 1 }],
    "collectionIds": ["…"], "retrieval": { "enabled": true, "topK": 3, "rerank": false }
  }
}
```

校验拒绝空或超过 1000 字符的文本、非法枚举、越界月龄/topK、超过 80 个概念/掌握状态与坏标签；`context.retrieval.enabled=false` 可显式关闭检索。客户端 `buildTutorV2Context` 只发送最多 48 个活动/知识状态优先的概念（服务端校验上限 80），不发送证据原文或聊天历史；实际请求字段以 `shared/tutorV2.ts#validateTutorV2Request` 为准。

响应是冻结 `TutorTurn` 的向后兼容超集：

- `turnId`、`action`（`explain/ask/demonstrate/hint/practice/roleplay/story/sing/review/encourage/clarify`）、`responseText`、`translation`、`targetConceptIds`、`difficulty`、`expectedEvidence`、`nextStep`、`sourceRefs`、`state`。
- 额外：`intent`、`inputType`、`phaseTrace`、`rationale`、`decision`（`strategyId`、`why[]`、`retrieval` 信息、ConceptGraph 命中、`token` 估算）、`evidenceProposal`、只读的 `masteryBefore`、`shadow: true`。
- 错误统一为 `{ error: { code, message, details? } }`；400 `invalid_request`、503 `tutor_disabled`、500 `tutor_turn_failed`。知识服务不可用/未开启不使教学回合崩溃：返回 `decision.retrieval.reason` 并只用 ConceptGraph 或澄清。
- 状态 `TeachingSessionState` 兼容字段 + 版本 2：`turnCount`、`targetConceptId`、`pending`（期望证据类型/尝试次数/可接受词）、`lastAction/lastIntent/lastRationale/lastDifficulty/updatedAt`。

## 路由与状态机

| 意图 | 触发（规则摘要） | 是否检索 | 教学动作 / 下一步 |
|---|---|---|---|
| `chat` | 问候、情绪、感谢、故事/歌曲、`I like…` 等普通闲聊；显式 `mode=chat` | 否 | `encourage/story/sing` 轻量模板 |
| `teach` | 明确教学词（教我/是什么/怎么读/what is/explain…）、ConceptGraph 目标命中、`context.conceptId` 的泛教学请求 | 仅此时调用；可被 context 关闭 | 先读学情：`needs_review`/到期→`review`；否则 `demonstrate`（有概念图）或 `explain`（仅批准引用）或 `clarify`（无证据） |
| `answer` | 存在 `pending` 且孩子回应不是新教学/纯闲聊 | 否 | `evaluate` → 生成 attempt 提案 → 正确 `encourage` / 部分或首次错 `hint` / 连续两轮错 `encourage` + `complete` |
| `review` | `mode=review` 或复习规则触发 | 否 | 按 `needs_review`、到期、未知/较弱目标排序 → `review` + `recall` |
| `practice` | `mode=practice` | 否 | 选较弱/有明确学情的目标 → `ask` |
| `clarify` | 未识别到明确意图/没有可用概念 | 否 | 只问一个澄清问题，不编造教材内容 |

典型闭环（均有 `tests/tutorV2.test.mjs` 覆盖）：

1. `teach apple`：`observe → retrieve → plan → teach`，动作 `demonstrate`，`expectedEvidence=repeat`，保存 `pending` 并生成 **exposure** 提案（不计正确证据）。
2. `answer apple`：`observe → evaluate → persist → plan → teach`，生成 **attempt / correct** 提案，清空 `pending`，下一步 `review`。
3. 第一次答错：`hint`，保留同一 `pending`，`attempts=1`，只记 attempt 不计 correct；之后答对为 `supported`（提示后），不是独立理解。
4. 连续两轮错：`encourage` + `complete`，清空 `pending`，不宣布掌握。
5. `review` 优先 `needs_review`，`practice` 优先更弱目标；都不检索。

## 曝光、尝试、正确证据与 Mastery

`evidenceProposal` 是本轮唯一可观察的学习证据建议（`kind` 为 `exposure` 或 `attempt`）：

- `exposure`（讲解/示范）：`outcome=exposed, countsAsCorrectEvidence=false`，不是答对，也不会改变掌握度。
- `attempt`：记录孩子的尝试与 `outcome`（`correct/partial/incorrect`）；只有正确才 `countsAsCorrectEvidence=true`。`independent=true` 仅限首次正确；提示后的正确 `supported=true, independent=false`，confidence 更低。
- 核心从不写 `mastery` 字段。`masteryBefore` 只是请求上下文里既有 LearningEvidence 派生的只读摘要。
- `src/lib/tutorV2Client.ts#applyTutorEvidenceProposal` 是到既有 `appendEvidence` 的适配（word/sentence/reading 概念可映射为既有 `guided_words` / `live` / `guided_reading` 的 exposure/selection/speech_target 事件；外部 `knowledge:*` 目标返回 `unsupported_concept`，不伪造概念）。之后仍由现有 `deriveKnowledgeStates` / `deriveKnowledgeReviewMap` 派生状态与 FSRS 排期，不新增第二份 Mastery。
- **影子模式不自动调用该适配落账**；它只在测试与后续受控提交路径中使用，避免 V1 实际台词与 V2 预判不一致时污染证据。

## Token/成本约束（已实现）

- 每回合 `providerCalls=0`，不调用主模型或额外分类/提取模型；只对 `teach` 尝试一次本地检索，默认 `topK=3`（上下文最多 5），失败不重试。
- 客户端上下文固定上限：概念最多 48 个发送（契约 80）、学情最多 60 条；每轮记录 `phaseTrace` 与 `decision.why`，可解释选择。
- `decision.token.estimatedPromptTokens` 只是对响应+引用原文字符数的 `/4` 估算，不是 Provider Usage；`remainingTokenBudget` 是对 2400 装配上限的每轮剩余估算（不是跨轮累计账单）。没有真实调用时不得把它当实际 Token 消耗。
- V1 `/api/talk` 仍是实际语音对话回复路径，其原有 Token/预算/429 逻辑未改变；V2 影子额外请求不应在延迟关键路径上被等待。

## 验证

- `tests/tutorV2.test.mjs`：13 个规则/状态机/服务场景，覆盖闲聊不检索、教学→语音回答评估、首次错→提示→提示后正确、句子部分重述、连续失败收束、复习优先、练习选弱项、ConceptGraph 外知识引用、无证据澄清、检索关闭/失败降级、voice/text 共享会话、显式关闭检索。
- `tests/tutorV2Evidence.test.mjs`：4 个适配测试，覆盖曝光≠正确≠掌握、提示后证据不计强理解、三种概念映射、上下文上限/优先级。
- `tests/tutorV2Ui.spec.ts`：3 个 Playwright 用例，覆盖默认隐藏、文字演练错误态、实时语音转写影子与设置文字演练共享同一 sessionId。
- 全量 Node 回归 **550/550**、`tsc --noEmit` 通过、生产构建通过；真实 `/api/teaching/turn` 路由 smoke：闲聊 200/no retrieval/0 provider calls，教学 `word:cat` 200/demonstrate/pending repeat。
- 完整 Playwright 回归结果与后续检查点见 [实施检查点](v2-execution-status.md)。

## 仍未做 / 边界

- 未把 V2 设为实时回复主权威，也未让 V2 自然语言达到生产级生成；当前动作文本是规则模板，知识问答直接引用批准片段/概念图名，不调用额外生成模型。
- 会话不跨进程重启；无 SQLite 教学表/跨会话长期恢复。
- 外部知识 `explain` 之后没有稳定的可接受答案集，因此不设置 `pending`（不会假装已经评估理解）；真实用户 Vault/教材与多轮泛化验收未做。
- 不存储儿童原话/转写/音频/图片；不带 `memoryWrites`（长期记忆留到 Phase 4）；无多用户权限隔离与生产多实例共享状态。
- `conceptIds` 检索过滤仍未实现（Phase 1 既定边界）；V2 用 `collectionIds` 和本地概念图匹配，不会绕过已有 API 的 400 `unsupported_filter`。

## V2.5 规则缺口修复更新（2026-12-27）

依据 [固定评测基线](v2.5-phase4-rule-evaluation-baseline.md) 的 6 个缺口，[规则缺口修复切片](v2.5-phase4-rule-adaptation-gaps.md) 更新了默认关闭的 V2 规则核心；上文旧描述中冲突处以下列为准：

- **T08 拒学**：pending 下及非 pending 的明确拒学先于 answer 判断，进入 `intent:'chat'`、`strategyId:'chat-refusal-pause'`、`action:'encourage'`，清 pending、`phase:'complete'`、无证据/无检索/无模型；`不知道/不会` 仍是 answer。
- **T04 连续错误**：第一次错 hint；第二次及以后不再强制清 pending 暂停，而是保留同目标并拆成更小可接受步骤（word 小块/句子前短语/更短提示），仍只记 incorrect attempt；下一轮说对小块为 `correct/supported` 非独立。三层策略执行开关同开时仍可按既有 `gentle_pause` 保守暂停。
- **T06 已掌握推进**：`likely_mastered` 且 `masteryEstimate>=0.85` 且未到期时，difficulty=challenge，优先选下一未掌握概念 `action:'ask'` + pending + 新目标 exposure 提案（不再重复示范 apple）；无下一目标则澄清。低于阈值仍按原示范/支架，不改 mastery。
- **T01/T02 发音与拆分**：word 示范显式分块（如 `ap · ple`）；“不会读/怎么读/pronounce/slowly”线索给慢速分部分文字提示，但不是 TTS 慢速或发音评分。`input.confidence` 0–1 可选进入请求合约；`voice_transcript` 低置信（<0.5）→ `outcome:'uncertain'`、保留 pending 不增 attempts、请孩子再说一次，证据适配返回 `uncertain_not_recorded` 且不写账。
- **T10 无音频不唱歌**：无真实合法可播放音频时不再输出 `action:'sing'`，歌曲请求为 `encourage` + `chat-song-unavailable` 诚实说明；歌曲库元数据可作只读 `songSuggestion` 附加（`audioPlayback:false`），不是播放能力。
- **合约**：`TutorV2EvidenceProposal.outcome` 增 `uncertain`；策略增加 `uncertain_transcript/confirm_repeat`；`TutorV2Pending` 结构、数据库 schema、`TUTOR_V2_POLICY_VERSION`、V2 flag 数量都未变。固定集现为 20/20、39/39 checks（仍只是离线合成/工程口径）。
