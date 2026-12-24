# 独立本地 RAG POC

这是一个与 V1.0 教学主流程隔离的本机实验：不修改 `guideProvider`、实时课堂、Tutor AgentTask、PDF 提取或备份语义，也没有新增前端入口。

已完成三个阶段：**本地快照与建库 → 混合检索、引用和删除 → 40 题评测夹具与评测命令**。它只返回资料片段和出处，不生成回答，也不写入或读取长期记忆。

## 边界与隐私

- 数据只在本机处理；embedding 不调用百炼或其他云端接口。模型只在首次显式使用 `--allow-model-download` 时下载，之后的加载使用 `local_files_only=True`。
- 来源必须是家长确认使用权的本地资料。`pdf_snapshot.mjs` 复用现有 `extractPdfTextbook` 的 8MB / 80 页 / 128k 字符和资源预算，只写入本机快照，不保存 PDF 原件。
- POC 数据库默认位于用户本地数据目录（Windows 为 `%LOCALAPPDATA%\yaya-rag-poc\index.sqlite3`），不是 V1 的 localStorage，不进入 V1 备份，也不会被 V1「清除全部」自动删除。
- 查询只接受家长主动输入的文字；不接收儿童原始音频、ASR 转写、摄像头图片或学习证据。日志不记录查询正文；`ask` 和 `search` 的输出是用户主动要求的检索结果。
- 这是本地数据工具，不是面向公网的上传、鉴权或安全解析边界，不提供 HTTP 服务。

## 环境

- Node.js 24+（当前验证 24.16.0）。PDF 快照脚本直接导入仓库的 TypeScript 提取函数，依赖 Node 的类型剥离能力。
- Python 3.10（当前验证 3.10.6）；独立的 `.venv-rag-poc`，已加入 `.gitignore`。
- 验证机：NVIDIA GeForce RTX 5060 Ti 16GB，PyTorch `2.9.1+cu128`，CUDA 可用。
- 新环境安装：

```powershell
python -m venv .venv-rag-poc
.\.venv-rag-poc\Scripts\python.exe -m pip install -r rag_poc\requirements.txt
.\.venv-rag-poc\Scripts\python.exe -c "import torch; print(torch.__version__, torch.cuda.is_available())"
```

本次模型为 `BAAI/bge-m3`，快照 revision `5617a9f61b028005a4858fdac845db406aefb181`；模型缓存在未提交的 `.cache/rag-poc-hf/`。也可以用 `HF_HOME` 指向自己的本机缓存目录。模型首次下载后，运行时不会访问网络。

## 1. 从文本 PDF 生成快照

以下命令在仓库根目录执行。数据目录示例为 `%LOCALAPPDATA%\yaya-rag-poc`；不要提交快照、数据库或模型缓存。

```powershell
$poc = Join-Path $env:LOCALAPPDATA 'yaya-rag-poc'
New-Item -ItemType Directory -Force "$poc\snapshots" | Out-Null
node rag_poc\pdf_snapshot.mjs `
  --input D:\books\example.pdf `
  --output "$poc\snapshots\example.json" `
  --title "示例资料" --language zh --age-min 23 --age-max 36 `
  --rights-confirmed --rights-note "家长确认的资料使用权"
```

`--rights-confirmed` 是必填人工声明，不会推断许可证。`--language` 可省略为 `unknown`；年龄字段可省略。只支持有文本层的 PDF；扫描页没有 OCR。快照包含文件名、hash、逐行页码和正文，不包含原始路径或 PDF 字节。

`explanation` 快照供已审校的固定知识点解释使用，可直接提供符合 `rag_poc/snapshot.py` 契约的 JSON；`rag_poc/fixtures/demo_v1/` 有 4 份自编夹具可参考结构。

## 2. 建库与查看状态

```powershell
$env:HF_HOME = (Join-Path $env:LOCALAPPDATA 'yaya-rag-poc\model-cache')
.\.venv-rag-poc\Scripts\python.exe -m rag_poc build `
  --snapshot "$poc\snapshots\example.json" `
  --allow-model-download

.\.venv-rag-poc\Scripts\python.exe -m rag_poc status
```

首次需要 `--allow-model-download`，之后可去掉。默认 `--device auto` 有 CUDA 用 GPU，否则 CPU；也可显式传 `--device cuda` 或 `--device cpu`。多个来源重复传 `--snapshot`；**本次传入的完整列表就是新 generation 的语料**，不是增量追加。

