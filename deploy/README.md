# 云档案基础设施部署包（PostgreSQL 17 + 阿里云 OSS 预留）

> **状态（2026-12-22）**：已在**本机 Docker 的真实 PostgreSQL 17** 上验证迁移 0001–0009、角色分离与 archive_worker tick 端到端（见下）。**尚未部署到用户的 ECS，也未连接/验收任何真实阿里云 OSS**。当前代码还没有真实同步 API、常驻 Worker、OIDC 或 OSS 适配器；本包只解决“数据库基础设施与迁移/备份/恢复”，不代表云档案已上线。

## 目录

| 文件 | 作用 |
| --- | --- |
| `docker-compose.yml` | 单机 PostgreSQL 17（仅绑定 `127.0.0.1`，持久化卷 `yaya_pgdata`，挂载 `../docs/backend` 为 `/migrations`） |
| `.env.example` | 环境变量模板；复制为 `.env`（已被 `.gitignore` 忽略），**不要提交真实密码** |
| `migrate.sh` | 启动 Postgres、等健康检查，按 0001→0009 顺序执行迁移 |
| `bootstrap-roles.sql` / `.sh` | 0002 的 `archive_app` 是 NOLOGIN；本脚本把它设为受限 RLS 登录账号，并创建 `archive_worker`（LOGIN + BYPASSRLS）及所需授权；密码经 psql 变量传入 |
| `verify.sql` / `.sh` | 断言 29 表 / 82 策略 / 两个登录角色，输出 `VERIFY-OK` |
| `backup.sh` | `pg_dump -Fc` 本地备份到 `deploy/backups/`，保留 N 天；可选 `ossutil` 上传（未真实 OSS 验收） |
| `restore.sh` | 恢复备份到**新数据库**（拒绝直接覆盖当前 `POSTGRES_DB`），保留 GRANT/策略；先验证再切换 |
| `oss-policy.example.json` | RAM 最小权限策略模板（占位 bucket/prefix；尚未接入真实 OSS 适配器） |
| `cron.example` | 每日备份 cron 示例 |

## 前置条件
- Linux ECS（建议 2C4G 起、系统盘 40GB+），Docker Engine + Compose v2；公网只放行 SSH（最好限你的 IP）与后续 HTTPS；**不要放行 5432**。
- 服务器能拉取 PostgreSQL 镜像。国内 ECS 如 Docker Hub 受限，可把 `docker-compose.yml` 的 image 换成阿里云容器镜像/ACR 同步的 `postgres:17-alpine`。
- 本机验证用 `pgvector/pgvector:pg17`（同一 PostgreSQL 17；当前 0001 未启用 pgvector）；默认 compose 用 `postgres:17-alpine`，两者对当前 SQL 等价。将来启用向量索引时可改用 `pgvector/pgvector:pg17`。

## 部署步骤（拿到服务器/确认后执行）
```bash
cd /opt/yaya-little-talks
cp deploy/.env.example deploy/.env
chmod 600 deploy/.env
# 编辑 deploy/.env：POSTGRES_PASSWORD / YAYA_APP_PASSWORD / YAYA_WORKER_PASSWORD 用不同强随机值
# 可用：openssl rand -base64 32

bash deploy/migrate.sh          # docker compose up -d postgres + 0001..0009
bash deploy/bootstrap-roles.sh  # archive_app / archive_worker 登录角色
bash deploy/verify.sh           # 29 表 / 82 策略 / VERIFY-OK
bash deploy/backup.sh           # 第一次备份；随后接入 cron.example
```
- `.env` 只放在服务器（`chmod 600`），不要提交、不要贴聊天。
- 连接串由后续 API/Worker 从环境变量读取；建议：
  - 应用（受限 RLS）：`postgres://archive_app:<YAYA_APP_PASSWORD>@127.0.0.1:5432/<POSTGRES_DB>`
  - Worker（BYPASSRLS）：`postgres://archive_worker:<YAYA_WORKER_PASSWORD>@127.0.0.1:5432/<POSTGRES_DB>`
  - 迁移/备份 owner：`POSTGRES_USER`，**不要**用于应用连接。
- 迁移顺序：当前 `0001→0009`。**重跑 0002 后要重跑 0004；重跑 0005/0006/0007 后要重跑 0008；0009 只加 CHECK，在 0008 之后执行（也可在重跑 0008 后补跑）**。
- `migrate.sh` **没有迁移账本、仅适用于空库/首次**：已迁移库重跑会在 0001 报 `relation "users" already exists`。失败后不要盲目重跑；检查/修复或 `down -v` 用新卷（先备份）。自动迁移追踪是后续事项。
- 默认 compose 端口：`127.0.0.1:${YAYA_PG_PORT:-5432}:5432`。

## 阿里云 OSS 准备（后续真实适配器用）
1. 创建私有 Bucket，开启“阻止公共访问”；推荐同地域 ECS。
2. 优先给 ECS 绑定 RAM 角色（无需在服务器存 AK/SK），或创建最小权限 RAM 用户；参考 `oss-policy.example.json`，替换 `YOUR_BUCKET`/`YOUR_PREFIX`，只允许该前缀的 Put/Get/Delete/List。
3. 当前代码**尚未实现 OSS 适配器、签名 URL、孤儿清理、上传限制**；`oss-policy.example.json` 是待接适配器时的最小权限起点，尚未在 OSS 实测。备份用的 `ossutil` 需要单独配置凭据（同样不要写进仓库）。
4. 不建议让浏览器直连 OSS；由服务端读写并向客户端发短时签名 URL（后续实现）。

