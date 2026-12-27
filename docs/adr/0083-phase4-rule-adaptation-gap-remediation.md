# ADR 0083：V2.5 Phase 4 规则缺口修复与可解释自适应（无新运行时 flag）

> 状态：已采纳（2026-12-27）。范围：V2.5 Phase 4 方向的规则 Evaluator/教学动作修复；无新开关、路由、数据库迁移、依赖或 Provider 调用。

## 背景

[ADR 0082](0082-phase4-fixed-rule-engineering-evaluation-baseline.md) 的固定 20 条规则/工程评测暴露了 6 个真实行为缺口：T08 拒学被当作答错、T04 第二次错后只会暂停而不是拆步/降难、T06 已掌握仍重复示范、T02 丢失 ASR 置信度且没有慢速提示、T01 生词示范无显式拆分、T10 无合法音频仍进入 `sing` 模板。既有单测把其中一些旧行为（如两错即暂停、歌曲进入 sing）锁定为期望，需要随 V2.5 目标一起修正。

## 决策

1. **在既有默认关闭的 Tutor V2 规则核心内修复行为**，不新增 feature flag；所有改动只在 `YAYA_TUTOR_V2_ENABLED` 开启的受控 `/api/teaching/turn` 或既有主入口灰度生效，V1 `/api/talk` 与默认路径保持。
2. **拒学/情绪不是作答**：在 pending 的 answer 路径之前识别明确拒学短语，返回 `intent:'chat'`、`action:'encourage'`、`strategyId:'chat-refusal-pause'`，清空 pending，`phase:'complete'`，零证据、零检索、零模型。`不知道/不会` 仍按正常 unfinished answer 评估。
3. **连续错误继续教而不是结束**：首次未匹配仍 hint；第二次及以后保留同一目标，用确定性的小块（word 拼块、sentence 前短语、其他更短提示）更新既有 pending 的 acceptedTerms 并仍只写 incorrect attempt；下一轮若说出被接受的小块，记 `correct` 且 `supported:true / independent:false`。既有 Phase 5 执行层 `gentle_pause` 是单独默认关闭的保守覆盖路径，只在三层开关同开时生效。
4. **已掌握才推进，且只推进到更强证据**：当 `likely_mastered`、`masteryEstimate >= 0.85` 且未到期时，difficulty 提升为 `challenge`，优先选择 Context 中下一个未掌握概念并以 `action:'ask'` + 新 pending + 新目标 exposure 提案推进；没有下一目标则用澄清询问想学什么。低于阈值或到期/needs_review 仍走既有支架/复习，不改 mastery。
5. **ASR 不确定表达为 uncertain 且不落账**：`validateTutorV2Request` 保留可选 `input.confidence`（有限 0–1；否则 `input.confidence_invalid`）。`voice_transcript` 低置信（`<0.5`）时本轮 `outcome:'uncertain'`，保持 pending、不增 attempts、请孩子再说一次；`applyTutorEvidenceProposal` 以 `uncertain_not_recorded` 拒绝落账，closure/UI 映射同一原因。策略只读标签为 `uncertain_transcript/confirm_repeat`。没有真实 ASR 置信度来源时不伪造该字段。
6. **文本脚手架诚实标注为文本**：word 示范给出清晰的小块拼读；slow/pronounce 线索给慢速分部分的文字提示并标明不是音频或发音评分。歌曲无真实可播放音频时不再进入 `sing`，改为诚实说明并提供节奏/韵律的轻互动；既有 `songSuggestion` 只能作为 `audioPlayback:false` 的只读元数据附在 chat 歌曲请求上，不能当播放。
7. **测试与基线同步**：新增规则缺口测试，更新被新目标取代的旧断言，不弱化其他保护（提示后不独立、单次正确不掌握、证据幂等、无网络）；固定集由 14/20→20/20、strict 退出 1→0，同时保留“非真实教学验收”的显式限制。

## 未被采用的替代方案

- 直接把评测期望改为现状/删掉失败样例：不能暴露缺口，也不符合固定集的可重复回归目标；不采用。
- 为每个规则修复各加一个 flag：会让默认关闭的规则核心出现不可控组合与回滚矩阵膨胀；这些是对既有 V2 规则的行为修复，受既有 tutor flag 与 V1 路径隔离，不采用。需要完全回退时回退代码提交并关闭 tutor flag。
- 用 LLM 做 ASR 确认/掌握判断/连续错误决策：增加每轮成本与不确定性，且真实教学验收未就绪；本轮保持规则优先、零模型调用；模型 Evaluator 留待独立的默认关闭切片。
- 把 `masteryEstimate` 低阈值的 `likely_mastered` 也直接推进/给歌曲元数据当播放：可能过早跳过或虚假宣称媒体能力；不采用（保守阈值与音频门控）。

## 后果与边界

- 固定规则/工程场景 39/39 checks 通过只代表合成场景的局部断言；**不**代表真实教学动作准确率 ≥85%、真实教材引用、真实 ASR/发音、人工评测或 V2.5 验收。拼词、拒学短语、掌握阈值均是保守启发式，需真实数据校准。
- 新增 `uncertain` outcome 属于响应合约扩展，不改变 JSON 响应顶层结构；客户端证据适配和 UI 已知该 outcome，不产生学习证据。当前 Realtime 客户端不提供 confidence，所以真实语音默认仍走原评估路径（缺失 confidence 不会被当作低置信）。
- 歌曲请求不再进入 `sing`；旧歌曲元数据/UI 面板仍可用但只读，不代表播放/跟唱。V1、Realtime 播放、Knowledge/Memory、Evidence/FSRS 派生、备份边界未改；完整 Context Builder、模型 Evaluator、真实账号/家庭强权限、RAG/Vault 真实评测与 Phase 2/3/5/6 其余项仍未完成。
- 回滚：关闭既有 `YAYA_TUTOR_V2_ENABLED` 并重启即整体回 V1；如需保留 Tutor 但撤销本轮行为，回退本切片代码/测试/文档提交即可，无数据删除或迁移。