建库结果写入新 generation；全部块、FTS 行和向量完成后才原子切为 active。旧 generation 标为 `superseded`，不会出现在检索中；它保留到显式 `cleanup`。一个数据库绑定一套 embedding 模型、revision、维度和归一化标记；要换模型请新建数据库。

## 3. 混合检索和查看引用

本次机器已有的模型缓存在仓库的 `.cache/rag-poc-hf/`。如果之前设置了别的 `HF_HOME`，先切回已有缓存；若按上面的新目录下载过模型，则保持原来的路径即可：

```powershell
$env:HF_HOME = (Join-Path (Get-Location) '.cache\rag-poc-hf')
```

单次 JSON 输出：

```powershell
.\.venv-rag-poc\Scripts\python.exe -m rag_poc search `
  --db "$poc\index.sqlite3" `
  --query "孩子户外活动后回家应该先做什么？" `
  --mode hybrid --device cuda --top-k 5
```

`--mode` 支持 `hybrid`、`lexical`、`vector`；默认 `hybrid`。还支持 `--source-id`、`--language`、`--age-months` 过滤，以及时间、阈值和数量参数（见 `search --help`）。输出中每条结果包含：

- `title`、`page_start` / `page_end`、`heading_path`
- 可逐字回查的 `quote`、`quote_hash`
- `citation`：标签、来源/块 ID、页码、相对快照的 Unicode 码点 `char_start` / `char_end`、`verified`
- 排序诊断：`rrf_score`、`bm25_score`、`vector_similarity`、`lexical_rank`、`vector_rank`
- 状态和降级原因，例如 `ok`、`degraded`、`no_evidence`、`unavailable`

**交互式测试（保持模型预热）：**

```powershell
.\.venv-rag-poc\Scripts\python.exe -m rag_poc ask `
  --db "$poc\index.sqlite3" --device cuda --top-k 3
```

启动一次 embedding worker 后逐行输入问题，`/exit` 或 `/quit` 退出。当前机器 BGE-M3 的 GPU worker 冷启动约 22 秒，这段时间不计入单次查询预算；预热后查询约 10–20ms。`search` 每次是新进程，所以每次会承担一次冷启动；连续测试用 `ask` 或 `eval`。

### 检索规则、预算和失败回退

- 只查 active generation。词法路径是 SQLite FTS5 一元/二元 CJK 切分 + `unicode61`，去掉中英文常见停用词；英文至少 2 个有效词，中文长查询至少 2 个有效词（单字／单词查询允许 1 个）。
- 向量路径用 sqlite-vec 的 cosine 距离在 active 块上做精确扫描，不依赖 ANN；BGE-M3 1024 维，向量输入为「标题 + 标题路径 + 块正文」。
- 两路各取 top 20，用 RRF（k=60）融合，默认返回 top 5；默认每个来源最多 2 条，避免同一资料刷满结果。默认向量相似度门槛 0.50，词法门槛见上；阈值可通过参数调，调参不能算作无证据。
- 没有通过门槛的结果时返回 `no_evidence`，不调用生成模型补答案。低于阈值的相似度不是“回答正确率”。
- 单次查询默认总预算 800ms、向量预算 300ms。embedding 在独立子进程、仅回环的 token 认证 socket 中运行；超过向量预算会终止 worker，并用词法结果返回 `degraded` + `vector_timeout`。向量不可用但词法可用时同样降级；两路都不可用才是 `unavailable`。
- 所有返回引用都从本地快照重新切片并校验 hash、页码映射和文案；校验失败的候选不返回。若没有剩下的可信候选，状态为 `unavailable`。
- 该 POC 不生成面向儿童的回答，也不接入语音，因此没有“回答是否正确／适合年龄”的模型评估。

## 4. 40 题演示评测

`rag_poc/fixtures/demo_v1/` 是 4 份自编合成资料（9 个 chunk，不是产品课程）和 40 条问题的夹具：20 条 dev / 20 条 test，10 条无答案；类型覆盖直接、改写、跨语言、多块证据。评测文件记录每条相关片段及其页码；评测会验证每个标注 quote 确实落在 active 索引的对应来源/页的块中，否则拒绝评测。

