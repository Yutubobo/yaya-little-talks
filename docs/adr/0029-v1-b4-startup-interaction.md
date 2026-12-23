# ADR 0029：V1.0 B4 启动就绪检查、启动防双击、下一步 CTA 与退出保护

- 状态：Accepted（V1.0 收尾阶段 B4，部分完成：按钮级二次确认仍为残余）
- 日期：2026-12-23
- 基线：`f436144`（V1.0 B3 + CI 记录）
- 相关：`docs/release/v1.0-blockers.md` P2「启动/配置」；V1.0 方案 §1.2 启动与初始化、§4 家长控制
- 范围：启动/配置可用性提示、`startLive` 防双击/可取消、`nextLessonPlan` 的 `start_now` 步骤 CTA、页面离开保护；**不改**教学状态机/证据/评估，不做纯语音降级或大改布局。

## 背景

阶段 A 审计 P2 指出：
- `/api/config` 不可达时被替换成 `configured:false` 的假配置，页头仍可能显示“百炼已就绪”，用户无法区分“服务没开”“百炼未配置”“已就绪”，也没有重试入口/首启提示。
- `startLive` 在 `chooseDecisionFor` 等异步窗口内没有 in-flight 防双击；`starting` 只看 `realtime.phase`，双点可能并发启动/重复 offer。
- `nextLessonPlan.steps[0]` 是 `start_now` 时没有“开始下一步”入口，家长只能自行找对应模式按钮。
- 进行中的实时/导学/绘本/点图直接刷新/关闭页面没有保护；结束/跳过/退出按钮亦无二次确认（本轮只完成页面离开保护）。

## 决策

### 1. 启动配置就绪状态机（`App.tsx`）

- `configStatus: 'loading' | 'ready' | 'unconfigured' | 'unreachable'`；`refreshConfig()` 用请求序号 `configRequestSeqRef` 防过期响应，成功：
  - `configured:true` → `config=value`、`status='ready'`、`mode='live'`；
  - `configured:false` → `config=value`、`status='unconfigured'`、`mode='demo'`；
  - 非 2xx/网络异常 → `config=null`、`status='unreachable'`（不再用假 `configured:false` 对象冒充成功配置）。
- 页头连接态（实际渲染顺序）：
  - `mode==='demo'` → `体验演示`（初始加载、未配置、不可达时 mode 均为 demo，因此这些状态页头显示“体验演示”；错误/未配置细节由下方配置检查横幅说明）；
  - live active → `实时对话中`；
  - 其余：`configStatus==='loading'` → `检查配置中`；`config?.configured` → `百炼已就绪`；`unreachable` → `服务未连接`；否则 `实时未配置`。
  - 关键点：**unconfigured/unreachable 时绝不显示“百炼已就绪”**；只有 `configured:true` 才进入 live 并显示已就绪。
- 主导航下新增 `aria-label="启动与配置检查"` 横幅（`role=alert` for unreachable，`role=status` for unconfigured）：
  - unreachable：明确“无法连接本机服务 / 没有收到 /api/config 响应”，提示确认服务已启动（默认 `与当前页面同源的地址（默认端口 5173）`），当前仍可用演示与内置课程；
  - unconfigured：明确“演示与内置课程可用；百炼实时对话、识图与语音尚未配置”，提示在本机 `.env` 配置百炼 Key 并重启（详见 README「安装与启动」）；
  - 两种都有“重新检查”按钮；加载中不显示横幅（页头实际仍显示“体验演示”，因 mode 初始 demo 且判断优先；见 known-limitations 与 ADR 0033）。
- 只有 `configured:true` 才显示模式切换；未配置/不可达时不显示“百炼已就绪”，不假装实时可用。演示与内置课程保持可用。

### 2. 实时启动防双击与取消（`App.tsx`）

