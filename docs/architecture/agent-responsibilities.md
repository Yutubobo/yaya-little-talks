# Yaya Little Talks V1.0 Agent 职责清单（阶段 C 审计）

- 日期：2026-12-23；基线：`10fe0ff`（V1.0 B4 记录）+ 本轮 C 工作树
- 依据：V1.0《单设备收尾与轻量多 Agent 实施方案》§2.2/§2.3、阶段 C
- 对应实现：`src/lib/agentRuntime.ts`、`src/lib/agentContracts.ts`、`src/lib/knowledgeAgents.ts`、`src/lib/analystAgents.ts`、`src/lib/plannerAgent.ts`、`src/lib/teachingOrchestrator.ts`、`src/lib/learningReport.ts`
- 相关 ADR：[0030](../adr/0030-v1-c-agent-runtime.md)、[0037](../adr/0037-v1-c-analyst-agents.md)、[0038](../adr/0038-v1-c-planner-agent.md)

> 更新（2026-12-23，ADR 0037/0038）：**Assessment / Learning Analyst** 两个确定性规则服务已接入统一 `AgentTask`/`AgentResult`（`analystAgents.ts`）；**Learning Planner 的受限模型候选选择**也已包装为 hybrid 任务（`plannerAgent.ts`；模型仍只从规则候选白名单选，服务端重验/7s/c1 回退不变）。现统一 runtime 有 4 个规则模块/服务 + Planner 受限模型选择 + **Teaching Tutor chat 自由对话回合（ADR 0048，`tutorAgent.ts`）**接入；**仍只有实时 WebRTC 传输/播放、课堂状态机与 cards 模式未包进 AgentTask**。下文“只有 Knowledge Analyst / Voice Script 接入”为 ADR 0030 当时状态。

> 结论先行：**仓库里没有“六个自主 LLM Agent 自由协作”。** 有六个**逻辑职责**：可独立调用、独立校验的模块/服务有 **Knowledge Analyst / Voice Script**（规则模板，旧 AgentRun 兼容）、**Assessment / Learning Analyst**（规则评估/报告，ADR 0037）以及 **Learning Planner 受限模型候选选择 wrapper**（`plannerAgent.ts`，ADR 0038；完整规划编排仍是 Orchestrator 服务）；Teaching Tutor 是实时模型服务 + 课堂状态机。没有为了名称一致把它们包装成独立进程或虚构 Agent 数量。

## 1. 阶段 C 开始前的实际代码（审计）

| 模块 | 实际做什么 | 当时缺少什么 |
|---|---|---|
| `agentContracts.ts` | `AgentRun`、两个 prompt version、`buildAgentRun`/`validateAgentRun`；用于知识点解析 UI 展示 | 只有 `AgentRun` 元数据；没有 `AgentTask`/`AgentResult`；无 taskId、attempts、fallback、budget、usage；`startedAt===''` 校验不可达；仅两角色 |
| `knowledgeAgents.ts` | Knowledge Analyst 规则模板 → Voice Script 规则模板；`runKnowledgeAgents` 返回分析/脚本/AgentRun | 可独立调用且只读；但只产出旧 `AgentRun`，未经过统一任务/预算/回退协议 |
| `teachingOrchestrator.ts` + `lessonPlan.ts` | 规则决定 `TeachingDecision`/`LessonPlan`；候选生成 | 不是独立 Agent；没有统一 AgentTask 日志；规则为主，模型只选合法候选 |
| `teachingChoice.ts` + `replanChoice.ts` | `/api/teaching/choose` 受约束选候选：7s 超时、服务端重验、非法/超时回退 c1；重规划最多 4 候选 | 有超时/回退/校验，但不在统一 Agent 协议中；无 attempts/使用量记录 |
| `useRealtimeTutor.ts` + 导学/绘本/点图组件 | 实时模型对话（服务端代理）、真实语音/视觉、课堂交互与证据回调 | 是模型辅导服务 + 状态机，不是独立 AgentRun；无统一任务日志；用既有连接超时/错误提示 |
| `learningReport.ts`（B3） | `buildAssessmentResult`/`buildLearningReport`：纯规则评估、阶段报告、薄弱点、复习、下一步 | Assessment/Learning Analyst 是纯派生服务；无 AgentRun，未纳入统一诊断 |
| `sessionReplan.ts` / `teachingStrategies.ts` | 规则重规划建议/策略注册 | 确定性服务；不是 LLM Agent |

