# ADR 0002：Phase A-2 第一切片——策略注册表与确定性会话重规划建议

- 状态：Accepted（基础引擎与只读建议；自动执行/模型选择留待下一片）
- 日期：2026-12-20
- 基线：`210d6a4`
- 依据：v2.0 架构方案第 5.3、5.4、5.5 节

## 背景

Phase A-1 已让计划步骤、决策、outcome、证据 ID 与家长时间线连起来，并能从 completed / incomplete / interrupted 结果得到“下一步策略”的静态判断。Phase A-2 要把连续失败、沉默、talk 失败、时长不足、家长暂停等信号变成**先规则、后模型候选**的重规划，而不是继续堆任意策略字符串。

## 决策

1. 新增 `src/lib/teachingStrategies.ts`：统一 `strategyId` 注册表，登记现有 orchestrator 的全部策略以及方案中的重规划策略；每条声明 action、适用活动类型、触发信号、期望证据（按活动类型）、最大重复次数 `maxRepeats`、fallback、说明与 `supported`。
2. **诚实区分 supported / planned。** `supported=true` 表示当前活动/组件有承载路径；`supported=false` 的 `shorten_sentence`、`switch_to_pointing`、`guided_choice_2_options`、`parent_assisted_turn`、`review_in_new_context` 只是计划项，不进入重规划候选，更不能被模型选中冒充执行。
3. 新增 `src/lib/sessionReplan.ts`：纯函数 `evaluateSessionReplan(input)`，优先级固定为：时间不足 → 家长暂停/跳过 → 网络失败 → 连续沉默 ≥2 → talk 失败 ≥2 → 上次未达标/连续未命中 → 上次中断 → 已完成 → 无信号。输出 action、strategyId、reasonCodes、rationale、合法候选列表、`modelSelectable`（候选 >1 才有意义）。
4. 连续失败/沉默时，只从注册表里 **supported + 触发条件匹配 + 活动类型匹配 + 未超过 maxRepeats** 的候选中选：guided 先 `show_visual_example` 再 `repeat_same_prompt`；live 当前只允许 `repeat_same_prompt`（不冒充缩短句子）。重复预算耗尽 → `pause_and_resume`，不继续施压。
5. 不调用模型、不写证据、不宣布掌握。`modelSelectable` 只是为下一片“模型只能在候选内选 + 服务端重验”留出的接口，当前没有发起 `/api/teaching/choose`。
6. App 接入：`useRealtimeTutor` 新增可选 `onTalkFailure/onTalkSuccess` 回调；App 记录连续沉默/talk 失败，和最近 outcome、活动类型、剩余时长一起 `evaluateSessionReplan`，在侧栏显示只读「下一步策略建议」与候选说明。连续沉默/talk 失败的信号是弱提示，不推断孩子不配合。新决策开始、打开导学/点图/绘本、儿童发声与新实时课都会清零信号，避免把上一活动的沉默/talk 失败错归因到新活动；正在进行的新尝试不使用上一条旧 outcome 驱动建议。
7. 会话剩余时间用**只针对 1 分钟阈值的一次性定时器**刷新（不设周期 tick，避免干扰假时钟测试）；活动类型未知时只允许所有活动类型通用的策略，guided-only 的 `show_visual_example` 不会漏进候选。

## 当前边界

- 本切片只给建议，**不会自动执行策略**；下一次活动仍走现有规则/服务端校验；家长暂停/跳过/网络失败参数引擎已支持，但当前 App 事件尚未全部接线。
- `repeatCounts` 参数与 `maxRepeats` 预算已实现并测试，但 App 尚未持久化本次会话的策略使用次数；接入自动执行时必须一并接上，避免无限重试。
- App 已使用最近 outcome、活动类型、连续沉默、talk 失败、会话剩余时间；parentPaused/parentSkipped/networkError 当时还只是引擎参数（0005 接 parentPaused/networkError；0023/D-4j 接 live/导学/绘本引导共读 parentSkipped）。
- 导学「再练一次」不产生新的 decision，期间仍沿用上一次未达标建议（`show_visual_example`），直到新的 outcome 覆盖；这不会错归因到别的活动，但属于下一片要改善的“旧结果驱动建议”边界。
- 未做自动二选一、缩短句子、换指向、家长协助界面、换场景复习；这些仍为 planned 策略。

## 回滚

不新增持久化键、不改证据/知识/计划/run 存储。回滚只需撤回代码与侧栏建议；旧数据完全不受影响。若未来把重规划记录纳入 run/timeline，再单独定义版本化迁移。

## 验证

- `tests/sessionReplan.test.mjs` 6 项：注册表完整性与证据通道、supported 过滤、优先级、guided/live 候选、maxRepeats 耗尽、沉默/talk 失败、纯函数确定性/坏输入。
- 浏览器：导学完成→“按当前规则计划继续”；提前退出→“暂停并保留”；未达标→“给出可视化示范”+ 2 个合法候选；再练完成后回到 continue。
- Node 全量、Playwright 全量、build、CI；独立复核后提交。
