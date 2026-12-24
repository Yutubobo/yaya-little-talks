# V2 本地 Knowledge API

> 2026-12-24；独立于 V1 `guideProvider` / `rag/`。默认关闭，无前端接入。

## 链路

```text
POST /api/knowledge/search
  → server/knowledgeProxy.mjs（feature flag + 同源/口令 + 限流 + 32KB body）
  → 127.0.0.1 上的 `python -m rag_poc serve`（独立 token）
  → rag_poc.search_index（embedding worker + FTS5/向量/RRF/可选 Reranker）
  → 按 shared/contracts/knowledge.ts 返回可回查 citation
```

`YAYA_KNOWLEDGE_V2_ENABLED` 未设置为 `1/true` 时，Node 不导入代理、不注册限流/解析器和路由，`/api/knowledge/search` 与原来一样是 404。启用时该路由仍经过现有 `/api` 同源检查和可选 `APP_PASSPHRASE`；之后才有独立 30/min 限流和 JSON 解析。

## 启动本地服务

```powershell
$env:HF_HOME = (Join-Path (Get-Location) '.cache\rag-poc-hf')
$env:YAYA_KNOWLEDGE_SERVICE_TOKEN = '<只在本机使用的长随机串>'
.\.venv-rag-poc\Scripts\python.exe -m rag_poc serve `
  --db rag_poc/.data/demo-v1.sqlite3 --port 8765 --device cuda
```

需要 Reranker 时加 `--enable-rerank`（并首次加 `--allow-reranker-download`）。服务只绑定 127.0.0.1；`GET /health` 和 `POST /search` 都要求 `X-Yaya-Knowledge-Token`。HTTP 请求体上限 16KB，拒绝未知字段；日志不输出 token、查询正文或引用原文。没有 CORS。不要直接暴露端口。

Node 服务端环境变量：`YAYA_KNOWLEDGE_V2_ENABLED=1`、`YAYA_KNOWLEDGE_SERVICE_URL=http://127.0.0.1:8765`、`YAYA_KNOWLEDGE_SERVICE_TOKEN=<同一个随机串>`；`YAYA_KNOWLEDGE_TIMEOUT_MS` 默认 1500ms（100–5000）。

## 请求与响应

`POST /api/knowledge/search` 只接受符合 `validateKnowledgeSearchRequest` 的 JSON，字段：`query`（≤300）、`topK`（1–10，默认 5）、`collectionIds`、`language`、`ageMonths`、`rerank`、`learnerId`。`learnerId` 仅作为适用身份字段保留，目前不传给 Python，也没有按 learner 的知识权限；`conceptIds` 尚未建立映射，非空会 400 `unsupported_filter`，不会静默忽略。

响应字段为 `results`（`chunkId`、`score`、`text`、`matchedBy`、`citation`）、`generationId`、`latencyMs`、`fallbackMode`、`rerankApplied`。`citation` 包含来源标题/类型、页码（如有）、标题路径、chunk ID、字符偏移、excerpt，且只有 Python 从快照逐字校验通过的片段才会被代理接受。

错误均为 `{ "error": { "code": "...", "message": "..." } }`：400 参数/未支持过滤，502 上游返回不可回查结果，503 未开启/未配置/上游不可用/超时。超时返回 503，不会回退到 V1 guideProvider 或自由生成。

## 数据与升级

POC schema 当前为 3：v2 新增 `collections`、`source_collections`、`retrieval_events`；v3 为 Obsidian 扩展 `sources.kind` 与 vault/note 表（见 [Obsidian](v2-obsidian.md)）。打开旧库会自动迁移并给已有来源补 `default` 集合；迁移不改变 chunk/向量。快照可带 `collection_ids`，PDF 生成器用可重复的 `--collection-id`。每个来源始终属于 `default`。

`retrieval_events` 只记录时间、generation、mode、status、降级标记、耗时、结果数、降级码和 rerank 标记；不记录 query、quote、audio 或儿童数据。`status` 输出事件总数。

## 已测与边界

- Python 48/48、Node knowledgeProxy 6/6、Node 契约 5/5、PDF 快照 2/2、`tsc --noEmit` 通过。
- 真实 BGE-M3 演示集（4 份合成资料、40 题，test 15 有答案 + 5 无答案）四组：lexical Recall@5 0.5667、vector 0.7667、hybrid 0.8667、hybrid+Reranker 0.9000；均无答案误报 0、引用有效 100%。hybrid+Reranker 的 nDCG@5 0.8994、p95 32.1ms（合成烟测，不是真实教材或盲评）。
- 本地 `serve` → Node 代理的实际请求已验证（非 Xet 下载；Reranker 模型约 1.1GB fp16 显存）。
- 未做：真实教材测试、前端调用、概念 ID 映射、按 learner 的权限、Reranker 独立超时 worker、检索缓存。
