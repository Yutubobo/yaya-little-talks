# Phase 5 切片 G：原创歌曲授权元数据面板（只读展示，无音频）

> 2026-12-26。**不是唱歌/播放上线，不是 Phase 5 完成。** 本切片不新增 V2 开关：只有既有 `YAYA_SONGS_V2_ENABLED`（且 Tutor V2 同时开启并注入歌曲库）让 Tutor V2 `sing` 回合返回 `songSuggestion` 时，`TutorV2Panel` 才显示原创歌曲授权元数据；没有歌曲字段（默认关闭/未命中/非 sing）时界面不出现。

> **V2.5 更新（2026-12-27）**：规则核心在无真实可播放音频时不再进入 `sing`；`songSuggestion` 只作为 chat 歌曲请求上的只读授权元数据附加，面板展示条件仍是收到该字段（`audioPlayback:false`）。见 [歌曲库文档](v2-song-library.md) 与 [规则缺口修复切片](v2.5-phase4-rule-adaptation-gaps.md)。

## 显示内容与边界

- 新增列在 Tutor V2 面板响应区的 `data-testid="tutor-v2-song"` 只读块：歌曲标题与 id、语言/主题、授权类型（`project-owned-original`）、权利人、授权 id、来源引用、`audioPlayback:false`、`lyricsIncluded:false`、`providerCalls:0`、`notMastery:true` 与“仅原创授权台账/无音频或伴奏/不包含歌词/不把普通 TTS 当唱歌/授权登记不是法律审查”的说明。
- 只使用 `TutorV2Panel` 已收到的 `turn.songSuggestion` 结构；不重新请求 `/api/songs`、不新增接口/依赖/模型调用/音频元素、不渲染可点击的任意 URL（`sourceRef` 仅作为文本展示并自动换行）；不展示歌词正文、不播放/合成音频、不出现 `<audio>`。
- 默认关闭与证据/隐私边界不变：`YAYA_SONGS_V2_ENABLED` 仍默认 false；V1 `/api/talk`/Realtime、LearningEvidence/Mastery、长期记忆与知识库未被修改；不保存儿童原话/转写/音视频。

## 验证

- `tests/tutorV2Ui.spec.ts` 新增“Tutor V2 song suggestion shows original license metadata only, with no audio or lyrics playback”：普通回合无歌曲块；`sing` 响应含 `songSuggestion` 时同一会话显示标题/授权方/来源、所有 false/0 边界、无 `<audio>` 元素；整个文件 **7/7**。
- 全量 Node/Playwright 与预检结果见 [实施检查点](v2-execution-status.md)、[ADR 0066](../adr/0066-phase5-song-license-metadata-ui.md)。

## 仍未做

- 没有授权音频/伴奏/旋律文件、真实播放、跟唱/评分、歌词回放、家长授权编辑/撤回、法务核验或真实设备验收。当前仍不能宣称唱歌功能上线或 Phase 5 完成。
