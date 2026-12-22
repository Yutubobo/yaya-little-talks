# ADR 0011：Phase D-1——云档案存储/身份/删除 ADR、Postgres Schema 与 Repository 契约

- 状态：Accepted（设计与本地验证切片；**未部署云服务、未接真实账号/数据库/对象存储**）
- 日期：2026-12-22
- 基线：`72b076d`
- 依据：v2.0 方案 Phase D（数据库/对象存储/身份/备份/删除、families/students/consents、Postgres、Repository、幂等/Outbox/游标）与第 9、11 章

## 背景

当前全部数据在本机 `localStorage` + 手工备份，无家庭/学生隔离、跨设备或服务端删除。Phase D 需要先写清云选型、身份、权限、数据最小化、备份与级联删除，再落地 Schema/Repository/同步。真实云部署依赖用户提供**账号、区域、预算、域名与合规决定**；本片不伪造云已上线，也不把 localStorage 直接同步到临时后端。

## 决策

### 1. 存储与运行环境（建议，供应商待定）

- **关系数据：PostgreSQL 15+**（托管 Postgres，启用加密存储/自动备份/PITR）。候选按地区/预算再定（Supabase/Neon/云厂商 RDS 等）；不在代码里绑定唯一供应商。**不采用**：直接把 localStorage/单机 SQLite 当云事实来源、无权限校验的临时 KV。
- **向量检索：后续迁移用 pgvector**；D-1 不创建 vector 列/索引。向量只是可重建索引，不能当事实/掌握证据；删除时必须随 source chunk 级联清理。
- **对象存储：私有 S3 兼容桶**（Cloudflare R2 / S3 / OSS 等，待定）；禁止公开桶；仅短期签名 URL 下载；服务端加密；`content_assets.storage_key` 记录对象 key，`encryption_key_ref` 只存 KMS/密钥引用，不存明文密钥。
- **身份：托管 OIDC/邮箱登录/家长账号**（Supabase Auth/Auth0/Clerk 等，待定），不自建密码体系，不复用管理口令。服务端验证会话后，在同一请求事务里 `SET LOCAL app.user_id = '<已验证 userId>'`；**不信任客户端传来的 familyId/studentId 作为授权依据**。
- **队列/缓存：** OCR/解析/嵌入/导出/删除等重型任务使用受控 Worker + 队列（供应商待定）；不在实时语音请求内同步跑。D-1 只建任务表。

### 2. 数据分级与最小化

- 默认不保存儿童原始音视频、完整对话；`learning_events.payload` 只存结构化事实/摘要/目标 ID，契约层序列化 UTF-8 ≤20,000 字节（数据库硬限 `octet_length(payload::text) ≤30,000`，为 jsonb 文本膨胀留余量）；`model_call_logs` 只保存脱敏元数据/错误码/延迟/Token/费用，不存完整 prompt 或儿童原文。
- `users` 只存 auth subject/显示名/状态，不存密码；`students` 存显示名/月龄（不存精确生日）；`parental_consents` 存同意类型/政策版本/时间/证据引用；`privacy_preferences` 存设置。
- PDF 原件/衍生文件仅存私有对象 key 与哈希，不存数据库二进制；**D-1 未接上传**。
- 所有业务表带 `family_id`；学生级表带 `student_id`。

### 3. Postgres Schema（`docs/backend/0001_cloud_archive.sql`，29 表）

- 身份/同意：`users`、`families`、`family_memberships`（role=`family_admin|parent|member|child|service`，`student_ids` 白名单）、`students`、`parental_consents`、`privacy_preferences`。
- 事实/派生：`learning_events`（PK `family_id,student_id,event_id`；`server_seq bigint generated always as identity unique` 作同步游标；**无 UPDATE/DELETE 客户端策略**）、`knowledge_state_snapshots`、`classroom_progress`、`lesson_plan_runs`、`lesson_plan_step_runs`、`teaching_decisions`、`decision_outcomes`、`sessions`。
- 教材/课程：`courses`、`course_revisions`、`textbook_documents`、`import_jobs`、`content_chunks`（page/line/char/hash/text）、`content_assets`（私有 key/大小/sha256/加密引用/待删状态）。
- Agent/模型：`agent_runs`、`model_call_logs`、`evaluation_results`（受控输出/版本/预算/延迟，不存原始媒体）。
- 同步/幂等：`sync_devices`、`sync_cursors`（last_server_seq）、`idempotency_keys`（family+scope+key 唯一，保存 request_hash/response）。
- 导出/删除/审计：`export_jobs`、`deletion_jobs`（manifest 记录 DB/对象/向量/缓存/备份的清理清单与回执）、`audit_logs`（仅追加）。

### 4. RLS 与权限