## 2. 六类职责如实登记（`AGENT_ROLES`）

| 逻辑职责 | 当前实现归属 | 实现性质 | 可独立调用模块 | 产出 AgentRun | 模型 | 主要输出 | 核心边界 |
|---|---|---|---|---|---|---|---|
| 学习规划 Agent | `teachingOrchestrator.ts`、`lessonPlan.ts`、`teachingChoice.ts`、`replanChoice.ts`、`plannerAgent.ts` | Orchestrator 服务（候选选择 wrapper 可独立调用） | **是**（wrapper；完整编排仍服务） | 否 | 仅约束候选选择 | `TeachingDecision` / `LessonPlan` | 规则先出合法候选；模型只能选候选且服务端重验；`plannerAgent` 的 hybrid 任务保留 7s/白名单/c1 回退；不改掌握 |
| 知识点分析 Agent | `knowledgeAgents.ts` `buildKnowledgeAnalysis` / `runKnowledgeAgents` | 规则模板模块 | **是** | **是** | 无 | `KnowledgeAnalysis` | 只读概念图/来源；confidence 是来源完整度，不是儿童掌握概率 |
| 教学辅导 Agent（逻辑职责） | `useRealtimeTutor.ts`、`GuidedLesson.tsx`、`GuidedBookReader.tsx`、`ListenAndPoint.tsx`、`/api/realtime/*` | 模型辅导服务 + 状态机 | 否 | 否 | 实时模型 | 课堂交互/`TeachingAction`（经状态机） | 动作经课堂状态机；证据/outcome 由规则与用户操作回写；不直接写掌握 |
| 考核评估 Agent（逻辑职责） | `learningReport.ts` `buildAssessmentResult` | 规则评估服务 | **是**（纯函数） | 否 | 无 | `AssessmentResult` | 只从 KnowledgeState/证据派生；不写事件/状态；无模型评分/发音评分；证据不足不判定掌握 |
| 学习分析 Agent（逻辑职责） | `learningReport.ts` `buildLearningReport` | 规则报告服务 | **是**（纯函数） | 否 | 无 | `LearningReport` | 只读证据/sessions/计划/目标；不改原始事件；不贴证据不足的标签 |
| 语音脚本 Agent | `knowledgeAgents.ts` `buildVoiceScripts` / `runKnowledgeAgents` | 规则模板模块 | **是** | **是** | 无 | `VoiceScript[]`（≤6 段） | 只把分析拆成可读分段；不决定教学/掌握、不改来源 |

**“可独立调用：是”只表示可作为函数单独调用/测试（纯函数或模块），不表示它们是独立进程或自主 LLM Agent。**

## 3. 调用与协作方式（实际）

1. 页面/Orchestrator 收集最小上下文（课程、当前目标/活动、规则派生的证据状态）；
2. 规则先决定合法动作/候选或由家长显式选择入口；
3. 需要模型时只调用受控服务（`/api/teaching/choose`、实时通道、识图、TTS）；模型输出经 Schema/白名单/服务端重验；
4. 规则模块（Knowledge Analyst → Voice Script）只读概念图并生成分析/脚本，结果经 `validateKnowledgeAnalysis`/`validateVoiceScripts` 校验；
5. App/状态机是唯一执行者：只有既有的 evidence/outcome/classroom 写入函数能改状态；Agent 与服务不直接写掌握/证据；
6. 失败回退：规则/安全输出（c1、规则模板、设备 TTS/错误提示），不编造成功。

**明确不做**：Agent 自由讨论/辩论、无限委派/递归、自主创建工具、多轮反思到满意、投票/仲裁/黑板、每 Agent 独立微服务。`agentRuntime.ts` 没有调用其它 Agent 的 API。

