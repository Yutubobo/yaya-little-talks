# ADR 0084：V2.5 Phase 4 规则优先的模型兜底 Evaluator（默认关闭）

> 状态：已采纳（2026-12-27）。范围：默认关闭的开放题模型复核试点；新增一个运行时 flag `YAYA_TUTOR_EVALUATOR_V2_ENABLED`、一个 Provider Usage 路由，无新 API 路由/DB 迁移/依赖/UI。

## 背景

V2.5 §10 要求规则优先评估、仅开放题/语义等价题在必要时调用模型、低置信返回 uncertain、ASR 不确定不判知识错误。此前规则核心已对 recall/spoken_answer 做字面/分词覆盖判断，但语义等价但字面不匹配的开放题回答会被规则判错，且没有默认关闭、可计量、可回退的模型复核层；同时 Phase 1A 的生成层只改写 teach 文案，不能用于回答评估。

## 决策

1. 新增 `V2_FEATURE_FLAGS.tutorEvaluator = YAYA_TUTOR_EVALUATOR_V2_ENABLED`（默认关闭，须 Tutor V2）；仅 Node 受控 Tutor V2 服务内生效；关闭时零行为变化、不传递 evaluator 回调。
2. 只在 `intent:'answer'`、有 pending、expectedEvidenceType 为 `recall`/`spoken_answer`、规则 outcome 为 incorrect/partial、且非显式低置信 voice_transcript 时，由规则核心调用注入的 evaluator；repeat/choice/已正确/低置信 ASR 等不调用。规则判定仍是默认与最终回退。
3. 共享 `shared/tutorEvaluatorV2.ts` 构造有界当前回合 payload（≤500 字符答案、当前目标、expectedEvidenceType、最多 8 acceptedTerms、ruleOutcome、age/language），严格枚举 JSON（verdict/confidence/feedbackAction/可选 errorType），无自由文本；不传历史/音频/全部概念/Memory。
4. `server/tutorEvaluatorV2.mjs` 单次调用 `TALKER_MODEL`，8s 超时 + AbortSignal，不重试；非法/超时/取消/上游失败回退规则，真实 usage 记 `tutor_v2_evaluator`；不存 prompt/原话。只应用 confidence≥0.7 的结果；correct 只作 `supported:true, independent:false` 的 EvidenceProposal，uncertain 保留 pending/不改 attempts；不直接写 mastery。
5. 响应增加可选 `evaluationV2` 说明；`decision.token.providerCalls` 计入复核调用；策略区分 `uncertain_evaluation/confirm_repeat`；既有 SQLite turnId 幂等重放不再调用模型。
6. 同步预检/回滚 marker、contracts、`.env.example`、README、执行检查点、文档与 ADR；新增 flag 默认关闭与 Provider Usage route 测试，不新开 UI。

## 未被采用的替代方案

- 把所有回答（词汇 repeat、选择、数字）都交模型：破坏规则优先与成本预算，且增加不确定/误判；不采用。
- 模型结论直接写 mastery 或把 correct 当独立掌握：违反不单次判掌握原则；不采用。
- 在 adapter 层做自动重试、更多工具/多模型 Agent：增加成本与延迟，且本轮目标只是一次有界复核；没有重试，失败即回退规则。
- 新增新的课程/评估数据库表或服务端证据账本：超出最小切片且现有 Evidence/FSRS 是事实来源；不采用。

## 后果与边界

- 规则优先语义不被替换：只有窄口径开放题且规则字面未匹配才增加最多 1 次模型调用。默认关闭时兼容性不变；可逐个环境灰度并立即关闭回退。
- 模型质量、提示注入/语义误差和阈值未用真实儿童/人工标注校准；`evaluationV2` 信息不是教学效果证据；20 条规则/工程固定集不是模型质量评测。未做真实 Key live、真实 Provider 账单、真实 ASR、人工标注或 V2.5 Phase 4/V2.5 完成。
- 回滚：设 `YAYA_TUTOR_EVALUATOR_V2_ENABLED=0` 并重启即停；不改既有 Evidence/FSRS/Memory/会话库；没有 schema 迁移；关闭 Tutor flag 回 V1。需要撤销代码时仅回退本切片，不删除历史已完成响应中的可选字段。
