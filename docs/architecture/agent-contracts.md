# Yaya Little Talks V1.0 Agent 任务/结果协议（阶段 C）

- 日期：2026-12-23；实现：`src/lib/agentRuntime.ts`、`src/lib/knowledgeAgents.ts`
- 相关：[agent-responsibilities.md](agent-responsibilities.md)、[ADR 0030](../adr/0030-v1-c-agent-runtime.md)
- 适用范围：本应用进程内的轻量模块/服务；不是分布式、不是自由多 Agent 协议。

> 更新（2026-12-23，ADR 0037/0038）：`assessment` / `learning_analyst` 两个规则服务已接入 `executeRuleAgentTaskSync`（`analystAgents.ts`）；Learning Planner 的 `/api/teaching/choose` 候选选择也已通过 `executeAgentTask` 包装为 `learning_planner` hybrid 任务（`plannerAgent.ts`；保留候选白名单/服务端重验/7s/c1 回退）。现统一 runtime 有 4 个规则模块/服务 + Planner 受限模型选择接入；**仅 Teaching Tutor 实时模型未迁移**。下文“两个模块”为 ADR 0030 当时状态。

## 1. 协议层次

现有 V2/阶段 B 的 `AgentRun`（`agentContracts.ts`）保留：`agentRunId`、`agent`、`conceptId`、`status`、`mode`、`modelVersion`、`promptVersion`、`schemaVersion`、`inputHash`、`sourceRefKeys`、`confidence`、`startedAt`、`durationMs`、可选 `error`。它用于家长可见的“知识分析/语音脚本”两个旧 Agent 记录，`durationMs=0` 约定不变。

C 新增更完整的任务/结果协议（`agentRuntime.ts`）：

- **`AgentTask`**：要做什么、谁来做、证据/来源范围、预算/尝试上限、是否允许模型；
- **`AgentResult`**：这次执行的状态、模式、校验、尝试、耗时、失败原因与回退标记；
- **`AgentTaskLogEntry`**：内存诊断摘要，不存原文/输出文本；
- **`AgentRoleDescriptor`**：六类职责的诚实登记（实现归属/是否可独立调用/是否产出 AgentRun/是否用模型/输出 Schema/边界）。

## 2. 角色登记（`AGENT_ROLES`）

`AGENT_ROLE_IDS`：`learning_planner`、`knowledge_analyst`、`teaching_tutor`、`assessment`、`learning_analyst`、`voice_script`。

每个 descriptor 字段：

| 字段 | 含义 |
|---|---|
| `role` | 稳定 ID；任务/日志/测试使用 |
| `title` | 中文职责名（含“逻辑职责”提示） |
| `implementation` | `orchestrator-service` / `rule-module` / `rule-service` / `model-service` |
| `implementationLabel` | 家长/诊断 UI 的中文说明 |
| `callableModule` | 是否可独立调用模块/函数；不代表独立进程/LLM |
| `producesAgentRun` | 是否产出旧 `AgentRun`（只有 knowledge_analyst、voice_script） |
| `usesModel` | `none` / `constrained_choice` / `realtime_model` |
| `outputSchema` | 主要输出类型名 |
| `modules` | 实现文件/入口 |
| `boundary` | 不负责/不写入/安全边界 |
| `writesCoreState` | 固定 `false`：职责登记明确没有任何 Agent 直接写掌握/证据/核心状态 |

`getAgentRole(role)` 查询；未知角色返回 null。

## 3. `AgentTask`

```ts
interface AgentTask {
  schemaVersion: 1;
  taskId: string;        // 默认 agenttask:<role>:<inputHash>:<now base36>，≤260 字符；仅本会话诊断用
  role: AgentRoleId;
  action: string;        // ≤80 字符，如 analyze_concept / generate_voice_script
  createdAt: string;     // ISO
  inputHash: string;     // fnv1a-…；可由调用方提供/由 runtime 从 role+action+evidence+source+summary 计算
  inputSummary: string;  // ≤160 字符的人类摘要；不得放入儿童原文/转写/模型输出
  evidenceIds: string[]; // 去重、≤120（关联证据 ID；不是原始儿童内容）
  sourceRefKeys: string[]; // 去重、≤80（课程来源键；不含正文）
  budgetMs: number;      // 10–60,000；默认 3000
  maxAttempts: number;   // 1–3；默认 1
  allowModel: boolean;   // 仅 usesModel!=='none' 的角色可为 true；规则角色强制 false
}
```

`createAgentTask(input)` 行为：
- 未知 role → `throw Error('unknown_agent_role')`；
- `allowModel` 只有调用方传 `true` **且** 角色允许模型时才为 true；
- 预算/尝试数/数组都用上界 clamp；空/重复 ID 清理；
- `inputHash` 缺失时用 `fnv1a`；`taskId` 缺失时由 role+hash+now 生成；
- 不读/不写业务存储；不调用模型。

## 4. `AgentResult`

