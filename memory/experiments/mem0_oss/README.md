# Mem0 OSS 隔离对照（Phase 4 收尾）

> 2026-12-25。**仅工程烟测：合成数据，不代表真实教学效果、语义召回质量或生产成本。** 本目录是独立实验分支产物，不被 `server/`、`shared/`、`src/`、生产构建或生产 API 导入。

## 目的与结论

- 在独立工作树/分支 `feat/mem0-oss-isolated-poc`、独立 Python 虚拟环境 `.venv-mem0-poc` 与独立忽略数据目录 `memory/experiments/mem0_oss/.data/` 中，实际运行 `mem0ai==2.2.1`（Apache-2.0，Python 3.10.6），使用其真实本地 Qdrant 向量库和 SQLite 历史库。
- 对照采用 `infer=False`、注入的**确定性词面哈希 embedding** 与一个调用即失败的 guard LLM，因此全程 `LLM calls = 0`、无远程 embedding 调用；这不是 Mem0 的语义模型表现，也不是 LLM 提取表现。自研 SQLite 服务使用自身生产词面/结构化评分，二者只做同合成集的烟测级对照。
- 固定 12 条合成记忆、12 条应为正例的查询、4 条无关查询；所有正例在两边 top-3 均命中；自研服务无关查询注入 0/4；Mem0 在该哈希向量代理与默认 `threshold=0.1` 下无关查询有 3/4 返回了非空命中（不能用它推断 Mem0 的真实语义检索水平）。
- 两边均验证跨实例重开持久化、按学习者隔离、单条删除、按学习者删除/清空、删除后不召回，及全程 0 次 LLM 调用。
- 发现必须在接入前解决的生命周期差异：Mem0 `delete(memory_id)` / `delete_all(user_id=...)` 清除向量，但 SQLite `history` 的 `old_memory` 仍保留删除前文本；本次删除学习者后仍有 **14** 条 `is_deleted=1` 历史行含旧文本。`reset()` 能清空历史，但它清掉全体学习者，不能当作单个学习者隐私删除。
- Mem0 `infer=False` 同内容重复写入会多出 1 条向量（12 条输入加 1 次重复后为 13 条）；候选/确认、冲突/版本、类型关闭、字段白名单、来源约束等仍需应用层另建。当前这些能力由自研 SQLite MVP 提供。
- **决定：不把 Mem0 OSS 设为生产存储，不引入主依赖、不接生产路由/UI/备份，不增加每轮模型调用。** 详细决定见 [ADR 0053](../../../docs/adr/0053-mem0-oss-isolated-comparison.md)。自研长期记忆的备份恢复与安全擦除仍是下一小切片，不能因本对照宣称已完成。

## 隔离保证

- 脚本只接受 `YAYA_MEM0_ISOLATED_POC=1` 显式运行；未设置即退出。
- 强制检查数据目录必须位于 `memory/experiments/mem0_oss/.data/` 下，明确拒绝 `memory/.data`；Mem0 的 Qdrant、历史 SQLite、`MEM0_DIR`、`HOME`/`USERPROFILE`、临时目录都重定向到当次 `run-*` 目录。
- 运行前后对生产 `memory/.data` 做存在性与全文件 SHA-256 指纹对比（当前目录不存在、文件数为 0，前后一致）；不读取其中内容、不创建该目录。
- 启动 Mem0 前设置 `MEM0_TELEMETRY=false` 与隔离 `MEM0_DIR`。安装包 import 时会创建 `~/.mem0` 且默认开启 telemetry，这是不能直接塞进生产服务的原因之一。
- 静态扫描 `server/`、`shared/`、`src/`、`functions/`、`.github/`、`package.json`、`vite.config.ts`，确认没有 Mem0/本实验接线（命中文档不参与生产构建，未列入扫描）。
- 运行时环境 `.venv-mem0-poc/`、uv 缓存 `.uv-cache-mem0/`、实验数据 `.data/` 均在 `.gitignore`，不提交依赖、数据库或真实用户材料。

## 复现

隔离环境由 Python 3.10.6 创建；本次为避免旧 pip 依赖回溯，临时用 `uv` 解析并安装，最终锁定 `mem0ai==2.2.1`。可按如下命令重建（不修改项目 `node_modules`）：

```powershell
python -m venv .venv-mem0-poc
.\.venv-mem0-poc\Scripts\python.exe -m pip install uv
.\.venv-mem0-poc\Scripts\uv.exe pip install --python .\.venv-mem0-poc\Scripts\python.exe mem0ai==2.2.1
$env:YAYA_MEM0_ISOLATED_POC = '1'
node memory\experiments\mem0_oss\run_isolated_comparison.mjs
```

运行会写出 `results/mem0-oss-isolated-comparison.json` 并打印摘要。若在受限子进程环境中遇到 `spawnSync EPERM`，应像现有 Express 子进程回归一样仅在获得许可后放宽沙箱运行同一条命令；不要修改隔离检查。

## 文件

| 文件 | 作用 |
|---|---|
| `dataset.json` | 固定合成工程数据、正/负查询与临时删除样本（不是儿童数据） |
| `mem0_runner.py` | 真正的 `Memory` + 本地 Qdrant + 历史 SQLite；注入哈希词面向量和禁用调用的 LLM guard |
| `run_isolated_comparison.mjs` | 显式 opt-in 守卫、隔离路径检查、运行 Mem0 子进程、运行自研 SQLite 服务、断言并写结果 |
| `results/mem0-oss-isolated-comparison.json` | 本次实际运行摘要（含正/负查询键、删除后历史残留计数、隔离文件清单） |
| `docs/adr/0053-mem0-oss-isolated-comparison.md` | 决策记录：不采用 Mem0 作为生产存储 |

## 仍未覆盖

- 没有真实家庭/儿童数据、真实教材标注集、人工召回标注集；合成集只是工程烟测。
- 未测试语义 embedding 模型、真实 LLM 提取质量、远程 Qdrant/托管服务、并发/多实例竞争、备份恢复或磁盘级安全擦除。
- 未把 Mem0 接入生产，也未修改 Phase 4 自研 SQLite MVP 的默认关闭边界或 V1 `/api/talk` / Realtime 回复。