本机已建好的演示库在 `rag_poc/.data/demo-v1.sqlite3`；可以直接运行下面的 `eval` 或 `ask` 命令，不需要重新建库：

```powershell
.\.venv-rag-poc\Scripts\python.exe -m rag_poc build `
  --db rag_poc/.data/demo-v1.sqlite3 `
  --snapshot rag_poc/fixtures/demo_v1/daily-routines.json `
  --snapshot rag_poc/fixtures/demo_v1/common-animals.json `
  --snapshot rag_poc/fixtures/demo_v1/english-play.json `
  --snapshot rag_poc/fixtures/demo_v1/colors-shapes.json `
  --device cuda

.\.venv-rag-poc\Scripts\python.exe -m rag_poc eval `
  --db rag_poc/.data/demo-v1.sqlite3 `
  --eval-file rag_poc/fixtures/demo_v1/eval.json `
  --output rag_poc/.data/demo-v1-eval-report-rerank.json --device cuda `
  --rerank --allow-reranker-download --reranker-device cuda
```

2026-12-24 本机 BGE-M3 / CUDA 的 test 集结果（每类 15 条有答案、5 条无答案；这是工程烟测，不是真实教材质量结论）：

| 方式 | Recall@5 | nDCG@5 | MRR@5 | 无答案误报率 | 引用有效 | 热查询 p95 |
|---|---:|---:|---:|---:|---:|---:|
| lexical | 0.5667 | 0.5591 | 0.5667 | 0 | 100% | 0.9ms |
| vector | 0.7667 | 0.6964 | 0.6889 | 0 | 100% | 16.6ms |
| hybrid | 0.8667 | 0.7793 | 0.7889 | 0 | 100% | 14.2ms |
| hybrid + Reranker | **0.9000** | **0.8994** | **0.9333** | **0** | **100%** | **32.1ms** |

hybrid 在改写/跨语言 test 题上命中 7 条，lexical 命中 4 条（多 3 条），满足预设相对增益门槛；hybrid 与 hybrid+Reranker 的 `hit@5` 均为 0.9333。唯一未命中的是 `t13`（中文问「用手指在空中画什么形状」，相关英文句在 Colors and Shapes 资料中），仍原样保留，没有为凑满分改语料或标注。Reranker 使用 `BAAI/bge-reranker-v2-m3` revision `953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e`，CUDA fp16，首次预热约 22–26 秒；默认 hybrid 不启用它。

**这不是锁定的真实语料验收，也不证明真实儿童教学效果。** 这是一套自编夹具和工程门禁的自测；演示 test 在首次跑通后加过一次来源多样性上限，所以不能把它当作未被开发过程看过的盲测。真实评测需要家长提供自己的 PDF，先建库，再在确认 quote/page 后写新的评测文件并冻结一次跑完。

评测命令默认跑 lexical、vector、hybrid 三种方式；加 `--rerank` 后额外跑 hybrid + Reranker 对照，并给出：

- `metrics[<mode>]["dev"|"test"]` 和 `overall`；
- `gate`：test 集上的 Recall@5 ≥0.80、nDCG@5 ≥0.65、相对 BM25 至少多 2 条改写/跨语言命中且整体 Recall 不下降、无答案误报率 ≤0.10、引用有效 100%、p95 ≤300ms、无超出 825ms 容差的总预算；
- `details`：每个问题、每种方式的返回 chunk ID、命中情况、耗时与降级原因。

## 4.1 正式本地 Knowledge API（V2，默认关闭）

`python -m rag_poc serve` 启动仅绑定 `127.0.0.1` 的本地 HTTP 适配层；它不是公共 API。它要求 `YAYA_KNOWLEDGE_SERVICE_TOKEN`（或命令行令牌），不注册 CORS，不记录查询正文。启用 `--enable-rerank` 后会在启动时预热 reranker；reranker 必须先于 CUDA embedding worker 加载（当前 Windows 机器实测顺序会影响 worker 生命周期）。

Node 侧新增 `server/knowledgeProxy.mjs` 和 `POST /api/knowledge/search`，必须同时设置：

```powershell
$env:YAYA_KNOWLEDGE_V2_ENABLED = '1'
$env:YAYA_KNOWLEDGE_SERVICE_URL = 'http://127.0.0.1:8765'
$env:YAYA_KNOWLEDGE_SERVICE_TOKEN = '与 Python 服务相同的本地随机密钥'
```

