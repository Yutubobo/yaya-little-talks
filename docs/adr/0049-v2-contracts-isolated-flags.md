# ADR 0049：V2 先冻结领域契约，不立即迁移 LangGraph

- 状态：接受
- 日期：2026-12-24
- 范围：V2 增量开发；不改变 V1.0 发布结论

## 背景

V1.0 的 AgentTask/Tutor 既有实现、Promise/AbortSignal 取消、25 秒预算和 429 语义已经形成可回归的边界。V2 方案提出统一 `TutorTurn` / `TeachingSessionState`、知识检索、长期记忆和轻量多智能体，但没有必要同时替换整个 Orchestrator 运行时。

## 决定

1. 新契约放入 `shared/contracts/`，先做兼容性校验与版本冻结，不重写 V1 的 `agentRuntime.ts`、`tutorAgent.ts`、`guideProvider.mjs`。
2. 新 RAG、Tutor、Memory、Obsidian 能力由默认关闭的服务端开关隔开；未接入路由前不对外宣称已启用。
3. 不立即迁移 LangGraph。先用 TypeScript 显式状态机和现有任务协议完成可解释的有限闭环；当跨会话恢复、长任务中断恢复、复杂分支/并行、人工审批或持久化重试成为真实需求时，再以受控试验评估 LangGraph，作为 Orchestrator 的可替换运行时，而不是替换领域数据模型。
4. 契约里的 `abortSignal` 只用于运行时，不持久化；`remainingTokenBudget`、证据/记忆 ID 等字段按方案保留上限。长期记忆与 LearningEvidence/Mastery 分开建模。

## 后果

- 好处：现有 V1 回归边界清晰，V2 各层可单独测试和影子运行，Token/延迟可独立测量。
- 代价：需要自己维护轻量状态机和变更记录；若未来状态分支快速增长，必须重新评估引入工作流运行时，而不是无限扩写自研状态机。
