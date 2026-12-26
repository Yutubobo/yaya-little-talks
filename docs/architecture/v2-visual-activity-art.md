# Phase 5 切片 I：视觉选项活动的项目自绘 SVG 图像（本地静态，默认关闭）

> 2026-12-26。**不是摄像头/视觉模型或通用图像多模态，不是 Phase 5 完成。** 本切片不新增开关：沿用既有默认关闭的 `YAYA_ACTIVITY_V2_ENABLED`（且须开 Tutor V2）；开启后，三选一视觉活动的部分安全词条额外带上项目自绘的本地 SVG 图像，UI 显示为文字 + emoji + 自绘图像。未新增外部素材、下载、网络请求、模型调用、音频或持久化。

## 原创资产与允许列表

- 新增 7 张 120×120 的原创 SVG 插画：`public/activity-v2/apple.svg`、`banana.svg`、`cat.svg`、`dog.svg`、`fish.svg`、`sun.svg`、`rain.svg`（均由项目为此功能手写绘制，无第三方图形、字体、图片或链接；属于项目原创工程素材，不是法律审查）。
- `shared/visualActivityV2.ts` 导出冻结的 `VISUAL_ACTIVITY_IMAGE_PATHS`（仅上述 7 个 word→本地 `/activity-v2/*.svg` 映射）与 `imagePathForObject`；`buildVisualActivityV2` 在原有安全 emoji 目标/干扰项上附加 `imagePath`（允许列表外为 `null`），并把 `modality` 标为 `text+emoji+image`。没有命中/不足 3 个候选/非 word 等仍 fail-closed。
- 选项结构变为 `{optionId, conceptId, label, visual, imagePath}`；`imagePath` 只能是本地静态路径或 `null`，不来自输入、不包含 `..`/协议/外链。`audioAsset:null`、`providerCalls:0`、`notMastery:true` 与证据边界不变。
- SVG 只包含静态基本形状/文本（`svg/rect/path/circle/ellipse`），无 `<script>`、`<foreignObject>`、`<image>`、外链 `href`、`url()`、事件处理器或外部媒体；测试读取仓库文件校验 7 个路径、XML 外形、本地允许路径与禁止标签/外链。

## UI 与边界

- `TutorV2Panel` 的视觉活动标题改为“视觉选择活动（文字 + emoji + 自绘图像）”；有 `imagePath` 的按钮显示 32×32 本地 `<img>`（`alt="" aria-hidden`），按钮文本仍只有 emoji + label；无 `imagePath` 仍按旧样显示。点击仍是 `activity_choice` 输入，证据仍为 `choice`/`supported`，不按独立口语重复或掌握计。
- 只使用静态本地 SVG，无外部图片 URL、无摄像头/识物视觉模型调用、无音频/音频 URL、无新请求/模型/存储；未收集儿童图片或媒体。开关关闭时不出活动/请求/图片；V1 `/api/talk`、Realtime、LearningEvidence/Mastery、知识库/长期记忆边界不变。
- 7 张 SVG 只是本地工程图标，不是真实教材/儿童教学素材平台，也不代表真实图像多模态或教学质量验收；没有家长上传/替换、版权登记流程或法务结论。

## 验证

- `tests/visualActivityV2.test.mjs` **6/6**（新增原创 SVG 允许列表/文件/无脚本外部媒体/UI 路径测试）；`tests/tutorV2Ui.spec.ts` **7/7**（视觉活动用例验证 2 个本地 `<img>` 与 `/activity-v2/cat.svg` 路径、无外部资源）。全量结果见 [实施检查点](v2-execution-status.md)、[ADR 0070](../adr/0070-phase5-project-owned-activity-illustrations.md)。
