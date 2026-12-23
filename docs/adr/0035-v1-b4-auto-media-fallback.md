# ADR 0035：V1.0 B4 残余——摄像头/全媒体失败自动仅用麦克风继续（自动降级）

- 状态：Accepted（补上摄像头失败自动降级；手动纯语音模式仍保留）
- 日期：2026-12-23
- 基线：`7a9e878`（ADR 0034 文档 CI run 72 success）
- 相关：ADR 0034（手动纯语音模式）、ADR 0029（B4 启动/交互）、`docs/release/v1.0-known-limitations.md`

## 背景

ADR 0034 提供了手动「纯语音模式（不启用摄像头）」，但默认仍是 camera+audio；若用户未提前开启、而摄像头权限被拒/设备不可用，实时仍会失败（仅提示去设置开启）。B4 残余明确写着“未做摄像头失败后的自动切换/自动降级”。本轮补上：默认全媒体获取失败时，**自动再仅请求麦克风一次**继续本次实时；不改变默认偏好、不持久化设置。

## 决策

### 1. 仅在媒体获取失败时自动降级一次

- `useRealtimeTutor.start`：正常按 `settings.voiceOnlyMode` 请求 constraints。
- 若 `voiceOnlyMode=false` 且首次 `getUserMedia` 抛 `DOMException`，`name` 属于 `NotAllowedError` / `SecurityError` / `NotFoundError` / `OverconstrainedError` / `NotReadableError`：
  - 标记 `mediaAttemptedVoiceOnly = true`，自动 `getUserMedia({ audio: ... })` **仅麦克风重试一次**；
  - 成功：本次会话 `voiceOnlyActive=true`、`cameraEnabled=false`；无 video 轨/画面、识物与自动抓拍禁用；触发 `onMediaFallback` → App toast「摄像头不可用，已自动改用纯语音继续本次实时对话（不启用摄像头）；可在家长设置固定开启纯语音模式。」；设置 `voiceOnlyMode` **保持 false**（不持久化；下次仍先尝试 camera+audio）。
  - 失败（麦克风也拿不到）：把**麦克风错误**作为最终错误；`cameraErrorMessage(error, { voiceOnly: true })` 给麦克风专用文案；性能只记录最终失败一次（避免同一会话两条 media error 混淆）。
- 不满足降级条件（`voiceOnlyMode=true` 已有手动模式、非 `DOMException`、非上述错误名）直接按原逻辑失败，不重试。
- 降级只在媒体获取阶段；后续 `video.play()` 预览失败、`/api/plan`、offer/SDP/网络/鉴权错误不触发降级（已有错误处理）。
- `assertSecureMediaContext` 的 HTTPS/浏览器不支持错误不降级（纯语音同样需要安全上下文和 WebRTC）。

### 2. 性能记录语义

- 首次全媒体失败 + 音频重试：不记录首次错误，只记录最终结果（成功→ok，失败→error 一次）。
- 保持既有 `performance.spec` 的“失败只出现 1 条 media.permission/media.get_user_media error”断言有效；media error 仍非网络失败（不触发 `onNetworkError`）。

### 3. UI/文档

- 自动降级后 UI 与手动纯语音一致：`LearningStage` 显示「纯语音模式（未启用摄像头）」「AI 正在听」、纯语音引导；隐藏摄像头开关；“点选识物”disabled；caption 说明；自动抓拍不触发（`cameraEnabled=false`）。
- 纯语音模式下麦克风被拒：toast 只提麦克风（`请允许使用麦克风。…`）；非纯语音且未降级时的媒体错误仍保留摄像头+麦克风原文并建议去设置开启纯语音模式（ADR 0034）。
- 设置、备份、旧备份兼容不变（`voiceOnlyMode` 仍只由家长手动设置；自动降级不会写 localStorage）。
- 已知限制/README/矩阵/发布清单：将“无摄像头失败自动降级”改为“已自动降级；手动纯语音模式保留”；真实设备/真实百炼等 D 验收仍未验收。

