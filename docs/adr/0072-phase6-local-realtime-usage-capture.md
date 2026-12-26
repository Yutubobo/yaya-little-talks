# ADR 0072：Realtime 用量仅做默认关闭的浏览器本地真实 usage 捕获，不上报伪造服务端账本

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 K / Realtime local usage

## 背景

Node 与 serverless 文本、vision、TTS 的 Provider Usage 已从上游真实响应捕获，但 Realtime 的音频/文本 token 计数只存在于浏览器收到的事件里（OpenAI Realtime 风格的 `response.done.response.usage`），SDP 交换本身没有可提取的 token 字段。若新增公开上报接口，客户端数据可被伪造且需新的限流/信任模型，不能谎称服务端已核实或账单；也不能把 SDP/时长/音频大小换算 token。因此优先在已有默认关闭的本地观测路径中保留客户端真实事件计数，并明确这是单浏览器、未上传、非账单。

## 决定

1. 新默认关闭 flag `YAYA_REALTIME_USAGE_V2_ENABLED`（`v2Features.realtimeUsage`）；不改 `/api/config` 之外的服务端 API，不新增接口/采集/依赖/模型/存储后端。
2. `useRealtimeTutor` 在 `response.done` 的 `response.usage`（或顶层 `message.usage`）存在时发可选回调；仅 flag 开启时 `App` 调用 `recordRealtimeUsage`。`shared/realtimeUsageV2.ts` 只接受真实非负整数 token 字段并规范化；缺失/非法/估算字段返回 null，不估算。固定输出计数/来源，忽略 transcript/音频/文本。
3. localStorage `yaya-realtime-usage-v1` 有界 100 条、responseId 去重，仅存 token 计数/时间/ID；不上传、不写 server providerUsage、不参与学习证据。管理员观测面板的 `adminObservability` 视图在同时开启 realtimeUsage 时只读显示本机汇总/清空；边界固定为某浏览器本地、非账单/非完整会话/非跨设备。
4. 回滚只需关 flag（即时停止新写入）并可清空本机样本/站点数据；文档/ADR/预检纳入。

## 后果

- 好处：上游 response.done 确有 token usage 时，管理员能在本机看到 Realtime 输入/输出/音频 token 计数，不新增伪造/未鉴权端点，不引入原话/音频上传。
- 限制：单浏览器、冷启动/清站点丢失、覆盖取决 provider 事件，未经服务端验证/账单对账；不覆盖声音实验/管理台试打或跨实例聚合，不代表 Phase 6 完成。
