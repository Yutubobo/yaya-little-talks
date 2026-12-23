# ADR 0043：实时课堂默认改为“真对话模式”（`LIVE_MODE=chat`），停止句卡逐句自动朗读

- 状态：Accepted（默认体验切换；旧句卡循环可用 `LIVE_MODE=cards` 保留）
- 日期：2026-12-23 晚（用户真机反馈“现在是机械式的读单词”）
- 基线：`a05fe9d`（ADR 0042 talker qwen4-max）
- 相关：`server/index.mjs`、`functions/handler.mjs`、`shared/dialogue.mjs`、`shared/tutorService.mjs`、`src/hooks/useRealtimeTutor.ts`、`src/App.tsx`、`src/lib/types.ts`

## 背景（用户反馈与真实实现）

用户真机听到清晰朗读后指出：“**不和我对话了，现在是机械式的读单词**”。查实现确认：
- V1.0 旧实时课堂是“今日句卡教学循环”：启动 `dispatchLoop(start)` → `/api/talk` 从句卡选一句 → realtime `speakText` → 等待 4s → recast/next 再念；孩子说话后也是从句卡再选下一句。
- 实时模型 instructions 明确写“只负责语音识别和朗读；不要回答、不要改写”。因此它不是对话模型，听起来就是逐句播放句卡，与“和芽芽对话”的产品预期不符。
- ADR 0042 只是把回答延迟从 20s 降到 3s，并没有改变“句卡循环”的本质。

## 决策

- 新增部署模式 `LIVE_MODE`：服务端 `/api/config` 返回 `liveMode`；**默认 `chat`**；仅当 `LIVE_MODE=cards` 返回 `cards`。
  - 旧 UI 自动化 mock config 不含 `liveMode` → 视为 `cards`，既有 147 项句卡/课堂测试保持原语义。
- **chat 模式**（`liveMode:'chat'`）：
  - session.updated 后**不自动 talk、不自动念句卡、不排 recast/next 定时器**；进入“我在听，慢慢说就好”。
  - `session.update.turn_detection.create_response = false`：禁止实时模型在孩子语音/噪音后自行生成回应；所有朗读只由 App 在拿到回答后 `speakText` 发 `response.create`（pending）。真实 Qwen realtime 实测接受该字段；默认假麦噪音 12s 不再出现自发英文；静音 + 注入转写仍正常回答。
  - 孩子原话 ASR 转写 → `requestTalk` 带 `conversation:true` → `/api/talk` 走新 `runChatTurn`（默认 qwen4-max）→ 自由生成 `{en, zh}` → 仍由 realtime `speakText` 朗读。
  - `buildChatRequest`：按孩子月龄/原话/最近 8 条历史/当前主题/今日句卡参考生成 1–2 句短英语（每句 ≤9 词）+ 简短中文（prompt 建议 ≤60 汉字）；明确“不要机械背诵今日句卡、不要逐条播报、不要提内部词、不要承诺物理动作/危险内容”；今日句卡只作自然参考，不再要求逐字一致。
  - `normalizeChatReply`：**先按原始字符串硬校验再接受（不截断）**——英文 1–2 句、每句 1–9 词、总 ≤18 词、≤160 字符、仅字母/常用标点；中文非空且 ≤60 字符；超长/句数/词数不合规或上游失败→ `fallbackChat`："Tell me more!" / “再多说一点吧！”（不退回句卡机械念）。新增单测覆盖 200 字符英文、150 字中文、3 句、10 词句的 fallback。
  - `response.done` 后回到 waiting 状态，不自动接下一句；保留静音/摄像头关闭/结束/超时/识物等原有端点；不把 chat 回答当句卡曝光（`sentenceId=null`），旧 cards 模式 FSRS 仍照旧。
  - 句卡仍由 `/api/plan` 生成并显示为“今日句卡”，作为今日目标/参考；不再自动循环。
- 前端仅在 `config.liveMode === 'chat'` 时开启对话模式；`/api/talk` 的旧 `runTalkTurn`、校验、提示词、句卡对齐完全保留给 cards 模式。
- 测试：新增 `tests/v1ConversationMode.spec.ts`（启动 1.2s 无 `/api/talk`、无 `response.create`；断言 `turn_detection.create_response === false`；两轮孩子 apple/banana 都带 `conversation:true`，回答自由、历史含上一轮助手，4.5s 后不再自动 talk）；`tests/dialogue.test.mjs` +3（自由回答非句卡、非法输出 fallback、超长/过复杂输出在截断前拒绝 fallback）；Node **509**、Playwright **149**、build **761.40KB**（`index-1iWZawu6.js` 761,400B）。

## 真实模型自测（一次运行，非真机）

- 静音 fake mic（避免假麦噪音自动触发模型）+ Playwright 注入两条 ASR 转写事件（`conversation.item.input_audio_transcription.completed`）到真实 RTCDataChannel；真实 qwen4-max + 真实 realtime。
- 实测：启动 5,427ms 进入“实时对话中”；**孩子开口前 `/api/talk` 0 次**；apple → 2,231ms “Yummy apple! Eat the apple.”/“苹果真好吃！咬一口苹果吧。”；banana → 3,113ms “Banana! Yummy banana.”/“香蕉！甜甜的香蕉，好吃吗？”；WebRTC **inbound 187,515 字节/264 包/energy 0.449/18.93s**；console 0 error。
- 证据：[`v1.0-real-model-conversation-self-test-2026-12-23.json`](../release/v1.0-real-model-conversation-self-test-2026-12-23.json)。

## 边界（不夸大）

- 自测的 ASR 转写事件是**注入**的；真实 ASR 由用户手机截图（“宝贝：看这个…”）佐证。真实手机刷新后是否听到自然对话回答**仍待用户确认**；不记真机通过。
- 首次假麦克风噪音测试曾触发 realtime 自发回应（页面出现一句不合适英文）；已在 `turn_detection` 显式 `create_response:false` 禁止该路径，并用真实 Qwen 复测：静音+注入转写正常回答，默认假麦噪音 12s 无自发 talk/assistant 文本、无 console error；见证据 JSON `postCreateResponseFalseCheck`。真实孩子说话/打断/回声与 `/api/talk` 回答竞争仍需真机观察验收。
- `fallbackChat` 是通用邀请（Tell me more!）；上游偶发非法输出/超时会退到它；无重试多模型/无儿童安全分类器/无真实儿童语气校准。
- 每次回答仍有 **2–3s 文本生成 + 朗读音频延迟**（实测 2.2s/3.1s）；不是毫秒级全双工自然对话。旧 cards 模式（逐句带读）并非删除，只是默认关闭；可通过 `LIVE_MODE=cards` 回退。
- 本轮未做独立第三方儿童研究/安全审计；V1.0 发布门禁（真机/真实音频/HTTPS/平台限流/法务）仍未通过。

## 回滚

设置 `LIVE_MODE=cards` 即恢复旧句卡循环（无需改代码）；或把 `liveMode` 默认改回 `cards`、移除 chat 分支。无存储迁移。
