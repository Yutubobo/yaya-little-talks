# ADR 0025：真实 PostgreSQL 17 本地验证 + 自托管部署包（云上待下月）

- 状态：Accepted（本机 Docker 真实 PostgreSQL 17 验证 + `deploy/` 基础设施包；**未部署用户 ECS/阿里云 OSS，未接真实 API/Worker/OSS 适配器**）
- 日期：2026-12-22
- 基线：`1e9ae06`
- 背景：用户确认云账号下个月再准备；当前先走**本地/自托管**路线（闲置笔记本跑后台，数据库用开源 PostgreSQL 17，本地磁盘对象存储，OSS 以后接）。

## 背景

此前 SQL 迁移/RLS/Worker 原语只在 PGlite 上验证；要在本机或未来闲置笔记本上跑后台，需要：
1. 在真实 PostgreSQL 17 上验证 0001–0009、角色分离、RLS 与 Worker tick；
2. 一套可重复的本地基础设施包（数据库启动、迁移、登录角色、校验、备份、恢复）；
3. 明确“基础设施就绪 ≠ 云档案上线”：真实同步 API、常驻 Worker、OSS/本地对象存储适配器、认证仍未实现。

## 决策

### 1. 真实 PostgreSQL 17 验证（本机 Docker）
- 本机用 `pgvector/pgvector:pg17`（PostgreSQL 17；0001 尚未启用 pgvector）启动一次性容器；按顺序执行 0001–0009：**全部成功，29 表 / 82 策略**。
- 新增 `pg@8.13.1` 依赖（仅用于本脚本/后续真实适配器，不进入 App bundle）。
- `scripts/postgres-smoke.mjs`（`npm run smoke:postgres`；需 `YAYA_TEST_ADMIN_URL`）在一次性 scratch 库：
  - 以 owner 重新执行 0001–0009；
  - 建立 `archive_app`（登录、受限 RLS）与 `archive_worker`（登录、BYPASSRLS、表/序列/函数授权）；
  - 以 archive_app（真实登录角色）插入删除请求；伪造 `claimed_by` 被 0007/0008/0009 拒；直接 UPDATE 0 行；
  - 以 archive_worker 真实连接调用 `runArchiveWorkerTick`：D-4e 初始化→claim→execute→finish→audit 完成删除；
  - archive_app 新建导出请求，tick 完成；写入结果只含 `student-a1`；审计可被家长角色读取；
  - 0009 坏 job ID 被 CHECK 拒；输出 `POSTGRES-SMOKE-PASS`，scratch 库随后删除。
- 额外临时容器验证：deploy `bootstrap-roles.sql`/`verify.sql` 输出 `VERIFY-OK`；`pg_dump -Fc` → `pg_restore --no-owner` 到新库后：82 策略、`archive_app`/`archive_worker` 对 `deletion_jobs` 的 SELECT 权限保留、worker 仍 BYPASSRLS。

### 2. `deploy/` 自托管基础设施包
- `docker-compose.yml`：PostgreSQL 17（默认 `postgres:17-alpine`；可用 `pgvector/pgvector:pg17`），仅绑定 `127.0.0.1:${YAYA_PG_PORT:-5432}`，命名卷 `yaya_pgdata`，健康检查，挂载 `../docs/backend:/migrations:ro`，日志轮转。
- `.env.example`：owner/app/worker 三套不同密码、备份保留、OSS 占位；真实 `.env` 被 `.gitignore` 忽略；**不把真实密码写进仓库**。
- `migrate.sh`：启动 compose、等健康检查、按 0001→0009 顺序执行；`_compose.sh` 兼容 `docker compose` / `docker-compose`。
- `bootstrap-roles.sql/.sh`：把 0002 的 `archive_app` 设为可登录（RLS 受限）；创建 `archive_worker`（LOGIN+BYPASSRLS）并授权；密码经 psql 变量传入，要求两密码不同。
- `verify.sql/.sh`：断言 29 表/82 策略/两登录角色；`VERIFY-OK`。
- `backup.sh`：`pg_dump -Fc -Z 6` 到 `deploy/backups/`（`chmod 600`），保留天数；可选 `ossutil` 上传（未在真实 OSS 验收）。`cron.example` 示例。
- `restore.sh`：只恢复到一个**新库**，拒绝覆盖当前 `POSTGRES_DB`；`pg_restore --no-owner`（保留 GRANT/策略；目标 cluster 需已有两角色）；先核对再切换。
- `oss-policy.example.json`：RAM 最小权限模板（占位 bucket/prefix，尚未接 OSS 适配器、未在 OSS 实测）。
- `deploy/README.md`：步骤、安全、OSS 准备、尚未完成项、回滚。
- **运维边界（复核后补）**：`migrate.sh` 无迁移账本、仅空库首次（重跑 0001 会失败；失败后检查/恢复或新卷）；备份先 `.tmp`+`pg_restore -l` 校验再改名；恢复先预检归档、失败提示 `dropdb` 目标库；`bootstrap` 拒绝 `CHANGE_ME_*`/短密码；`verify` 断言 app 非 superuser/BYPASSRLS、worker 非 superuser。
- **smoke 副作用/可重跑**：`scripts/postgres-smoke.mjs` 会改集群级 archive_app/archive_worker 角色；仅本机 loopback（远程需 `YAYA_SMOKE_ALLOW_REMOTE=1` 显式确认）；开始时记录角色是否已存在，结束时回收本次新建角色，已存在则保留并 WARN；同容器连跑两次通过、角色回收 0。**验证容器/卷已清理**（含复核指出的 3 个遗留匿名卷，已删除；其它 hash 卷非本切片创建未动）。

