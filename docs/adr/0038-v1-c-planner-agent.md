# ADR 0038：V1.0 C 残余——Learning Planner 受限模型候选选择接入统一 AgentTask/AgentResult

- 状态：Accepted（`/api/teaching/choose` 的候选选择包装为 `learning_planner` hybrid 任务；Teaching Tutor 实时模型仍未迁移）
- 日期：2026-12-23
- 基线：`04276d2`（ADR 0037 CI run 84 success）
- 相关：ADR 0030（C 统一 runtime）、ADR 0037（Assessment/Learning Analyst 接入）、`docs/architecture/agent-responsibilities.md`

## 背景

ADR 0030/0037 之后，统一 `AgentTask`/`AgentResult` 已接 Knowledge Analyst、Voice Script、Assessment、Learning Analyst 四个**规则**模块/服务；Learning Planner 的 `/api/teaching/choose` 仍是既有模型服务（规则先产生合法候选 → 模型只能从 candidateId 白名单选 → 服务端重验 → 7s 超时/失败回退 c1）。本轮把这条受约束模型选择包装成统一任务协议/日志/结果，**不改服务端、不改 prompt、不改候选生成和回退语义**；Teaching Tutor 实时模型仍是最后一项未迁移服务。

## 决策

### 1. `teachingChoice.ts` 仅做两项小扩展

- `ChooseTeachingDecisionOptions` 新增可选 `signal?: AbortSignal`：与内部 7s `AbortController` 共同生效（外部已 abort 立即中止；监听在 `finally` 移除）。
- 导出 `fallbackTeachingChoice(candidates, reason)`（原私有 `fallbackOutcome`）：仍取规则首选 `candidates[0].decision`、`mode:'fallback'`、`candidateIds` 全量；行为不变。

### 2. 新模块 `src/lib/plannerAgent.ts`

- `runPlannerTeachingChoice(options: ChooseTeachingDecisionOptions)`：
  - `createAgentTask({ role:'learning_planner', action:'choose_teaching_decision', inputSummary:'teaching_choice candidates=N ageMonths=A', sourceRefKeys: candidateIds.map(id=>'teaching-candidate:'+id), budgetMs: clamp(timeoutMs+500, 1000..60000), maxAttempts:1, allowModel:true })`；
  - `executeAgentTask` → `execute` 调既有 `chooseTeachingDecision({...input, timeoutMs: min(timeoutMs, budgetMs-100), signal: context.signal})`；`mode:'hybrid'`；`maxAttempts:1` 保留“一次请求”语义，不额外重试模型；
  - `validateTeachingChoiceOutcome`：selection.mode ∈ model/rule-only/fallback；candidateIds 与规则候选完全一致；chosenCandidateId 在白名单；`decision` 必须就是所选候选的 decision 对象（防模型/网络返回换动作/越权）；
  - runtime `fallback` = `fallbackTeachingChoice(candidates,'agent_task_failed')`（同样校验）；runtime 级失败时 `status:'fallback'`、`mode:'rule'`、`fallbackUsed:true`、errorCode 保留；
  - 返回 `{ outcome, taskResult, task }`；若 runtime 未产出（极端）则 `outcome=fallbackTeachingChoice(...,'agent_task_error')`，taskResult 保持 error 不粉饰。
- 成功（含内部 7s 超时/网络/非法响应回退 c1）：`taskResult.status:'ok'`、`mode:'hybrid'`、`fallbackUsed:false`；真实回退原因仍在 `outcome.selection.fallbackReason`（timeout/network_error/invalid_choice_response/http_*）。这是“任务成功产出受约束选择结果”，不是 runtime fallback；不宣称 `fallbackUsed` 覆盖内部 c1 回退。
- 日志只记 role/action/status/mode/attempts/duration/evidenceIds(空)/sourceRefCount 摘要；**不记录** candidate prompt 全文/模型输出/儿童原文；仅内存 ≤80 条、刷新清空，无新存储键。

### 3. 调用方接入

- `App.tsx` `chooseDecisionFor`：候选≤1 → rule-only、未配置 → not_configured 短路保持原样（不建模型任务）；真正调用 `/api/teaching/choose` 的分支改走 `(await runPlannerTeachingChoice({...})).outcome`。
- `replanChoice.ts` `chooseReplanStrategy`：候选≤1/未配置/缺课程上下文短路保持原样；重规划模型候选选择改走 `runPlannerTeachingChoice(...).outcome`（因此重规划也进入任务日志）。
- 服务端 `functions/handler.mjs`、`shared/teachingChoice.mjs`、Netlify/Cloudflare 路由均未改；`candidateId` 白名单/服务端重验/promptVersion/model/回退文案保持。

