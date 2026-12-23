# ADR 0030：V1.0 C 轻量 Agent 职责登记、统一任务/结果协议与规则运行时

- 状态：Accepted（V1.0 收尾阶段 C，部分完成：统一 runtime 已接入两个规则 Agent 模块；其余四类职责仍为现有 Orchestrator/服务/模型辅导，未伪装成已迁移）
- 日期：2026-12-23
- 基线：`10fe0ff`（B4 记录）
- 相关：[agent-responsibilities.md](../architecture/agent-responsibilities.md)、[agent-contracts.md](../architecture/agent-contracts.md)；V1.0 方案 §2.2/§2.3、阶段 C

## 背景

阶段 A 审计与 V1.0 阶段 C 要求：
- 建 Agent 职责清单，明确哪些是真正独立 Agent，哪些只是服务/函数；
- 统一 AgentTask/AgentResult，补 taskId、attempts、fallback、budget/usage；
- 各 Agent 有超时、预算、失败回退和结果校验；模型不可用时规则模板仍可完成基本流程；
- 知识分析/语音脚本可单独调用、单独测试；评估引 evidenceIds、禁止模型改掌握；
- 增加调用链日志/诊断，但不记不必要儿童敏感数据；
- 不做自由讨论/无限委派/投票/黑板/独立微服务。

C 开始前：`agentContracts.ts` 只有旧 `AgentRun` 元数据（仅 knowledge_analyst/voice_script，`durationMs=0`）；`knowledgeAgents` 两个规则模块可独立调用但未走统一任务协议；`teachingChoice`/`replanChoice` 已有 7s 超时/候选校验/回退 c1，但不在统一协议；Assessment/Learning Analyst 是 B3 的纯规则服务。

## 决策

### 1. 六类职责如实登记（`src/lib/agentRuntime.ts` 的 `AGENT_ROLES`）

- learning_planner：Orchestrator 服务（规则 + 受限模型选候选；`teachingOrchestrator`/`lessonPlan`/`teachingChoice`/`replanChoice`），不是独立 Agent；
- knowledge_analyst：规则模板模块（可独立调用、产出旧 AgentRun）；
- teaching_tutor：实时模型辅导服务 + 课堂状态机，不是独立 AgentRun；
- assessment：B3 规则服务 `buildAssessmentResult`（可独立纯函数调用）；
- learning_analyst：B3 规则服务 `buildLearningReport`（可独立纯函数调用）；
- voice_script：规则模板模块（可独立调用、产出旧 AgentRun）。
- 每项含 `implementation`、`implementationLabel`、`callableModule`、`producesAgentRun`、`usesModel`、`outputSchema`、`modules`、`boundary`、`writesCoreState:false`。
- **六类逻辑职责 ≠ 六个自主 LLM Agent**；当前真正可独立调用、独立的 AgentRun 只有两个规则模块；Assessment/Learning Analyst 是纯函数服务；Planner/Tutor 是现有服务。

### 2. AgentTask / AgentResult 协议

- `AgentTask`：schemaVersion、taskId、role、action、createdAt、inputHash、inputSummary（≤160，仅人类摘要）、evidenceIds（≤120，去重）、sourceRefKeys（≤80）、budgetMs（10–60,000；默认 3000）、maxAttempts（1–3；默认 1）、allowModel（仅 usesModel 非 none 才可为 true；规则角色强制 false）。
- `AgentResult`：schemaVersion、taskId、role、status（ok/fallback/error）、mode（rule/model/hybrid/service）、output、errorCode、errorMessage（≤120；不写日志）、attempts、durationMs、fallbackUsed、validation（validator/ok/errors≤20）、evidenceIds、sourceRefKeys、startedAt/finishedAt。
- 不变量：ok ⇒ 校验通过且 output 非空；fallback ⇒ fallbackUsed=true/mode=rule/校验通过/保留 errorCode；error ⇒ output=null；attempts ≤ maxAttempts；runtime 不写业务状态。
- `executeRuleAgentTaskSync`/`executeAgentTask` 显式把 null/undefined 输出判为 `invalid_output`（不依赖 validator 拒绝 null）；fallback 返回 null/undefined 视为无回退。async fallback 本身**没有独立超时**（应为本地规则/安全回退；不得是慢模型调用），这是已披露边界。
- 旧 `AgentRun` 保持不变（`durationMs=0` 的规则模板约定/既有测试不破坏）；新结果通过 `KnowledgeAgentResult.taskResults` 暴露，旧 `agentRuns` 继续供 UI/测试使用。顺带删除 `validateAgentRun` 中不可达的 `startedAt===''` 检查（前面 ISO 校验已覆盖）。

