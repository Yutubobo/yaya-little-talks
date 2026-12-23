# ADR 0042：对话生成默认模型从 `qwen3.8-omni-flash` 切到 `qwen4-max`（真机“没声音/让我想一想”排障）

- 状态：Accepted（默认模型切换；保留 `TALKER_MODEL` 环境变量覆盖；不改变接口/Schema/回退语义）
- 日期：2026-12-23 晚（用户真机反馈期间）
- 基线：`bda6616`（ADR 0041 / CI run 94 success）
- 相关：`shared/models.mjs`、`shared/dialogue.mjs`（`buildTalkRequest`）、`src/hooks/useRealtimeTutor.ts`（child transcript → `/api/talk` → realtime `speakText`）、`tests/models.test.mjs`、`tests/dialogue.test.mjs`

## 现象与根因

- 用户真机手机截图显示：孩子说话已被实时 ASR 转写为“宝贝：看这个，看这个是什么？/怎么没声音呢？/可以听到我的但是。”，但助手停在“**让我想一想…**”，无回答/无声音（此前 403 已由 ADR 0041 修复）。
- 实时课堂的“孩子说完→助手回答”不是让 realtime 模型自由生成答案，而是：`childTranscript` 事件 → App `requestTalk` 调 **`/api/talk`**（文本对话规划）→ 得到英文句 → `realtime.speakText` 发 `conversation.item.create` + `response.create` 让实时模型朗读。因此 `/api/talk` 延迟直接决定“让我想一想…”时长。
- 旧默认 `TALKER_MODEL = VISION_MODEL = qwen3.8-omni-flash`。真实探针：15.1s（标准端点）/ **20.0s**（exact 域名，贴 20s 超时），手机经隧道更容易超时或长时间无回答。`buildTalkRequest` 是纯文本 JSON 任务，不需要 omni 视觉能力。

## 决策

- `shared/models.mjs`：`TALKER_MODEL = runtimeEnv.TALKER_MODEL?.trim() || PLANNER_MODEL`（默认 `qwen4-max`）；仍支持 `TALKER_MODEL` 显式覆盖；`VISION_MODEL`/`REALTIME_MODEL`/`TTS_MODEL` 不变。
- `tests/models.test.mjs`：默认断言改为 `TALKER_MODEL === PLANNER_MODEL`；`tests/dialogue.test.mjs`：talk 请求期望模型 `qwen4-max`。其余 identify/speech/voice 模型断言不变。
- 无接口、校验、提示词、超时（20s）、fallback 逻辑改动；无持久化/构建产物体积变化（shared/models 仅服务端使用，`index-C5ydspi4.js` 760,116B 未变）。

## 实测（真实百炼 + 真实本机服务）

- 临时 5181（`TALKER_MODEL=qwen4-max`）：`/api/plan` 5,117ms；`/api/talk` **3,382ms / 3,705ms**（旧 20,015ms）。
- 手机测试服务 5174（重启后默认）：`/api/talk` **3,320ms**。
- 本地 5173 自动实时回合（Chromium fake media + 模拟麦克风 WAV）：`实时对话中` 5,459ms；realtime 循环 4 次 `/api/talk` 全 200，耗时 **1,467 / 2,692 / 3,819 / 5,441ms**；助手消息出现；音频元素 `paused:false`、remote track live；WebRTC 18s 统计 **inbound 99,675 字节 / 144 包 / energy 0.207 / 18.56s**，outbound 30,822 字节；无 console error。
- 证据：[`v1.0-real-model-realtime-self-test-2026-12-23.json`](../release/v1.0-real-model-realtime-self-test-2026-12-23.json)；JSON 为一次运行摘要（来自脚本 stdout，未保存完整 datachannel 事件；不是真机通过）。
- Node **505 pass**；定向 models/dialogue 断言；build 不变；全量 UI CI 将跑 147。

## 边界（不夸大）

- **不是“百炼没连上”**：真实手机截图里的孩子转写证明真实麦克风/ASR/连接在工作；修复的是回答生成延迟（+ 前序 TRUST_PROXY 403）。但**真实手机刷新后能否听到朗读、平板“没声音”是否由静音/音量/iOS 音频路由/自动播放导致，仍待用户实测**，不记为通过。
- 自动测试为 Chromium headless + fake media/模拟音频；WebRTC inbound 音频包/能量证明模型音频确实传到了浏览器且 audio 元素在播，但**不等于真实扬声器/耳机出声**。
- 一次运行；`/api/talk` 1.5–5.4s 仍非瞬时（>3s 时孩子可能觉得慢），受网络/模型负载影响；未做重试/降级模型自动切换；若 `TALKER_MODEL` 被环境变量设回旧值会变慢。
- 没有改变真实模型质量/儿童适龄评估；未做真实儿童/真机长时稳定性；真实设备、HTTPS、平台限流、法务仍 Gate 未验收；V1.0 仍是未通过发布门禁的 RC。

## 回滚

`TALKER_MODEL` 默认改回 `VISION_MODEL`，恢复两处测试断言即可；无存储/接口迁移。或临时用 `TALKER_MODEL=qwen3.8-omni-flash` 环境变量回退（会恢复 15–20s 延迟）。
