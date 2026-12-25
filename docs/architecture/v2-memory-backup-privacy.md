# V2 长期记忆导出、恢复与删除清理（Phase 4 收尾 B）

> 2026-12-25。能力仅在 `YAYA_MEMORY_V2_ENABLED=1/true` 时存在；默认关闭时不注册导出/导入路由、不创建数据库、面板也不发任何请求。新增能力复用既有 `memory` master flag，没有新增默认开启项或生产模型调用。

## 目标与边界

- 独立于 V1 浏览器 `localStorage` 备份，为自研 SQLite 长期记忆提供**可携带的明文 JSON 备份与替换式恢复**；不改写知识库、LearningEvidence/Mastery、V1 回复链路或 V1 本机备份。
- 导出以单个 `learnerId` 为单位：包含该学习者的四类记忆（候选、已确认、已取代）、所有历史版本、来源链接、类型开关和访问摘要事件；不包含另一位学习者，不包含数据库路径，不保存新内容/原话。
- 备份是**明文 JSON**，下载后由家长保管；当前不提供加密、口令保护、云端同步或自动定时备份。恢复仅支持本机的同一 `learnerId`，不支持改写成另一位学习者。
- 取得逻辑数据与实时 SQLite 文件清理是两个不同层次：前者已有测试，后者是**尽力而为的在线文件清理**，不等于可抗取证/介质级的不可恢复擦除。

## 备份格式与校验

启用后端点：

| 方法与路径 | 作用 | 边界 |
|---|---|---|
| `GET /api/memory/export?learnerId=` | 返回该学习者完整 JSON 备份 | 导出上限 1,000,000 UTF-8 字节；超过返回 413 `backup_too_large`，不生成半截文件 |
| `POST /api/memory/import` | 校验后整体替换该学习者长期记忆 | body `{learnerId, mode:"replace", backup}`；`mode` 仅支持 `replace`；路由 JSON 上限 2MB，服务层备份上限 1,000,000 字节 |

备份信封：

```jsonc
{
  "format": "yaya-memory-export",
  "formatVersion": 1,
  "exportedAt": "2026-12-25T05:00:00.000Z",
  "schemaVersion": "1",
  "policyVersion": "yaya-memory-v2-rules-v1",
  "data": {
    "learnerId": "local-learner",
    "settings": { "disabledTypes": ["procedural"], "updatedAt": "…" },
    "memories": [],
    "versions": [],
    "links": [],
    "accessEvents": []
  },
  "integrity": { "algorithm": "sha256", "digest": "…" },
  "counts": { "memories": 0, "versions": 0, "links": 0, "accessEvents": 0 }
}
```

- `data` 各字段按固定形状导出；`normalizedContent`、`dedupeKey`、`topicKey`、版本快照与来源链接均为保留状态所需。`accessEvents` 只含 `memoryId/sessionId/queryDigest/rank/at`，其中 `queryDigest` 是已有 SHA-256 摘要，**不还原也不保存原始召回查询**。
- `integrity.digest` 是 `data` 的**键排序规范化 JSON** 的 SHA-256，校验不依赖空白/对象键输入顺序。导入还核对格式版本、schema/policy 版本、计数、信封列出的成员和所有字段白名单。
- 导入采用严格白名单/限额校验（最多 500 条记忆、5000 个版本、5000 个来源链接、5000 个访问事件），拒绝未知字段、raw/transcript/utterance/audio/video 等字段进入结构化数据、越界/非法类型与日期、重复 ID、活跃 dedupeKey 冲突、引用不存在记忆的链接、版本历史缺失等。错误仅返回脱敏的错误码/字段路径，不回显备份正文。
- 校验全部在写入前完成；随后在单个 `BEGIN IMMEDIATE` 事务内删除该 learner 的记忆/设置并插入备份记录、版本、链接与访问事件。任一步失败回滚，**原数据不变**；其他学习者的数据不删除。
- 成功恢复后返回计数，并对实时数据库做一次 VACUUM + WAL TRUNCATE（见下）；`privacyCompaction` 会如实标记清理是否完成。

## 删除与 WAL/VACUUM 评估

### 实现

