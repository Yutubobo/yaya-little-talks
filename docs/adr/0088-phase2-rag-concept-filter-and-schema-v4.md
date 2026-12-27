# ADR 0088：V2.5 Phase 2 RAG source-level conceptIds 过滤与 RAG POC schema v4

> 状态：已采纳（2026-12-27）。范围：本地 RAG POC（Python）与 Node Knowledge Proxy；无新运行时 flag/env/路由/模型调用；RAG SQLite schema v3→v4。

## 背景

V2.5 §5.2 要求 conceptIds 非空过滤必须只返回允许知识点或明确空结果；此前 RAG POC 无 concept metadata、SearchOptions 无该过滤、knowledgeProxy 直接 `400 unsupported_filter`。要落地必须补从 snapshot/obsidian 到检索/API 的元数据链路，并保持旧库/旧快照可迁移。

## 决策

1. SourceSnapshot 增可选 `concept_ids`（≤20、trim/去重/≤120/无控制字符），store `SCHEMA_VERSION=4`，sources 加 `concept_ids TEXT NOT NULL DEFAULT '[]'`；v1→v2→v3→v4 顺序迁移，v3→v4 仅 `ALTER TABLE ADD COLUMN`（保留 chunks/vectors）；`load_active_snapshots` round-trip。
2. Obsidian frontmatter 解析 `concept_ids`，非法 note 以 `invalid_concepts` 隔离；approved/source_license/白名单/增量语义不变。
3. SearchOptions 增 `concept_ids`，lexical+vector 两侧 `_filter_sql` 用 `json_each(s.concept_ids)` 做 source 级 IN 过滤；空过滤不加子句；不匹配明确 `no_evidence`/空结果；结果带 `concept_ids`。
4. service 校验/传递 `concept_ids`；knowledgeProxy 去除 unsupported_filter，只在请求有 conceptIds 时转发，映射验证结果的 `conceptIds` 元数据。Node contract 拒绝空白/控制字符 conceptIds。
5. 新增 Python concept/迁移/Obsidian 测试及 Node proxy/契约断言；更新说明/ADR/README/检查点/预检文档清单。

## 未被采用替代方案

- 忽略 conceptIds 或删 400：会返回未授权知识点，违反隐私/权限；不采用。
- chunk 级 concept 映射/概念自动标注/向量库迁移：超出一个可回滚切片，且缺真实标注数据；不采用。
- 新建表/复制大数据：sources 小表加一列 + JSON1 过滤最小；不采用更重 schema。
- 让旧 v3 代码直接读 v4 或自动降级：不安全；迁移前备份+手工降级说明，旧代码遇高版本 fail-closed。

## 后果与边界

- conceptIds 过滤真实改变了 RAG 检索：正向只命中允许来源，反向/未知明确空，多知识点合并；迁移后旧来源默认无概念，必须重新构建/同步带标注内容才能命中。
- 仍是 source-level、JSON1 依赖的本地 POC；无真实教材/100 题评测/真实 BGE/Reranker/Vault 验收，无 chunk 级概念、自动标注、引用准确率或生产 RAG 部署；不是 Phase 2/V2.5 完成。没有新增模型调用/flag。
- 回滚：升级前备份 RAG DB；停服务后旧 v3 库自动迁移 v4；回退 v3 二进制需恢复备份或备份后手工降 schema metadata（旧代码忽略新列）。Node 侧关闭 knowledge flag/不传 conceptIds 即回旧过滤语义；不删除数据。

## 补充（2026-12-27）：Tutor V2 检索接线

在后续小切片中新增可选 `TutorV2Context.conceptIds`（≤20、trim/去重/非空白/≤120/无控制字符），validator 规范化；`performRetrieval` 只在非空时把 `conceptIds` 传给 `TutorV2Retrieve`/Knowledge Proxy（发送前 trim/去重）；客户端 `buildTutorV2Context` 增加可选输入并按相同边界透传。未提供/空时不带字段，旧请求/检索行为不变；无新 flag/迁移。新增 `tests/tutorV2ConceptRetrieval.test.mjs` 3/3 与全量 Node 673/673 验证；仍无真实教材/100 题/Vault/BGE 验收，不改变 Phase 2 未完成状态。
