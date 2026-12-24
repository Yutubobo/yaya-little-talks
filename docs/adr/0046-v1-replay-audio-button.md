# ADR 0046：实时课堂显式“没声音？点此重播”按钮（iOS/Safari 自动播放拦截缓解）

- 状态：Accepted（用户体验缓解；不改变 WebRTC/播放门控语义）
- 日期：2026-12-24 凌晨（用户反馈手机有声音、平板没声音之后）
- 基线：`0f169e0`（CI run 101 文档记录；代码 `cef663c` run 99）
- 相关：`src/hooks/useRealtimeTutor.ts`、`src/App.tsx`、`tests/v1PlaybackGate.spec.ts`、`tests/ui.spec.ts`

## 背景

- 用户报告手机已能听到芽芽声音、**平板没有声音**；原因尚未确认（可能静音/音量/iOS 音频路由/自动播放/证书）。
- 现有实现只在 `pc.ontrack` 异步回调里 `audio.play()`；iOS/Safari 可能因用户手势已过期而拒绝自动播放 (`NotAllowedError`)。`onPlaybackBlocked` toast 原写“请点一下‘听一听’…”，但实时课堂界面没有“听一听”按钮，用户没有可点的重试入口。
- 播放门控（`playbackBlockedRef`：被拒时不记 exposure、不完成活动）保持不变；这是防“没听到却记已听”的正确安全语义。

## 决策

- `useRealtimeTutor` 新增 `replayAudio()`（在 hook 返回值暴露）：直接对已绑定 remote stream 的 `audioRef` 调用 `audio.play()`；成功由既有 `onplaying` → `onPlaybackStarted` 解除门控；失败保留 blocked 并调用 `onPlaybackBlocked` toast。不重建 WebRTC、不重发 response、不重复记 exposure。
- App 实时 active 时在“跳过/结束”旁显示 **“没声音？点此重播”** 按钮（aria-label“重播声音”，Volume2 图标）；只在 `realtime.active` 显示。
- blocked toast 改为“声音未播放，本次不会记为已听。请点‘没声音？点此重播’或检查设备静音开关。”
- 测试：`v1PlaybackGate` 扩展为实际点击“重播声音”：① 首次被拒后点击、`play` 仍被拒 → blocked 保持、无额外 `/api/talk`/`response.create`、exposure 0；② 将 `play` 改为成功并触发 onplaying（发生在 `response.done` 之后）→ 只解除后续门控，不回溯记本次 exposure；下一次 `response.done` 正常记 1 条、无重复。`ui.spec` 的 iPad/iPhone 多尺寸布局无横向溢出通过；定向（playback gate + 布局）通过；Node 511；UI 149 全量已由 CI run 102 success 验证；build **762.20KB**（`index-DfaPuPoG.js` 762,204B）；代码 `48bc1a8`。

## 边界（不夸大）

- **没有证明“平板没声音”已修**：只是提供用户手势重试入口；真实原因仍可能是静音开关/音量/蓝牙/音频路由/证书/自动播放。仍需用户在平板实测确认。
- 按钮不能让浏览器一定允许播放；若 `play()` 仍被拒，toast 会继续提示（且不记 exposure）。
- **曝光时序**：原门控在 `onAssistantDone` 时按 blocked 决定是否记 exposure；若重播成功发生在 `response.done` 之后，只解除后续门控，**不会回溯补记当前这次**；若在 `response.done` 之前成功，则当前这次正常记 1 次。不会重复记；测试按“成功在 response.done 之后”验证。
- 未新增自动音频解锁、未改 iOS audio session 类别、未做真实 iOS/Android 设备音频验收；真实设备音频/摄像头/HTTPS 仍未验收。
- 不改变播放门控、FSRS 曝光、会话状态或无声音不记已听语义；V1.0 仍未通过发布门禁。

## 回滚

删除 `replayAudio`、按钮与 toast 文案调整即可；无存储/接口迁移。
