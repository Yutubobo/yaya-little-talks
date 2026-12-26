# ADR 0071：管理员观测面板以独立默认关闭开关展示既有真实用量/延迟汇总

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 J / Admin Observability UI

## 背景

Node 与 serverless 的 `providerUsage`（文本/vision/TTS 真实 usage 有则记）与本机 `serverLatency`（knowledge_search/tutor_v2_turn handler P50/P95）已存在于需管理员鉴权的 overview API，但 `AdminApp` 尚无展示。API 有数据、UI 看不到，不利于管理员理解真实成本和本机延迟。必须保持这些数据是每进程/isolate 内存窗口、非真实账单/客户端延迟；仍要遵循新 V2 能力默认关闭，不能改变鉴权或重复采集。

## 决定

1. 新增独立默认关闭 flag `YAYA_ADMIN_OBSERVABILITY_V2_ENABLED`（`v2Features.adminObservability`）；Node 与 serverless 的 `/admin/overview` 在既有鉴权后附只读 `v2Features` 快照，供调试台无需新公开请求地判断。预检/回滚手册纳入。
2. `AdminApp` 仅在登录后 `overview.v2Features.adminObservability===true` 时展示 `admin-observability` 面板：Provider Usage 按路由展示 calls/prompt/completion/total/cached/reasoning；服务端 handler 延迟按路由展示 samples/P50/P95/max/5xx（serverless 无该字段时显示空态）。全部只读复用 overview 数据，不新增请求/接口/存储/模型/采集。
3. 面板固定边界文案：真实 token usage 才记，缺失不估算；进程/isolate 内存，冷启动清零，不跨实例，不是账单；serverLatency 只是本机 handler wall-clock，不是客户端/语音首响应/GPU/账单；不保存 prompt/原话/图片/音频/ID。默认关闭不渲染；既有管理员鉴权/Cookie/V1/V2 逻辑不变。

## 后果

- 好处：管理员能在同一受保护调试台看见真实 usage 与 handler 延迟分布，信息可解释，默认关闭且无新增隐私/成本面。
- 局限：只是展示已有每实例内存数据，不补 Realtime/声音实验用量或跨实例/持久化/真实账单/GPU/客户端延迟；仍不能宣称 Phase 6 或生产验收完成。