开关关闭时路由保持 404，V1 原有路径不变。启用时使用现有 `/api` 同源、访问口令（若配置）和独立限流（30/min）；请求体最多 32KB，代理超时默认 1500ms。`collectionIds`、`language`、`ageMonths` 生效；`conceptIds` 当前返回 400 `unsupported_filter`，不静默忽略；`rerank:true` 需要 Python 服务启用 reranker，否则返回 RRF 结果并标记 `fallbackMode: "rerank_fallback"`。详见 [Knowledge API 说明](../architecture/v2-knowledge-api.md)。

检索事件只把 mode/status/耗时/结果数/降级码/是否 rerank 写入 `retrieval_events`，不存查询正文或引用原文；`status` 显示事件总数。`collection_ids` 在快照中可选（PDF 生成器用 `--collection-id`），所有来源自动加入 `default` 集合。

## 4.2 Obsidian Vault（后端）

`python -m rag_poc obsidian --vault <dir> --include-dir <相对目录> --db <poc.sqlite3>` 只索引白名单内、`status: approved` 且有 `source_license` 的 Markdown 笔记；frontmatter 去掉，标题/正文进入切块；tags/双链目标保存在本地清单。仅变更 chunk 会重新 embedding，内容没变的 chunk 复用 active 向量；删除笔记或改成未批准会让旧内容不再出现在搜索里，全部删完时会生成空 active generation。`obsidian-status` 查看状态。详见 [Obsidian 适配器](../architecture/v2-obsidian.md)。当前没有文件 watcher 和状态 UI。

## 5. 删除、清理与全量清除

```powershell
# 按来源删除：所有 generation 的 chunks、向量、FTS 和来源快照正文
.\.venv-rag-poc\Scripts\python.exe -m rag_poc delete `
  --source-id pdf:sha256:... `
  --snapshot-file "$poc\snapshots\example.json"

# 只清 superseded generation 与不再引用的来源/快照正文
.\.venv-rag-poc\Scripts\python.exe -m rag_poc cleanup

# 删除 POC 数据库及 WAL/SHM；只删显式快照目录中可识别为 POC 快照的顶层 JSON
.\.venv-rag-poc\Scripts\python.exe -m rag_poc wipe `
  --snapshots-dir "$poc\snapshots"
```

`delete` 的 `--snapshot-file` 可选；传入时先校验它与来源的 `source_id/text_hash` 一致，再在数据库事务提交后删除。不传就只删库内内容，快照 JSON 留在原处，需要家长自行清理。`wipe` 不删模型缓存、不删显式目录外的快照、不删非 POC JSON/其他文件。两命令都会先拒绝非 POC 数据库。

删除会尽量用 `PRAGMA secure_delete`、截断 WAL 并 `VACUUM`，减少数据库空闲页上的残留；但这不是 SSD、系统快照、文件历史或外部备份上的安全擦除。POC 数据也不受 V1「清除全部」覆盖。

## 6. 测试

```powershell
.\.venv-rag-poc\Scripts\python.exe -m unittest discover -s rag_poc/tests -t . -p "test_*.py" -v
node rag_poc\tests\pdf_snapshot.test.mjs
```

Python 单测（当前 **52/52**）覆盖快照校验、切块边界、FTS、sqlite-vec、RRF、过滤、引用篡改拒绝、超时降级、Reranker、Knowledge API 服务、删除/清理/全量清除、评测门禁和 Obsidian 增量/删除同步；Node 测试覆盖 PDF 快照、knowledgeProxy、V2 契约。真实 BGE-M3 的演示评测和 CLI 烟测结果保存在未提交的 `rag_poc/.data/`。SQLite POC schema 当前为 **3**（见 [Knowledge API](v2-knowledge-api.md) 与 [Obsidian](v2-obsidian.md)）。

## 仍未做

- 不接入 V1 的教学／语音路径，不提供界面或自动导入 PDF 按钮；本地 Knowledge API 只有显式 feature flag 才注册，尚无前端调用。真实 PDF 的测试仍由家长显式生成快照和建库。
- 没有真实资料的盲评，不宣称生产检索质量；没有生成式回答文案、儿童安全审核或学习效果评估。
- 长期记忆是独立后续层，不能用这份资料索引代替；需要另行设计会话记忆、学习证据、退出与删除边界。
