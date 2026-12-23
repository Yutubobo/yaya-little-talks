# ADR 0036：V1.0 B4 残余——从进行中活动直接切另一活动/模式时的确认

- 状态：Accepted（关闭“实时→听词点图/导学/演示/绘本”以及“绘本引导共读→自由翻读”等直接切换入口未确认的残余；自由→引导内部切换与真机仍见边界）
- 日期：2026-12-23
- 基线：`75ea305`（Gate 1 同流程导出→导入恢复 E2E 文档 CI run 78 success）
- 相关：ADR 0032（按钮级退出确认）、ADR 0029（CTA）、`docs/release/v1.0-known-limitations.md`

## 背景

ADR 0032 给“结束/跳过/退出”按钮加了原生确认，但**从进行中的活动直接点另一个活动/模式入口**（如实时中点“听词点图”“跟芽芽上课”、切“演示”、从家长设置打开绘本）仍直接 `settleActiveDecision('interrupted')` 并切走。B4 残余一直写着“直接切换活动/模式入口未逐一确认”。

## 决策

### 1. 统一 guard：`confirmLeaveActiveActivity(nextLabel)`

- 在 `src/App.tsx` 定义（读取 `activeDecisionRef.current`）：
  - 当前没有活动决策 → 返回 true，不弹框、行为不变；
  - 有活动决策 → `window.confirm('确认结束当前活动并切换到<nextLabel>？当前活动将记为未完成；已产生的学习记录保留。')`；
  - 取消 → 立即返回，**不取消 pending start、不 settle、不停止实时/语音/识别、不清消息、不打开目标活动**；
  - 确认 → 原逻辑照旧：settle `interrupted`（或新活动 `recordTeachingDecision` 时补 `被新的教学活动替代，未完成原活动`），已产生的学习证据保留、不伪造完成。
- 消息以“确认结束…”开头，既有测试夹具 `/^确认(结束|跳过|退出)/` 自动接受；新用例在 `native` 模式逐项断言取消/确认。
- 放在以下入口最前（在取消 pending/副作用之前）：
  - `openPointGame` → “听词点图”；
  - `openGuidedLesson` → “导学小课堂”（含 start_now CTA/按钮入口；`guidedOpeningRef` 检查之后、副作用之前）；
  - `openBook` → “绘本引导共读” / “绘本自由翻读”（含家长设置与 start_now CTA）；
  - `selectDemoObject` → “演示物品”；
  - `startLive` → “实时对话”（含从“再练/未完成”状态或 start_now 启动；`startReadyPlanStep` 的 live 分支先确认再 `setMode('live')`，确认后传 `switchConfirmed` 避免二次弹框）；
  - `changeMode` → “实时对话” / “演示模式”（`next === mode` 直接返回，不弹）；**accept 后必须关闭覆盖层**：`setGuidedLesson(null)` 原有，另补 `setBookSession(null)`、`setPointGameOpen(false)`、`realtime.setLoopPaused(false)`，否则“绘本引导共读→演示”会写 interrupted 却仍留绘本继续可读（verifier35 复核发现）。
- 绘本内“引导共读→自由翻读”：`BookReader` 的 `onGuidedExit` 改为可返回 `boolean`；App 传 `requestEndGuidedReading` → 先 `confirmLeaveActiveActivity('绘本自由翻读')`；dismiss 返回 false，`BookReader` 不切 mode、保持引导共读；accept 后 `endGuidedReading()` 写 interrupted 再切自由翻读。自由→引导（`onGuidedStart`）没有 active decision（自由翻读不建 decision），不弹确认，按原逻辑新建 decision。

### 2. 与既有确认的关系