### 3. 运行时（两种路径）

- **同步规则** `executeRuleAgentTaskSync`：用于无模型、确定性规则模块；执行→测量预算（超预算 `budget_exceeded`）→validator→按 maxAttempts 重试→可选 fallback（校验通过则 fallback/rule/fallbackUsed）→error；无法抢占同步代码，因此规则预算仅事后测量（内置 100ms；实际 0–1ms 量级）。
- **异步/模型** `executeAgentTask`：每次尝试以剩余预算作硬超时（AbortSignal + Promise.race）、校验、最多 3 次尝试；全失败走规则 fallback（校验通过）；错误码 timeout/budget_exhausted/invalid_output/execution_error/fallback_*；不写状态、不调用其它 Agent。
- 本轮的**实际接入**：`runKnowledgeAgents` 成功路径为 knowledge_analyst/voice_script 创建 AgentTask → 同步 runtime → `taskResults`（ok/mode rule/attempts1/validator ok）；runtime 的 execute 内实际调用 `buildKnowledgeAnalysis`/`buildVoiceScripts`（预算/耗时覆盖真实规则生成+二次校验），不是只包预计算对象。旧 AgentRun 不改。
- **未接入**：`teachingChoice`/`replanChoice` 的真实模型选择、实时模型、Assessment/Learning Analyst 纯函数。前者保留既有 7s 超时/candidateId 白名单/服务端重验/回退 c1 与最多 4 个重规划候选；后两者为本地确定性函数（无 I/O、无模型，故无外部超时/回退）；不把它们伪装成已统一 AgentTask。
- 没有统一迁移的职责在职责清单/契约中逐项标注为边界。

### 4. 调用链日志与诊断（隐私最小化）

- 内存 `agentTaskLog`（上限 80；`getAgentTaskLog` 返回副本；`clearAgentTaskLog`）；记录 taskId/role/action/status/mode/attempts/durationMs/fallbackUsed/errorCode/≤20 evidenceIds/sourceRefCount/startedAt。
- **不记录** inputSummary/input/output/errorMessage/儿童原文/转写/模型输出文本；**不写 localStorage**、不参与备份、刷新清空。
- 设置页新增 `aria-label="Agent 职责与任务诊断"`：可展开查看六类职责与实现性质；本会话任务最近 8 条摘要（底层 80 条）；说明不记原文、仅内存。
- 旧的 AgentRun（知识点解析 UI）+ 计划/决策/时间线继续保留；没有跨会话日志/回放。

### 5. 校验与安全边界

- KnowledgeAnalysis → `validateKnowledgeAnalysis(output, graph)`；VoiceScript[] → `validateVoiceScripts(output, analysis)`（≤6 段/索引/来源/长度/schema）。
- 模型候选：`teachingChoice` 服务端重验 + candidateId 白名单 + fallback c1；重规划 `buildReplanTeachingCandidates` 只收注册表 supported/活动类型匹配项。
- Assessment/LearningReport 只读（B3），evidenceIds 原始证据 ID、不写状态；模型不得直接改掌握/证据（所有角色 `writesCoreState:false`；runtime 不写业务状态）。
- 禁止：自由协作/递归/任意工具/自主委派/投票/黑板/独立微服务（本协议没有这些接口）。

## 测试

- 新增 `tests/agentRuntime.test.mjs`（5）：
  1. 六类职责登记诚实（可调用/AgentRun/模型/边界；writesCoreState false）；
  2. AgentTask 规范化（allowModel 强制、预算/尝试数 clamp、证据/来源去重、未知角色抛错）；
  3. 同步运行时（成功/校验失败→fallback/异常重试/预算超过/日志无原文/上限 80/清空）；
  4. 异步运行时（模型任务 ok；首次失败重试；超时；超时→规则回退；非法输出重试→规则回退；日志无原文）；
  5. 知识分析/语音脚本集成（taskResults 2 项、保留旧 AgentRun durationMs=0、日志角色/来源、不含分析/脚本原文）。
