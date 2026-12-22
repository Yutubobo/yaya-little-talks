# ADR 0012：Phase D-2——离线 Outbox、幂等同步客户端、Feature Flag 与 RemoteRepository 骨架

- 状态：Accepted（客户端同步骨架 + 本地验证；**未接真实后端/认证/账号，feature flag 默认关闭，App 未接入**）
- 日期：2026-12-22
- 基线：`b68beeb`
- 前置：ADR 0011（D-1 Schema/RLS/契约/本地 Repository）

## 背景

D-1 已有云档案 Schema/RLS 与单机 Repository。D-2 要把“离线先写 → 恢复网络批量推送 → 服务端按 eventId 幂等 → 游标确认 → 失败重试”做成可测试的客户端骨架，并给出 RemoteRepository 与默认关闭的 feature flag。真实服务端同步路由、OIDC 与托管环境仍待用户提供账号/预算；本轮不把骨架说成云端同步完成。

## 决策

1. **Feature flag 默认关闭**（`archiveSync.ts`）：存储键 `yaya-archive-sync-enabled-v1`，仅 `'true'` 才启用；`isArchiveSyncEnabled()` 在无 `window`/读取失败时返回 false；`setArchiveSyncEnabled()` 仅用于受控环境/测试。当前没有 UI 开关，也不在 App 中调用。未启用时 `createRemoteArchiveRepositories` 抛 `ARCHIVE_SYNC_DISABLED`。
2. **Offline outbox 抽象**：`SyncOutboxStore {list/get/put/delete}`；`MemorySyncOutboxStore`（测试/内存），`createIndexedDbSyncOutboxStore`（`archiveOutbox.ts`，IndexedDB `yaya-archive-sync-v1/outbox`，keyPath `localId`，可配 dbName/storeName，`close()`）。
   - 每次 put 校验 `validateSyncOutboxItem`；list 过滤无效项并按 createdAt/localId 稳定排序；浏览器测试实际验证写入→关闭→重开持久→删除/退避元数据回读。
   - 本地 outbox 记录 `localId/event/attempts/createdAt/nextAttemptAt/lastError`；`localId` 由 `outboxLocalId(scope,eventId)` 确定性 FNV 哈希生成，同 scope+eventId 幂等。
   - 事件本身已校验：family/student 作用域、eventId/kind/occurredAt/schemaVersion/payload UTF-8 ≤20KB；无原始媒体。
   - IndexedDB 打开后设 `onversionchange` 主动关闭旧连接，避免阻碍其他标签页升级；无效/被篡改记录在 list/get 中被过滤（原始行仍留在 IDB，不计入 pendingCount/remaining，需后续清理/诊断，已披露）；非安全上下文/配额失败/NotFound 映射为 `ARCHIVE_SYNC_UNAVAILABLE` 或测试覆盖外。