```ts
type AgentResultStatus = 'ok' | 'fallback' | 'error';
type AgentResultMode = 'rule' | 'model' | 'hybrid' | 'service';

interface AgentResult<TOutput = unknown> {
  schemaVersion: 1;
  taskId: string;
  role: AgentRoleId;
  status: 'ok' | 'fallback' | 'error';
  mode: 'rule' | 'model' | 'hybrid' | 'service';
  output: TOutput | null;      // 只有通过校验（或校验通过的 fallback）才非 null
  errorCode: string | null;    // timeout / budget_exhausted / budget_exceeded / invalid_output / execution_error / fallback_invalid / fallback_failed / …
  errorMessage: string | null; // 截断 ≤120 字符；只给调用方诊断，不写入内存日志
  attempts: number;            // 实际尝试次数（1..maxAttempts）
  durationMs: number;
  fallbackUsed: boolean;
  validation: { validator: string; ok: boolean; errors: string[] }; // errors ≤20
  evidenceIds: string[];       // 来自 task；供结果与证据关联
  sourceRefKeys: string[];     // 来自 task；来源追溯
  startedAt: string;
  finishedAt: string;
}
```

不变量：
- `status==='ok'` ⇒ `validation.ok===true` 且 `output!==null`；
- `status==='fallback'` ⇒ `fallbackUsed===true`、`mode==='rule'`、`validation.ok===true`、`output!==null`、保留最后一次失败 `errorCode`；
- `status==='error'` ⇒ `output===null`、`fallbackUsed===false`；
- `attempts` 不超过 task 的 `maxAttempts`；
- `evidenceIds`/`sourceRefKeys` 是 task 的子集；
- runtime 不写业务/学习状态；是否接受 `output` 由调用方按业务规则决定。

## 5. 执行语义

### 5.1 同步规则（`executeRuleAgentTaskSync`）

适用：无模型、纯本地、确定性的规则模块（Knowledge Analyst、Voice Script）。

- 输入 `{task,input,execute,validate,validatorName,fallback?,validateFallback?,recordLog?}`；
- 每次尝试：同步执行 → 测耗时（超过 `budgetMs` → `budget_exceeded`）→ `validate(output)` → 失败则重试（按 `maxAttempts`，默认 1）；
- 失败后若有 `fallback`：执行并校验（`validateFallback` 或 `validate`）；通过 → `status='fallback'`，`mode='rule'`，`fallbackUsed=true`；否则 error；
- 无法抢占同步函数：预算在**执行后**测量（不会中断正在运行的同步代码）；因此同步任务应保持极短（内置规则 100ms 预算，实测 0–1ms 量级）；
- 每次最终结果默认 `recordAgentTaskResult`（可用 `recordLog:false` 关闭）。

### 5.2 异步/模型任务（`executeAgentTask`）

适用：模型输出或受控异步任务；当前 **Learning Planner 的受限模型候选选择**已通过 `executeAgentTask`（`plannerAgent.ts`，ADR 0038）接入；**Teaching Tutor 的 chat 自由对话回合已由 ADR 0048 的 `tutorAgent.ts` 接入**（角色 `teaching_tutor`，action `chat_turn`，25s/1 次/校验/fallback/内存日志）；实时 WebRTC 传输/播放、课堂状态机与 cards 模式仍未迁移（见职责清单边界）。

- 输入 `{task,input,execute(input,{attempt,signal}),validate,validatorName,fallback?,validateFallback?,mode?,recordLog?}`；
- 总预算 `task.budgetMs`：每次尝试的剩余预算作为硬超时；`Promise.race` + `AbortController.abort()`；超时错误码 `timeout`；
- 输出必须通过校验；null/undefined 输出显式判 `invalid_output`；非法输出/异常/超时按 `maxAttempts` 重试（最多 3）；
- 全部失败：若有 `fallback`，执行并校验；通过 → `fallback`/`rule`/`fallbackUsed=true`；否则 `error`；**fallback 本身没有独立超时**（必须是本地规则/安全输出，不得是慢模型调用）；
- `mode` 缺省：`task.allowModel ? 'model' : 'rule'`；fallback 永远 `rule`；
- 不写状态；不自行调用其它 Agent；不无限重试；不回传模型原始文本到日志。

### 5.3 超时/重试/回退顺序

```
attempt 1..maxAttempts:
  remaining = budgetMs - elapsed
  remaining<=0 → budget_exhausted
  run execute with timeout remaining
  validate(output) → ok: return ok
  else record last error and continue
fallback?:
  run fallback → validate → ok: return fallback (mode rule, fallbackUsed)
return error (output null)
```

## 6. 诊断日志（仅内存）

```ts
interface AgentTaskLogEntry {
  taskId: string;
  role: AgentRoleId;
  action: string;
  status: 'ok' | 'fallback' | 'error';
  mode: 'rule' | 'model' | 'hybrid' | 'service';
  attempts: number;
  durationMs: number;
  fallbackUsed: boolean;
  errorCode: string | null;
  evidenceIds: string[]; // 最多 20 个关联 ID
  sourceRefCount: number;
  startedAt: string;
}
```

