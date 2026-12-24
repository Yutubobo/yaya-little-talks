# ADR 0048：Teaching Tutor 自由对话回合接入统一 AgentTask

- 状态：Accepted（默认 `LIVE_MODE=chat` 的自由对话文本回合；cards 模式与实时 WebRTC 传输/播放仍为既有服务）
- 日期：2026-12-24 上午
- 基线：`95bee00`（ADR 0047 已合并，Node 513 / UI 149 / build 763.40KB）
- 相关：`src/lib/tutorAgent.ts`、`src/hooks/useRealtimeTutor.ts`、`src/lib/agentRuntime.ts`、`docs/architecture/agent-responsibilities.md`、`docs/architecture/agent-contracts.md`

## 背景

MD Phase C 要求把 Teaching Tutor 纳入统一 AgentTask/AgentResult；此前职责清单如实写明“实时模型仍是服务路径、未迁移”。默认 `LIVE_MODE=chat` 已把实时课堂从逐句卡循环改为“孩子 ASR → `/api/talk` 自由回应 → 实时朗读”，因此**一次自由对话文本回合**是 C 中最后一个未纳入统一协议的模型调用点。

## 决策

- 新增 `src/lib/tutorAgent.ts`：
  - `runTutorTalkAgentTask({ request, fallback, budgetMs?, maxAttempts? })` 使用既有 `createAgentTask` / `executeAgentTask`（不新建重复协议）：
    - role=`teaching_tutor`，action=`chat_turn`，`inputSummary='free_chat_turn'`，`allowModel=true`，`mode='hybrid'`，预算默认 **25s**（与旧请求超时一致），默认最多 **1** 次尝试；
    - `request(signal)` 执行一次 `/api/talk` 请求（`conversation:true`）；由 25s 任务预算 + 既有 `talkAbortRef` 合并 AbortSignal 约束；
    - `validateTutorTalkOutput` 校验 `en`/`zh` 非空、`state` ∈ model/wait/recast/next；输出仍由既有 `isTalkResult` 二次校验后才交给状态机；
    - 失败/非法输出/超时只回退到经过校验的通用安全回退 `{en:'Tell me more!', zh:'再多说一点吧！', state:'model'}`；不把模型原文当可信业务数据，不直接写掌握/证据/outcome；
    - **429 重试在 25s 任务预算之外**：request 遇到 429 抛 `TutorRateLimitError`，`runTutorTalkAgentTask` 读取 `errorMessage` 中的 `TUTOR_RATE_LIMITED:<ms>`，用既有 `waitForRetry` 等待 `retryAfterSeconds`（默认 60s，可等完）后再跑一次新 AgentTask；最多重试 1 次（与旧 requestTalk 一致），二次 429/取消不无限重试；等待可被 `talkController.signal` 取消；任务日志只存 role/action/attempts/耗时/错误码/空 evidence，不存孩子原话、音频或视频。
  - 默认由 `useRealtimeTutor.requestTalk` 在 `conversationMode=true` 时调用；cards 模式（`LIVE_MODE=cards`）保持原 `requestTalk` 循环，不强行改变旧语义。
  - 失败/超时仍 dispatch `talkFailed`/`onTalkFailure` 并走安全回退，课堂可继续；无自动无限重试。
- `AGENT_ROLES.teaching_tutor`：`callableModule` 由 false 改 true，说明补“chat 回合已包装为 AgentTask（非独立 AgentRun）”；`usesModel` 仍 `realtime_model`，`producesAgentRun` 仍 false；`writesCoreState` 仍 false。`agentRuntime.test` 的 callable 角色列表同步加入 `teaching_tutor`。
- 测试：
  - `tests/tutorAgent.test.mjs` 新增 **3** 项：成功回合（role/action/budget=25s/maxAttempts=1/allowModel/hybrid/内存日志无孩子原话；validator 正反例）；非法输出与 25ms 超时均走校验过的 fallback、`fallbackUsed=true`/`errorCode='timeout'`、记日志；**429 语义**：25ms 任务预算下等待 30ms（模拟 retryAfter 默认 60s 场景）仍成功重试一次，`waits=[60]`/calls=2/日志先 fallback 后 ok；连续 429 只等 1 次、calls=2、最终 fallback；已 abort 信号不再等待、calls=1；
  - `v1ConversationMode.spec.ts` 原有 UI 流程（启动无自动 talk、apple/banana 两轮 conversation:true、历史延续、4.5s 不自动 talk）复跑通过（默认 chat 经 wrapper 仍工作）；
  - Node **516**（513+2）；Playwright 149 为上一轮/CI 将全量；build **766.47KB**（`index-BDuuT1BY.js` 766,471B）；`npx tsc --noEmit` 通过。

## 边界（不夸大）

- **不是**“六个 Agent 全部统一”：仅默认 chat 模式的一次 `/api/talk` 自由对话文本回合是 `teaching_tutor` AgentTask。**实时 WebRTC 建立/传输、音频播放、interrupt、课堂状态机、ASR/视觉识别、cards 模式的 `/api/talk` 与句卡循环**仍是既有服务/状态机，不包装成 AgentTask；不宣称 Teaching Tutor 的实时模型整体已迁移。
- 任务日志仍为**内存日志**（`getAgentTaskLog`），刷新即失，不落盘/不上云；`evidenceIds` 为空（对话回合不产生句卡 exposure，仍按既有 vocalization 等证据路径记录）；无跨设备/长期任务审计。
- 模型调用仍经服务端 `/api/talk` 代理；未改 prompt/模型/服务端校验；25s 是**单次请求任务预算**，429 等待不计入该预算（默认 Retry-After 60s 可等完，最多重试一次；等待可被 talkController.signal 取消）；不保证对极慢服务端严格 25s（AgentTask 硬超时触发 fallback，底层 fetch 由 signal 尽力取消）。
- 不改变“曝光≠掌握”、不新增真实 LLM 评估/儿童校准；真实手机新对话听感/摄像头/HTTPS/平台限流/法务仍未验收；V1.0 正式发布门禁仍未通过。
- 不涉及 V2.0 多设备/Worker/自主协作；不新增依赖/存储迁移。

- 验证收尾：独立复核发现 429 等待被 25s 预算提前中止（P1）与诊断文案/计数残留；已把 429 等待移到 AgentTask 外、补 3 项 429 测试、更新 SettingsSheet 诊断（callableModule=true 显示可独立调用：是）与 knowledgeAnalysis 断言，并放宽启动重试用例 5s→15s 以消除全量偶发超时。Node **516**、全量 UI **149**、CI **run 114 success**；代码 `b3494ac`/`22550e7`/`71cac67`。

## 回滚

移除 `tutorAgent.ts` 与 hook 中 `conversationMode` 的 AgentTask 分支（恢复原 `requestTalk` 循环），将 `teaching_tutor.callableModule` 恢复 false 与测试列表即可；无接口/数据迁移。
