# ADR 0037：V1.0 C 残余——Assessment / Learning Analyst 接入统一 AgentTask/AgentResult

- 状态：Accepted（规则评估与规则学习报告接入统一任务协议；Learning Planner 模型候选选择、Teaching Tutor 实时模型仍未迁移）
- 日期：2026-12-23
- 基线：`4ece70f`（ADR 0036 引导→自由确认文档 CI run 82 success）
- 相关：ADR 0030（C 统一 runtime）、`docs/architecture/agent-responsibilities.md`、`docs/architecture/agent-contracts.md`

## 背景

ADR 0030 之后，统一 `AgentTask`/`AgentResult` 只接了 Knowledge Analyst 与 Voice Script（均为规则模板）；B3 的 Assessment / Learning Analyst 是纯规则函数，Settings 诊断只能看到“纯函数服务”。C 一直把这列为诚实边界。本轮把这两个**纯确定性规则服务**也包进统一任务协议，**不改变任何评估/报告输出**，也不把它们伪造成 LLM Agent。

## 决策

### 1. 新模块 `src/lib/analystAgents.ts`

- `runAssessmentAnalyst({ledger, now?, conceptLabels?})`：
  - `createAgentTask({ role:'assessment', action:'build_assessment_result', inputSummary:'assessment ledgerEvents=N', evidenceIds: ledger.events.slice(-120).id, sourceRefKeys:['evidence-ledger:local','policy:yaya-learning-policy-v1'], budgetMs:1000, maxAttempts:1, allowModel:false })`；
  - `executeRuleAgentTaskSync`：execute+fallback 都是既有 `buildAssessmentResult(ledger, now, conceptLabels)`；`validateAssessmentResult` 校验 schemaVersion/version/generatedAt/concepts/counts/evidenceIds/caveats；
  - 返回 `{ assessment, taskResult }`（taskResult output 与纯函数 `deepEqual`）。
- `runLearningAnalyst(input: LearningReportInput)`：
  - 先 `runAssessmentAnalyst`（assessment 任务）；再创建 `role:'learning_analyst', action:'build_learning_report'` 任务，`inputSummary:'learning_report ledgerEvents=N sessions=N windowDays=W'`，`sourceRefKeys: [...analystSources,'lesson-plan:next']`，`budgetMs:2000`；
  - execute+fallback 为既有 `buildLearningReport(input)`；`validateLearningReport` 校验 schemaVersion/version/generatedAt/period/assessment/weakPoints/reviews/nextSteps/evidenceIds/caveats；
  - 返回 `{ report, assessment, taskResults:[assessmentResult, reportResult] }`；**不新增持久化、不写证据/掌握、不调用模型**。
- 输入/输出类型、纯函数本体不改；`learningReport.test` 等既有断言保持。

### 2. App 接入

- `App.tsx` 的 `learningReport` `useMemo` 从直接 `buildLearningReport({...})` 改为 `runLearningAnalyst({...}).report`（同一依赖数组、同一 `now/windowDays`）。
- 因此报告产生时会在内存任务日志追加 `assessment` / `learning_analyst` 两条规则任务摘要（Settings「Agent 职责与任务诊断」的最近 8 条；知识解析等后续任务多时会把它们挤出最近 8 条，但仍在 80 条环形日志中）。
- `SettingsSheet` 诊断说明更新为“Knowledge Analyst / Voice Script / Assessment / Learning Analyst 已接入统一任务运行时（规则、无模型）；Learning Planner / Teaching Tutor 仍是既有 Orchestrator/实时辅导服务”。
- `AGENT_ROLES` 中 `assessment` / `learning_analyst` 的 `implementationLabel` 与 `modules` 更新为已接入 + `analystAgents.ts`；`implementation`、`callableModule`、`producesAgentRun`（旧 AgentRun，仅两个模板）保持不变。六类职责仍是逻辑职责，不虚构自由协作/独立进程。

### 3. 测试

