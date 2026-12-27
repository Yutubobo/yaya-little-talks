# ADR 0079：V2.5 Phase 1C 的 Tutor V2 默认关闭文本主入口灰度

> 状态：已采纳（2026-12-27）。范围：V2.5 Phase 1C；默认关闭。

## 背景

Phase 1A/1B 已提供默认关闭生成式表达与 SQLite 会话/幂等，但真实时文字回复仍由 V1 `/api/talk` + Bailian `runChatTurn` 产生；Tutor V2 只作为设置面板/影子观察，V2.5 的核心 P0 是让真实教学路径经过 V2 并保留 V1 回退。直接改 V1 路由/提示词会扩大回归面，也不能让用户一键回到 V1。

## 决策

1. 新增独立默认关闭 `YAYA_TUTOR_MAINLINE_V2_ENABLED`（`tutorMainline`），需 `tutor` 开启且仅对 `liveMode:'chat'` 的 `conversation:true` 实时文字回合生效。cards 模式、Realtime 音频/播放与 V1 路由不改；默认关闭时客户端路径逐字节保持原逻辑。
2. 开启时客户端复用既有 V2 受控 API `/api/teaching/turn`：发送既有 `useTutorV2Shadow.getSnapshot()` 的 learner/session/有界 context 和唯一 `turnId`，将 `responseText/translation` 映射为既有 `TalkResult` 进入既有 `speakText` 与朗读/课堂状态流程；通过 `onTutorV2Turn` 让面板采用该回合，主入口开启时不再另发影子 `sendTurn`，避免重复回合/模型调用。复用 `tutorGenerative`、`tutorSession` 等各自独立开关，不因 mainline 打开而隐式启用。
3. V1 `/api/talk` 保留为同一回合的自动回退：V2 非 429 错误、缺双语字段、非法响应或网络错误时，在既有 25s AgentTask 预算内调用原 V1 请求；V2 429 走既有 TutorRateLimitError 等待/重试（同 turnId），不立即切 V1；V1 最终失败仍走 AgentTask 安全文案。V1 服务端实现/提示词/契约/历史/卡片链路不变。
4. 回滚只需将 `YAYA_TUTOR_MAINLINE_V2_ENABLED=0` 并刷新/重启；不删数据、不迁移数据库。文档/预检 marker/回滚手册更新。

## 未被采用的替代方案

- 直接改写 V1 `/api/talk` 请求/响应契约或默认提示词：风险覆盖所有 V1 客户端/实时流程，且没有独立灰度开关；本轮不采用。
- 增加新的 V2 服务端主入口路由/新鉴权栈：当前没有真实身份/家庭权限，新增路由会扩大面且不能解决问题；复用既有受控 API，默认关闭仅客户端开关；后续再独立做身份/完整 Context 与版本化 API。
- V2 失败直接让 AgentTask 返回通用兜底、不调用 V1：会降低既有实时对话可用性；本轮要求同回合自动回退 V1。
- 同时继续让影子 `sendTurn` 发一次：同一语音回合会产生两次 V2 状态/模型调用，故在 mainline 开启时明确跳过。

## 后果与边界

- 获得可用默认关闭开关控制、保留 V1 回退的真实时文本主入口试点；**仍不等同 V2.5 Phase 1 完成**。没有真实身份/learner 强验证、完整 Context Builder、Evidence/FSRS 自动闭环、20 条教学评测、流式输出或真实设备/真实 Provider 验收。
- 只切换文本回复；V2 成功后的音频为既有 Realtime 朗读，播放被阻止时不重新调用 V1；V2 证据提案不因 mainline 自动写账。开关关闭时无新增行为；不新增模型调用（仅 V2 成功按既有生成 flag 和真实 usage 规则计），不新增数据存储或外部媒体。

详见 [Phase 1C 主入口灰度](../architecture/v2.5-phase1c-tutor-mainline-pilot.md)。
