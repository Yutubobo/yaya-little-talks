# ADR 0053：Mem0 OSS 先完成隔离对照，暂不采用为长期记忆生产存储

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 4 收尾 / Mem0 OSS 对照

## 背景

Phase 4 已完成默认关闭的自研 SQLite 长期记忆 MVP，但方案仍要求评估 Mem0 OSS。长期记忆包含儿童相关的结构化偏好/学习事件/经确认陈述/教学策略，删除、关闭、来源追溯与默认关闭边界比单纯向量召回更重要；引入外部依赖还可能新增模型调用、遥测与数据落盘位置。

## 决定

1. 在独立分支/工作树 `feat/mem0-oss-isolated-poc`、独立 `.venv-mem0-poc` 和独立忽略数据目录 `memory/experiments/mem0_oss/.data/` 中，用真实 `mem0ai==2.2.1` 的本地 Qdrant + SQLite 历史库完成隔离工程对照。生产 `memory/.data` 在整个过程中不存在且前后指纹一致。
2. 实验显式 `YAYA_MEM0_ISOLATED_POC=1` 才运行；使用 `infer=False`、确定性哈希词面 embedding 与调用即报错的 LLM guard，实证该运行没有 LLM 调用；该结果只是合成烟测，不当作 Mem0 语义质量或教学效果。
3. 对照结论：两边都能本地持久化并按学习者隔离/删除后不再召回；但 Mem0 的 `delete`/`delete_all(user_id=...)` 只移除向量，SQLite `history.old_memory` 仍留存旧文本（本次按学习者删除后 14 条 deleted 历史行含旧记忆），全局 `reset()` 会清所有学习者；同内容 `infer=False` 重复 add 会增加一条记录；默认导入还会创建 `~/.mem0` 并默认 telemetry，必须重定向与关闭。
4. 因此**不将 Mem0 OSS 设为生产存储**：不增加 npm/Python 生产依赖、不接入 `server/index.mjs`、Memory API/UI、备份、LearningEvidence/Mastery 或实时回复；不增加每轮模型调用。保留隔离实验脚本、结果与 ADR 作为复核材料。
5. 长期记忆仍由自研 SQLite MVP 承担，继续默认关闭。单独的导出/备份恢复与 WAL/安全擦除仍是后续切片，本 ADR 不把它们记作已完成。

## 后果

- 好处：不扩大生产依赖和儿童数据攻击面；避免把历史残留文本误当已安全删除；维持零额外模型调用与现有治理生命周期。
- 代价：Mem0 的语义/LLM 提取能力没有被评测，不排除未来以独立适配器 + 严格治理重评；当前轻量词面召回仍可能漏同义表达。
- 需保留的边界：Mem0 对比结果只代表固定合成数据、哈希向量代理与已锁定版本的工程行为；不能外推成真实检索质量结论。
