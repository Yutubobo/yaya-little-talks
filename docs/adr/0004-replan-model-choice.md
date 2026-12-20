# ADR 0004：Phase A-2b-2——重规划候选受约束模型选择与服务端重验

- 状态：Accepted（复用既有 `/api/teaching/choose`；不新增 endpoint）
- 日期：2026-12-21
- 基线：`6151765`
- 依据：v2.0 架构方案第 5.2–5.5 节

## 背景

A-2a/0003 已能产生 `show_visual_example` / `repeat_same_prompt` 两个合法重规划策略并在导学中执行，但选择仍是规则首选。方案要求“模型只在合法候选间选择，服务端重验，非法/超时回退”。现有 `/api/teaching/choose` 已具备课程/活动/动作/概念/证据/安全标记重验、提示注入防护、限流与规则回退，因此优先复用它，而不是再造一个端点。

## 决策

1. 新增 `src/lib/replanChoice.ts`：
   - `buildReplanTeachingCandidates(advice, baseDecision, activityRef)` 把 registry 给出的 `change_strategy` 候选转为既有 `TeachingCandidate`：`action='change_strategy'`、`strategyId` 来自注册表、`expectedEvidence` 由活动类型查注册表、`conceptIds` 来自当前活动、保留 objective/policy/decision 版本，`safetyFlags=[]`、`difficulty='easier'`。
   - `chooseReplanStrategy` 复用 `chooseTeachingDecision` → `/api/teaching/choose`；候选 ≤1 不调用模型；未配置/无课程上下文/非法/超时/网络失败一律回退 `c1`（规则首选 `show_visual_example`）；candidateId→strategyId 映射严格按候选数组，不接受候选外 ID。
2. 服务端 `shared/teachingChoice.mjs` 允许 strategyId 下划线，并新增 **change_strategy 白名单**：只有当前有真实执行路径的 `show_visual_example` / `repeat_same_prompt` 可进入模型选择；planned 或自造 strategyId 被拒绝。其余活动/概念/证据/重复/安全校验保持原样。
3. App `openGuidedLesson` 在既有基础决策选出后，若 `replanAdvice.action=change_strategy`、activityKey 匹配、基础决策无 safetyFlags，则 await `chooseReplanStrategy`；按模型选中的 strategy 决定是否进入示范预览或正常再导学，`show_visual_example`/`repeat_same_prompt` 都记 usage。基础 `TeachingDecision` 保持原规则动作与日志，不把模型选择改写成新 TeachingDecision。进入导学有 `guidedOpeningRef` in-flight 防双击保护：模型等待期间不会重复请求、重复记 usage 或制造多余的 interrupted 决策。
4. usage 记录新增可选 `selection`（mode/candidateIds/chosenCandidateId/promptVersion/model/fallbackReason）；mode/候选 id 做枚举与 c1–c4 校验，其余为 ≤120 字符的结构化短字符串（prompt/model/reason，不渲染）；不存消息/密钥/PII；写入前清洗，迁移/备份验证；无 selection 的旧记录兼容。这样可从 usage 回查“这次重规划是规则、模型还是回退”。
5. 限流与入口继续复用 Node/Netlify/Cloudflare 的 `teaching-choose` 规则；不新增密钥/路由。

## 当前边界

- 只有 guided 的两个策略执行；`live`、`pause_and_resume`、`shorten_sentence` 等仍未自动执行或仍 planned。
- 服务端重验复用既有活动/概念/动作/证据规则，但不重新运行注册表/触发信号；候选合法性/触发/maxRepeats 由客户端确定性引擎产生，白名单限制可执行 strategyId。更强端到端重验留给未来统一 Agent/Replan 服务。
- 模型选择只在候选 >1、已配置、有课程上下文时发起；重规划至多再增一次请求，基础决策和重规划各 7s 超时，串行最坏约 14s 后回退 c1。单候选/未配置不调用模型。`SUPPORTED_REPLAN_STRATEGY_IDS` 与客户端注册表是两处手工同步，后续新增 supported 重规划策略时必须同时更新。
- selection 只写入 `yaya-replan-usage-v1`，不新增独立决策日志；原 `yaya-teaching-decisions-v1` 的 base decision 仍记录规则选择（非重规划选择）。
- 家长暂停/跳过/网络失败事件仍只部分接线；`repeatCounts` 已接 usage。

## 回滚

不新增存储键/路由。回滚代码即可恢复规则直出；已有 usage（含 selection）可保留，旧读端忽略未知字段。`STRATEGY_ID` 放宽只增加下划线兼容，不删除既有合法值；白名单只拒绝 change_strategy 的非支持策略，不影响既有基线候选。

## 验证

- `tests/replanChoice.test.mjs` 3 项：合法候选转换与服务端重验（含伪造 strategyId 拒绝）、未配置/单候选规则直出、模型 c2 生效、非法/网络失败回退 c1、live 单候选不调模型。
- `tests/sessionReplanUsage.test.mjs` 新增 selection 清洗/迁移测试；浏览器新增 configured 模型 c2=repeat 生效、无预览、usage selection `model` 来源。
- Node 411、Playwright 90、build 658KB；独立复核后提交。