## 备份与恢复
```bash
bash deploy/backup.sh
# 恢复到新库（不改当前库）：
bash deploy/restore.sh deploy/backups/yaya_cloud_YYYYMMDD-HHMMSS.dump yaya_cloud_restore_YYYYMMDD
```
- 备份含家庭/儿童学习数据，需加密磁盘、限制权限（脚本 `chmod 600`），按你的隐私要求保留/删除。
- `backup.sh` 先写 `.tmp`、检查非空并用 `pg_restore -l` 验证归档后才改名；失败时会清理临时文件。
- `restore.sh` 先 `pg_restore -l` 预检，再 `createdb`；恢复失败会提示目标库可能部分恢复，需先 `dropdb` 后重试（旧库不动）。它用 `--no-owner`（**保留 GRANT/RLS/策略**；目标 cluster 需已有 `archive_app`/`archive_worker` 角色，新 cluster 请先跑迁移+bootstrap-roles）；恢复后请针对目标库执行 `verify.sql` 或等效检查，并先在测试环境/只读方式核对；不要直接覆盖生产库。
- 现有 RLS/迁移在 PGlite 与真实 PG17 都验证过；**恢复到 OSS/异地、PITR、加密备份未实现/未验收**。

## 本机真实 PostgreSQL 17 验证（2026-12-22）
本机 Docker 容器 `pgvector/pgvector:pg17`（不涉及用户服务器）：
1. 按顺序执行 0001–0009：全部成功；**29 张表、82 条策略**。
2. `scripts/postgres-smoke.mjs`（`YAYA_TEST_ADMIN_URL=... node scripts/postgres-smoke.mjs`）在一次性 scratch 库中：
   - 连接真实 PG17，重新执行 0001–0009
   - 建立 `archive_app` / `archive_worker` 登录角色与授权
   - archive_app（RLS）插入删除请求、伪造 `claimed_by` 被拒、直接 UPDATE 0 行
   - archive_worker 真实连接，`runArchiveWorkerTick` 跑通 D-4e→claim→execute→finish→audit（删除）
   - archive_app 新建导出请求；tick 导出完成，写出仅 `student-a1`；审计可被家长读取
   - 0009 坏 job ID 被 CHECK 拒绝
   - 输出 `POSTGRES-SMOKE-PASS`，scratch 库随后删除
3. `pg` 驱动已加入依赖（`pg@8.13.1`），仅用于冒烟/后续真实适配器；未改变 App bundle。

本机复现（每次建议用**一次性容器+命名卷**，结束后 `rm -fv` 同时删匿名卷）：
```bash
docker volume create yaya_smoke_tmp
docker run -d --name yaya-pg-validate \
  -e POSTGRES_PASSWORD=local_validate_pw -e POSTGRES_DB=postgres \
  -p 127.0.0.1:55439:5432 -v yaya_smoke_tmp:/var/lib/postgresql/data postgres:17-alpine
YAYA_TEST_ADMIN_URL=postgres://postgres:local_validate_pw@127.0.0.1:55439/postgres \
  node scripts/postgres-smoke.mjs
docker rm -fv yaya-pg-validate
docker volume rm yaya_smoke_tmp
```
（端口/密码仅示例；请用你的临时值。）
- `postgres-smoke.mjs` 会**修改集群级 `archive_app`/`archive_worker` 角色**（登录/密码/授权），只允许本机 loopback 地址（远程需显式 `YAYA_SMOKE_ALLOW_REMOTE=1`）；脚本开始时记录角色是否已存在，结束时只回收本次新建的角色，已存在的角色会保留并被改写（会打印 WARN）。同一台临时 PG 可重复运行（已验证连跑两次 `POSTGRES-SMOKE-PASS`，角色回收为 0）。不要指向有真实数据的集群。
- 2026-12-22 复核后已清理验证遗留的 3 个匿名 PG 数据卷（`docker volume ls` 中其余 hash 卷非本切片创建，未动）。

## 尚未完成（不能宣称“云档案上线”）
- 没有真实同步 HTTP API（`/api/archive/sync/*`）、幂等入库、认证/OIDC、限流、连接池事务适配。
- 没有常驻 Worker/调度器、真实 OSS 适配器、对象上传/下载/签名 URL、孤儿枚举、pgvector/缓存/备份到期任务。
- App 仍只用本机 localStorage 与手工备份；没有真实 pull/多设备合并冲突解决。
- 没有在用户 ECS 或阿里云真实账号上部署/验证；没有真实儿童数据/合规评审；仓库无顶层 LICENSE。
- `pg` 驱动只证明脚本能连；真实 API/Worker 使用连接池、事务级 `app.user_id`、角色切换、超时/重试等仍需实现与验收。

## 安全与回滚
- 不要把数据库端口暴露公网；不要用 owner/迁移账号给应用。
- 不要提交 `deploy/.env`、`deploy/backups/`；`.gitignore` 已忽略。
- 停止：`docker compose -f deploy/docker-compose.yml --env-file deploy/.env down`（卷保留）。
- 彻底删除数据卷：`docker compose ... down -v`（不可逆，先备份）。
- 默认 `yaya_pgdata` 卷在宿主机 Docker volume；生产应配置服务器磁盘备份/快照与容量监控。
