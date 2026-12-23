# ADR 0032：V1.0 B4/E 残余——结束/跳过/退出按钮级二次确认

- 状态：Accepted（关闭 B4/E 的“按钮级退出确认”残余）
- 日期：2026-12-23
- 基线：`3bd396b`（D/F 文档 CI run 66 success）
- 相关：ADR 0029（B4 启动/交互）、ADR 0031（E 安全隐私）；`docs/release/v1.0-known-limitations.md`、`v1.0-release-checklist.md`

## 背景

阶段 A/E 审计与发布清单指出：结束学习、跳过当前活动、退出导学小课堂、退出绘本、退出听词点图仍是一键立即收尾并写 outcome；B4 的 beforeunload 只保护页面离开，不是应用内按钮级二次确认；E 的“关键操作（删除、覆盖恢复、退出课堂）有合理确认”因此不完整。B4/E 之前只把该残余如实写入已知限制。

## 决策

### 1. 使用原生 `window.confirm`，与导入/清空/全清既有确认一致

- 沿用应用既有 `window.confirm`（导入替换、清空学习、清除全部本机数据、清空性能样本），不新造自定义模态或焦点/滚动管理；确认文案明确后果。
- 浏览器原生对话框的样式/位置随浏览器；不改变自动播放/媒体权限策略。

### 2. 只对“用户显式结束/跳过/退出”请求确认，不打断正常完成

- 实时课堂：
  - “结束学习”（aria-label `结束学习`）→ `requestPauseLiveLesson`：`确认结束当前实时学习？已听过的句子会保留；本次课堂会记为提前结束。` → 确认后仍走原 `pauseLiveLesson`（flush 参与窗口/助手消息、取消识物、停止、settle interrupted）。
  - “跳过当前活动” → `requestSkipLiveLesson`：`确认跳过当前实时活动？跳过本身不记为学习证据，也不会自动推进新内容。` → 确认后仍走原 `skipLiveLesson`（丢弃待结算曝光、reopen 自动完成、settle interrupted + parent_skip）。
- 导学小课堂（`GuidedLesson`）：
  - X（`退出导学小课堂`）→ 新可选 prop `onRequestClose`（App 传 `requestCloseGuidedLesson`）：`确认退出导学小课堂？已完成的记录保留；未完成的目标会按提前结束如实记录。` → 确认后原 `closeGuidedLesson`。
  - 跳过 → `onSkip` 改由 App 包装 `requestSkipGuidedLesson`：`确认跳过当前导学活动？跳过本身不记为学习证据，也不会自动推进。`
  - 结果页“完成”按钮仍直接 `onClose`（不确认）；“再练一次”不确认。
- 绘本：
  - `BookReader`（自由翻读与引导共读）新增可选 `onRequestClose`；X（`退出绘本`）用它 → App `requestCloseBook`：`确认退出绘本共读？本次阅读会关闭；已读记录保留，不会因此记为完成或新掌握。` → 确认后原 `closeBook`（引导共读有 active decision 时 settle interrupted；自由翻读无 decision 时仅关闭，不写 outcome）。
  - 引导共读跳过：`onGuidedSkip` 改由 App `requestSkipBookReading`：`确认跳过当前绘本共读？跳过本身不记为学习证据，也不会自动推进。`
  - 正常读完自动 `wrapping` 计时器、结果页“完成”、切换自由/引导共读仍直接走原 handler，不弹“退出”确认；自由翻读的翻页/计时自动收尾也不弹。
- 听词点图（`ListenAndPoint`）：
  - 新增可选 `onRequestClose`；两处 X（`退出听词点图`）→ App `requestClosePointGame`：`确认退出听词点图？本局点按记录会保留，不会因此记为完成或新掌握。` → 确认后原 `closePointGame`（听词点图不在 decision 链，仅关闭/解除 loop pause，不写 outcome）。

### 3. 确认取消 = 完全无副作用

- `window.confirm` 返回 false 时直接 return，不调用原 handler：不写 outcome、不改 sessionSignals parentPaused/parentSkipped、不 stop realtime、不关闭 overlay、不 flush 参与窗口。
- 确认后行为、outcome/evidence/classroom 语义与原 handler 完全一致（只是多一次确认前置）。

### 4. 测试夹具

