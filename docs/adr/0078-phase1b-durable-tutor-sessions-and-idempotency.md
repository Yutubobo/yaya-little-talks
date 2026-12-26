# ADR 0078：Tutor V2 持久会话与 `turnId` 幂等（默认关闭，Node 本地 SQLite）

> 状态：已采纳（2026-12-26）。范围：V2.5 Phase 1B；默认关闭。

## 背景

Phase 1A 只增加默认关闭的生成式文本表达层；Tutor V2 仍使用进程内 `Map` 会话（上限 200、重启丢失），没有 `turnId`/请求哈希/幂等重放，也没有持久状态版本。V2.5 要求 Session 持久化、重启恢复、重复提交不重复计分/不重复调用模型，并保留 V1 回归与默认关闭可回滚边界。一次性引入外部数据库/多实例服务不符合当前本地单机阶段和最小差异原则。

## 决策

1. 新增独立默认关闭 `YAYA_TUTOR_SESSION_V2_ENABLED`（`tutorSession`），必须同时开 `tutor`。关闭时保持原有内存 `Map`；Node 服务仅在开启时动态导入并打开本地 SQLite，打不开/版本不符 fail-fast；开启但没有 store 时返回 `tutor_session_unavailable`，不悄悄回退内存。
2. 新增 `server/tutorSessionStore.mjs`，使用 Node 内置 `node:sqlite`、WAL、`user_version=1`、两个表（sessions/turns）。只持久化结构化 state、稳定请求哈希、已完成响应与幂等元数据；**不存原始请求文本/音频/转写/完整历史**。默认 DB `tutor-sessions/.data/tutor-sessions.sqlite3`（忽略）、可用 `YAYA_TUTOR_SESSION_DB_PATH` 覆盖，TTL 24 小时。
3. 请求可带 `turnId`（格式白名单），客户端每个新回合生成一个；持久化路径对同 session 做同进程串行队列、SQLite `BEGIN IMMEDIATE` 先写 `processing` 占位，再执行规则/检索/生成，完成后在事务中校验 `stateVersion` 并写回 state + completed response。重复已完成同哈希请求返回原响应、不重复调用模型/生成/证据；同 turnId 不同哈希 409；并发冲突 409 不覆盖；SQLite 故障 503。
4. 持久化路径下首轮/后续轮从 store 读取 state；重启后恢复 pending/目标/证据提案状态。生成层和 memory 的现有默认关闭 flag 顺序不变。只把 state/validated response 放库，不把原话作为键或字段；turn 响应存储本身是幂等重放所必需。
5. 回滚设 `YAYA_TUTOR_SESSION_V2_ENABLED=0` 并重启回到进程内 Map；不删已有本机会话 DB，不与 Memory/Observability DB 混用。预检/回滚手册/回滚演练加入临时会话 DB 隔离/hash 检查。

## 未选择的替代方案

- 继续仅用进程内 Map：无法重启恢复/幂等，不能满足 Phase 1。
- 为幂等存储原始请求 JSON 便于比对：扩大儿童原话持久面；改用稳定 SHA-256 哈希（键序无关），原文不落库。
- 开启持久化但 DB 失败静默用内存：会掩盖数据未持久化问题；按 fail-closed 返回 503/启动失败。
- 在本切片直接切 V1 主入口或引入 Redis/云数据库/常驻清理器：超出最小工程切片，保留后续单独评估/回滚。

## 后果与边界

- 满足 Phase 1B 的“重启恢复 + 重复提交幂等 + 并发状态版本保护 + 默认关闭/可回滚”工程基础；**不等同 V2.5 Phase 1 完成**：主入口切换、Context Builder、Evaluator/Evidence/FSRS 自动闭环、20 条教学评测、多实例/身份权限仍未做。
- 同进程串行 + SQLite 乐观锁只保护当前 Node 进程/本机会话库；未实现跨进程 session 锁、processing 超时接管、失败重试/后台清理/轮转/加密/备份；TTL 仅阻止恢复过期会话，不清历史行；重复请求需要客户端传稳定 turnId，旧客户端缺失时仍可用但不保证幂等。
- `learnerId` 是应用层隔离键，不是认证身份；开启 flag 前需按本地学习数据保护该 SQLite。无真实 Key live、无真实家庭长期/并发压测/生产部署验证。

详见 [Phase 1B 实现/边界/测试](../architecture/v2.5-phase1b-session-persistence.md)。