3. **同步客户端 `createArchiveSyncClient`（push 方向）**：
   - 要求明确 `scope.studentId` 与有效 `deviceId`；构造与每次 enqueue/flush 都按 `actor` 预检 `write_learning`（admin/parent/child 白名单；member/其他家庭被拒）。
   - `enqueue(event)`：校验事件；必须与客户端 scope 一致；同 `(family,student,eventId)` 已在 outbox 时直接返回旧 item（不重复入队）；**event.deviceId 统一覆盖为客户端 deviceId**（不信任调用方塞入的其他设备 ID）；先写 outbox 后才可能发送。
   - `flush({batchSize?,now?})`：取已到期（无 nextAttemptAt 或 ≤now）的条目，按 createdAt/localId 排序，batch 上限默认 20、最大 50；同批按 eventKey 去重；`ArchiveSyncTransport.pushEvents({deviceId,events})`。
   - 回执严格校验：acceptedEventIds/duplicateEventIds 必须是已发送 eventId 的子集（未知 ID/跨两列表重复 ID 拒绝）、cursor 非负整数、serverTime 有效时间。**只删除被 accepted 或 duplicate 确认的条目**；未确认的留在 outbox 并退避。**先持久化游标再删 outbox**：游标保存失败时保留全部已发条目并退避（不丢事件、不推进游标）；若已推进游标但 outbox 删除失败，重试由服务端 eventId 幂等吸收（客户端为 at-least-once，不是 exactly-once）。
   - 成功才推进游标：`max(旧 lastServerSeq, response.cursor)`，**单实例串行化下**只增不减；`createLocalStorageSyncCursorStore` 可持久化（key 可配；默认全局 `yaya-archive-sync-cursor-v1`，传 `scope+deviceId` 时生成 encodeURIComponent 后的 `${family}:${student}:${device}` 隔离 key；只传 scope 不传 deviceId 会抛错而非静默用全局 key），读取损坏返回 null，无存储时 set 抛 `ARCHIVE_SYNC_UNAVAILABLE`。默认 `MemorySyncCursorStore`。`getCursor` 也走 scope/device 匹配过滤。
   - **同客户端内 flush 串行化**（promise 队列）：重叠调用不会并发读-改-写游标，避免游标回退/已确认条目复活。默认全局 localStorage 游标 key 若残留其他 family/student/device 的游标，客户端视为不匹配并忽略（不返回旧值），但多个 scope 共用一个默认 key 仍可能互相覆盖槽位；推荐 `createLocalStorageSyncCursorStore({storage,scope,deviceId})` 生成按 scope+device 隔离的 key（只传 scope 不传 deviceId 会抛错）。
   - 失败（网络/坏回执/无效游标）：不删除 outbox、不推进游标；attempts+1，`nextAttemptAt = now + min(5min, 1s × 2^(attempts-1))`（attempts=10 起达 300s 上限），lastError 截断；`flush` 返回 error 而非抛异常，调用方可提示/择机重试。没有自动定时器/后台 Worker/死信队列/最大尝试次数丢弃。`batchSize` 非有限数（如 NaN）回退默认/上限，不绕过 20/50 约束。
   - 没有 outbox 中过期任务时 flush 返回 sent=0。
   - 无跨标签/多进程锁：**不同客户端实例/标签页**并发 flush 仍可能重复发送同一批事件，且共享同一游标槽时后写者可能让游标回退；必须依赖服务端 `(family,student,eventId)` 幂等与客户端收尾容错，不能宣称 exactly-once 或跨实例游标严格单调。单实例内已串行化；跨实例 D-3 需 Web Locks/服务端 CAS。
4. **HTTP transport 占位**：`createHttpArchiveSyncTransport({baseUrl,fetchImpl?,getAccessToken?,path?})` 向 `${baseUrl}/api/archive/sync/push` POST JSON（可选 Bearer token；path 自动补前导 `/`），校验 HTTP 状态/JSON/回执；非 2xx 抛 `ARCHIVE_SYNC_UNAVAILABLE`，坏 JSON/回执抛 `ARCHIVE_SYNC_INVALID_RESPONSE`。**仓库当前没有该服务端路由/认证/限流/幂等存储实现**；这是未来端点契约，测试用 fake fetch，不发真实网络。
5. **RemoteRepository 骨架**（`archiveRemoteRepository.ts`）：
   - `ArchiveRemoteApi` 抽象：evidence load/save/append、classroom、course、decisions、importJobs 共 11 个方法；由未来 HTTP 后端实现（本轮无实现，测试用内存 fake）。
   - `createRemoteArchiveRepositories({actor,api,enabled?})`：默认读 feature flag；关闭即抛 `ARCHIVE_SYNC_DISABLED`；开启后每次调用先按 actor 预检 read/write/write_learning（child 只可 append 不可 save，member 只读），再委托 API；**不套用本机单家庭限制**（远程支持 actor membership 的多家庭；最终权限由服务端 RLS/API 判定）。返回与 LocalStorage 相同的五类 Repository 接口。
   - RemoteRepository 未接入 App；App 仍只使用 LocalStorage；没有 feature flag 开关 UI。
