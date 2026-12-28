# ADR 0093：Tutor V2 仅在当前标签页保存刷新恢复所需的能力信封

- 状态：已采纳（复用既有默认关闭的 tutorSession / tutorSessionBinding 开关）
- 日期：2026-12-28
- 关联：[同标签页刷新恢复说明](../architecture/v2.5-phase2d-same-tab-session-recovery.md)

## 背景

Phase 1B/1E 已有 SQLite session 与每会话 binding key，但二者只保存在 React 内存。刷新后客户端换了 sessionId/key，服务端 pending 仍在却无法续上，形成 V2.5 最终验收中的浏览器恢复缺口。若把 key 放进 localStorage 或关闭校验来“找回”，会扩大 bearer 能力暴露面或削弱安全。

## 决策

1. 仅当 `tutor` 开启且 `tutorSession` 或 `tutorSessionBinding` 至少一个开启时，使用 `sessionStorage` 保存 `{version:1, sessionId, bindingKey, savedAt}`；默认关闭不读写。
2. 仅保存能力信封，严格校验格式与长度，损坏/不可用存储 fail-closed；不包含儿童原话、转写、证据、音频或提示词，不使用 localStorage/IndexedDB/服务端/备份/日志。
3. 首次启用时若该标签页已有有效记录则恢复原 sessionId/key；若已发生回合则不以旧记录覆盖。发送/采纳/新会话更新生命周期；新会话同时轮换 sessionId+key 并覆盖记录。
4. 服务端绑定/哈希/403/TTL 校验完全保留；关闭标签页后 sessionStorage 清除，旧 key 丢失只开新会话。不新增服务端撤销/旋转/找回 API。

## 后果

- 正面：同标签页刷新可继续原 session/pending；关闭标签页仍不留下长期客户端能力，rollback 不需要删库。
- 负面/风险：binding key 原只在内存，现在多在一个标签页的 sessionStorage 中（同源脚本可读，随标签页关闭清除）；不是强身份、跨设备恢复或加密存储。UI mock 只验证携带身份，真实服务端 pending 由既有 Node 测试覆盖。
- 回滚：关闭既有 `tutorSession`/`tutorSessionBinding` 或 Tutor flag 后刷新/重启，或回退代码；不迁移/删除 SQLite 或学习证据。
