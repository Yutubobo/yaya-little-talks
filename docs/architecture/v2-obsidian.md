# V2 Obsidian Vault 适配器与状态/索引 UI

> 2026-12-25；Phase 2 完成：后端增量索引 + 受开关保护的本地状态/手动索引 HTTP 与家长设置 UI。

## 用法

```powershell
$env:HF_HOME = (Join-Path (Get-Location) '.cache\rag-poc-hf')
.\.venv-rag-poc\Scripts\python.exe -m rag_poc obsidian `
  --db rag_poc/.data/obsidian.sqlite3 `
  --vault 'D:\Notes\Yaya-Knowledge' `
  --include-dir 01-Curriculum --include-dir 02-Concepts `
  --device cuda

.\.venv-rag-poc\Scripts\python.exe -m rag_poc obsidian-status `
  --db rag_poc/.data/obsidian.sqlite3 --vault 'D:\Notes\Yaya-Knowledge' --hide-path
```

首次没有数据库时会自动创建空 POC DB；已有数据库中的非 Obsidian 来源（PDF、explanation 等）保留。`--include-dir` 必填、可重复，只读取这些白名单目录；默认排除 `.obsidian`、`.git`、`99-Archive`，可用 `--exclude-dir` 追加；隐藏文件/目录和指向 Vault 外的符号链接跳过。每个 Vault 最多 5000 个 Markdown 文件，单文件 1MB。

## Frontmatter 与正文

只索引同时满足以下条件的笔记：

- frontmatter 是有效 YAML 对象，`status: approved`；
- `source_license` 为非空字符串（只记录到来源使用权备注，不是法律审查）；
- 正文非空，UTF-8，且 `id`（若提供）只含字母数字 `._-`。

标题取 `title`，否则取首个 `# H1`，否则文件名。`language` 只接受 `zh/en/mixed/unknown`，否则为 `unknown`；年龄字段可选且要求 0–120；`tags` 取字符串/列表；`links` 从 `[[目标|别名]]`、`[[目标#标题]]` 提取目标并去重；`collection_ids`/`collections` 可选，最多 20。来源 ID 为 `obsidian:<vault_id>:<frontmatter id 或路径 hash>`。同一 Vault 重复 ID 会拒绝整个同步，旧 active generation 不受影响。

**Frontmatter 会从正文去掉**，不进入向量/FTS/引用；引用片段只来自正文，标题作为上下文参与 embedding/FTS。未 approved、缺许可、非 UTF-8、内容为空等会记录在本次结果的 `skipped_notes`（只有相对路径和原因），不会用旧内容兜底，已有旧版本会从 active 索引移除。

## 增量与删除

- 内容没变的 chunk 使用 active generation 的向量缓存，不重新调用 embedding；笔记标题、heading path、正文都参与缓存键，任一改变会重建对应 chunk。每次同步仍生成新 generation 并原子切换，所以其它来源不会因同步失败丢失。`embedded_chunk_count` / `reused_vector_count` 可见实际复用。
- 删除、移出白名单、改成未 approved 的旧笔记不会出现在新 generation；搜索只查 active，所以旧内容不再返回。旧 generation 仍保留到显式 `cleanup`/`wipe`。
- 支持空 active 结果：删完所有来源时仍生成空 generation，再搜返回 `no_evidence`，不会残留旧 FTS/向量结果。
- 不是文件系统 watcher；由家长/脚本再次运行 `obsidian` 触发。
- 状态读取 `obsidian_vaults`、`obsidian_notes`、`meta` 与 `index_generations`；UI/HTTP 只触发现有 CLI，不重复实现切块/增量逻辑。

## 数据库迁移

schema v3：

- `sources.kind` 增至 `pdf/explanation/markdown/obsidian`（通过复制重排元数据表迁移，FK 校验通过）；
- 新增 `obsidian_vaults`（vault 路径、白名单、排除、最近同步/状态/错误）和 `obsidian_notes`（相对路径、source/text/file hash、大小、mtime、tags/links JSON、状态、索引时间）；
- v1 → v2 自动补 `collections`/`source_collections`/`retrieval_events`；v2 → v3 自动重建 sources CHECK 并建上述表。迁移不改变已有 chunk/向量。

