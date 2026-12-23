# ADR 0044：点选识物“快速自动锁定”——滚动稳定窗口 + 容忍轻微闪动

- 状态：Accepted（前端采集策略调整；不改变识别 API/图像发送时机/隐私边界）
- 日期：2026-12-23 晚（用户反馈“稳定一秒才能识别，这个过程经常闪断，要自动锁定比较好的快速识别”）
- 基线：`a05fe9d`（ADR 0042）
- 相关：`src/lib/media.ts`、`src/components/LearningStage.tsx`、`src/App.tsx`（文案）、`tests/learning.test.mjs`、`tests/ui.spec.ts`

## 现象

旧逻辑 `FOCUS_STABLE_MS = 1_000`、`FOCUS_SAMPLE_MS = 140`；任意相邻两次 24×24 取景采样不满足 `isStableFocusSample`（平均差 ≤10 且变化像素 ≤12%）就把 `stableSince=now` **完全清零**。真实手机上孩子/家长手部微抖、自动曝光或对焦波动很容易造成“闪断”，每次都要重新等完整 1 秒，识别迟迟不触发；用户希望“自动锁定比较好的帧、快速识别”。

## 决策

- `FOCUS_SAMPLE_MS` 140→**100ms**；`FOCUS_STABLE_MS` 1,000→**600ms**；新增滚动窗口 `FOCUS_WINDOW_MS=900ms`、`FOCUS_MAX_UNSTABLE_IN_WINDOW=2`、`FOCUS_STABLE_RATIO=0.7`。
- 新增纯函数 `evaluateFocusWindow(samples, now)`：
  - 仅看 `[now-900ms, now]` 内采样（忽略未来/dropped）；
  - 窗口跨度 ≥600ms、不稳定采样 ≤2、稳定占比 ≥70%、且最后一个或倒数第二个稳定 → `ready=true`；
  - 单次轻微闪动不再把进度清零；连续 ≥2 次不稳定才显示“物品在动，再稳一点”并继续等；
  - `progress = min(1, 窗口跨度/600ms)`，UI 填充不再因一次抖动归零。
- `LearningStage` 改用滚动采样历史（`FocusMotionSample[]`）调用 `evaluateFocusWindow`；达到 `ready` 时仍只触发一次 `onStablePoint()` → App 才 `captureVisibleFrame` 并 POST `/api/identify`（仍是“稳定后才发送一张图片”，不预传视频流/不连续上传）。
- 识别失败/unclear 后自动重试一次：`identifying` 从 true 回到 false 且 `point` 仍在时，等 900ms 重新采样，再稳约 0.7s 自动发起第二次识别；仍失败则停止自动重试，需用户再点一下（避免无限请求）。成功后 `setPoint(null)` 正常清空，不重试。
- 文案/按钮不变；提示改为“稳住物品，约半秒自动识别”“点一下物品，稳住约半秒自动识别”；App 说明“约半秒、容忍一次轻微闪动”。
- 逐帧 `isStableFocusSample` 的阈值（平均差 ≤10、变化像素 ≤12%）保持不变；改动仅是窗口聚合与容错，不降低单帧判稳标准。
- 测试：
  - `tests/learning.test.mjs` +1：`evaluateFocusWindow` 边界（600ms 未达、700ms 达到、单次 flicker 仍 ready 且 unstable=1、持续 shaky 不 ready、空窗口）；Node **509 pass**。
  - `tests/ui.spec.ts` 更新两条：稳定点击约 0.7s 自动锁定一次（600ms 时仍无请求、+200ms 触发）；单次轻微闪动仍快速锁定；关闭摄像头阻止余下抓拍；新增失败/unclear 自动重试一次（首次 unclear → 第二次成功；不无限重试）。Playwright **149 pass**（约 5.5m）。
  - build **761.40KB**（`index-1iWZawu6.js` 761,400B）；无新增依赖。

## 边界（不夸大）

- 这是**运动稳定性**快速锁定，不是“从多帧里选最高清/最佳构图”的图像质量算法；没有新增清晰度评分/多帧重选/端侧目标检测，也不保证识别模型一定看懂（仍可能返回 unclear/需要靠近）。
- 一次短暂闪动可容忍（窗口内 ≤2 不稳定采样）；持续抖动/遮挡仍会阻止触发；识别失败/unclear **自动重试一次**，第二次仍失败不再自动重试、需再点一下；未实现无限重试/退避或“从多帧选最佳帧”。
- 仅在 Chromium 假摄像头/模拟时钟自动化验证；真实手机摄像头对焦/曝光、夜间/远距离、识别延迟仍需真机验收，不记为通过。
- 不改隐私：只在锁定后上传一张图；不保存原始画面。

- 追加（2026-12-23 晚）：识别失败/unclear 后自动重试一次（900ms 重排 + 再次约 0.7s 稳定；第二次失败停止），新增 UI 用例；Playwright **149 pass**、build **761.40KB**（`index-1iWZawu6.js`）；代码 `06032fc` / CI run 98 success。

## 回滚

恢复常量/旧 `stableSince` 逻辑与测试即可；无接口/存储变更。
