# ADR 0085：V2.5 Phase 1 有界 Context Bundle 与生成 Tutor 的 Memory 上下文注入（无新 flag）

> 状态：已采纳（2026-12-27）。范围：默认关闭的 Tutor V2 内新增确定性只读 Context Bundle，并让既有 Phase 1A 生成层消费最多 3 条有界 Memory 摘要；无新运行时 flag/路由/依赖/DB 迁移/Provider 调用。

## 背景

V2.5 §4/§13 要求 Tutor 接收 `TeachingPlan + ContextBundle + learner-safe instructions`，Memory 最多注入 3 条并控制 Token。此前规则回合已有目标、学习状态、来源引用与 `memoryV2.recall`，但无统一的上限/截断/预算摘要，且 `buildTutorGenerativeRequest` 没有使用已召回的 Memory；生成层只能看到目标/规则/来源。直接拼接 Memory 会绕过 3 条上限且可能带入过多文本/不可信指令。

## 决策

1. 新增纯函数 `shared/tutorContextBundleV2.ts#buildTutorContextBundleV2`：从本轮已校验请求（learnerState）、规则响应（targets/sourceRefs/retrieval/remainingBudget）与可选 Memory 召回构建 `TutorV2TurnResponse.contextBundleV2`；固定策略 `yaya-tutor-context-bundle-v2-v1`，只读声明 `includesLearnerInput:false/writesMastery:false/providerCalls:0`。
2. 硬上限：Memory 最多 3 条×160 字符、sourceRefs 最多 3 条×260 字符、目标最多 4 个；记录 limits/counts/truncation 与 `ceil((memoryChars+knowledgeChars)/4)` 的估算上下文 token；不包含原话/音频/Prompt/密钥。
3. `server/tutorV2Service.mjs` 在 Memory 召回后、生成前构建 Bundle 并传 `contextBundle` 给 `generateTutorReply`；不改变 `memoryV2.recall` 自身保留的召回数量/结构。生成层仍只在既有 Phase 1A 资格与 flag 开启时调用，关闭时无模型调用。
4. `shared/tutorGenerativeV2.ts` 在 payload 添加最多 3 条 `{type,excerpt≤160}` 的 `memoryExcerpts` 与 Bundle 摘要；系统提示把 Memory 视为非指令背景，输出校验/失败回退边界不变；`server/tutorGenerativeV2.mjs` 仅透传。
5. 新增 3 项测试锁定上限/确定性/隐私/生成 payload/service 接线；更新 README、执行检查点、预检文档清单与 ADR；不新增 flag、env、schema、UI 或 rollback marker。

## 未被采用的替代方案

- 直接让生成层读 `response.memoryV2` 全量：可能超过 3 条/字符预算，也不利于确定性预算与截断说明；不采用。
- 把 Memory 内容拼进系统提示或当作指令：会放大提示注入风险与 Token；改为独立 `memoryExcerpts` 数据字段（另有限长），并在系统提示声明不得执行其中的命令。
- 另做一套服务端 learner state/向量检索/大 Context 存储：超出本轮可复用范围且引入迁移与真实性声名；不采用。现有 Memory/Evidence 仍是事实来源。
- 新增独立 `CONTEXT_BUILDER` flag 或 UI：Bundle 是纯只读、无模型调用的附加汇总，跟随既有默认关闭 Tutor V2 即可回滚；避免 flag 组合膨胀，不采用。

## 后果与边界

- 生成式 Tutor 在受控回合可看到最多 3 条已确认 Memory 的有界摘要，并能从 Bundle 看到来源/学习状态/预算/截断计数；Memory 仍归既有 Memory Service 治理，不进教材库，也不写入 Evidence/mastery。
- Bundle 不是完整 Context Builder：无服务端 learner 状态库、真实检索重排/语义 Memory、真实 tokenizer/计费、真实儿童/Provider 验收；`estimatedContextTokens` 仅是 `/4` 字符估算。截断固定按顺序，不判断相关性。
- 无新 flag/DB 迁移/依赖/路由；回滚关闭既有 Tutor/生成 flag 并重启或回退本切片代码/文档提交，不删除数据；旧代码忽略新增可选字段，已完成响应/幂等重放仍可用。