- 所有 29 张 public 表启用 RLS（82 条策略）。`SECURITY DEFINER` 函数 `app.current_user_id` / `app.is_family_member` / `app.has_family_role` / `app.can_access_student` / `is_family_creator` / `family_has_no_members` 固定 search_path，避免策略递归。
- 家庭级可读表（课程/教材/来源/设备）成员可读、管理员/家长可写；**同意/隐私偏好/幂等回执仅管理员/家长**可读可写，且同意/隐私偏好同时受 `student_ids` 白名单限制；学生级表读/写均用 `can_access_student`；`learning_events` 仅 SELECT+INSERT，INSERT 只允许 `family_admin|parent|child` 且 `can_access_student`。
- **不授予客户端 DELETE 策略**（`family_memberships` 管理员移除成员除外）：删除学生/课程/教材/资产等必须走 `deletion_jobs` + 受控维护角色；避免一条 `DELETE students` 级联清空追加事实或绕过审计。`export_jobs`/`deletion_jobs` 的 INSERT 仅允许 `status='queued'`、`requested_by=app.current_user_id()`、空结果字段（export 无 storage_key/completed_at；deletion 空 manifest/无 failure_reason/completed_at）；UPDATE/DELETE 仅服务角色。`users` 行由认证适配/服务角色写入，客户端只读自己。
- 跨家庭完整性的复合约束：`students unique(family_id,student_id)`；学生级表复合 FK `(family_id,student_id)`；`lesson_plan_step_runs`/`decision_outcomes`/`course_revisions`/`import_jobs`/`content_chunks`/`content_assets`/`sync_cursors` 使用含 family 的复合 FK；`parental_consents` 的 student 复合 FK。防跨家庭引用/唯一键投毒（无跨家庭读取，但不再允许写入他人家庭作用域）。
- 归档/恢复：`can_access_student` 对 child 仅允许 active 学生；parent/admin/member 可访问 archived 学生（仍受白名单）；`students_parent_update` 的 WITH CHECK 也校验 `can_access_student`，家长可归档并恢复，不会被自己的 active 过滤锁死。`import_jobs` 的复合 FK 使用 `on delete set null (document_id)`，维护角色删除文档时只清文档引用、不清 NOT NULL 的 family_id。
- 删除任务范围：`deletion_jobs` 的 `student` target 必须通过 `can_access_student`（受限家长不能请求白名单外学生），`family` target 仅 `family_admin`；`export_jobs` 无学生列，D-3 Worker **必须**按已验证 membership/student 白名单重新限定导出范围；家庭级（`student_id IS NULL`）同意仅 admin 可创建/更新。这些仍不能替代 D-3 Worker 的显式范围校验。
- `member` 只读；`child` 仅 `read` + `write_learning`，**必须显式 `student_ids` 非空**（空白名单 deny-all；可读家庭级课程）；`family_admin` 全能力；`parent` 可管理教学/教材/同意/导出/发起删除，但**家庭资料/成员管理仅 family_admin**（`manage_members`）；`service` 的契约全能力只适用于单独受控的维护角色（BYPASSRLS），**不是** RLS 下 `archive_app` 角色（RLS 无 service 写策略，service membership 只读）。`delete` 能力语义是“发起删除任务”，不是直接 DELETE 表。
- 首次引导：家庭创建者可在家庭尚无成员时把自己插入为 `family_admin`（`memberships_creator_bootstrap`，由 `is_family_creator`/`family_has_no_members` 判定）；之后不能在他人的已有家庭自封管理员。`audit_logs` 不给家庭角色 INSERT 策略，只由受控服务端/审计函数写入，避免客户端伪造审计。创建家庭时不要依赖 `RETURNING`（创建者尚未是成员，RLS 读策略未满足）；先建 family，再插 self admin，再查询。
- 业务层 `actorCan/assertArchiveAccess`（`archiveContracts.ts`）与服务端 RLS 双重校验；RLS 不是唯一防线，也不信任前端。
- **PGlite 实测**：两个家庭互相不可读；跨家庭 insert 被 RLS/复合 FK 拒；parent 的 `student_ids` 白名单限制 students/classroom/privacy/consent 读写；child 白名单有效、空白名单 deny-all；member 只读且看不到隐私偏好；客户端 DELETE 学生/课程/文档/内容均 0 行且事件不被级联；export/deletion 不能插 completed/他人 requested_by/非空 manifest，UPDATE 0 行；`learning_events` UPDATE/DELETE 0 行；重复 eventId 被主键拒绝；跨家庭课程 revision/step/outcome/chunk/consent 引用被复合 FK/RSL 拒；bootstrap/非创建者自封/成员自插/审计伪造均验证。

### 5. Repository 接口与 LocalStorage 实现（`archiveRepository.ts`）