- `tests/knowledgeAgents.test.mjs` 既有回归通过；**确定性断言调整**：同一 nowMs 的分析/脚本/AgentRun 仍 deepEqual；`taskResults` 的 wall-clock `startedAt/finishedAt/durationMs` 不属确定性输出，测试剥离后比较 role/taskId/status/mode/output/attempts/fallback/validation/evidenceIds/sourceRefKeys（复核指出的时序 flake 修复）。`tests/knowledgeAnalysis.spec.ts` 增加「Agent 职责与任务诊断」可见性与六类职责/任务摘要断言，仍断言无 agent/analysis localStorage 写入。
- 本轮当前结果：Node **485**、UI **123**（干净全量 4.1m）、build **745.77KB**（`index-Me7wNE27.js` 745,769B）；CI [run 61](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51218065941) success（`0c6feec`）。

## 边界/残余（未做，不夸大）

- 只把 knowledge_analyst/voice_script 接入统一 AgentTask/AgentResult（**后续 ADR 0037 把 assessment / learning_analyst 两个规则服务也接入，ADR 0038 把 learning_planner 的受限模型候选选择也包装为 hybrid 任务**）；teaching_tutor 的实时模型仍是既有服务，未改成统一任务日志；这是刻意避免大规模改教学状态机的安全边界。
- 没有真实 LLM 生成知识分析/语音脚本；没有真实模型评估/发音评分/儿童校准；无跨会话 Agent 日志/回放/可视化调用链。
- 统一 runtime 异步路径只由测试假执行器覆盖；真实超时/重试仍以现有服务为准；`durationMs` 为运行时测量（规则任务与旧 AgentRun 的 0ms 不同）。
- `AgentRun` 未增加 taskId/attempts/fallback/usage 字段（新字段在 AgentTask/AgentResult）；两套记录并存是兼容策略，消费方需按上下文区分。
- 未做 prompt 注入红队/模型输出内容安全评估（除既有 Schema 校验）；未做真实百炼/真机验收（D）；安全隐私（E）与发布文档（F）仍待。
- 任务日志不持久化；刷新后丢失是设计（避免日志里长期保存诊断信息）；若未来需要持久化需重新评估脱敏/备份/清空。
- 诊断日志在 SettingsSheet `useMemo` 渲染中由 `runKnowledgeAgents` 写入；React StrictMode/重渲染可能产生重复记录（诊断计数偏大，不是数据/安全错误）；未做去重/节流。UI 副标题当时明确“只有 Knowledge Analyst / Voice Script 接入统一 runtime；Assessment/Learning Analyst 为可独立调用的纯函数服务”（**后续 ADR 0037 改为四个规则模块/服务已接入**）。
- 任务 `durationMs` 为 wall-clock 实测，不是确定性字段；`taskResults` 的 `taskId` 含 inputHash+nowMs（调用方 nowMs），同 nowMs 稳定；旧 `AgentRun` 仍 0ms。
- `attempts` 按“进入循环的尝试轮次”计数：若剩余预算在下一轮执行前耗尽，可能比实际 `execute` 调用次数多 1（sync/async 相同；不影响 status/errorCode/隐私）；`runKnowledgeAgents` 仍先预计算一份 analysis/scripts 供旧 AgentRun/校验，runtime execute 内再生成一份做预算/校验；极端超大自定义课程若 runtime 预算/校验失败，`taskResults` 可 error 而函数仍返回预计算数据（正常规则 0–1ms 不触发）。

## 回滚

- 删除 `src/lib/agentRuntime.ts`、`tests/agentRuntime.test.mjs`、两份 `docs/architecture/*`、本 ADR；还原 `knowledgeAgents.ts` 的导入/`taskResults`/任务包装、`SettingsSheet.tsx` 诊断区、`styles.css`、`knowledgeAnalysis.spec.ts`、`agentContracts.ts` 的 dead-check 删除与 docs 计数。
- 旧 AgentRun/知识分析/语音脚本行为保持兼容；回滚无需迁移存储（本轮不新增持久化键，日志仅内存）。
