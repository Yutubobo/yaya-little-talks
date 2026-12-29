# ADR 0098：增加仅有当前 capability 才能轮换/撤销的会话绑定生命周期

- 状态：已采纳（既有默认关闭 `tutorSessionBinding` 能力；Node 本地）
- 日期：2026-12-29
- 关联：[绑定生命周期说明](../architecture/v2.5-phase2d-session-binding-lifecycle.md)

## 背景

Phase 1E 只有服务端哈希绑定与校验，没有主动轮换/撤销接口或 UI；“新会话”只换客户端身份，旧会话在 TTL 前仍有效。方案 §6.1 把 key 撤销/轮换列为缺口。

## 决策

1. 新增 Node-only `/api/teaching/session/bindings/rotate|revoke`，仅既有 tutor+tutorSessionBinding 同开时注册；请求必须携带当前有效 sessionBindingKey，新 key 由客户端随机生成并随轮换请求提交，服务端仅存哈希。沿用同源/访问口令/限流/小 body。
2. SQLite 复用既有 `binding_hash` 列（无 schema/version 变化）：轮换用事务内 CAS 原子替换 hash；撤销写不可匹配的全零 sentinel hash，`claimTurn` 返回 `binding_revoked` 并 403；重复轮换（同一新 key）/撤销幂等；内存路径同步实现并与回合共用 session lock。
3. 客户端 hook 新增 rotate/revoke，8s AbortController；仅轮换成功后切换本地 key 与 sessionStorage 信封，撤销成功后新会话；失败保留旧状态；绑定 flag 关闭不显示按钮。无新 Flag/DB/schema/模型调用；V1 不变。

## 后果

- 正面：会话能力可主动轮换/撤销，旧 key 立即失效；同标签页恢复使用新 key。
- 负面/边界：仍非账号强认证，不解决 key 丢失找回/跨设备/多实例一致性；撤销不可逆；本轮只做 tsc/语法检查/真实服务+临时 SQLite 内联冒烟，正式测试按用户要求后置。回滚关闭既有 binding flag 或回退提交，无迁移。