- 定义 `EvidenceRepository` / `ClassroomRepository` / `CourseRepository` / `DecisionRepository` / `ImportJobRepository` 与 `ArchiveRepositories` bundle。
- `createLocalArchiveRepositories({actor,storage,localScope?})` 保留现有本机实现：复用 `migrate/load/save` 与既有键（`yaya-evidence-v1` 等），不复制存储逻辑；`evidence.append` 支持 `eventId` 幂等（重复返回已有事件，不再计数；本地 eventId 上限 80，与 evidence.id 持久化截断一致），其余仓储 load/save。
- `child` 只能 `evidence.append` 追加自己的事件，不能 `evidence.save` 覆盖整账本；整账本覆盖保存与其他仓储写入仅限管理员/家长。
- `evidence.append` 先校验 draft 的 kind/context/selection/speech_target 字段（非法直接 `ARCHIVE_INVALID_EVENT`，不会让 evidence.ts sanitize 静默丢事件却返回成功）；`actorCan` 对非数组/非法 `studentIds`、空 `studentIds` 的 child 严格拒绝，不失败开放。
- 本机适配器只支持**单一本机作用域**（`local-family`/`local-student`）：即使 actor 同时是两个家庭管理员，请求另一家庭/另一学生也会抛 `ARCHIVE_LOCAL_SCOPE_ONLY`，绝不从共享 localStorage 冒充多租户隔离；跨家庭操作抛 `ARCHIVE_FORBIDDEN`。
- 错误码：`ARCHIVE_FORBIDDEN` / `ARCHIVE_INVALID_SCOPE` / `ARCHIVE_INVALID_EVENT` / `ARCHIVE_LOCAL_SCOPE_ONLY` / `ARCHIVE_STORAGE_WRITE_FAILED`；写失败明确抛出，不静默成功。
- `LOCAL_FAMILY_ADMIN` 仅为本地管理预设，不是认证；真实身份必须由 OIDC 会话替换。

### 6. 同步/幂等契约（`archiveContracts.ts`）

- `ArchiveLearningEvent`：`eventId/familyId/studentId/deviceId?/kind/occurredAt/schemaVersion/payload`；`archiveEventKey=family|student|eventId`（不同学生/家庭相同 eventId 不互相去重）；校验长度/时间/payload 对象；契约层序列化 UTF-8 ≤20,000 字节（SQL 硬限 `octet_length(payload::text) ≤30,000`，合同层预留 jsonb 文本膨胀余量；不再用 UTF-16 `.length`）；循环引用/BigInt 返回错误而非抛异常。
- `SyncOutboxItem`、`SyncCursor`（`validateSyncCursor` 校验 lastServerSeq 非负整数/ID/时间）、`SyncBatchRequest`、`SyncBatchResponse`（accepted/duplicate event IDs + cursor）；`validateArchiveLearningEvent`/`validateSyncOutboxItem`。
- 约定：客户端 IndexedDB outbox 先写后传；服务端按 `(family,student,eventId)` 幂等入库并返回回执；冲突以追加事件为主，不回写覆盖事实；状态快照可重建。
- **D-1 仅契约/校验；RemoteRepository、IndexedDB outbox、批量同步 API、feature flag、重试/回滚未实现（D-2）**。

### 7. 备份/导出/删除/撤销（设计，未实现）

- 备份：托管 Postgres 自动加密备份 + PITR；对象存储版本/生命周期；备份保留期与删除策略由家长协议/法务确认；删除任务需处理“备份保留期内不可立即物理删除”的如实说明与到期清理。
- 导出：`export_jobs`，JSON 只含该 family/student 授权数据；短期签名 URL；过期删除；不导出其他家庭/密钥/儿童原始媒体。
- 删除：`deletion_jobs.manifest` 覆盖（1）数据库行/FK 级联，（2）对象存储 key（含衍生物），（3）向量/检索索引，（4）缓存/队列，（5）备份保留策略与到期清理；每步写回执/失败原因；不可只做数据库级联就宣称删除完成。
- 撤销授权：`parental_consents.revoked_at` + `privacy_preferences`，阻止新处理并触发相应删除/导出任务；审计仅追加、访问受控。

### 8. 迁移与上线步骤（待外部条件）

