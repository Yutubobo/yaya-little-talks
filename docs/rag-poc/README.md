# 独立本地 RAG POC（第一阶段）

这是一个与 V1.0 教学主流程隔离的本地实验：不修改 `guideProvider`、实时课堂、Tutor AgentTask、PDF 提取或备份语义，也没有新增前端入口。

当前只完成 **第一阶段：本地来源快照 → 切块 → 本地 BGE-M3 向量 → SQLite-vec + FTS5 建库**。混合查询、引用返回、超时回退、删除和评测在后续阶段实现；当前没有可用的 `search` 命令。

## 已定的边界

- 数据只在本机处理；embedding 不调用百炼或其他云端接口。模型只在首次显式使用 `--allow-model-download` 时下载，之后的加载使用 `local_files_only=True`。
- 来源必须是家长确认使用权的本地资料。`pdf_snapshot.mjs` 复用现有 `extractPdfTextbook` 的 8MB / 80 页 / 128k 字符和资源预算，只写入本机快照，不保存 PDF 原件。
- POC 数据库默认位于用户本地数据目录（Windows 为 `%LOCALAPPDATA%\yaya-rag-poc\index.sqlite3`），不是 V1 的 localStorage，也不进入 V1 备份。
- 这是本地数据工具，不是面向公网的上传或安全解析边界。

## 环境

- Node.js 24+（当前验证版本 24.16.0）。PDF 快照脚本直接导入仓库的 TypeScript 提取函数，依赖 Node 的类型剥离能力。
- Python 3.10（当前验证版本 3.10.6）；独立的 `.venv-rag-poc`，已加入 `.gitignore`。
- 验证机：NVIDIA GeForce RTX 5060 Ti 16GB，PyTorch `2.9.1+cu128`，CUDA 可用。
- 新环境安装：

```powershell
python -m venv .venv-rag-poc
.\.venv-rag-poc\Scripts\python.exe -m pip install -r rag_poc\requirements.txt
.\.venv-rag-poc\Scripts\python.exe -c "import torch; print(torch.__version__, torch.cuda.is_available())"
```

本机已有的 `.cache/rag-poc-hf/` 是未提交的模型缓存；也可以用 `HF_HOME` 指向自己的本机缓存目录。模型为 `BAAI/bge-m3`，本次固定的快照 revision 记录在数据库的 `active_generation` 里。

## 使用

下面的命令均在仓库根目录执行。为便于说明，数据目录使用 `%LOCALAPPDATA%\yaya-rag-poc`；也可以把 `--output` / `--db` / `--snapshot` 换成其他本机路径。不要把快照或数据库提交到仓库。

### 1. 从文本 PDF 生成快照

```powershell
$poc = Join-Path $env:LOCALAPPDATA 'yaya-rag-poc'
New-Item -ItemType Directory -Force "$poc\snapshots" | Out-Null
node rag_poc\pdf_snapshot.mjs `
  --input D:\books\example.pdf `
  --output "$poc\snapshots\example.json" `
  --title "示例资料" --language zh --age-min 23 --age-max 36 `
  --rights-confirmed --rights-note "家长确认的资料使用权"
```

`--rights-confirmed` 是必填的人工声明，不会推断许可证。`--language` 可省略为 `unknown`；`--age-min` / `--age-max` 可省略。快照只保存文件名、hash、逐行页码和正文，不保存原始路径或 PDF 字节。

### 2. 建库（首次需显式允许下载模型）

```powershell
$env:HF_HOME = (Join-Path $env:LOCALAPPDATA 'yaya-rag-poc\model-cache')
.\.venv-rag-poc\Scripts\python.exe -m rag_poc build `
  --snapshot "$poc\snapshots\example.json" `
  --allow-model-download
```

之后可以去掉 `--allow-model-download`。默认 `--device auto` 有 CUDA 会用 GPU，否则用 CPU；也可显式传 `--device cuda` 或 `--device cpu`。多个来源重复传入 `--snapshot`；**本次传入的完整列表就是新 generation 的语料**，不是增量追加。

建库结果写入一个新 generation，全部块、FTS 行和向量插入完成后才原子切为 active；旧 generation 标为 `superseded`，不会出现在后续活动查询里。第一阶段暂不自动清理旧 generation。

### 3. 查看状态

```powershell
.\.venv-rag-poc\Scripts\python.exe -m rag_poc status
```

状态只读 `meta`、来源和计数，不加载 embedding 模型，也不输出正文。

## 当前实现说明

- **切块**：按页处理，绝不跨页合并 PDF 正文。Markdown 风格标题行更新标题路径并从引用正文中排除；非标题文本按句界打包，目标约 300 字符、硬上限 400 字符；超长无标点文本按窗口硬切并保留最多 60 字符重叠。每个块保存相对快照 Unicode 码点的精确半开区间 `[char_start, char_end)`，可用 `snapshot.text[char_start:char_end]` 逐字回查。
- **词法索引**：SQLite FTS5 的 `unicode61` 配上自建的 CJK 一元／二元切分（英文和数字保留整词）；标题和标题路径也进入词法文本。第一阶段只建索引，不实现查询分词。
- **向量索引**：`sqlite-vec` `vec0`，cosine，BGE-M3 的 1024 维归一化向量；向量输入包含来源标题、标题路径和块正文。`chunks` 保存引用文本，`chunk_vectors` 用同一个 `rowid` 关联。
- **模型绑定**：一个 POC 数据库绑定一套 embedding 模型、revision、维度和归一化标记。要换模型请新建数据库，不能在同一库里混用向量。
- **当前文件**：`snapshot.py` 校验快照，`chunking.py` 负责切块，`embedder.py` 负责本机推理，`store.py` 负责 generation 与 SQLite 写入，`cli.py` 提供 `build` / `status`，`pdf_snapshot.mjs` 负责把 PDF 变成快照。

## 测试

```powershell
.\.venv-rag-poc\Scripts\python.exe -m unittest discover -s rag_poc/tests -t . -p "test_*.py" -v
node rag_poc\tests\pdf_snapshot.test.mjs
```

Python 单测使用确定性的假 embedder，覆盖快照校验、页码／偏移／标题路径、页边界、长文本重叠、FTS 中文可检索、vec0 最近邻、新 generation 激活与 embedding 配置绑定。Node 测试复用仓库最小 PDF 夹具，验证 PDF 提取和快照 provenance。真实 BGE-M3 的端到端烟测记录见交付报告；没有真实家长资料或真实教学 PDF 进入仓库。

## 下一阶段（尚未做）

1. 混合查询、RRF、过滤、引用回查和 800ms／300ms 回退。
2. 按来源／全量删除、旧 generation 清理、数据库备份与清空验证。
3. 冻结的 40 题评测、BM25 / 向量 / 混合对比和是否继续的结论。

长期记忆不在这三个阶段内；它需要独立的会话记忆模型与产品约定，不能拿这份资料索引代替。