- `recordAgentTaskResult(task,result)`；`getAgentTaskLog()`（返回副本）；`clearAgentTaskLog()`；`AGENT_TASK_LOG_LIMIT=80`（超出丢最旧）。
- 写入 `AgentTaskLogEntry` 时**不写** `inputSummary`、`input`、`output`、`errorMessage`、儿童原文/转写/模型输出文本。
- Settings 渲染中的知识分析 `useMemo` 可能多次产生同一任务的重复日志（StrictMode/重渲染）；只是诊断计数，不是数据错误；未去重/节流。
- `attempts` 按进入循环的尝试轮次计数；若预算在下一轮执行前耗尽，可能比实际 `execute` 调用次数多 1（不影响 status/errorCode/日志隐私）。`runKnowledgeAgents` 仍预计算一份分析/脚本供旧 AgentRun，runtime 内再生成一份用于预算/校验（极端自定义课程可能 taskResults error 而旧返回值仍可用）。
- 仅本会话内存，不写 localStorage、不参与备份、刷新清空；设置页「Agent 职责与任务诊断」显示最近 8 条和总数（最多 80）。
- 没有持久化跨会话审计日志；没有 Agent 回放；旧 `AgentRun` 仍只用于知识点解析/语音脚本两个规则模块（`durationMs=0`）。

## 7. 结果校验（现有 Validator 映射）

| 输出 | Validator | 位置 |
|---|---|---|
| KnowledgeAnalysis | `validateKnowledgeAnalysis(output, graph)`（id/概念/要点/例子/混淆/来源/schema/prompt） | `knowledgeAgents.ts` |
| VoiceScript[] | `validateVoiceScripts(output, analysis)`（≤6 段、索引、语言、时长、来源、schema） | `knowledgeAgents.ts` |
| TeachingDecision/候选 | 规则生成 + `/api/teaching/choose` 服务端重验 + `chooseTeachingDecision` candidateId 白名单 | `teachingOrchestrator.ts` / `teachingChoice.ts` |
| AssessmentResult | 规则阈值/evidenceIds/无状态写；`learningReport.test`/`v1LearningReport.spec` | `learningReport.ts` |
| LearningReport | 纯派生；`learningReport.test`/`v1LearningLoop.spec` | `learningReport.ts` |
| 实时课堂 | 实时协议/状态机/服务端校验；`realtimeTiming`/UI 回归 | `useRealtimeTutor.ts` / server |

`AgentRun` 校验仍保留在 `agentContracts.ts`；**未扩展其旧字段**（避免破坏已有消费者/测试）；新字段在 `AgentTask`/`AgentResult` 中。

## 8. 隐私与权限

- 任务输入只在调用栈中传递，不写日志/存储；`inputSummary` 由调用方给人类摘要（不得放原文/转写）。
- 日志只保留摘要 + 关联 ID + 来源数量；不写证据原文、转写、音视频或模型输出文本。
- 权限：所有角色 `writesCoreState:false`。证据/知识状态只能由 `evidence.ts`/`learningEvidence.ts`/`classroom.ts` 及 App 的既有调用链写；模型/规则 Agent 只能返回数据，App/服务端按白名单决定采纳。
- 没有 Agent 可调用的任意工具/文件/网络接口；没有递归/委派；没有跨 Agent 消息通道。
- 外部模型调用仍按既有服务端边界（API Key 只在服务端、日志最小化）；真实模型与真机验收未做。

## 9. 测试证据

- `tests/agentRuntime.test.mjs` 5 项：登记、任务规范化、同步成功/校验/回退/错误/预算/日志、异步成功/重试/超时/非法输出回退/日志无原文、知识/语音脚本集成。
- `tests/knowledgeAgents.test.mjs`：既有分析/脚本/AgentRun/错误的回归保持；`runKnowledgeAgents` 成功路径新增 `taskResults`（2 项 `AgentResult`，均 rule/ok/attempts=1/校验通过/来源键 >0）。
- `tests/knowledgeAnalysis.spec.ts`：家长知识点解析 UI、AgentRun、新增六类职责登记与本次会话任务诊断、不写敏感 localStorage。
- 本轮结果：Node **485**、UI **123**（干净全量 4.1m）、build **745.77KB**（`index-Me7wNE27.js` 745,769B）。

## 10. 非目标/残余

- 不是通用工作流引擎；没有持久化队列/重试 daemon/分布式追踪。
- Learning Planner 的 `/api/teaching/choose` 已由 ADR 0038 包装为 `executeAgentTask` 的 hybrid 任务（保留 7s 超时/候选白名单/服务端重验/c1 回退）；**Teaching Tutor 的 chat 自由对话回合已包进 `executeAgentTask`**（ADR 0048：`teaching_tutor`/`chat_turn`、25s、1 次、校验、通用安全回退、内存日志）；**实时 WebRTC 传输/播放、课堂状态机与 cards 模式没有包进**，仍保留既有超时/回退/校验。
- 没有 `AgentRun` 的 `taskId/attempts/fallback/usage` 回填；新字段只在 `AgentTask/AgentResult`；两套记录并存是刻意的兼容策略。
- 没有模型评估、发音评分、prompt 注入自动红队；没有真实 LLM 生成的知识分析/语音脚本。
- 内存日志不跨刷新；`/api/plan` 等纯规则派生不产生 AgentTask（不是 Agent 调用）。