1. 用户确认供应商/区域/预算/合规；创建托管 Postgres（私有网络/SSL）、私有对象存储、OIDC 应用；密钥只放环境变量/密钥管理，不进仓库/聊天。
2. 在事务中执行 `0001_cloud_archive.sql`，再执行 `0002_roles_grants.sql`（非 owner `archive_app`、列级 `learning_events` INSERT、禁止 TRUNCATE、撤销 PUBLIC 函数执行）；DBA 另行创建带 `BYPASSRLS` 的 `archive_worker` 维护角色并限制其只在导出/删除/审计任务使用；按真实认证适配设置 `app.user_id`；验证 RLS 在真实供应商角色下生效（不能只看 owner 结果；连接池事务必须 `SET LOCAL`）。
3. D-2：RemoteRepository + feature flag（默认关闭）+ IndexedDB outbox/同步 API/幂等/cursor/回滚测试；D-3：导出/删除/撤销 Worker + 审计 + 恢复演练。
4. 首次登录迁移：先校验本机备份/数据，再上传；服务端回执成功后标记完成；失败保留本机数据可重试，不做一次性删除 localStorage。
5. 真实验收：两个家庭互读失败、多设备一致、重复同步不重复计数、删除覆盖对象/索引/缓存/备份、导出只含本家庭、恢复演练；上线前专业儿童隐私/法务评审。

## 当前边界

- **没有任何云部署、账号、OIDC、数据库或对象存储连接**；所有云部分仍是设计/本地 WASM 验证，不得对外称“云档案已上线”。
- 无认证中间件、无 RemoteRepository、无真实同步/Outbox、无 feature flag、无导出/删除 Worker、无 pgvector、无备份/PITR 配置、无多设备/家庭真实隔离验收。
- 未接入现有前端；App 仍使用 localStorage，不调用 `archiveRepository`。
- `0001_cloud_archive.sql` 只在本地 PGlite（PostgreSQL WASM）执行通过；**未在真实供应商 Postgres/Supabase/Neon 验证**；RLS 依赖正确的非 owner 角色与 `app.user_id` 事务设置（PGlite 用 `archive_app` 角色测试），真实认证适配/连接池事务行为仍需验证。
- RLS 之外仍有应用层/服务端校验和审计待实现；`family_id` 等未在真实 API 中由会话注入；`export_jobs` 无学生字段，D-3 Worker 必须重验导出范围；`archive_worker` 未由迁移自动创建。
- 供应商、区域、预算、认证方式、保留期、儿童隐私合规与最终许可证均需用户/专业顾问确认；当前不能宣称生产合规。

## 回滚

D-1 只新增文档/SQL/未被 App import 的 TS 模块与测试（另加 PGlite devDependency）；不改变现有 localStorage 键/备份/前端行为，回滚删除文件与依赖即可。若未来执行迁移，回滚需在测试库验证后按迁移版本 down；当前未对任何真实数据库执行。

## 验证

- `tests/archiveContracts.test.mjs` 2 项：角色矩阵（含 manage_members、write_learning、service 语义）、studentIds 白名单/空白名单 child/畸形 studentIds、跨家庭拒绝、错误码；事件/outbox/cursor 校验、幂等键作用域、非法 payload/循环引用/BigInt/UTF-8 字节边界/时间/ID。
- `tests/archiveRepository.test.mjs` 2 项：LocalStorage 复用五类存储、evidence eventId 幂等追加与 80 字符上限、无效 draft 明确拒绝且不落盘、单家庭作用域拒绝、跨家庭拒绝、member 只读/child 只能追加不能覆盖/不能写课程、写失败/坏 job store/无效事件明确错误。
- `tests/archiveSchema.test.mjs` 2 项（PGlite 真实执行 0001 + 0002 角色/授权 SQL）：29 表/29 RLS/82 策略、关键列/约束、重复 eventId 拒绝；两家庭互读 0 行；跨家庭 insert 与跨家庭引用拒绝；parent 白名单、child 空白名单 deny-all、member 只读；归档/恢复；客户端 DELETE 0 行且事件不级联；export/deletion 伪造 completed/requested_by/manifest 被拒；受限家长不能请求白名单外 deletion target、家庭级同意仅 admin；learning_events UPDATE/DELETE 0 行；users 自建/自改、audit 伪造、bootstrap/自封 admin/自插成员均验证；跨家庭课程 revision/step/outcome/chunk/consent 引用被复合 FK/RLS 拒；维护角色删除带 import_job 的文档只清 document_id；应用角色无 TRUNCATE、不能显式写 server_seq；`0002_roles_grants.sql` 列级 INSERT 与函数授权生效。
- Node 438、Playwright 97、build 主 JS 约 708KB（D-1 模块未被 App import，前端 bundle 不变）。独立复核（`verifier13`）无阻断；其发现的 A–D 高危 RLS 缺口（export/deletion 伪造、客户端 DELETE 级联、parent/child 白名单越权、跨家庭引用投毒）、import_jobs SET NULL 误清 family_id、archived 学生锁死及本地契约 bug（无效 draft 静默成功、长 eventId 幂等失效、payload UTF-16/抛异常、畸形 studentIds）均已修复并补进 PGlite/Node 测试。
