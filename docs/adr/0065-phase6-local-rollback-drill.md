# ADR 0065：用临时进程与临时数据把回滚开关演练自动化

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 6 切片 E / 本地回滚演练

## 背景

Phase 6 已有发布预检与人工回滚手册，但“关闭全部 V2 开关并重启后，V2 路由消失、`/api/config` 全 false、已有本机数据仍在、V1 路由仍在”的有效性还没有自动演练证据。当前环境不能进行真实生产流量/多实例/供应商回滚演练，也需要避免把脚本烟测写成生产验收或误删用户数据。

## 决定

1. 新增 `scripts/v2RollbackDrill.mjs`（npm script `rollback:drill`）：仅用随机 loopback 端口、OS 临时目录、临时 SQLite 与子进程，按“全部 V2 flags 开基线→全部关并重启→仅重开 memory 核对数据”三阶段执行。第一阶段写入合成记忆候选并记录临时 DB 哈希；第二阶段核对 `/api/config.v2Features` 全 false、memory/tutor/songs/knowledge/obsidian 路由 404、临时 DB 仍存在且哈希不变、V1 `/api/talk` 路由仍在（无 Key 时预期 503）、V1 config 字段仍在；第三阶段只开 memory 并核对原候选仍可读（未删除数据）。结束时停止临时进程并只清理自身 temp 目录；不接触仓库/用户数据。
2. 输出结构化 JSON checks/limitations，全通过退出 0、失败退出 1；把 `rollback:drill` 加入 package scripts 与本地发布预检必需项，并把说明文档/ADR 纳入预检文档清单；人工回滚手册补充该命令与边界。
3. 该演练不代表生产部署、真实流量/多实例配置中心、自动回滚器或回滚耗时 SLA，也不调用真实百炼/Realtime；不能宣称真实供应商、真实用户数据或远端 CI 验收。

## 后果

- 好处：默认关闭开关、路由注册与“禁用不删本机数据”有了可重复的本地实测；预检从静态清单扩展到可运行演练；全部使用临时资源，失败也可清理且不会触碰真实家庭数据。
- 代价/局限：每次测试启动 3 个短命进程（约数秒）；只覆盖本地 Node 单进程与 memory 数据哨兵，不覆盖 serverless/serverless 持久化存储、真实 provider 回复、备份恢复、金丝雀/生产监控或真实回滚计时。
