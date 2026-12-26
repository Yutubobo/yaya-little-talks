# ADR 0066：Phase 5 歌曲授权元数据只用只读面板展示，不声称播放

- 状态：接受
- 日期：2026-12-26
- 范围：V2 Phase 5 切片 G / 原创歌曲授权元数据 UI

## 背景

Phase 5 歌曲切片已提供默认关闭的原创歌曲授权台账与 Tutor V2 `sing` 响应的 `songSuggestion`，但当时没有专用 UI。直接新增播放器/音频控件会被误以为已有音频或唱歌能力；当前台账明确 `audioPlayback:false`、`lyricsIncluded:false`、`audioAsset:null` 且无录音/伴奏。需要先把授权元数据透明、可追溯地展示给家长，同时保持默认关闭、不加请求/模型调用/音频元素。

## 决定

1. 不新增 V2 开关或接口：`TutorV2Panel` 仅在已有响应带 `songSuggestion`（`YAYA_SONGS_V2_ENABLED` + Tutor V2 + 歌曲库开启且 `sing` 命中）时显示只读 `tutor-v2-song` 区块。
2. 展示歌名/id、语言/主题、授权类型/权利人/授权 id/来源引用、`audioPlayback:false`、`lyricsIncluded:false`、`providerCalls:0`、`notMastery:true` 与“无音频/伴奏、无歌词、不把普通 TTS 当唱歌、不是法律审查”的边界；来源只作为文本，不加载音频/图片/URL，不新增 `audio` 元素或播放动作。
3. 既有 `YAYA_SONGS_V2_ENABLED` 保持默认关闭；核心回合文本/动作/证据/状态、V1 `/api/talk`/Realtime、知识与长期记忆边界不变。补充 UI 测试、文档/ADR 与预检文档清单。

## 后果

- 好处：家长可以看到原创歌曲与授权记录来源，且不会误以为有录音/演唱；实现纯展示、零新增请求/模型/存储成本，沿用已有安全字段。
- 代价/局限：仍无音频播放、演唱/跟唱或发音反馈；授权记录只是工程台账不是法务结论，`sourceRef` 仍是内部/外部引用文本。Phase 5 其余多媒体与真实音频能力仍待做，不是 Phase 5 完成。
