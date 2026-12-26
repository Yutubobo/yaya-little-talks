# Phase 6 切片 E：默认关闭开关的本地回滚演练脚本

> 2026-12-26。**这是本地临时进程/临时 SQLite 的工程演练，不是生产回滚、流量切换、真实供应商或真实用户数据验收。** 它把回滚手册里的“关全部 V2 开关并重启→验证 `/api/config` 全 false 与 V2 路由消失→V1 路由仍在→数据未被删除”变成可重复执行的脚本与测试。

## 命令与输出

```powershell
npm.cmd run rollback:drill
# 等价：node scripts/v2RollbackDrill.mjs
```

脚本输出 JSON（`ok`、`scope`、开始/结束时间、`durationMs`、逐项 `checks`、`error`、`temporaryDataCleaned`、`limitations`），全部通过退出 0，任一失败退出 1。`npm run rollback:drill` 已加入发布预检的必需 scripts 检查；预检仍只证明本地静态/演练证据，不是生产发布批准。

## 实际做的三个阶段（全部使用随机回环端口与 OS 临时目录）

1. **全开基线**：以 `shared/featureFlags.mjs` 中全部 V2 flag 为 `1` 启动临时 `server/index.mjs`（临时 `YAYA_MEMORY_DB_PATH`，清空/覆盖 `DASHSCOPE_*` 与口令避免真实上游/权限），核对 `/api/config.v2Features` 全部 true；通过 `/api/memory/candidates` 写入 1 条仅用于演练的合成记忆候选并核对可读，查询 `/api/songs` 证明 V2 路由存在；记录临时 SQLite 文件 SHA-256 与 main DB 哈希。
2. **全关重启**：以所有 V2 flag 显式 `0` 启动新进程，核对 `/api/config.v2Features` 全部 false；确认 `memory/summary`、`teaching/turn`、`songs`、`knowledge/search`、`obsidian/status` 路由均 404；确认临时 SQLite 仍存在且 SHA-256 与全开阶段相同；`POST /api/talk` 返回 503（V1 路由仍注册，仅因演练**故意不配置**真实供应商，不是实际回复验证）；核对 `/api/config` 的 V1 字段仍在。
3. **仅重开记忆核对数据**：只将 `YAYA_MEMORY_V2_ENABLED` 设为 `1` 并复用同一临时 SQLite 重启，核对只有 memory flag true，`memory/summary` 仍能读到之前的 1 条候选（total=1/candidates=1），证明“关闭并重启不删除已有本机数据”。

脚本 `finally` 停止所有临时子进程并只清理自己创建的临时目录；不读写仓库 `memory/.data` 或 V1 浏览器数据。测试还会在演练前后比对仓库现有 `memory/.data/memory.sqlite3` 的存在性与哈希（若存在）未改变。演练覆盖的 check ids：`v2_config_all_true_before_rollback`、`memory_candidate_created_before_rollback`、`memory_candidate_readable_before_rollback`、`v2_route_present_before_rollback`、`rollback_config_all_false_after_restart`、`memory/tutor/songs/knowledge/obsidian_route_absent_after_rollback`、`memory_db_unchanged_while_v2_disabled`、`v1_talk_route_still_registered_without_provider`、`v1_config_fields_still_present`、`restore_only_memory_flag_is_true`、`memory_data_survived_rollback_restart` 等。

## 明确不覆盖 / 边界

- 不是部署平台的蓝绿/金丝雀、远端配置中心、活动流量切换、自动回滚器或真实回滚耗时 SLA；仅本地 loopback 临时进程。
- 没有调用真实百炼/Realtime；`/api/talk` 只验证路由仍在且无配置时返回 503，不能当作 V1 真实模型回复通过。不验证真实 Provider Usage/账单/价格、GPU/显存、语音首响应、远端 GitHub CI 或真实家庭数据。
- 演练临时数据放 OS 临时目录且结束时清理，不涉及真实用户数据或备份；正式回滚仍须按 [回滚手册](../releases/v2-release-rollback.md) 记录触发/操作者/SHA/结果并人工批准。

## 验证

- 新增 `tests/v2RollbackDrill.test.mjs` **1/1**：实际启动三段临时服务、核对 17 项 check 全部通过、scope/limitations 明确非生产、临时数据清理、仓库 memory 数据未被创建/修改。
- 预检要求 `rollback:drill` script 与 [ADR 0065](../adr/0065-phase6-local-rollback-drill.md) / 本文档存在；全量 Node 与预检结果见 [实施检查点](v2-execution-status.md)。