## 状态与手动索引 UI（Phase 2 收尾）

整条链路由 `YAYA_OBSIDIAN_V2_ENABLED=1/true` 单独控制，默认关闭；关闭时 Node 不导入 `obsidianProxy`、不注册路由、限流器或解析器。`/api/config` 新增只读的 `v2Features` 布尔快照；只有 `obsidian: true` 时家长设置才渲染面板（默认关闭时不发起任何新请求）。

- `GET /api/knowledge/sources/obsidian/status`：Node 以只读方式打开 POC SQLite（`node:sqlite`），返回是否已配置、白名单目录、上次同步时间/状态/脱敏错误、已索引笔记数、活动 generation 的 Obsidian 来源/片段数。**不返回绝对 Vault 路径或数据库路径**。
- `POST /api/knowledge/sources/obsidian/index`：Node 以 `spawn(..., { shell: false })` 调用现有 `python -m rag_poc obsidian --db ... --vault ... --include-dir ... --exclude-dir ... --device ...`。进程内单飞：正在索引时重复请求返回 `started: false`；只接受空对象 body。HTTP handler 立即返回 202 + job，UI 每 900ms 轮询状态，失败/超时不会启用旧代以外的内容。
- 返回 job 仅包含阶段、计数、相对路径摘要与脱敏错误（不返回 stdout/stderr 或绝对路径）；退出非 0、超时、模型/数据库/重复 ID 错误都映射为稳定错误码。旧 active generation 保留；成功结果来自现有 CLI。
- Node 环境变量：`YAYA_OBSIDIAN_VAULT_PATH`（Vault 根目录）、`YAYA_OBSIDIAN_INCLUDE_DIRS`（逗号/分号分隔，或 JSON 字符串数组）、可选 `YAYA_OBSIDIAN_EXCLUDE_DIRS`、`YAYA_OBSIDIAN_DB_PATH`（默认 `rag_poc/.data/obsidian.sqlite3`）、`YAYA_OBSIDIAN_PYTHON`（默认 `.venv-rag-poc` 解释器，缺失回退 `python`）、`YAYA_OBSIDIAN_DEVICE`（auto/cpu/cuda，默认 auto）、`YAYA_OBSIDIAN_INDEX_TIMEOUT_MS`（默认 10 分钟）。
- 该入口不自动下载模型：先按 CLI 文档显式完成一次 `--allow-model-download`；模型缓存缺失时任务失败并保留旧索引。不是 watcher，仍需手动点击或运行 CLI。
- 与现有 `/api` 一致：经过同源检查与可选 `APP_PASSPHRASE`；状态 120/min、索引 6/min 独立限流；索引 body ≤4KB。仅本机回环服务，不暴露到云端函数。

## 验证与边界

- Python 52/52；新增 Obsidian 测试覆盖初始白名单/approved、frontmatter、tags/links、集合、重复同步零新 embedding、改一篇只重算变更 chunk、删除后旧内容不可检索、全部删空、重复 ID 拒绝、路径穿越配置拒绝。
- 真实 BGE-M3 CLI 烟测：2 个自编笔记 → 2 chunk；lexical `apple` 返回 `source_type: obsidian` 且引用已回查；同目录 `.data` 数据未提交。
- Phase 2 收尾新增：`tests/obsidianProxy.test.mjs` 6/6（开关/配置拒绝、只读状态与路径脱敏、CLI 参数与单飞、失败/超时、缺失库）、`tests/obsidianUi.spec.ts` 3/3（默认隐藏、手动索引轮询到完成、未配置提示）、`tsc --noEmit` 通过。Node→真实 Python CLI 烟测（本机 BGE-M3 缓存，1 篇自编笔记，CPU）成功：1 篇笔记 → 1 个 chunk、active generation 切换、status 读到 notes=1/chunks=1 且不返回路径（临时数据在 gitignore 的 `rag_poc/.data/phase2-smoke`，可删）。
- 未做：文件系统 watcher、Obsidian 之外的主题/标签图谱检索、真实用户 Vault 验收、任意重排白名单/多 Vault UI 配置编辑（配置走服务端环境变量）。