- 打开连接时设置 `PRAGMA secure_delete = ON`，使 SQLite 在删除已释放单元时主动覆盖/清零内容；保留 `WAL`、外键与 `busy_timeout=2000`。
- **单条 DELETE**：事务内删除级联，提交后执行 `PRAGMA wal_checkpoint(TRUNCATE)`；不逐条 `VACUUM`，避免每次小删除重建整库。返回 `privacyCompaction: { secureDelete:true, walCheckpointBefore:"truncated|busy|failed", vacuumed:false, walCheckpointAfter:"not_run" }`。
- **learner 清空 / 导入替换**：提交删除/替换后先 checkpoint，再执行 `VACUUM`，再 checkpoint 一次；返回 `vacuumed` 与前后 checkpoint 状态。清空仅删除目标 learner，另一位学习者随后仍可召回。
- `wal_checkpoint(TRUNCATE)` 在无其他读取者时截断 WAL 到零；若返回 busy 或 VACUUM/检查点失败，删除逻辑已提交不回滚，以 `privacyCompaction` 标记未完成/忙碌，不自动重试或承诺完成。调用方可在停止其他读取后重试清空。**不将 200 逻辑删除等同于清理已完成**。

### 本轮工程实测（合成标记，Windows / Node 24.16.0 测试进程）

1. 插入含唯一合成标记的已确认记忆并召回，删除前在 SQLite 主库或 `-wal` 中能找到原始字节。
2. 单条 DELETE 后响应 `secureDelete:true`、`walCheckpointBefore:"truncated"`、`vacuumed:false`；对主库、`-wal`、`-shm` 原始字节扫描均不再出现该标记，另一位学习者标记仍可找到。
3. 对同一 learner 再做编辑/召回后清空，响应 `walCheckpointBefore:"truncated"`、`vacuumed:true`、`walCheckpointAfter:"truncated"`；主库/WAL/SHM 不再出现该 learner 的合成标记，另一位学习者仍可召回；关闭连接后再次扫描同样无残留。
4. 导入替换旧记忆后有 `privacyCompaction.vacuumed:true`，替换掉的合成旧文本不在实时库/WAL/SHM 原始字节中。
5. 测试同时确认只在活数据库/WAL/SHM 文件范围内验证；此结果不代表不可恢复、已加密或经过真实取证工具检验。

### 不能宣称的安全擦除

- **不是抗取证安全擦除**：SSD 磨损均衡/过度配置、文件系统快照/回收站/系统备份、云盘同步、进程转储、崩溃残留或先前的导出备份仍可能保留内容。SQLite `VACUUM` 只重建当前连接的实时数据库，`secure_delete` 不等同于全盘擦除；WAL/SHM 存在其他读者时可能无法截断。
- 若连接在删除前已产生备份/副本，或浏览器已下载过明文备份，这不由 SQLite 删除清除。当前无备份加密、密钥管理、保留期/自动销毁或不可变审计；也**未实现**磁盘加密、多用户强认证、数据库版本迁移测试。
- 对教学主链路的影响：这些操作仅在已启用的 Memory 管理 API/面板内，默认关闭；V1 `/api/talk`、Realtime 主回复、Mastery 与 V1 备份未改，未新增任何模型调用。

## 家长面板与测试

- `MemoryV2Panel` 在 memory flag 开启时新增“导出长期记忆备份”和“从备份恢复”；导出下载明文 JSON；选择 ≤1MB 的 JSON 备份文件后才显示替换确认，取消不发请求。面板说明恢复仅替换当前学习者，不改知识库、Mastery 或 V1 备份，并展示删除/WAL/VACUUM 的边界。
- 新增 `tests/memoryV2BackupPrivacy.test.mjs` **5/5**：默认关闭/不建库；完整备份的候选/确认/取代/版本/链接/设置/访问事件/隔离 learner 往返为一致状态；篡改/错误 learner/不支持格式/schema/policy/非 replace/未知字段/raw transcript 字段/坏版本历史/坏链接/重复 ID/超限备份均 fail-closed 且不改原数据；删除/清空/导入替换的 `secure_delete`、WAL checkpoint、VACUUM 与原始文件标记扫描；真实 Express handlers HTTP 导出→删除→导入。既有 `tests/memoryV2.test.mjs` **9/9** 回归通过。
- `tests/memoryV2Ui.spec.ts` **4/4**：新增导出下载→清空→选择备份文件→确认→恢复与计数/设置/保存请求断言；原有隐藏零请求、完整管理流程、冲突替代回归通过。

## 仍未做

- 未提供备份加密/口令保护、损坏备份的自动修复、云端/外置介质自动备份、定时备份、跨版本迁移兼容（当前仅接受格式/schema/policy 精确匹配）。
- 未支持恢复为不同 learnerId、按来源/时间选择性恢复或合并；当前有意采用“显式替换当前 learner”。
- 未做真实设备/真实家庭数据验收、磁盘取证级擦除、SSD/文件系统安全擦除或法务隐私合规认证。
- Phase 5–6 尚未开始；具体后续顺位见 [实施检查点](v2-execution-status.md)。