6. **明确不做（D-3/后续）**：拉取远端事件/多设备合并/冲突解决（仅追加事件是设计方向）、HTTP RemoteApi、真实 `/api/archive/sync/*` 服务端、认证 token 获取、定时同步/后台 flush、限流/退避抖动、死信/人工重放、端到端真实后端验收、真实 RLS 连接池与 `app.user_id` 适配。

## 当前边界

- **没有真实远端服务/账号/OIDC/同步端点**；“同步客户端”只在测试/受控调用下运行；flag 默认关闭；App 不 import 这些模块，因此前端 bundle 未变。
- IndexedDB 适配器只在 Chromium/Edge 浏览器测试（Playwright）验证；Safari/iOS 的 IDB 配额/隐私模式/多标签竞争未验证。
- `localId` 为 32-bit FNV 哈希；outbox 极小概率碰撞时 put 会覆盖；未做碰撞检测/迁移（可用 localId 含哈希+eventId 前缀加固，见后续）。
- outbox 无配额上限/清理策略；长期离线可无限增长；`attempts` 无上限，失败持续保留并退避（不会自动丢弃，也不会死信）；IDB 中无效记录被过滤但不删除。
- 游标 store 默认内存；本地游标持久化可选但未接 App；多设备/多学生取决于调用方使用 scoped key；跨标签/跨实例共享游标仍可能回退；默认全局 key 在多 scope 间会互相覆盖槽位（不匹配值被忽略但会被新值替换）。
- HTTP transport 未设 AbortSignal/timeout，未做 401 刷新 token/429 Retry-After，未发真实请求；无服务端接口；serverTime 仅做 `Date.parse` 可解析性检查（不拒绝如 2 月 30 日这类被 JS 归一化的日期）。
- 回执只支持 accepted/duplicate 子集；未定义服务端拒绝（永久校验失败）事件如何移出 outbox；当前坏回执视为临时失败；无跨标签互斥锁。
- RemoteRepository 只做抽象委托/预检；无 HTTP 实现；服务端预检不替代 RLS；真实多家庭隔离仍以 D-1/真实后端为准。

## 回滚

新增模块/测试/文档均未被 App import，不改变现有 localStorage/备份/前端行为；回滚删除 `archiveSync.ts`、`archiveOutbox.ts`、`archiveRemoteRepository.ts`、测试与文档即可。feature flag 键不会被 App 读取；无需数据迁移。

## 验证

- `tests/archiveSync.test.mjs` 3 项：flag 默认关/开关；outbox 幂等/localId/作用域/权限/deviceId 覆盖；flush 接收/duplicate/批量/单实例游标只增；**同实例并发 flush 串行化**、batchSize=NaN 回退、不匹配游标忽略、scoped key 隔离；accepted/duplicate 重叠与坏 serverTime 拒绝；网络失败退避重试/部分回执/坏回执不丢不推进；游标保存失败不丢 outbox；attempts=11 退避 300s 封顶；本地游标持久化/损坏回退；HTTP transport 状态码/Bearer/坏回执；RemoteRepository flag 门控、actor 预检、child append-only、member 只读、多家庭委托。
- `tests/archiveOutbox.spec.ts` 1 项（真实浏览器 IndexedDB）：写入→关闭→重开持久→get/校验拒绝/删除/退避元数据回读→清理 DB。
- Node 441、Playwright 98、build 主 JS 约 708KB（D-2 模块不进入 App bundle）。独立复核（`verifier14`）无阻断；发现并修：同实例并发 flush 游标回退/复活（promise 队列串行化）、退避 5min 上限名不副实（指数上限调至 9）、batchSize=NaN 绕过上限、默认游标 key 跨 scope 串用（不匹配忽略+scoped key helper+getCursor 过滤）、event.deviceId 不一致（统一覆盖）、HTTP path 缺 `/`、IDB onversionchange/NotFound 包装、失败时 remaining 快照（改当前值）、accepted/duplicate 重叠与坏 serverTime；跨实例/跨标签并发仍可能重复发送与游标回退，已明确披露。
