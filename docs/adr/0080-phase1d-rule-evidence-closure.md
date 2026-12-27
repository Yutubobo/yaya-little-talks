# ADR 0080：V2.5 Phase 1D 的主入口规则证据自动闭环（默认关闭）

> 状态：已采纳（2026-12-27）。范围：V2.5 Phase 1D / Phase 4 方向的首个规则闭环切片；默认关闭。

## 背景

Tutor V2 规则 Evaluator 已在 `/api/teaching/turn` 回合内产出 `evidenceProposal`，`src/lib/tutorV2Client.ts#applyTutorEvidenceProposal` 也已把 word/sentence/reading 提案映射为既有 `EvidenceDraft`，但主入口从未调用该适配器：V2 主入口回复（Phase 1C）只改文本回复，Evidence/Mastery/FSRS 仍不随它更新。V2.5 要求“规则优先 Evaluator → Evidence → FSRS”闭环，同时不能改写 V1 稳定证据链或直接写 mastery。

## 决策

1. 新增独立默认关闭 `YAYA_TUTOR_EVIDENCE_V2_ENABLED`（`tutorEvidence`，`/api/config.v2Features.tutorEvidence`）。只有在 `tutor` + `tutorMainline` + `tutorEvidence` 同开且 `liveMode:'chat'` 的真实主入口 V2 成功回合（`onTutorV2Turn`）才生效；面板文字演练、旧影子和 V1 回退均不触发。无新路由、依赖、模型调用、表或服务端证据存储。
2. 新增 `src/lib/tutorEvidenceClosure.ts#applyTutorV2MainlineEvidence`：校验 flag 与回合 `state.sessionId/learnerId` 对当前 V2 快照的绑定，再调用既有 `applyTutorEvidenceProposal`；拒绝/异常不改账本、不影响回复/朗读。
3. `applyTutorEvidenceProposal` 对提案做严格形状校验；由 `proposal.id` 计算稳定 64 位 FNV-1a 双哈希事件 ID（`tutor-v2-<16hex>`），经 `appendEvidence` 新增的可选 `eventId` 写入既有证据 `id`（≤80 字符，既有 `migrateEvidenceLedger` 保留）。同提案重放是 `duplicate`，不新增证据、不改变既有 FSRS/Mastery 派生。字段/未知 outcome → `invalid_proposal`；`knowledge:` 等无映射 concept → `unsupported_concept`。
4. 证据只写现有 `yaya-evidence-v1` 账本的既有字段；Mastery/`nextReviewAt` 由既有 `deriveKnowledgeStates`（学习证据规则 + ts-fsrs）重新派生，下一次 V2 context 带更新后的 `knowledgeStates`。曝光仍只曝光；提示后正确仍非独立；不直接写 mastery/masteryEstimate，不存原话/转写/音频/模型输出。
5. `TutorV2Panel` 仅在三个 flag 生效时显示 `tutor-v2-evidence-closure`（已写入/未写入原因与幂等/不直接写 mastery 的说明）；默认关闭时保持原“只展示提案”文案。回滚：`YAYA_TUTOR_EVIDENCE_V2_ENABLED=0` 并刷新/重启即停写，不删已有证据；不迁移数据。

## 未被采用的替代方案

- 直接改 V1 `/api/talk` 或 V1 证据/FSRS 规则以接入 V2：会改变所有 V1 用户行为与 Mastery 语义，且没有独立回滚开关；不采用。
- 在主入口统一自动应用所有 V2 提案（包括设置面板文字演练、旧影子）：会把“演练/观察”误当真实教学证据，且同一语音回合在 Phase 1C 已明确避免重复 V2 调用；不采用。
- 直接写 mastery 或另建 V2 掌握字段：与既有“证据是事实来源、Mastery 只由规则派生”冲突；不采用。
- 新增模型 Evaluator 或独立服务端证据表：本轮没有明确收益/身份与存储边界，扩大模型调用和迁移风险；留待后续独立切片。
- 以随机事件 ID/去重登记表实现幂等：刷新/丢失登记会重复计证据；采用确定性事件 ID 复用既有账本与迁移。

## 后果与边界

- 获得可默认关闭、可一键回滚的“既有规则证据提案 → 既有本机 Evidence → 既有规则 FSRS/Mastery”主入口闭环；同一提案幂等，不新增模型调用或后端存储。
- **仍不是 V2.5 Phase 1/Phase 4 完成**：没有模型 Evaluator/错因扩展/ASR 置信度/开放题评估、服务端身份与 learner 强绑定、完整 Context Builder、流式、20 条固定教学评测或真实教学验收；Evidence 仍在当前浏览器 localStorage。V1、cards、Realtime 音频/播放、Memory、知识库、歌曲、备份边界未变。
- 详情与测试见 [Phase 1D 说明](../architecture/v2.5-phase1d-tutor-evidence-closure.md)。
