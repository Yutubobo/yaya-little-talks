# ADR 0074：默认关闭的本地 SQLite 可观测持久化，仅扩大同机观测边界

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 M / local observability persistence

## 背景

现有 Provider Usage 与 serverLatency 账本只有每进程内存窗口，重启清零且不能在同一主机多个 Node 进程之间聚合。它们只含内容无关的路由、时间、token 计数、毫秒/状态/可选 RAG 阶段，适合可选本地持久化；但引入持久化会增加数据保留、并发写入与误用为“跨实例/账单”风险。不能把内存账本或假数据说成持久化、账单或 Phase 6 完成。

## 决定

1. 新增独立默认关闭 flag `YAYA_OBSERVABILITY_STORE_V2_ENABLED`（`v2Features.observabilityStore`），只影响 Node `server/index.mjs`；默认关闭时不导入 store、不建目录/DB，旧内存账本与 overview 形状不变。serverless 不启用此 store。
2. 用 Node 内置 `node:sqlite` 新建 `server/observabilityStore.mjs`（无新依赖），同一白名单/规范化/有界窗口语义写入本机 DB（默认 `observability/.data/observability.sqlite3`，已 gitignore，可 `YAYA_OBSERVABILITY_DB_PATH`）；WAL、busy_timeout、`BEGIN IMMEDIATE` 支持同机多连接；只保存既有内容无关字段和聚合/meta，不保存任何 prompt/原话/媒体/ID/密钥/路径。flag 开启但 DB 打不开则 fail-fast。
3. 持久账本保持 `providerUsage`/`serverLatency` 的既有字段与统计，仅增可选 `persistence`（`sqlite_local`、`durable:true`、本地进程共享、仅 Node 本地、writeErrors/边界）；管理员 overview 仍只在原鉴权后返回。`AdminApp` 只在 `adminObservability` 下据 persistence 改显准确的本地持久化文案，默认不改变。
4. 回滚只需关闭 flag 并重启回内存账本；不删除本机 DB。回滚演练用临时 observability DB 路径覆盖该 flag，并确认关闭期间文件哈希不变。文档/预检/marker 清单同步，明确仍非跨主机分布式聚合、真实账单、Realtime/声音实验用量、GPU/显存/生产 SLO。

## 后果

- 好处：可选同机持久累计与重启保留，不更改任何教学响应/模型调用/证据/Mastery，默认无行为改变，新增存储不包含儿童内容。
- 限制：本地 SQLite 不是分布式存储，没有加密/备份恢复/保留轮转/告警/并发压测；serverless 仍是每 isolate 内存；Phase 6 的跨主机聚合、真实账单/价格、服务端核验 Realtime、GPU/显存、真实生产 CI/回滚演练仍未完成。