### 4. 测试

- `v1VoiceOnlyMode.spec.ts` 第 6 项（自动降级）：
  - mock `getUserMedia` 第 1 次（含 video）抛 `NotFoundError`，第 2 次（audio-only）返回 audio track；
  - 断言 calls=2：第 1 次含 video，第 2 次无 video 且有 audio；显示纯语音状态/“AI 正在听”、识物禁用、toast 含“已自动改用纯语音”；localStorage `voiceOnlyMode` 不为 true（不持久化）。
- 第 7 项（取消竞态，verifier35 复核修复）：
  - `getUserMedia` 挂起（权限弹窗未决）时点“结束学习”，随后首次请求才以 `NotAllowedError` 拒绝；
  - 断言只调用 1 次 `getUserMedia`（不再发 audio-only 重试）、无“已自动改用纯语音”toast、无纯语音 UI、无遗留媒体轨。
- 既有“camera permission denial stops startup…”与 `performance` 权限失败用例：
  - 默认全媒体失败后自动再试仅麦克风；两次都被 mock 拒绝 → 最终错误为麦克风权限，断言改为“请允许使用麦克风”；性能仍只 1 条 error 记录。
- 定向 7 项（voice-only 文件）与 camera denial/performance 通过；全量 **140 pass**（4.9m）；Node **493 pass**；build **752.50KB**（`index-BvzkIbXH.js` 752,495B）。
- 独立复核：verifier35 首轮发现取消/停止竞态（首次失败后未校验 `isCurrentSession()`，会二次请求麦克风/弹错 toast）；已补双重 `isCurrentSession()` 检查、停旧流、第 7 项取消测试。第二轮确认取消修复通过，但发现多份文档仍写“真实模型全部未验收/无自动降级”；已同步为“真实模型 5 链路标准端点探针通过；realtime/真机/HTTPS 未验收”，并补 `953ca17` / CI run 73 success 记录。

## 边界（不夸大）

- 自动降级只在 `getUserMedia` 抛上述媒体 `DOMException` 时尝试一次 audio-only；浏览器权限弹窗可能先询问 camera+mic、再询问 mic（实现不做提示页/预选 UI）；无法精确区分“摄像头被拒”还是“麦克风被拒”，若两次都失败会提示麦克风权限。
- 取消/停止安全：首次请求失败后与 audio-only 结果返回后均检查 `isCurrentSession()`；已取消的启动不再发起第二次请求，返回的流会被停掉，也不触发降级成功 toast（ADR 0035 复核阻断修复）。
- 若摄像头可用但 `video.play()`/预览失败，不触发 audio-only 降级（属媒体就绪后错误，按原失败显示）；网络/计划/鉴权错误也不降级。
- 自动降级只影响本次会话：设置仍 `voiceOnlyMode=false`，下次仍先尝试 camera+audio；不会自动修改家长偏好；手动纯语音模式（ADR 0034）仍可用于固定开启。
- 与手动纯语音相同的边界：识物/自动抓拍/摄像头开关不可用；仍需麦克风+家长授权、音频发百炼；无会话中途打开摄像头；不改变声音守护/录音披露。
- 真实设备/D 验收仍未做（iPhone/iPad 摄像头/麦克风权限、系统二次弹窗、真实弱网/平台限流/法务等）；不改变 C/E/D/F 其它边界；仍是未通过发布门禁的 RC。

## 回滚

- 去掉 `onMediaFallback` 回调与 App toast；`useRealtimeTutor` 恢复单次 `getUserMedia` 与 `settings.voiceOnlyMode` 判断；恢复 `cameraErrorMessage` 仅按 settings 传入；还原 camera denial/performance 断言；删除自动降级测试与 ADR 0035/文档计数。无 schema/接口/持久化变化。
