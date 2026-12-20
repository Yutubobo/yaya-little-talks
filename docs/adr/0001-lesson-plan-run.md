# ADR 0001：Phase A-1 的最小 LessonPlanRun / StepRun 执行闭环

- 状态：Accepted（本地优先实现）
- 日期：2026-12-20
- 基线：`a8276f0`
- 依据：`yaya-little-talks-architecture-optimization-plan-2026-12-20.md` 第 5、14、17 节

## 背景

当前已有确定性的 `LessonPlan`、受约束的 `TeachingDecision`、决策日志中的 `planRef/outcome`，以及最近 12 份计划历史和调整说明。缺口不是再建一个计划，而是让“计划如何被执行”有独立、可追溯的生命周期：

`planId → stepId → decisionId → outcome → evidenceIds → 下一步`

同时，现有 outcome 只有 `evidenceCountDelta`，不能直接回查具体证据；绘本/点图等路径也不在决策链内。

## 决策

1. **不另建平行计划。** Run 从现有 `LessonPlan` 快照创建步骤，只引用 `planId`、`stepId` 和活动标题等必要字段；当前计划与对比仍由 `lessonPlanHistory.ts` 负责。
2. **本地优先的 `LessonPlanRunStore`。** 新存储键 `yaya-lesson-plan-runs-v1`，最多保留 30 个 run；`familyId/studentId` 暂为 `null`，等 Phase D 身份与云端模型落地后再填，不伪造身份。
3. **Run 只在首次实际开始某份计划的活动时创建。** 不在每次渲染或时钟 tick 时创建；同一 `planId` 或**内容指纹相同**（course/版本/月龄/时间预算/步骤 order+activityKey+strategyId+action）的未完成 run 复用。`planId` 含生成时间，focus/重载后内容未变的计划会换 `planId`；复用时会重绑 `planId` 与 stepId，避免时间线出现重复的“进行中”run。
4. **步骤状态**：`pending → ready → running → completed | skipped | blocked | interrupted`。`incomplete` 映射 `blocked`，`interrupted` 映射 `interrupted`；`completed` 后不可被降级。下一步由规则设为 `ready`，不自动开始。
5. **Outcome 复用现有决策日志内嵌结构**，只增量增加可选 `evidenceIds?: string[]`。不新建第二套 Outcome 表/ID；`outcomeId` 使用确定性派生值 `${decisionId}:outcome` 便于时间线关联。
6. **证据只来自证据账本。** App 用开始时的证据 ID 快照计算本次新增事件 ID（`evidenceIds`），不从模型文本、摘要或 UI 生成证据；App 不传显式 delta，由清洗后的 evidenceIds 派生 `evidenceCountDelta`，二者一致且共同上限为 120 项（极长会话只保留前 120 个 ID）。
7. **家长时间线只读。** 家长设置显示最近 3 个 run 的步骤、状态、决策 ID、outcome 与证据数量/ID；当前不支持人工改写，先保证可追溯。

## 状态映射

| 决策 outcome | StepRun | Run |
| --- | --- | --- |
| `completed` | `completed` | 全部步骤终态则 `completed`，否则 `active` 并让下一 pending 变 `ready` |
| `incomplete` | `blocked` | `paused`；同一 decision 再练升级为 completed 后可继续 |
| `interrupted` | `interrupted` | `paused`；后续可重新开始同一步骤 |

## 迁移与回滚

- `lessonPlanRunStore` 是新可选存储键；旧 localStorage、旧备份无此字段时仍可导入/启动。
- 新字段 `outcome.evidenceIds` 为可选；旧 outcome 迁移不新增字段。坏条目/runs 清洗或丢弃，不修改旧决策日志与证据账本。
- 备份事务把 `lessonPlanRuns` 作为可选字段导出/校验/恢复；校验失败整次导入不写入。
- 页面加载或导入备份时，若持久化里有 `running` step 但当前页面没有进行中的课堂（例如导出了活动进行中的备份），`recoverInterruptedLessonPlanRuns` 把该步骤收束为 `interrupted`、run 置 `paused`，避免永久显示“正在执行”；`completed` 步骤不降级。
- 回滚：回退提交即可；新存储键可保留且不会被旧代码读取，旧备份不包含该键时也无需删除任何数据。不要通过删除用户数据回滚。

## 不在本切片内

- 会话内重规划/策略注册表（Phase A-2）。
- 把绘本共读、独立听词点图全部接入决策链（Phase A-3）。
- 独立 Outcome 表、账号/家庭隔离、云端同步（Phase D）。
- 真实百炼/真机验收；自动测试只证明协议与状态机，不代表实际教学质量。

## 验证

- 单元：run 创建/复用、步骤状态流转、incomplete→completed 升级、completed 不降级、幂等、30 条上限、迁移与坏存储。
- 浏览器：导学完成/提前退出/再练升级/实时结束/刷新中断后，时间线与证据 ID 一致。
- 回归：原有 Node 350、Playwright 87、构建与 CI。
