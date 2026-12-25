# ADR 0054：长期记忆采用按 learner 的明文备份、替换式恢复与尽力而为的在线清理

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 4 收尾 B / 长期记忆导出、恢复、删除清理

## 背景

Phase 4 自研 SQLite 记忆已有查看/编辑/删除/清空与来源版本，但家长没有独立可携带的备份，删除只完成 SQL 级联，WAL 与 SQLite 空洞可能仍含实时文件中的旧字节。原始导出/备份不能触碰知识库、LearningEvidence/Mastery 或 V1 本机备份；恢复必须防止坏备份覆盖原数据。所有能力还须默认关闭、零额外模型调用。

## 决定

1. 在既有 `YAYA_MEMORY_V2_ENABLED` 后增加**按 learner** 的导出 `GET /api/memory/export` 与恢复 `POST /api/memory/import`；不新增独立默认开启开关。备份为带格式/schema/policy 版本、计数、SHA-256 完整性摘要的明文 JSON，上限 1,000,000 字节，路由 import body 上限 2MB，沿用同源、可选 APP_PASSPHRASE、限流与不泄露路径的错误契约。
2. 导出仅含这一个 learner 的四类记忆（包括 candidate/superseded）、历史版本、链接、类型开关和摘要访问事件；不含其他 learner、数据库路径或新采集的儿童材料。导入严格白名单和限额校验全部通过后，在一个 `BEGIN IMMEDIATE` 事务内整体替换该 learner；其他 learner 与 Mastery/知识库/V1 备份不受影响。不接受合并或改 learnerId。
3. 打开连接设 `PRAGMA secure_delete=ON`；单条删除提交后用 `wal_checkpoint(TRUNCATE)`，learner 清空与导入替换后用 `wal_checkpoint(TRUNCATE) → VACUUM → wal_checkpoint(TRUNCATE)`。响应中的 `privacyCompaction` 如实报告 checkpoint busy/failed 与 vacuumed；不把 200 逻辑删除当作在线清理已完成，也不宣称抗取证/介质级安全擦除。
4. 家长面板增加导出与文件恢复（显示替换确认与数据范围）；恢复/删除结果使用返回的清理状态提示。V1 `/api/talk`、Realtime 实际回复与所有模型调用路径不变。
5. 以合成唯一标记验证实时 SQLite 主库/`-wal`/`-shm` 原始字节的删除后残留；测试范围只限这些文件，不代表 SSD 磨损层、文件系统快照、备份或已下载明文副本会被清除。

## 后果

- 好处：家长可独立备份/迁移并从篡改、跨 learner、超大或坏结构备份中安全拒绝；替换原子且不清其他学习者；常规单条删除不逐次重跑 VACUUM，learner 清空与导入替换才付重建成本；没有新增模型调用，默认关闭可回滚。
- 代价：明文 JSON 需家长妥善保管；恢复当前要求版本精确匹配，不能跨 schema/policy 迁移；checkpoint busy 时实时文件中可能暂留页镜像，需停止其他读取后重试或另用文件级清理；无法解除已有备份副本；没有加密、云同步或取证级擦除。