## 不做/边界
- **尚未部署到用户 ECS 或任何阿里云账号**；本机验证完成后容器/卷已删除；用户计划下月再上云。
- **尚未实现**真实同步 API（`/api/archive/sync/*`）、OIDC/认证限流、连接池/事务级 `app.user_id`、常驻 Worker daemon、真实 OSS/本地磁盘对象存储适配器、签名 URL、孤儿清理、pgvector/缓存/备份到期任务。
- App 仍只用 localStorage；`pg` 驱动仅用于 smokes/未来适配，当前没有后端读写 App 数据。
- 单机 PostgreSQL 无 HA/PITR/自动故障转移；`yaya_pgdata` 卷在宿主机，服务器磁盘快照/异地备份未做；备份文件未加密（靠磁盘/权限）；`ossutil` 上传未验证。
- `.env` 是文件密钥；未接 secrets manager；Docker 镜像未固定 digest；国内拉取 Docker Hub 可能需镜像/ACR。
- `archive_worker` BYPASSRLS 是高权限角色，只允许受控 Worker 连接；应用必须走 `archive_app`；owner 不应用于应用。
- 数据库只绑定回环地址；若 API/Worker 在另一台机器，需要改成私网绑定 + 安全组；未实现 TLS 连接。
- 没有顶层 LICENSE 决定/真实儿童数据/隐私合规评审；`deploy/` 不改变此状态。
- `restore.sh --no-owner` 后对象 owner 为迁移账号、GRANT 保留；恢复前角色须存在；未做恢复演练报告/自动切换。

## 回滚
- 本机/服务器：`docker compose ... down`（保留卷）；`down -v` 删除数据卷（不可逆，先备份）；删除 `deploy/.env`、`deploy/backups/`。
- 代码：删除 `deploy/`、`scripts/postgres-smoke.mjs`、`pg` 依赖/`smoke:postgres` 脚本与本 ADR；不影响既有 SQL/App。
- 已执行迁移的数据库按各迁移文件回滚段恢复（0004/0007/0008 重跑顺序注意事项仍适用）；最可靠是备份恢复到新库。

## 验证
- `scripts/postgres-smoke.mjs`：`POSTGRES-SMOKE-PASS`（真实 PG17 容器；本机 Docker）。
- `bootstrap-roles.sql`/`verify.sql`：`VERIFY-OK`（29/82/2）；备份/恢复后 82 策略与两角色权限保留。
- `docker-compose config -q` 通过（standalone compose）；`bash -n` 所有脚本通过；`pg` 依赖安装成功；App build 不变（主 JS 约 711.91KB）；Node 467/UI 102 不因本片改变。
- `deploy/` 内不含真实凭据；`.env`/`backups/` 已忽略。
- `pg@8.13.1` 依赖的 `pg-protocol@1.16.1` 当前存在公开 CVE-2026-142201（无修复版提示）；本切片连接参数只来自本机 `.env`，不直接可利用；后续接 API 时不得让不可信输入影响 `database`/`application_name`，并跟踪升级。