## 4. 六类职责的预算/超时/重试/回退/校验（现状）

| 职责 | 预算/超时 | 重试 | 回退 | 校验 |
|---|---|---|---|---|
| Learning Planner（教学候选选择） | `TEACHING_CHOICE_TIMEOUT_MS=7000`（`teachingChoice.ts`）；调用方按剩余时长/可用候选约束 | 不自动重试（下一步重新评估） | 超时/网络/非法选择 → 规则 c1/`fallback` | 候选只来自规则；服务端重验；返回 candidateId 必须在候选内 |
| Learning Planner（重规划） | 复用 `chooseTeachingDecision`，最多 4 候选；`sessionReplan` 规则给出候选 | 同上 | 同上 + 规则策略 | `buildReplanTeachingCandidates` 只收 supported/活动类型匹配/策略注册表项 |
| Knowledge Analyst | `agentRuntime` 任务预算 100ms（execute 内实际 build+二次校验；同步执行后实测；超预算记 `budget_exceeded`） | `maxAttempts=1`（确定性规则无意义重试） | 无模型回退；失败返回明确错误，不伪造分析 | `validateKnowledgeAnalysis(output, graph)`；null/输出不符 → error |
| Teaching Tutor（实时/辅导） | **chat 自由对话回合**：`tutorAgent.ts` `teaching_tutor` AgentTask（25s/y1 次/校验/安全回退/内存日志）；实时连接/播放/cards 仍是既有服务超时与错误提示 | chat 回合失败/超时走安全回退并 dispatch talkFailed；无自动无限重试；实时连接由用户重试 | 通用安全回退 `Tell me more!`/“再多说一点吧！”；规则模板/设备 TTS/失败提示；不假装已生成 | 输出经 validator + 状态机/证据回调校验；任务日志不含孩子原话；不直接改掌握 |
| Assessment | 纯本地同步；无 I/O/模型；不设外部预算 | 无 | 无（确定性；异常输入由调用方/报告空态处理） | `learningReport.test`、UI 报告测试；输出仅含既有状态与原始 evidenceIds |
| Learning Analyst | 纯本地同步；无 I/O/模型 | 无 | 无（确定性派生；无证据空态） | `learningReport.test`、`v1LearningReport.spec`、`v1LearningLoop.spec` |
| Voice Script | `agentRuntime` 任务预算 100ms（execute 内实际 build+二次校验；同步执行后实测；超预算 `budget_exceeded`） | `maxAttempts=1` | 无模型回退；失败返回明确错误 | `validateVoiceScripts(output, analysis)`：≤6 段、索引/字段/来源/长度检查；null 输出 → error |

**统一 runtime 当前接入**：Knowledge Analyst、Voice Script（`executeRuleAgentTaskSync` 规则模板，保留旧 AgentRun）；Assessment、Learning Analyst（`analystAgents.ts`，ADR 0037，规则任务/输出不变）；Learning Planner 受限模型候选选择（`plannerAgent.ts`，ADR 0038，`executeAgentTask` hybrid，7s/候选白名单/服务端重验/c1 回退不变）。
**仍未迁移**：Teaching Tutor 的实时 WebRTC 传输/音频播放、课堂状态机与 cards 模式 `/api/talk` 仍为既有服务；只有默认 chat 自由对话文本回合经 `tutorAgent.ts` 接入 `teaching_tutor` AgentTask（ADR 0048）。Learning Planner 的完整规划编排仍是 Orchestrator 服务，只有候选选择 wrapper 可独立调用。这是 C 的诚实边界，不把它们伪装成已统一。

## 5. 统一协议与日志（本轮新增）