- 新增 `tests/fixtures.ts`：默认 `exitConfirmMode='accept'`，在页面 init 时仅把本轮 `确认(结束|跳过|退出)…` 消息的 `window.confirm` 自动返回 true；其它原生确认（导入/清空/全清/卸载 beforeunload）仍走 Playwright dialog 事件，原有 dismiss/accept 测试不受影响。
- 所有 `.spec.ts` 改从 `./fixtures` 导入 `test/expect`（类型 Page 继续 re-export），现有测试点击“结束/跳过/退出”行为保持不变（自动接受确认）；不改动任何既有断言。
- 新增 `tests/v1ExitConfirmation.spec.ts`（**7**）使用 `test.use({ exitConfirmMode: 'native' })`，断言 dialog 文案与 **dismiss 后 UI 保留 / accept 后才关闭或写结果**；有 decision/outcome 的路径（实时、导学、引导共读）另断言 dismiss 后最新 outcome 仍为空、accept 后写 interrupted/家长跳过；无 decision 的路径（自由翻读、听词点图）只断言 UI 保留/关闭：
  1. 实时“结束”：dismiss 保留且无 outcome；accept 后无结束按钮且 outcome interrupted；
  2. 实时“跳过”：dismiss 保留且无 outcome；accept 后结束且 resultSummary 为家长跳过；
  3. 导学退出 + 跳过：各自 dismiss 保留、accept 写“退出导学小课堂”/“家长跳过当前活动”；
  4. 自由翻读“退出绘本”：dismiss 保留；accept 关闭（无 decision/outcome，不断言 outcome）；
  5. 听词点图“退出”：dismiss 保留；accept 关闭（无 decision/outcome）；
  6. 绘本引导共读退出 + 跳过：dismiss 后仍在且无 outcome；accept 后关闭、outcome interrupted 且 resultSummary 为退出/家长跳过；
  7. 绘本引导共读正常完成：走完 3 个任务点“完成”，断言 0 个 dialog 且关闭（证明正常完成不弹确认）。
- 既有针对性回归：`decisionOutcome`（11）、`guidedReading`（3）、`v1SkipConsistency`（3）、`v1StartupInteraction`（8）共 25 通过；全量 Playwright **130 pass**（原 123 + 7；4.4m）。

## 验证与计数

- 新增/改代码：`src/App.tsx`（7 个 request 包装 + props 接线）、`GuidedLesson.tsx`/`GuidedBookReader.tsx`/`BookReader.tsx`/`ListenAndPoint.tsx`（可选 `onRequestClose`；正常完成路径不变）、`tests/fixtures.ts`、`tests/v1ExitConfirmation.spec.ts`、25 个 spec import。
- Node 套件不变（无服务端改动）：**493 pass**；Playwright **130 pass**；build **747.54KB**（`index-CjQLcmdF.js` 747,541B）。
- 独立复核：一审发现 2 处旧文档口径/测试覆盖与文案问题；已补引导共读 confirm 与正常完成不弹 native 用例（5→7）、修正文案、补 outcome 断言与文档；复验“可提交、无阻断”。代码提交 `87ba298`，CI [run 67](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51257025533) success。

## 边界（不夸大）

- 本次覆盖**显式按钮**：实时结束/跳过、导学退出/跳过、绘本退出（自由/引导）/引导跳过、听词点图退出。**未逐一确认的入口**：从当前活动直接点另一个活动/模式（如导学中直接开绘本、实时中切点图）、`openBook`/`openGuidedLesson` 等的切换仍按既有 `settleActiveDecision('interrupted', ...)` 直接收束；它们不是“退出按钮”，已在 known-limitations 记录；如需全入口确认应另立任务评估测试/交互成本。（**后续 ADR 0036 已补实时→听词点图/导学/演示/从设置开绘本等主要直接切换入口；内部引导↔自由翻读切换仍未加新确认。**）
- 正常完成/自动收尾（导学全部完成点“完成”、绘本读完自动 wrapping、结果页“完成”）**不弹确认**；引导共读正常完成点“完成”有 native 测试证明 0 dialog；自动 wrapping 与切换自由/引导共读按代码不经过 confirm（未单独 native 断言）；guided→free 会写“切换到自由翻读” interrupted，属既有行为。
- 原生确认不可被页面自定义样式；无“本次不再询问”；无键盘自定义陷阱（浏览器原生可 Escape/取消）；beforeunload 仍依赖浏览器提示，不能保证每个浏览器都显示。
- 真实设备触控/语音/录音等 D 项仍未验收；纯语音（后续 ADR 0034 补手动模式；无自动降级）、config 超时/自动重试（后续 ADR 0033）、真实托管/HTTPS/平台限流/法务/渗透等残余不变。
- 测试夹具 `exitConfirmMode='accept'` 只影响自动化测试，不在生产构建中；生产仍弹真实原生确认。

## 回滚

- 删除 `request*` 包装，把 JSX 的 `onClick`/`onRequestClose`/`onSkip` 改回原 handler/仅 `onClose`；删除各组件可选 `onRequestClose` prop；删除 `tests/fixtures.ts` 与 `v1ExitConfirmation.spec.ts`，spec import 改回 `@playwright/test`。无持久化/数据格式变化。
