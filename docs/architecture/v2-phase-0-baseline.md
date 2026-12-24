# V2 Phase 0 基线、契约与生命周期审计

> 日期：2026-12-24
> 实施起点 main：`d99fd21`（RAG POC 已完成、检查点已落盘）
> V1.0 冻结代码不改动；新能力默认关闭，先影子运行。

## 基线

| 项 | 已记录事实 |
|---|---|
| Node | `v24.16.0` |
| Python（RAG POC 独立环境） | `3.10.6`，`.venv-rag-poc` |
| 本机 GPU | NVIDIA RTX 5060 Ti 16GB，CUDA 可用；PyTorch `2.9.1+cu128` |
| V1.0 发布清单基线 | Node 516 / Playwright 149 / Vite build 766.47KB（RC 文档记录，非本阶段重跑） |
| RAG POC 本阶段前验证 | Python 40/40、PDF 快照 Node 2/2；合成演示 4 文档 / 9 chunk；test hybrid Recall@5 0.8667、引用有效 100%、无答案误报 0、p95 14.5ms（合成烟测，非真实盲评） |
| Phase 0 新增验证 | `tsc --noEmit` 通过；`tests/v2Contracts.test.mjs` 5/5 通过 |

完整 RAG 状态见 [RAG POC 说明](../rag-poc/README.md)，连续实施断点见 [V2 执行检查点](v2-execution-status.md)。

## 冻结的现有边界

以下能力保持原实现和原有测试语义，只通过新接口／新模块适配：

- `src/lib/agentRuntime.ts` 的 `AgentTask` / `AgentResult`：角色、预算、尝试次数、校验与回退；规则角色禁止 `allowModel`。
- `src/lib/tutorAgent.ts` 的 chat 回合包装：`teaching_tutor/chat_turn`、25s 预算、默认 1 次尝试、校验失败回退 `Tell me more!` / “再多说一点吧！”；任务日志不含儿童原话。
- `shared/guideProvider.mjs`：remote > python > js，800ms 超时后回落到 JS；不改它的契约，也不把新知识检索混进现有引导句结果。
- WebRTC/Realtime、ASR、视觉识别、cards 循环、课堂状态机、`/api/talk` 与 `/api/plan` 等 V1 路径。
- PDF 提取预算、ConceptGraph、LearningEvidence、FSRS、备份／清空语义。

## 取消、超时、重试、429 与生命周期审计结论

1. **Tutor chat**：25 秒任务预算内最多一次模型尝试；失败有通过校验的安全回退；AbortSignal 传给请求。
2. **429**：等待刻意放在 25 秒任务预算之外，最多一次重试，等待秒数封顶 300 秒且受取消信号控制；不会无限重试。后续 V2 接入不得悄悄把这个等待放回每轮主链路，Token/延迟预算需要重新校准。
3. **Agent 取消/超时**：新 `TeachingSessionState` 仅保留可选 `abortSignal` 供运行时使用；可持久化字段不包含它，也不存任何儿童原话、音频或图片。契约校验只保证形状，不宣称已实现新 Orchestrator 的持久化或恢复。
4. **会话生命周期**：V1 的 `sessions.ts` 仍只保存本机最近会话摘要，不是长期记忆。V2 会话状态、证据和记忆将在后续阶段通过新表/新服务落地；不能拿一个字符串状态校验器冒充长期记忆。
5. **新功能开关**：`shared/featureFlags.mjs` 提供 `knowledge` / `tutor` / `memory` / `obsidian` 四个服务端开关，`YAYA_*_V2_ENABLED=1|true` 才启用，默认全关。目前尚未有任何路由读取它们；读取接入将在对应阶段发生。

## Phase 0 契约

- [`shared/contracts/tutor.ts`](../../shared/contracts/tutor.ts)：`TutorAction`、`TutorTurn`、`TeachingSessionState`、`TutorTurnResponse` 与运行时校验。
- [`shared/contracts/knowledge.ts`](../../shared/contracts/knowledge.ts)：`KnowledgeSearchRequest`、`SourceCitation`、`KnowledgeSearchResponse`；兼容既有 POC 的 `explanation` 来源类型，其余按方案。
- [`shared/contracts/memory.ts`](../../shared/contracts/memory.ts)：`LearnerMemory`、`MemoryCandidate` 与候选校验；Mastery 不属于记忆主数据。
- [`shared/featureFlags.mjs`](../../shared/featureFlags.mjs)：V2 隔离开关。

契约采用“只增加、不直接改写 V1”的方式；TypeScript 编译纳入 `shared/contracts`，Node 测试直接导入 `.ts` 校验行为。`explanation` 是既有 `rag_poc` 来源的兼容扩展，不改变 V1 的 `ObjectCategory` 或引导句模型。

## 决定与后续

- **不立即迁移 LangGraph**：当前教学闭环是规则优先、有限分支、单设备同步回合；先把任务/状态/证据契约稳定，等出现跨会话恢复、长任务中断恢复或复杂分支的真实需求再评估。详见 [ADR 0049](../adr/0049-v2-contracts-isolated-flags.md)。
- Phase 1 的剩余生产前件是：正式本地 Knowledge API 适配层（独立服务/受控子进程，默认关闭）、collections/permissions、Reranker 对照和检索事件；RAG CLI 已存在但不是生产 API。
- 下一步从这里继续 Phase 2（Obsidian）或先补 Knowledge API；不得重做已完成的 CLI 检索。