- 新增 `tests/analystAgents.test.mjs` **4** 项：
  1. Assessment：结果与 `buildAssessmentResult` `deepEqual`、账本只读；`taskResult` role/status/mode/attempts/fallback/validator/evidenceIds/sources；日志只有 assessment 一条、无 `inputSummary`/`output`、无儿童原文；`validateAssessmentResult` 通过/拒绝坏 schema。
  2. Learning Analyst：report 与 `buildLearningReport` `deepEqual`、assessment 一致、账本只读；`taskResults` 角色顺序 `assessment → learning_analyst`，均 ok/rule/attempts1/validation ok；日志摘要无报告全文/`Apple`/output；`validateLearningReport` 通过/拒绝坏 schema。
  3. 空账本仍走统一任务并保持既有空态；重复调用结果一致、日志依次追加四条。
- 既有 `agentRuntime.test`（六职责/A级协议）、`knowledgeAgents.test`、`learningReport.test`、`v1LearningReport.spec`、`v1LearningLoop.spec`、`knowledgeAnalysis.spec` 全部通过；**Node 497**（493+4）、Playwright **147**、build **756.22KB**（`index-DHw4GDnO.js` 756,219B）。
- 独立复核：verifier35 发现不传 `now` 时 assessment 与 report.assessment 可能相差数毫秒、当前文档仍有“评估迁移未完成”旧口径；已修（report input 固定同一 now、补第 4 项 no-now 测试；清理口径）；终核“可提交（无阻断）”；代码 `d9656ad` / CI [run 83](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51322751489) success。Node 计数 **497**（`analystAgents.test` 4）。

## 边界（不夸大）

- **仍不是 LLM 评估/发音评分/真实儿童校准**：两个模块是确定性规则派生；本轮只补任务协议/校验/日志，不改变规则阈值或报告语义。
- **未迁移**：Learning Planner 的 `/api/teaching/choose` 受约束模型选择当时仍在既有服务（**后续 ADR 0038 已包装为 learning_planner hybrid 任务**）；Teaching Tutor 实时模型仍未迁移（有各自超时/回退/校验，非 AgentTask）；不宣称全部六类已统一。
- **useMemo 副作用**：报告任务在 React 渲染期执行；StrictMode/重渲染可能追加重复日志（既有知识诊断同问题），日志仅内存并截断 80 条；不影响报告输出。
- **report 内部仍会重算 assessment**：App 的 report 来自 `buildLearningReport` 内部重新执行的 `buildAssessmentResult`；独立 assessment 任务的 `output` 被执行/校验/返回，但不是 `report.assessment` 的直接数据来源（两者输出一致、共享同一次 `now`；不传 `now` 时由 `runLearningAnalyst` 固定并传入 report，避免二次取时）。这是“包装+校验+任务结果/日志”，不是重构报告计算；两次计算的重复成本为本地毫秒级。
- **execute/fallback 同一纯函数**：两个 analyst 的 fallback 只是重复同一确定性逻辑，不能提供独立恢复；作为统一协议封装可接受，不宣称真正独立降级路径。校验以顶层 Schema/类型为主（不深检 counts/period 内部每字段）。
- 归档 `AgentRun`（旧）仍只给 Knowledge Analyst / Voice Script；Assessment/Learning Analyst 产出的是 AgentResult，不补造旧 AgentRun。
- `sourceRefKeys` 是通用规则来源标签（含 `lesson-plan:next`），不是逐条证据到来源的精确映射；evidenceIds 取账本最近 120 条原始 ID；报告窗口/汇总逻辑未变。
- 两次 `buildAssessmentResult`（单独 assessment 任务 + buildLearningReport 内部）计算重复，成本本地毫秒级；没有持久化 AgentRun、跨会话回放或真实成本/用量统计。
- 真实模型/真机/HTTPS/平台限流/法务仍未验收；**V1.0 仍是未通过发布门禁的 RC**。

## 回滚

- 删除 `src/lib/analystAgents.ts` 与 `tests/analystAgents.test.mjs`；App `learningReport` 恢复直接调用 `buildLearningReport`；还原 `agentRuntime.ts` 描述/模块、`SettingsSheet` 诊断说明与文档计数。无存储/接口/报告输出变化。