- `src/lib/agentRuntime.ts`：
  - `AGENT_ROLES` 六职责登记（实现归属、是否可独立调用、是否产出 AgentRun、是否使用模型、输出 Schema、边界、`writesCoreState:false`）；
  - `AgentTask`（taskId/role/action/inputHash/inputSummary/evidenceIds/sourceRefKeys/budgetMs/maxAttempts/allowModel）；
  - `AgentResult`（status ok/fallback/error、mode rule/model/hybrid/service、output、attempts、durationMs、fallbackUsed、validation、errorCode、evidenceIds、sourceRefKeys、起止时间）；
  - `executeAgentTask`（异步：预算硬超时 + AbortSignal、最多 3 次尝试、输出校验、规则回退、日志）；
  - `executeRuleAgentTaskSync`（同步规则：测量耗时/预算、校验、可选回退、日志）；
  - **内存**任务日志：最多 80 条，仅 taskId/role/action/status/mode/attempts/durationMs/fallback/errorCode/≤20 evidenceIds/sourceRefCount/startedAt；**不记录**儿童原文、转写、模型输出文本；不写 localStorage，刷新清空。
- 设置页新增「Agent 职责与任务诊断」：六类职责登记（可展开）+ 本次会话任务摘要（最多显示最近 8 条，底层最多 80 条）；没有新增持久化/备份键。
- 统一 runtime 的 async fallback 没有独立超时（只应是本地规则/安全输出）；Settings 渲染中的 `useMemo` 可能在 StrictMode/重渲染时重复写日志（诊断计数偏大，非数据错误）；`taskResults` 的 wall-clock 时长不属确定性字段（`knowledgeAgents.test` 只对确定性字段 deepEqual）。
- 详见 [agent-contracts.md](agent-contracts.md)。

## 6. 测试与证据

- `tests/agentRuntime.test.mjs` 5：职责登记（诚实数量/可调用/AgentRun/模型边界）、AgentTask 规范化（预算/重试/证据/规则禁止 allowModel）、同步规则运行时（成功/校验/回退/错误/预算/日志不含原文/上限）、异步运行时（模型任务、超时、重试、非法输出、规则回退）、知识点/语音脚本接入统一 runtime（AgentResult + 保留 AgentRun + 只读/日志无原文）。
- `tests/knowledgeAgents.test.mjs`（既有）：KnowledgeAnalysis/VoiceScript 校验、来源、两个 AgentRun、错误分支仍通过。
- `tests/knowledgeAnalysis.spec.ts`：家长界面 AgentRun + 新增 Agent 职责/任务诊断可见性、无敏感 localStorage 写入。
- 本轮计数：Node **485**、UI **123**（v1StartupInteraction 8 等既有全量）、build **745.77KB**（`index-Me7wNE27.js` 745,769B）。真实模型/真机未验收。

## 7. 本轮未做 / 仍待（不夸大）

- 未把 Teaching Tutor 的实时 WebRTC 传输/播放、课堂状态机与 cards 模式改造成统一 AgentTask；仅默认 chat 自由对话回合经 `tutorAgent.ts` 接入（ADR 0048）；Learning Planner 仅把受限候选选择包装为 `plannerAgent` hybrid 任务（完整编排仍 Orchestrator）；Assessment/Learning Analyst 已接规则任务；不宣称六类全统一。
- 知识点/语音脚本仍是**规则模板**，没有真实 LLM 生成；`AgentRun.durationMs=0` 保留（规则模板无模型耗时）；统一 `AgentResult.durationMs` 为运行时实测（0–1ms 级）。
- 统一 runtime 的异步路径现有 Planner `/api/teaching/choose` 真实调用（`plannerAgent.ts`，ADR 0038）、Teaching Tutor chat 回合真实调用（`tutorAgent.ts`，ADR 0048）与测试模型任务；实时 WebRTC 传输/播放/cards 模式超时/回退仍以既有服务为准。
- 没有跨会话/持久化 Agent 日志、没有 Agent 回放/可视化调用链；只有本会话内存摘要 + 既有 AgentRun/时间线。
- 没有 prompt 注入专门防护之外的新模型能力；无模型评估、无真实儿童校准、无自由协作；外部账号/真机/合规验收仍待（D/E）。
- 统一日志的 `taskId` 只在本会话有诊断意义，不充当全局审计 ID。
