# ADR 0005：Phase A-2b-3——家长暂停与网络失败信号接线

- 状态：Accepted（信号/建议层；不强制锁开始按钮，不做 live 策略执行）
- 日期：2026-12-21
- 基线：`b6bdd09`
- 依据：v2.0 架构方案第 5.3–5.5 节（家长暂停/跳过、网络失败等重规划触发）

## 背景

`evaluateSessionReplan` 从 A-2a 起就支持 `parentPaused/parentSkipped/networkError`，但 App 没有把真实事件送进去，导致家长主动结束或实时连接失败时只会显示笼统的“中断”建议。本片只接这两个明确事件，不扩大为自动执行/live 策略改动。

## 决策

1. `sessionSignals` 扩为 `{silences, talkFailures, parentPaused, networkError}`；`noSessionSignals()` 作为新决策/新实时课/打开听词点图/打开绘本等重置点的统一值。
2. 家长主动点主“结束”按钮改走 `pauseLiveLesson`：若当前没有 networkError 则置 `parentPaused=true`（网络失败后按提示点“结束”保留网络归因），再 `flushAssistantMessages/cancelPendingIdentification/realtime.stop/stopSpeech`。已建立会话仍如实回写 `interrupted`；连接中（尚未 active）点结束会兜底 `settleActiveDecision('interrupted', '实时课堂在连接完成前结束…')`，不再让 outcome/run 悬空。建议优先级让 `parent_pause` 明确显示“家长已暂停，保留证据并停在这里”。已完成 outcome 不被 parentPaused/networkError 覆盖（仍 continue）。
3. `useRealtimeTutor` 新增可选 `onNetworkError/onNetworkRecovered`：`onNetworkError` 在 **实时 `error/session.error` 消息、`RTCPeerConnection.connectionState` 为 `failed`/`disconnected`、以及 `start` catch 的非 DOMException 启动失败**（如 offer 502）时调用；`onNetworkRecovered` 在 `connected` 时调用并清 networkError。TTS/摄像头/麦克风的 onError 不自动标网络；tryInitializeModel catch 与 20s 建连超时目前只走 onError，不标 networkError。完成时同样不覆盖 completed。
4. `replanAdvice` 把这两个信号传给引擎；优先级按既有顺序：时间 → 家长暂停 → 跳过（当时仍未接；D-4j 已接 live/导学/绘本引导共读）→ 网络失败 → 沉默/talk 失败 → outcome。新决策/新实时课/打开听词点图/打开绘本/切换 demo 或演示物品清零；`realtime.active` 结束时只清 silences/talkFailures，保留 parentPaused/networkError 以显示本次暂停建议；新 startLive 才清。
5. 暂停/网络建议仍**只是建议**：不锁“开始”按钮、不自动重连、不启动新活动；孩子/家长自行决定何时继续。

## 当前边界

- `parentSkipped` 当时仍未接真实事件（0023/D-4j 已为 live、导学小课堂、绘本引导共读接；自由翻读/点图/演示仍无跳过）；live 的 `repeat_same_prompt` 仍没有记录 usage/自动执行；`pause_and_resume` 不会锁定入口。
- `onNetworkError` 不区分短暂 ICE `disconnected` 抖动，一旦收到先建议暂停；若随后 `connected`，`onNetworkRecovered` 清 networkError（刷新/新 startLive/切模式/新决策也会清）。连接已恢复后不显示网络错误。
- 任意实时 `error/session.error` 消息都会标 networkError（连接级错误）；它不区分业务错误与网络错误。TTS、摄像头/麦克风 DOMException、tryInitializeModel catch 与 20s 建连超时只走 onError/toast 与 talk 失败计数，不标 networkError；服务端 5xx 若走 talk 失败则按 talkFailures 处理。
- 家长“结束”不区分主动暂停还是放弃；没有 networkError 时统一按 parentPaused 建议，outcome 仍如实 interrupted。网络失败后结束保留 network_error 建议、不改成家长暂停。
- 无未完成 outcome 时不会仅靠暂停信号生成 outcome；连接中结束已由 pauseLiveLesson 兜底回写 interrupted。

## 回滚

仅 UI 状态和可选 hook 回调，无新存储键/备份字段/路由。回滚后 revert 文件即可；旧测试与数据不受影响。

## 验证

- 既有引擎 6 项覆盖 parentPause/networkError 优先级；浏览器：主结束 → data-action=pause/pause_and_resume/“家长已暂停”；pc failed → 网络失败建议；重连后清除；`session.error` 再触发；网络失败后结束仍保留 network_error；offer 502 启动失败也回写 interrupted 并给网络建议；既有实时结束/连接中停止/结果回写回归。
- 新增 2 个浏览器用例（pc failed 扩展 + offer 502）；全量 92 项、Node 411、build 659KB；独立复核后按发现补齐启动 catch/重连清除/连接中停止与文档精确化。
