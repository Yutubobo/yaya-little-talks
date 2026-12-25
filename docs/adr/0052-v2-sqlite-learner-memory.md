# ADR 0052：Phase 4 先用自研 SQLite 结构化记忆与规则候选，不引入 Mem0 生产存储

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 4 长期记忆 MVP

## 背景

长期记忆需要可查看、可纠正、可删除、可关闭某类、可追溯来源，并且不能把记忆与掌握状态混在一起。现有 V1 学习证据在浏览器 localStorage、知识库在独立 `rag_poc` SQLite；Tutor V2 只保存进程内结构化会话与 `evidenceProposal`。如果引入第三方记忆服务或每轮额外模型提取，会增加数据生命周期、依赖和 Token 成本，也可能把一次曝光/猜测写成稳定事实。

## 决定

1. 自研本地 SQLite `Memory Service`（Node 内置 `node:sqlite`），默认路径 `memory/.data/memory.sqlite3`，独立 schema/表，与 RAG、LearningEvidence/Mastery、V1 本机备份分开。记忆不写 mastery；四类为 Profile/Episodic/Semantic/Procedural。
2. `YAYA_MEMORY_V2_ENABLED` 独立默认关闭；关闭时路由/限流/解析器/面板都不存在。启用后 Memory API 走既有同源、可选口令、60/min 限流与 body 限额；由 `v2Features.memory` 控制面板。
3. 候选提取只用确定性规则消费 Phase 3 的结构化 `evidenceProposal`：曝光/尝试生成 episodic 候选；仅“提示后正确重试”另外生成 procedural 候选；不从单句推断 profile/semantic。所有自动候选默认 `candidate`，需家长确认后方可召回；结构化数据带 `notMastery`，不含原话/转写/媒体。
4. 用 `dedupeKey/topicKey` 做去重与冲突：重复相同证据不抬高置信度；新来源才合并；冲突保留新旧版本与来源，必须显式确认并解决才取代旧行；显式删除为硬删除且不静默复活 superseded 记忆；关闭类型立即不召回、不写新候选；查询只做本地词面/结构化有界评分（默认 3、最多 5、默认 600 字符），无模型调用。
5. Tutor V2 只做受控/影子接入：在有界响应中附加 `memoryV2` 召回/候选跟踪、更新本轮 `state.memoryIds`；召回失败不使教学回合失败；V1 `/api/talk`、Realtime、证据账本与 Mastery 规则不变。

## 后果

- 好处：无新增模型调用；个人数据留在本地同一 SQLite 事务域，规则/生命周期可测试；家长可确认、编辑、删除、清空和按类型关闭；默认关闭可回滚。
- 代价：当前召回是词面/结构化重合，非语义向量检索；无后台异步提取、无多用户强隔离、无加密与独立备份恢复；显式 DELETE 不是介质级安全擦除。Mem0 OSS 对照实验留待独立分支/环境，不阻塞生产 MVP，也不被设为生产存储。
