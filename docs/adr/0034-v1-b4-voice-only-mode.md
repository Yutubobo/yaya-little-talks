# ADR 0034：V1.0 B4 残余——纯语音模式（手动开启，不启用摄像头）

- 状态：Accepted（关闭“实时无纯语音模式”的主要部分；**摄像头失败自动仅麦克风降级后续由 ADR 0035 补上**）
- 日期：2026-12-23
- 基线：`7eb2d4b`（ADR 0033 文档 CI run 70 success）
- 相关：ADR 0029（B4 启动/交互）、ADR 0033（config 超时/重试）、`docs/release/v1.0-known-limitations.md`

## 背景

阶段 A/B4 审计指出：实时课堂默认请求摄像头+麦克风，且没有纯语音选项；摄像头权限被拒/无摄像头会阻断实时（即使只想语音对话）。B4 曾把“无纯语音降级”列为残余；known-limitations 也一直披露。本轮补一个**家长可手动开启的纯语音模式**，不改变默认 camera+audio 行为。

## 决策

### 1. 设置项：`TutorSettings.voiceOnlyMode`（默认 false）

- `src/lib/types.ts` + `data.ts`：`voiceOnlyMode: boolean`，`DEFAULT_SETTINGS.voiceOnlyMode=false`。
- `src/lib/persona.ts` `sanitizeSettings`：`voiceOnlyMode: raw.voiceOnlyMode === true`；缺字段的旧设置/旧备份按 false。
- `src/lib/backup.ts` `validateSettings`：可选字段存在时必须是 boolean（类型错误拒绝备份）；设置随备份自动保存/恢复。
- `SettingsSheet` 新 section「实时媒体模式」`aria-label="实时媒体模式"`：checkbox「纯语音模式（不启用摄像头）」；说明只请求麦克风、不请求/不显示/不发送摄像头画面；实时中识物/自动抓拍不可用；其它应用内活动不受影响；仅本机保存、随备份保存；不替代家长授权。App 传 `onVoiceOnlyMode`。
- 切换时若实时 active/starting：toast 明确“已保存；将在下一次实时学习生效（当前会话不变）”；不在会话中切换当前流。非活动时 toast 说明下次开始的效果。

### 2. 实时开始：纯语音只请求麦克风

`useRealtimeTutor.start(settings, planRequest)`：
- `const voiceOnly = settings.voiceOnlyMode === true;`
- `navigator.mediaDevices.getUserMedia({ audio: ..., ...(voiceOnly ? {} : { video: {...} }) })`。
- 纯语音：不创建/不播放摄像头视频；`videoRef.current.srcObject = null`；`cameraEnabled=false`（ref+state）；新增 `voiceOnlyActive=true`（state，随 `stop()` 复位 false）；音频仍通过现有 `audioSenderRef.replaceTrack` + WebRTC 保持；`localAudioStream` 仍供声音守护使用。
- 非纯语音（默认）：与既有一致（camera+audio、video 预览、cameraEnabled=true）。
- `toggleCamera`：没有视频轨时直接 return，不会在纯语音会话里假装打开摄像头。
- 媒体错误：`cameraErrorMessage(error, { voiceOnly })` 在非纯语音的摄像头/麦克风错误后追加“若只需语音，可在家长设置开启‘纯语音模式（不启用摄像头）’后重试。”；纯语音下不追加。**没有自动 camera→audio 重试**。

### 3. UI 与识物边界

- `LearningStage` 新 prop `voiceOnly`：
  - 实时画面区显示「纯语音模式（未启用摄像头）」；徽标「AI 正在听」；隐藏摄像头开关；点选区域不触发识别；
  - 画面底部引导改为「纯语音模式：只用麦克风，不启用摄像头」（不再显示点物品/自动识别提示）；`video` 的 aria-label 改为「纯语音模式不显示摄像头画面」；
  - 其它状态（demo/非实时）不变。
- App「点选识物」按钮：`mode==='live' && (!realtime.active || realtime.voiceOnlyActive)` 时禁用，title 说明纯语音未启用摄像头；
- 控制说明文案：纯语音会话中说明只使用麦克风、识物/自动抓拍不可用、可在家长设置关闭后重新开始。
- 自动识物：既有 `shouldAutoIdentify...` 需要 `cameraEnabled`，纯语音 `cameraEnabled=false`，因此 3 次 talk 失败/约 2 分钟窗口不会触发自动抓拍（测试验证）。
- 手动 `requestIdentification` 也由 `cameraEnabledRef` 拦住；`identify` 按钮 disabled。
- 演示模式/导学/听词点图/绘本不受影响（它们不用实时摄像头；听词点图是内置图片词表）。

### 4. 测试