- 状态/ref：`liveStartPending`、`liveStartInFlightRef`、`liveStartSeqRef`；`starting` 包含 `liveStartPending`（影响主按钮 label/disabled、模式按钮、CTA 禁用与加载图标）。
- `startLive` 为薄包装：ref 已占则直接 return；否则置 ref/pending、递增 seq、`await startLiveImpl(seq)`，`finally` 清 ref/pending。`startLiveImpl` 保留原逻辑。
- 在 `await chooseDecisionFor(...)` 后校验 seq；不一致直接 return（不 record decision/不 `realtime.start`）；`realtime.start` catch 中 seq 不一致也直接 return（不误报启动失败/toast）。
- 可能抢占启动的动作调用 `cancelPendingLiveStart()`（递增 seq，并立即清 inFlight/pending 以允许马上重新开始；旧启动的 `finally` 仅在 seq 仍属于自己时清锁，旧续体静默退出）：
  - `pauseLiveLesson` / `skipLiveLesson`（若 `liveStartPending` 显示“已取消启动” toast）；
  - `changeMode`、`selectDemoObject`、`openGuidedLesson`、`openPointGame`、`openBook`、`clearLearning`、`clearAllData`、`importBackup`。
- UI：`point-game-button` 在 `starting`（pending + requesting/connecting）时禁用；`guided-lesson-button` 在 `guidedOpening || starting` 时禁用（避免连接窗口背后切活动；否则 `cancelPendingLiveStart` 已无法阻止进入连接的会话）；`start_now` CTA 在 pending/starting/active/各活动打开时禁用；启动期间仍显示结束/跳过以便取消。设置内的绘本入口等既有入口不在该禁用范围，不宣称能停止已开始连接的会话。
- 结果：同步双点只发出 1 次 `/api/realtime/offer`（`v1StartupInteraction.spec.ts` 断言 1，250ms 后仍为 1）。

### 3. 下一课计划 `start_now` CTA

- `startReadyPlanStep(step)`（App 内）按当前课程 `findActivityRef(step.activityKey)` 的真实活动类型分发：
  - `live_dialogue`：未配置时 toast 提示并 return；配置可用时切 `mode='live'` 并 `startLive()`；
  - `guided_words`：`openGuidedLesson(ref.key)`（新增可选 `preferredActivityKey` 参数，确保从计划 CTA 打开的是该步骤的活动；普通按钮改为 `() => openGuidedLesson()`，避免把点击事件当参数）；
  - `guided_reading`：取 `prompts[0]`，在 `bookOptions` 找到绘本，`openBook(book, pageIndex, 'guided')`；
  - 活动不在当前课程/绘本缺失 → 明确 toast，不静默失败。
- 计划预览中仅 `data-readiness="start_now"` 的步骤渲染按钮“开始下一步：{activityTitle}”；其他步骤保持 `after_previous_step` 无按钮。`startReadyPlanStep` 不新造计划/决策，沿用现有 `openGuidedLesson`/`startLive`/`openBook` 的 decision→plan→run→outcome 链。
- 仅 first ready step（`nextLessonPlan` 已由规则产生）有 CTA；不实现“一步完成后自动开始下一步”。

### 4. 页面离开保护（beforeunload）

- 当 `hasActiveLearningView = starting || realtime.active || guidedLesson !== null || bookSession !== null || pointGameOpen` 时注册 `beforeunload`：`event.preventDefault(); event.returnValue=''`；无活动时移除。
- 浏览器会弹出原生离开确认；测试确认进行中导学 reload 触发 `beforeunload` dialog，接受后可正常重载。
- **复核阻断修复（verifier34）**：导学中打开设置→“清除全部本机数据”时，旧实现会因 `guidedLesson` 仍非 null 在自身 reload 上再弹 beforeunload；用户若选“留在页面”，未 reload 的旧内存随后会把已清空的学习数据写回。修复：
  - `clearAllData` 在确认**之后**才 `cancelPendingLiveStart()` 并设 `suppressBeforeUnloadRef.current=true`，同时 `setGuidedLesson(null); setBookSession(null); setPointGameOpen(false); setGuidedReplanStrategy(null); setLastPlayedSentence(null)`（reload 前的内存也退出旧活动）；
  - `onBeforeUnload` 首先检查 `suppressBeforeUnloadRef.current`，应用自己的全清 reload 永不弹确认；
  - `importBackup`/`clearLearning` 的 `cancelPendingLiveStart()` 也移到确认之后（取消确认不再误取消正在启动的 live）；
  - 回归测试断言：导学中清空全部只出现 `confirm`、无 `beforeunload`，reload 后导学消失且 classroom/evidence 不回写。
