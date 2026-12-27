# ADR 0087：V2.5 Phase 3 Session 僵死 processing 恢复与过期清理（无新 flag）

> 状态：已采纳（2026-12-27）。范围：Node 本地 TutorSession SQLite 的维护能力与请求触发清理；无新 flag/env/路由/schema 版本/依赖/模型调用。

## 背景

Phase 1B 的 `tutor_turns` 只有 `processing/completed/failed`，但崩溃后的 `processing` 永不超时，`turnId` 永久返回 `turn_in_progress`；与会话 `expires_at` 到期后只拒绝恢复却不清理行，违反 V2.5 §8 的超时恢复与过期清理要求。必须在不破坏已完成幂等重放、绑定哈希保留和旧 DB 兼容的前提下补最小维护。

## 决策

1. 新增 `TUTOR_SESSION_PROCESSING_TIMEOUT_MS=5min` 与 `TUTOR_SESSION_EXPIRED_RETENTION_MS=7d`（store options 可注入有界测试值）。`claimTurn` 遇 existing processing 且 `now-updated_at>=timeout` 时，在同一 IMMEDIATE 事务中改为 failed/`processing_timeout` 并返回 `recoveredStale:true`；不自动重跑同一 `turnId`，service 仍返回 409 `turn_failed`，由调用方用新 turnId 继续。
2. 新 `failStaleProcessing({now})` 批量标超时 processing；新 `purgeExpired({now})` 删除到期超过 retention（TTL+7d）的 session 及 turns，并清理 cutoff 之前的无 session 孤儿 turn，返回删除计数/cutoff。保留窗口内仍旧可重放，活跃会话不删；清理后 ID 可重新使用。
3. tutorV2 服务在持久化开关开启且有 store 时，每次实际 `turn` 调 `maybeMaintainSessions(now)`；默认每小时最多一次（options 可设），调用上述两方法且异常隔离；无后台常驻调度，内存 Map/关闭持久化不变。
4. 无 schema 迁移、`user_version` 仍 1、无新列/flag/env/路由/依赖/模型调用。保留既有绑定哈希与 completed 重放语义直至 retention 截止；过期清理后绑定哈希一起删除（对新 session ID 而言是全新会话）。
5. 新增 3 项测试（stale timeout/批量/清理边界/service 触发），更新说明/ADR 0087/README/检查点/预检文档清单。

## 未采用替代方案

- stale 直接回收并重跑同一 turnId：旧的仍在运行 handler 可能与新 handler 双重调用模型/写入状态，难以保证 exactly-once；保守改 failed 让调用方用新 id。
- 在每次请求或启动时清理所有过期行（expires_at<=now）：会提前删掉现有测试/产品语义所依赖的到期 completed 重放与绑定约束；采用 TTL+额外 7 天保留窗口。
- 引入后台定时器/外部调度/PG 分布式租约：超出一个本地默认关闭的 SQLite 试点且增加生命周期/测试复杂度；保留为后续运维/发布缺口。

## 后果与边界

- 崩溃/超时的 processing 不再永久卡死同 turnId（409 可重试新 id）；过期数据最终在保留窗口后有界清理；不改变正常成功路径/schema/证据。
- 仍非 Phase 3 完成：没有常驻清理、监控/告警、多进程高可用、跨主机/分布式锁、加密/备份恢复或真实压测；stale timeout 是本地时钟启发式，超长任务可能被误标 failed；清理窗口无 UI 配置。测试为临时 SQLite + 固定时钟，不是生产时间/负载验收。
- 回滚：关闭 `YAYA_TUTOR_SESSION_V2_ENABLED` 并重启或回退提交；无 schema/数据迁移，旧 DB 兼容；已经清理的数据不可恢复，需依赖既有备份路径。
