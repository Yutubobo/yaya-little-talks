# ADR 0050：Obsidian 状态/索引 UI 复用既有 CLI，不重写索引核心

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 2 收尾

## 背景

Phase 2 的增量索引、白名单、approved/source_license 检查、generation 原子切换与状态表已经通过 Python 测试和真实 CLI 烟测。缺的是家长可见的状态、失败原因和手动索引入口。再写一套 Node 侧索引会形成两份规则，并且容易把本地绝对路径带到浏览器。

## 决定

1. 状态由 Node 以只读方式读取现有 SQLite 表（`obsidian_vaults`、`obsidian_notes`、`meta`、`index_generations`），只返回白名单相对目录、计数、脱敏错误和活动 generation 摘要；不返回绝对 Vault/数据库路径。
2. 手动索引不在 Node 重做解析、切块或 embedding；Node 用 `shell: false` 启动既有 `python -m rag_poc obsidian`，配置只来自服务端环境变量。单飞执行，返回值只包含摘要；失败、超时或异常不会把新 generation 设为 active。
3. 入口由 `YAYA_OBSIDIAN_V2_ENABLED` 单独保护；关闭时路由、限流、解析器与前端面板都不存在。`/api/config` 只下发四个 V2 开关的布尔值。
4. 这是手动入口，不是 watcher；模型下载仍需显式 CLI 参数。V1 教学链路、Knowledge Search 与前端 V1 数据不变。

## 后果

- 好处：保留已验证后端语义，UI 与 HTTP 无需重复实现口径；本机路径不进入浏览器响应或日志。
- 代价：索引任务状态（running/last result）只保存在 Node 进程内，重启后以 SQLite 的上次同步状态为准；需通过现有 CLI 预先准备本地模型缓存。