- CTA 的 live 分支在配置 `loading`/`unreachable`/`unconfigured` 分别给出更准确 toast（不再一律“尚未配置”）。
- **未做**：结束学习/跳过当前活动/退出导学/退出绘本/退出点图按钮的二次确认（仍一键收尾/立即写 outcome），不伪造“已完成退出确认”。

## 测试与验证

- 新增 `tests/v1StartupInteraction.spec.ts`（8）：
  1. 服务不可达 → `role=alert` 配置检查横幅、错误文案、无实时入口；点“重新检查”成功 → 模式入口出现、百炼已就绪、横幅消失。
  2. 未配置 → `role=status` 横幅，区分演示可用/实时未配置；不显示“百炼已就绪”/实时；主按钮演示仍可用。
  3. 同步双点“开始和芽芽对话” → 仅 1 个实时 offer（250ms 后仍 1；无防双击会 2）。
  4. 预置 live 已完成 → 下一课计划首步为听词点图 `start_now`，点“开始下一步：听词点图” → 直接打开“吃饭与喝水 · 听词点图”导学，decision.activityKey 指向该 words 活动。
  5. 打开导学后刷新 → 记录到底层 `beforeunload` dialog，接受后重载成功。
  6. 导学中经设置清空全部 → 只出现 `confirm`、无 `beforeunload`；reload 后旧导学与 classroom/evidence 不复活（verifier34 阻断回归）。
  7. CTA 的 live 分支（harness）→ 点击后产生 1 次实时 offer 并进入可结束的 live。
  8. 全部 live/听词点图完成后 `start_now` 为引导共读 → CTA 直接打开“绘本引导共读”阅读器。
- 既有全量回归：Node **480**、Playwright **123**、build 主 JS **736,373 B（736.37KB，index-DfrZaoTC.js）**；CI [run 59](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51207846790) success（`1b08e67`）。旧配置/启动/实时/导学/跳过/备份/报告回归包含在 123 全量中；曾因 pending 锁不释放失败的两个既有重复启动 ui 用例已通过取消锁修复并单独 2/2 通过。
- 无新 Node 测试（本轮为 UI 交互/配置状态；纯配置状态机无独立模块）。

## 边界/残余

- **退出确认不完整**：页面关闭/刷新有 beforeunload；结束学习/跳过当前活动/退出导学/退出绘本/退出点图仍一键执行，无应用内二次确认。**B4 因此只能标“部分完成”**。
- **纯语音降级未做**：实时仍默认请求 camera+audio，无音频-only 路径；摄像头权限拒绝仍阻断实时（已有提示与恢复说明）；真机权限/音频未验收。
- 配置未配置/不可达时不做自动轮询/自动重试（手动“重新检查”）；`/api/config` 错误只按 HTTP 失败/异常处理，无更细错误码区分。
- `/api/config` 请求**当时没有超时**：若请求悬挂，`configStatus` 会长期停在 loading、横幅不出现（demo 仍可用，可手动刷新页面）；未做超时/取消的自动降级。配置重试竞态由请求序号保证：旧慢响应不会覆盖新结果。**后续 ADR 0033 已补 4 秒超时 + 一次自动重试（含 timeout/unreachable 文案与取消）**。
- CTA 只覆盖 `nextLessonPlan.steps` 的第一个 `start_now`；guided_reading CTA 已用 UI 用例到达“绘本引导共读”，但未做整本读完/outcome 的 CTA 专项 E2E（其他 guidedReading 用例覆盖）；live CTA 需要已配置，否则 toast。
- `startLive` 取消路径（结束/跳过在 pending 中）只由 seq 逻辑保证，尚未单独 UI 断言；防双击由 offer 计数断言。
- 本轮未改运行时隐私文案/默认监听/鉴权/口令（E）；未改 Agent（C）；未做真实设备/真实百炼验收（D）；未做 F 发布文档。

## 回滚

- 回退 `src/App.tsx`（configStatus/refreshConfig/banner、liveStartPending/seq、startReadyPlanStep/CTA、beforeunload）、`src/styles.css` 的 startup/CTA 样式、`tests/v1StartupInteraction.spec.ts`、本 ADR 与 docs 计数；旧 `/api/config` 失败回退假配置行为恢复。
- 无存储 schema 变化；本轮不写新 localStorage 键。
