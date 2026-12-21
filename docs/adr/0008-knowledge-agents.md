# ADR 0008：Phase B-2——KnowledgeAnalysis / VoiceScript Schema、只读规则模板 Agent 与家长知识界面

- 状态：Accepted（规则模板 Agent；未接模型调用/持久化 AgentRun）
- 日期：2026-12-21
- 基线：`2f1cfd2`
- 依据：v2.0 架构方案第 6 章（Agent 职责/输出 Schema）、8.1 知识点解析中心、8.2 语音脚本与知识分析分离、Phase B 任务 4–7

## 背景

B-1 已产出一份带来源的概念图（77 概念/44 关系/12 学习目标），但家长看不到知识拆解、先决关系和可分段朗读的内容，也没有 Agent 输出 Schema / AgentRun。Phase B 要求「知识点能拆解、能追溯来源、可分段朗读；Agent 不直接写学习状态」。

## 决策

1. **Agent 契约 (`agentContracts.ts`)**：新增 `AgentRun`（agentRunId、agent、conceptId、status、mode=`rule-template|model`、modelVersion、promptVersion、schemaVersion、inputHash、sourceRefKeys、confidence、startedAt、durationMs、error?）与 `buildAgentRun` / `validateAgentRun`、`AGENT_PROMPT_VERSIONS`（`yaya-knowledge-analyst-prompt-v1` / `yaya-voice-script-prompt-v1`）、`RULE_TEMPLATE_MODEL_VERSION='rule-template-v1'`。
2. **`KnowledgeAnalysis` Schema (`knowledgeAgents.ts`)**：analysisId、schemaVersion、conceptId、title、plainExplanation、prerequisites（直接先修）、keyPoints、examples、commonConfusions、ageAdaptation、sourceRefs、confidence、modelVersion、promptVersion。所有字段由 `buildKnowledgeAnalysis(graph,{conceptId,course})` 从概念图/课程来源确定性生成；支持规范 ID 或唯一 legacy 别名；未知概念返回 null（`runKnowledgeAgents` 返回 error AgentRun，不编造）。
3. **Knowledge Analyst 规则模板**：按概念 kind（word/sentence/reading）生成定义、出现活动、直接先备（明确“课程文本派生、非研究验证，不阻止进入”）、证据口径（独立理解/曝光/表达）；例子优先取 `guided_words` 的 modelEn/modelZh 示范句（18 个词都有）、同主题句卡、共读页和句中的目标词；“容易混淆/相关概念”来自同主题 related 概念（措辞为“同一主题的不同概念，容易混在一起记”）+ “提示后命中/走完活动/听过不等于掌握”；ageAdaptation 取目标年龄范围；`confidence` 是**来源/结构完整度**（0.55 + 来源数×0.05 + 有先修 0.1 + 有课程上下文 0.05，≤0.85），不是儿童掌握概率。
4. **Voice Script Agent 规则模板**：`buildVoiceScripts(analysis)` 只做“可听化”，不改知识结论/来源。≤6 段：认识知识点、两个要点、例子、易混淆、怎么记才有效；每段含 id、analysisId、segmentIndex、title、text、language（zh-CN/en-US/mixed）、estimatedSeconds（CJK 4.5 字/秒 + 拉丁 12 字/秒估算）、pauseAfterMs、`sourceRefs: string[]`（`sourceRefKey` 由 documentId#chunkId#page#quoteHash 组成）、schemaVersion。`pauseAfterMs` 为后续连续播放预留，当前“试听本段”为单段，不自动插入段后停顿；它会在 UI 里展示。
5. **只跑当前需要的两个只读 Agent**：`runKnowledgeAgents(graph,input)` 顺序为 Knowledge Analyst → Voice Script，返回 `{analysis, voiceScripts, agentRuns, error?}`；两个 Agent 均为 `mode='rule-template'`、`modelVersion='rule-template-v1'`、`durationMs=0`，不调用模型；无 `Planner/Assessment/Learning Analyst`。
6. **校验**：`validateKnowledgeAnalysis`（字段、来源、confidence、version、analysisId、可选项；带 graph 时校验概念存在、sourceRefs 属于该概念、prerequisites 都是直接先修）；`validateVoiceScripts`（段序号连续、id 唯一、analysisId 匹配、语言/时长/停顿、sourceRefs 是分析已知来源）。AgentRun 由 `validateAgentRun` 校验。坏输出不进入家长界面。
7. **家长只读界面**：SettingsSheet 新增「知识点解析与语音脚本」区（ADR 0007 概念图接入）：按 kind 选择概念；显示解释、直接先备、要点、例子、**容易混淆/相关概念**、年龄适配、来源（documentId/chunkId/page/quoteHash）、confidence/版本；分段脚本逐段“试听本段/停止试听”；显示 AgentRun 明细（rule-template、promptVersion、source 数、0ms 未计时）。App `useMemo` 构建概念图并传入；不新增存储键/备份字段/API。
8. **知识脚本试听必须本地只读，不能走实时课堂**：`speakText` 在 realtime.active 时会转给实时模型（把文本当 user 消息并触发回复）；知识脚本绝不能这样发。因此新增 App `speakKnowledgePreview`：始终走 `useSpeech`（已配置则 `/speak` TTS，否则设备语音），不经过 realtime；`knowledgePreviewDisabled={realtime.active || starting}` 时知识试听按钮禁用并显示“实时课堂进行中…不会把脚本发送给实时模型”。切换知识点/关闭设置会停止播放；浏览器新增 realtimeHarness 用例断言知识试听禁用且 realtime `conversation.item.create`/`response.create` 事件不增加。**既有“芽芽的声音→试听声音”保持原路径**（实时中会走 `speakText`→realtime 试听音色，既有 `automatic object change` 用例明确依赖该行为），不属于知识只读范围；曾尝试一起本地化但被该回归测试否决，已撤回。
9. **不写学习状态**：Agent 模块不接收/返回 KnowledgeState 写入，不写证据/决策/计划/run/classroom/learning profile/usage；浏览器用例断言解析+试听前后这些键不变且没有 agent/analysis 存储键。**例外**：已配置 TTS 路径下 `useSpeech` 会写现有 `yaya-performance-v1` 性能日志（非学习状态）；全 localStorage 对比只允许该键变化。家长界面声明“试听只代表听过，不代表掌握；confidence 不是掌握概率”。