- “结束实时/跳过/退出导学·绘本·点图”的按钮级确认（ADR 0032）不变；正常“完成”/引导共读自然结束仍不弹（完成时 `activeDecisionRef` 清空，再切不弹）。
- Header 的“演示/实时”模式按钮在 `config.configured` 时始终可见，即使绘本/导学/点图覆盖层打开。修复：`changeMode` accept 后关闭 `bookSession` 与 `pointGameOpen` 并恢复 loopPaused；引导共读中切“演示”会先确认（active decision 存在），accept 后写 interrupted 并关闭绘本（第 5 项 native 测试）。自由翻读/听词点图没有 active decision/outcome，切模式不弹切换确认但会关闭覆盖层；它们的显式“退出”仍走 ADR 0032 专用确认。
- **仍不覆盖**：自由翻读→引导共读（无 active decision）；skip/close 已有专用确认；导入/清空/切换课程包等已有各自确认或既有语义。
- 确认框是浏览器原生 `window.confirm`（样式/键盘随浏览器）；无自定义弹窗/焦点陷阱；真实触控/移动端未验收。

### 3. 测试

新增 **6** 项到 `tests/v1ExitConfirmation.spec.ts`（该文件 `exitConfirmMode: 'native'`，共 **13** 项）：
1. 实时中 → 听词点图：dismiss 保持实时/无点图/无 outcome；accept 后点图出现、上一 live 决定 `interrupted`、summary 含“切换到听词点图”。
2. 实时中 → 跟芽芽上课：dismiss 保持实时；accept 后导学出现、**原 live 决定**（按 id 查）`interrupted`、summary 含“被新的教学活动替代”。
3. 实时中 → 演示模式：dismiss 保持实时；accept 后 `体验演示`、无“结束学习”、outcome `interrupted`、summary 含“切换学习模式”。
4. 实时中从家长设置开绘本（自由翻读）：dismiss 留在设置/实时/无绘本；accept 后绘本出现、outcome `interrupted`、summary 含“切换到绘本共读”。
5. 绘本引导共读中切“演示”模式（verifier35 阻断回归）：dismiss 保留绘本/无 outcome；accept 后绘本关闭、`体验演示`、outcome `interrupted`、summary 含“切换学习模式”；同时验证 CTA live 分支先确认再 setMode（不会取消却改 mode）。
6. 绘本引导共读内切“自由翻读”：dismiss 保留引导共读/无 outcome；accept 后 `绘本模式`（自由）出现、引导 region 消失、outcome `interrupted`、summary 含“切换到自由翻读”。

验证：定向 `v1ExitConfirmation` **13 pass** + `guidedReading` 3 pass；全量 Playwright **147 pass**（约 5.3m）；Node **493 pass**（未改 Node 代码）；build **753.08KB**（`index-Df4CLb_o.js` 753,075B）。独立复核：verifier35 首轮发现“绘本引导共读→演示”未关绘本、start_now live 分支 setMode 早于确认与文档残留；已修并补第 5 项 native 测试；随后补第 6 项关闭内部引导↔自由切换；终核“可提交（无阻断）”；代码 `674deff` / CI [run 81](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51314867116) success。

## 边界（不夸大）

- 上述入口加 guard（含 `BookReader` 引导→自由）；自由翻读→引导共读（无 active decision）、导学/绘本/点图内部功能不弹新的确认；自由翻读/听词点图里点 header 模式切换不弹（无 active decision/outcome），但会关闭覆盖层；`startLive`/`selectDemoObject` guard 暂无直接 native 用例。
- 确认后仍为原有 `interrupted` 语义，不补写未完成原因之外的证据、不自动完成当前活动、不自动推进下一活动。
- 重规划/教学决策逻辑不变；无持久化 schema/备份格式变化（仅交互层确认）。
- 真实设备上的原生确认框、触控/键盘可达性未验收；**V1.0 仍是未通过发布门禁的 RC**：realtime（缺 workspace）、真机/麦克风摄像头、HTTPS/平台限流/法务仍未验收；C 模型服务迁移等仍在。

## 回滚

- 删除 `confirmLeaveActiveActivity` 与各 guard、`BookReader` 的 boolean 返回与 `requestEndGuidedReading`、`startLive` 的 `switchConfirmed` 选项、`changeMode` 新增的覆盖层关闭；删除 6 项新测试、ADR 0036 与文档计数。无存储/接口变化，回滚后恢复直接切换语义。