### 4. 测试

新增 `tests/plannerAgent.test.mjs` 5 项：
1. 模型选 c2：请求候选白名单发送、无 children 字段；outcome 决策=所选；task role/action/allowModel；taskResult ok/hybrid/attempts1/验证通过；日志仅 learning_planner、无 inputSummary/output。
2. 网络失败 → fallback c1/network_error；非法候选 → fallback/invalid_choice_response；taskResult 仍 ok/hybrid/fallbackUsed false；预算 5500（timeout 5000）与来源键。
3. `validateTeachingChoiceOutcome` 拒绝错配 decision、缩短 candidateIds、非法 mode、null；规则 fallback 通过。
4. **内部 30ms 超时**：fetch 收到 AbortSignal 中止、快速回退 timeout c1；taskResult ok/验证通过（不是 7s 用例）。
5. **runtime 级硬超时**：fetch 忽略 abort 永不返回、timeoutMs 30 → 约 1s 预算后 `status:'fallback'`/`mode:'rule'`/`fallbackUsed:true`/errorCode timeout，selection 回退 `agent_task_failed` c1；日志 status fallback。这是上次复核指出缺失的分支。

既有 `teachingChoice.test`、`replanChoice.test`、`teachingOrchestrator.test` 等 Node 用例通过；定向 UI `teachingOrchestrator.spec` + `decisionOutcome.spec` **16 pass**（含重规划 c2、非法/失败回退 c1）；全量 Playwright **147 pass（5.3m）**；Node **502**；build **759.83KB**（`index-3seLqEhr.js` 759,829B）。**偶发记录**：全量首跑 1 例 `v1StartupInteraction` config 超时用例失败，单跑 pass、重跑全量 147 pass；未改该用例，记为加载时序偶发待 CI 观察。`AGENT_ROLES.learning_planner.callableModule` 改为 `true`（仅指候选选择 wrapper 可独立调用；完整规划编排仍是 Orchestrator 服务），`agentRuntime.test` 期望同步。独立复核：verifier35 首轮指出架构正文/角色 `callableModule`/README 口径、runtime fallback 缺测试与 signal 覆盖问题，已修并补第 5 项测试；终核“可提交（无阻断）”；代码 `aeaf244` / CI [run 85](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51334322459) success（全量 147 pass）。

## 边界（不夸大）

- **仍未迁移** Teaching Tutor 实时模型（`/api/realtime/*` 与课堂状态机；需 workspace/真实设备验收）；不宣称六类全部统一。
- `AgentResult.mode:'hybrid'` 表示“规则候选+受限模型选择+内部规则回退”整体；内部回退（timeout/network/非法响应）时 status 仍 ok、fallbackUsed false；只有 runtime 级失败才 fallback/fallbackUsed=true。两者语义分开，文档/测试如实反映。
- `runPlannerTeachingChoice` 的 fallback 也复用 `fallbackTeachingChoice`（确定性 c1），不是独立恢复源；`execute` 内部 `chooseTeachingDecision` 已 capturing 错误并返回 fallback，runtime fallback 仅在预算硬超时/校验失败等时触发。
- 任务日志在用户选择路径追加（学习/重规划动作），多次操作可把旧任务挤出最近 8 条展示（仍保留在 80 条环形日志）；无跨会话回放/用量成本统计。
- 默认 7s 超时+500ms 预算余量；runtime 硬超时可能先于内部请求返回并 abort，结果均回退 c1；不新增请求重试/请求幂等键/取消按钮。`teachingChoice.chooseTeachingDecision` 支持可选 `signal`（供直接调用/内部），但 `runPlannerTeachingChoice` 的 options 用 `Omit<...,'signal'>` 并只用 runtime 的 `context.signal`，不对外暴露取消 UI/不合并调用方 signal，避免误读。
- `AGENT_ROLES` 的 `learning_planner.callableModule=true` 仅指 `plannerAgent.ts` 候选选择 wrapper 可独立调用/测试；完整规划编排仍是 Orchestrator 服务，不宣称 Planner 全量变成独立 Agent。
- 不是真实模型验收：本轮模型响应为本地 stub；真实 `/api/teaching/choose` 已由 2026-12-23 探针（5 链路之一）验证，但真实浏览器完整流程/真机/HTTPS 仍未验收。**V1.0 仍是未通过发布门禁的 RC。**

## 回滚

删除 `plannerAgent.ts` 与 `tests/plannerAgent.test.mjs`；App/replanChoice 改回直接 `chooseTeachingDecision`；还原 `teachingChoice.ts` 的 `signal`/导出名与文档；无服务端/存储/接口变化。
