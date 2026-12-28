# ADR 0092：默认 Tutor V2 规则核心必须在有限尝试后温和暂停

- 状态：已采纳（默认关闭的 Tutor V2 规则核心内）
- 日期：2026-12-28
- 关联：[T04 尝试上限说明](../architecture/v2.5-phase4-retry-ceiling.md)

## 背景

第二次未正确会切换到拆词/小步骤，但默认规则核心对第三次及之后的未正确仍反复使用相同 scaffold，没有最大尝试次数；`gentle_pause` 只存在于额外默认关闭的策略执行层。孩子会陷入无限重试，违背 V2.5 T04 的安全收束要求。

## 决策

1. 在默认规则核心设 `TUTOR_V2_MAX_UNSUCCESSFUL_ATTEMPTS = 3`（`incorrect` 与 `partial` 均计数；`uncertain` 不计数）。
2. 第三次未成功时仍生成本次真实 attempt 提案（不计正确/独立/支持），但清空 pending、`phase:'complete'`、`action:'encourage'`、`nextStep:'review'`，给温和暂停文案；不检索、不调用模型、不直接写 mastery。
3. 达到上限时不会让可选执行层的 `scaffold_down` 覆盖已完成的暂停；若可选层也建议 `gentle_pause`，保留既有执行元数据。
4. 上限后孩子主动重新请求学习可创建新 pending（attempts=0）；不删除既有证据，不改 Schema/Flag/API/Policy 版本/固定集。

## 后果

- 正面：默认路径及 partial 都有确定停止条件，不再无限重试。
- 负面：3 次是未校准启发式；暂停不自动安排定时复习，只给下一步建议；需要真实教学数据进一步校准。
- 回滚：关闭既有 `YAYA_TUTOR_V2_ENABLED` 或回退提交，无数据迁移或删除。