- `tests/realtimeHarness.ts`：
  - 记录 `window.requestedMediaConstraints`；`getUserMedia(constraints)` 仅在 `constraints.video` 时加入 canvas video track，否则只给 audio track（保留原默认 camera+audio 测试行为）。
  - `mediaStreams`/`mediaTracks` 仍可用于诊断；纯语音只应看到 `['audio']`。
- 新增 `tests/v1VoiceOnlyMode.spec.ts` **5** 项：
  1. 设置勾选 → 开始实时：`requestedMediaConstraints` 最后一项含 audio、**无 video**；stream 只有 audio track；显示“纯语音模式（未启用摄像头）”“AI 正在听”；“点选识物”disabled；无“关闭/打开摄像头”按钮；实时结束按钮可用。
  2. 设置勾选 → reload 后仍勾选；取消勾选 → 开始实时恢复 audio+video；stream kinds `['audio','video']`；“AI 正在看”/关闭摄像头/点选识物启用。
  3. 纯语音 + talk 503 连续 3 次失败 + 120s 无语音窗口（fake clock）→ `identifyRequests` 始终为 0，仍显示纯语音状态（不自动抓拍）。
  4. 纯语音 + 麦克风 `NotAllowedError` → toast 只提示“请允许使用麦克风”，**不出现“摄像头”**，开始按钮恢复可用（`cameraErrorMessage`/`assertSecureMediaContext` 的 voiceOnly 分支 + 纯语音分支不追加“开启纯语音”提示）。
  5. 纯语音开始后，实时中取消勾选 → toast “下一次实时学习生效”，当前仍显示纯语音/无摄像头按钮；结束后重新开始 → 请求含 video、stream `['audio','video']`、恢复“AI 正在看”/关闭摄像头（`stop()` 复位 + 下一次生效）。
- `backup.test.mjs`：settings fixture 加 `voiceOnlyMode:true`；非法类型 `'yes'` 被拒绝（Node 测试数不变）。
- 既有测试：全量 **138 pass**（133 + 5；4.9m）；Node **493 pass**（settings 增字段、backup 校验兼容）；build **751.90KB**（`index-BKkn1yTx.js` 751,904B）。（后续 ADR 0035 自动降级后：全量 **140**、build **752.50KB**、`index-BvzkIbXH.js` 752,495B。）
- 独立复核：verifier35 首轮发现（D 记录旧数据/纯语音错误仍提摄像头/引导文案/文档计数）；已修上述文案、引导、D 记录与 138/751.90 计数并补 2 项 native 断言；代码 `7c1af52`，CI [run 71](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51279358793) success。

## 边界（不夸大）

- 这是**手动设置**的纯语音模式（默认仍 camera+audio）；**摄像头权限拒绝/无摄像头时自动仅麦克风重试已由后续 ADR 0035 补上**（一次、只在媒体获取阶段、不持久化设置；不会自动弹“仅语音继续”按钮）；非纯语音的媒体错误提示仍告知去家长设置开启后重试；纯语音下的麦克风错误只提示麦克风（不再提摄像头）。
- 纯语音中实时“点选识物”、自动抓拍、摄像头开关不可用；家长仍可退出实时后使用演示“这是什么？”或其它活动；不提供纯语音下的视觉替代。
- 纯语音仅影响实时课堂；听词点图/导学/绘本/演示本来就不用实时摄像头。
- 纯语音仍需麦克风权限+家长授权，音频仍发百炼/WebRTC；隐私披露不变（识物图片发百炼仅在摄像头启用时）。
- 设置变更在当前实时会话中不生效（下一次起）；没有会话中途从纯语音打开摄像头的路径（需结束重新开始并关闭纯语音）。
- 未做真实设备/D 验收：iPhone/iPad 等真实摄像头/麦克风/纯语音音频行为、权限拒绝提示/new device 仍全部未验收。
- 其它 B4 残余：guided_reading 整本读完/outcome E2E（后续由 `v1StartupInteraction` 扩展关闭）、从当前活动直接切另一活动入口未逐一确认（后续主要入口由 ADR 0036 补上）；C/E/D/F 边界不变；仍是未通过发布门禁的 RC。

## 回滚

- 去掉 `TutorSettings.voiceOnlyMode` 及默认/sanitize/backup 校验；SettingsSheet 新 section 与 `onVoiceOnlyMode`；App `updateVoiceOnlyMode`、`voiceOnly`/禁用逻辑/文案；hook `voiceOnlyActive`、voiceOnly 约束/视频分支、错误提示参数；`LearningStage` voiceOnly prop；harness constraints 记录/条件 video；删除 `tests/v1VoiceOnlyMode.spec.ts` 与文档计数。无 schema/接口变化；旧设置/备份无字段按默认 false（回滚后忽略该字段）。
