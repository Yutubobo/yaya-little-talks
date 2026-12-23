# ADR 0033：V1.0 B4 残余——`/api/config` 超时与一次自动重试

- 状态：Accepted（关闭 B4 的“config 无超时/不自动重试”残余）
- 日期：2026-12-23
- 基线：`a921483`（ADR 0032 文档 CI run 68 success）
- 相关：ADR 0029（B4 启动/配置状态机）、ADR 0032（按钮确认）；`docs/release/v1.0-known-limitations.md`

## 背景

阶段 A/B4 审计指出：`/api/config` 请求没有超时，服务挂起/半开连接时 `configStatus` 会永久停在 `loading`；初次失败不自动重试，只能家长手动点“重新检查”。B4 只做了配置状态机/横幅/手动重检、防双击、CTA 与 beforeunload，随后只在已知限制中标注“config 无超时/自动重试”。本轮补上。

## 决策

### 1. 每次 `GET /api/config` 4 秒硬超时（AbortController）

- 常量（`src/App.tsx`）：`CONFIG_REQUEST_TIMEOUT_MS = 4000`、`CONFIG_RETRY_DELAY_MS = 500`、`CONFIG_MAX_ATTEMPTS = 2`。
- `refreshConfig` 每次尝试新建 `AbortController`，`fetch(apiUrl('/config'), { signal })`；`window.setTimeout(4000)` 到点设置本地 `timedOut=true` 并 `abort()`；`finally` 清理计时器。
- 新请求/卸载时：`configRequestSeqRef` 递增 + `configAbortRef.current?.abort()`；旧请求 catch 后发现 seq 不匹配直接 return，不写状态（防止过期响应/卸载后写回）。
- 只有 `timedOut` 的 AbortError 归为 `timeout`；HTTP 非 2xx、网络错误、JSON 解析错误等归为 `unreachable`。

### 2. 初次失败自动重试一次（总 2 次尝试）

- 第 1 次失败后等 500ms 自动发起第 2 次（不要求家长已点按钮）；第 2 次失败才落到 `configStatus='unreachable'`。
- 手动“重新检查”走同一 `refreshConfig`（同样最多 2 次尝试），保持行为一致。
- `configured:false` 是 2xx 的合法配置结果，**不重试**，直接 `unconfigured`。
- 无指数退避/无限重试/后台轮询；每次循环上限 2 次、4s/次。

### 3. 失败原因区分与文案

- 新增 `configFailureReason: 'timeout' | 'unreachable' | null`；成功时清空。
- `configStatus='unreachable'` 的 `role=alert` 横幅：
  - `configFailureReason='timeout'`：标题“配置检查超时”；正文“/api/config 在 4 秒内没有响应（已自动重试一次）。请确认本机服务已启动（当前页面地址；默认端口 5173，可用 PORT 配置）后点‘重新检查’。当前仍可用演示与内置课程；实时对话、识物与语音不可用。”
  - 否则：标题“无法连接本机服务”；正文“没有收到 /api/config 响应（已自动重试一次）。请确认……”；
  - 两种失败都保留“重新检查”按钮、演示/内置课程、不显示“百炼已就绪”/实时入口（原 B4 行为）。
- `configStatus='loading'` 时不新增阻塞模态；家长可继续使用演示/内置课程。**页头实际仍显示“体验演示”**（`mode` 初始为 demo 且页头判断 `mode === 'demo'` 优先；这是 B4 既有行为/已知限制，本次未改页头顺序，不能宣称加载期显示“检查配置中”）。

### 4. 轮询/测试注意：React StrictMode

- 开发/测试的 StrictMode 首次挂载会执行 effect 两次：第一次请求可能已被 cleanup abort（也计入 mock 路由调用数），第二次挂载再走正常 2 次尝试；因此测试对超时失败路径断言 `calls 2..3`（至少首轮+自动重试，且绝不无限重试）；重试成功路径通常观察到 3 次（含首次挂载被取消的那次）。生产构建不双挂载。

## 测试与验证

- 新增 3 项 `tests/v1StartupInteraction.spec.ts`（考虑 StrictMode：首次挂载的请求可能被 cleanup 取消，因此前两次 mock 都失败/不响应，确保第二次挂载后的首次真实尝试失败、自动重试才成功）：
  1. 前两次 `/api/config` 返回 503，第三次成功 → 无需点击即恢复“百炼已就绪”/实时入口，无 alert；calls 3..4；
  2. 前两次请求故意不响应（4.6s 后 abort）→ 4 秒超时中止并自动重试成功 → 实时入口/“百炼已就绪”恢复，calls 3..4；用例耗时 ~5.8s 证明确实等到超时；
  3. 两次真实尝试都不响应（StrictMode 首次挂载取消的请求额外计）→ 出现 `role=alert`“启动与配置检查”，文案含“配置检查超时 / 4 秒内没有响应 / 已自动重试一次 / 演示与内置课程”，无实时入口，演示主按钮可用；calls 2..3。
- `v1StartupInteraction.spec.ts` 全 11 项通过；既有启动失败/手动重检测试仍通过（首次 503 后 600ms 内自动重试仍失败→alert，再点手动成功）。
- 全量 Playwright **133 pass**（4.7m；123 + 7 按钮确认 + 3 config；强化测试后 3 项定向 17.9s、最终 `v1StartupInteraction` 11 项 26.2s 全通过）；Node **493**（仅前端改动，无服务端变化）；build **748.46KB**（`index-CvJreNCU.js` 748,460B）。
- 独立复核：verifier35 首轮发现“失败横幅误写 8787 端口 / known-limitations 旧计数 / ADR 加载期页头口径 / StrictMode 次数”等；已统一为当前页面地址+默认 5173、同步计数并修正文档；代码 `75c6ffe`，CI [run 69](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51272043490) success。

## 边界（不夸大）

- 固定 4s 超时/1 次自动重试/500ms 间隔，不可通过 env 配置；没有指数退避、熔断、后台轮询或“重试中”倒计时；若真实服务 >4s 才响应，会先显示超时（可手动再查）。
- 只覆盖 `/api/config`；其它 API（plan/talk/identify 等）的既有超时/重试策略不变。
- 自动重试期间状态为 `loading`；页头实际仍显示“体验演示”（见上），不展示尝试次数，只在失败横幅说明“已自动重试一次”。
- AbortController 依赖现代浏览器（Chrome/Edge/Safari/Firefox 现行版本）；无真实弱网/半开连接真机验收（D 仍全部未验收）。
- 未做纯语音（后续 ADR 0034 补手动模式；无自动降级）、guided_reading 整本读完 E2E（后续 `v1StartupInteraction` 扩展关闭）、直接切换活动入口确认等 B4 残余（后续主要入口由 ADR 0036 补上）；未改变 C/E/D/F 其它边界。

## 回滚

- 还原 `src/App.tsx` 的 3 个常量、`configFailureReason/configAbortRef`、`refreshConfig` 循环与超时逻辑、alert 文案分支、`tests/v1StartupInteraction.spec.ts` 的 3 项新测试及文档计数；无持久化/schema/接口变化。