## 当前边界

- **没有真实模型调用**：这是方案要求的规则模板回退/首个切片；`mode='model'` 与 LLM 路径尚未实现，`promptVersion` 是未来 Prompt 的版本标记，不能声称已做真实 Agent 评测。没有 `/api/knowledge/:conceptId/analysis` 或 voice-scripts 端点。
- `runKnowledgeAgents` 在返回前对 analysis/voiceScripts 跑 `validateKnowledgeAnalysis`/`validateVoiceScripts`；坏输出 fail-closed 返回 `error='invalid_agent_output'` 的 AgentRun、不把坏结果送入界面。
- **AgentRun 是内存中的返回对象**，不是持久化审计表（未写 `agent_runs`/备份），刷新即重建（确定性分析可重建；`startedAt` 变化）。后续接入模型后需持久化、超时/重试/成本与评估。
- 解析是课程内容派生的规则模板，不补充外部教材/百科知识；`sourceRefs` 目前只有课程包来源，未接 Phase C 文档/页码/向量 chunk。confidence 不是儿童掌握概率，也不改变 KnowledgeState。
- VoiceScript 的 `estimatedSeconds` 是字符数估算，不是真实 TTS 时长；AgentRun 的 `durationMs=0` 表示规则模板未计时（0 次模型调用），不是实测耗时；试听复用现有 TTS/设备语音，没有音频缓存或按文本 hash 缓存；听完不产生理解证据。
- 只实现 Knowledge Analyst 与 Voice Script Agent 的规则模板；Planner/Assessment/Learning Analyst、模型路由/预算/超时回退、Prompt 注入防护未做。
- 先修图仍只展示，不用于 `decideNextTeachingAction`/LessonPlan 门控；不因缺先修阻止活动。

## 回滚

新增类型/纯函数/SettingsSheet 可选 props 与一段只读 UI；无新存储键、备份字段、路由或密钥。回滚代码即可恢复原设置界面；已有概念图（ADR 0007）不受影响。

## 验证

- `tests/knowledgeAgents.test.mjs` 3 项：规则模板分析/确定性/只读；两个 AgentRun + VoiceScript 分段/来源/版本；坏分析/坏脚本/坏 AgentRun 拒绝；未知概念 error run。
- 浏览器 `knowledgeAnalysis.spec.ts` 2 项：默认 `word:ball`/切换知识点、先备、来源、逐段试听、AgentRun、无模型调用、试听前后全部 localStorage 仅允许 performance 变化、无 agent 存储键；实时课堂进行中试听禁用提示、不新增 realtime `conversation.item.create`/`response.create`。
- Node 424、Playwright 95、build 688KB；独立复核发现“实时中点试听会发给实时模型”阻断，已改为本地只读路径并补测试。
