# ADR 0070：视觉选项活动使用项目自绘本地 SVG 作为第一组真实图像素材

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 5 切片 I / 视觉活动项目原创插画

## 背景

Phase 5 的视觉选项活动此前为文字 + emoji，没有实际图像；真实外部素材/图片服务需要授权、隐私与内容审核，当前也不应保存或请求儿童图片。可以用项目自绘的少量 SVG 工程素材，在既有默认关闭的活动开关内验证“图像文件→选项渲染→活动输入”的真实闭环，同时保持无外部网络/模型调用与无音频。

## 决定

1. 不新增 V2 flag/接口/依赖/模型调用/持久化；沿用 `YAYA_ACTIVITY_V2_ENABLED`（须 Tutor V2）的视觉活动，把 7 张项目手绘的 120×120 SVG 放在 `public/activity-v2/`（apple/banana/cat/dog/fish/sun/rain），以冻结允许列表 `VISUAL_ACTIVITY_IMAGE_PATHS` 映射到 word 后缀；其他词 `imagePath:null`，原 emoji/安全候选/fail-closed 不变。
2. 选项新增 `imagePath`（本地 `/activity-v2/*.svg` 或 `null`），`modality:'text+emoji+image'`；`TutorV2Panel` 在有路径时渲染本地 `<img>`（aria-hidden/无交互）并更新标题。点击仍发 `activity_choice`，证据/状态/掌握边界不变。
3. SVG 限静态基本图形，测试校验本地文件、允许列表、无 `<script>/<foreignObject>/<image>/外链/url()/事件处理器`；不接外部素材或真实图片识别，不采集儿童图片/音视频；UI 不新增请求、无音频、无新模型调用。补充文档/ADR/预检清单。

## 后果

- 好处：默认关闭的视觉活动有了真实本地图像文件与原创授权来源记录，仍零外部请求、零模型成本，可在断网/本机回放；开关关闭时不暴露。
- 代价/局限：只有 7 张简单原创工程矢量图，不是通用图库/教材插画或真实图像理解；无家长上传、版权登记/法务审查、音频/跟唱、真实儿童验收或 Phase 5 完成。
