# ADR 0060：Phase 5 先以默认关闭的 emoji 视觉选项活动验证多模态活动闭环

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 5 切片 D / 结构化视觉选项活动

## 背景

Phase 5 的多模态活动不能靠普通 TTS/未授权素材或把单次点选写成掌握来实现。现有 V1 点图游戏和 Tutor V2 规则回合已有安全概念元数据、emoji 词表和待答/评估状态；需要一个默认关闭、可验证、可回退的小切片，先让 Tutor V2 的 word repeat 待答以“文字 + emoji”三选一活动呈现，并把视觉选择与独立口语重复分开记录。

## 决定

1. 新增独立默认关闭开关 `YAYA_ACTIVITY_V2_ENABLED`（`V2_FEATURE_FLAGS.activity`，`v2Features.activity`），须同时开启 Tutor V2；不新增路由、模型调用、媒体文件、外部 URL 或持久化。`/api/config` 自动暴露该只读 flag，本地预检/回滚手册纳入。
2. 将现有安全 emoji 映射抽到 `shared/emojiMap.ts`，由原 `src/lib/emojiMap.ts` 路径 re-export 以保留 V1 导入/测试。`shared/visualActivityV2.ts#buildVisualActivityV2` 只对 word repeat pending 生成三选一 `activityV2`：目标与两个干扰项均须在静态 emoji 表内且来自已验证概念；缺目标/候选不足/非 word/错误 kind 返回 `null`，选项顺序用稳定哈希，元数据不含儿童原话/转写/音视频，`audioAsset:null`、`providerCalls:0`、`notMastery:true`。
3. 新增 `TutorV2InputType` 的 `activity_choice`；点选只经既有 Tutor V2 会话发送选项英文 label。pending 存在时仍用既有规则评估，但结果固定为 `evidenceType:'choice'`、正确时 `independent:false`/`supported:true`/置信度 0.45，仍只是提案；无 pending 的 `activity_choice` 只澄清。recall/句子/练习/闲聊不附加活动，避免把识别当独立回忆。
4. 为策略执行增加显式 `pending.supportedRetryUsed` 上限标记，覆盖视觉点选首次即 supported 的路径，支持性重试至多一次，不因 choice 再循环。活动层不修改核心 action/difficulty/证据提案或写 Mastery；`TutorV2Panel` 仅在响应含 `activityV2` 时显示 emoji 按钮、说明无音频/无模型调用/不计独立掌握，V1 未改。

## 后果

- 好处：开始有可点击、可解释、可回归的多模态活动入口，同时保持默认关闭、零模型/零媒体成本和严格证据分级；活动选项完全来自规则与静态 emoji，无版权/隐私新增面。
- 代价/边界：只是文字+emoji 视觉选择，没有真实图像理解、音频、歌曲/发音评分、故事/角色扮演或家长报告；emoji 词表有限（towel 等不显示活动）。尚未经真实儿童/教材验证，不能宣称 Phase 5 完成或教学效果提升。
