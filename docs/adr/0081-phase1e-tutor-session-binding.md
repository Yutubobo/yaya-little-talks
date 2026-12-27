# ADR 0081：V2.5 Phase 1E 的 Tutor V2 服务端会话能力绑定（默认关闭）

> 状态：已采纳（2026-12-27）。范围：V2.5 Phase 1E / Phase 3 Session 方向的最小切片；默认关闭。

## 背景

Phase 1B/1D 之后，V2 服务端按 `(learnerId, sessionId)` 存储会话与 `turnId` 幂等，但这两个 ID 仍由客户端自行声明。知道/猜到别人 `learnerId+sessionId+turnId` 的调用方可以继续会话或读取已存 completed 响应；计划要求“learner/session 复合权限校验”“session 与 learner 强绑定”。项目没有账号/家庭身份系统，本轮不能把它伪装成已有。

## 决策

1. 新增独立默认关闭 `YAYA_TUTOR_SESSION_BINDING_V2_ENABLED`（`tutorSessionBinding`，`/api/config.v2Features.tutorSessionBinding`），须 `tutor` 开启；仅影响既有 Node `/api/teaching/turn` 的 V2 会话，不新增路由/依赖/模型调用/表。客户端为每个 V2 会话生成随机 `sessionBindingKey`（`tutor-bind-<UUID>`，白名单 16–128 位）。`useTutorV2Shadow` 仅内存持有并在新会话轮换；主入口 fetch、影子与面板文字演练只在 flag 开启时发送，默认请求形状不变。
2. 服务端只在首次成功回合绑定 `SHA-256(key)`，之后同一 learner/session 的回合与 completed-turn 重放都必须携带同一 key；缺失 → `403 session_binding_required`（不执行/不建会话），不匹配 → `403 session_binding_mismatch`（不返回已存响应/不新增 turn/不改账本）。校验在 `claimTurn` 的 `BEGIN IMMEDIATE` 事务内、早于 `existing` 重放返回；内存 Map 路径用独立 `inMemoryBindings` 哈希 Map 并随 LRU/新会话清理。绑定只在成功完成时落库/落内存，失败不绑定。
3. `claimTurn` 新增 `requireBinding`/`bindingHash` 选项，`completeTurn` 新增 `bindingHash`（活跃会话用 `COALESCE` 保留已绑定值，过期重置写入同一凭据）；只要会话行已有绑定就校验（含 state 已过 TTL 的 completed replay，过期只影响 state 是否恢复）；新增 `hashTutorSessionBinding`/`tutorSessionBindingMatches`。SQLite `tutor_sessions` 新增 nullable `binding_hash TEXT`，用 `PRAGMA table_info` 检测后 `ALTER TABLE` 自动补齐；**`PRAGMA user_version` 保持 1**，使上一版应用仍能打开同一 DB（additive nullable 列），避免 schema 版本升级阻断 flag 关闭后的代码回滚。旧会话行 `binding_hash=null`，下一次成功回合首次绑定。
4. 请求哈希 `hashTutorRequest` 排除 `sessionBindingKey`（由独立校验判定），避免开关切换破坏同 turnId 重放的哈希稳定；原始 key 不进 state/response/prompt/日志/DB，只存 64 位 hex 哈希。测试扫描 DB/WAL/SHM 字节确认原始 key 未写入。`loadSession` 增只读 `bindingHash`（可空）。
5. 错误只回固定错误码/短消息，不回显 key/hash；Phase 1C 主入口遇到 V2 403 仍按既有非 429 路径回退 V1 `/api/talk`；面板文字演练显示既有错误区，「新会话」/新实时会话轮换 key+sessionId。回滚：`YAYA_TUTOR_SESSION_BINDING_V2_ENABLED=0` 并重启/刷新即停校验，不删列/不删数据，旧代码仍可打开 DB。

## 未被采用的替代方案

- 新做账号/登录/家长角色系统：范围与风险过大，本轮没有真实身份/账号数据模型；先把每会话能力凭据与回滚做小。
- 把 `learnerId+sessionId` 继续当作权限或仅信任客户端：无法阻止已泄露/猜测 ID 的继续访问与 replay；不采用。
- 仅存原始 key 或把 key 放入 state/响应：会增加泄露面并进入备份/prompt/响应持久化；只存哈希，响应不含 key。
- 把 `user_version` 升为 2 并依赖旧代码回退时降级/删除列：会让上一版无法打开已迁移数据库，扩大代码回滚风险；additive 列 + user_version 1 更小。
- 将校验延伸到所有 V1 `/api/talk`/serverless：会改变 V1 稳定主链路与没有 V2 主入口的部署；不采用。

## 后果与边界

- 获得默认关闭、每会话随机能力凭据、仅存哈希、SQLite 持久化（与状态同事务）且前后版本兼容的 V2 服务端会话绑定；同 ID 猜测不再足够继续/重放已绑定会话，误用/越权路径有 403 测试。
- **仍不是 V2.5 Phase 1/Phase 3 完成**：不是真实账号/家庭/家长强认证或强制访问控制；没有凭据找回/撤销/轮换 UI、跨设备同步、多进程写绑定协调、端到端加密；没有模型 Evaluator/错因分类、完整 Context Builder、固定 20 条教学评测、真实教材/Vault、Memory 语义召回或真实多模态/真实教学验收。
- V1 `/api/talk`、Realtime 音频/播放、cards、Evidence/FSRS/Mastery、长期记忆、知识库、歌曲与家长备份边界未改。详情/测试见 [Phase 1E 说明](../architecture/v2.5-phase1e-session-binding.md)。
