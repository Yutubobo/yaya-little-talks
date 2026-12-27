# Phase 5 切片 B：合法歌曲库与授权记录（元数据只读，不播放）

> 2026-12-25。**不是 Phase 5 完成，不是唱歌功能已上线。** 新增 `YAYA_SONGS_V2_ENABLED=1/true` 独立默认关闭开关；只有它是真时提供 `GET /api/songs`，并在 `YAYA_TUTOR_V2_ENABLED` 同时开启且注入服务时给 Tutor V2 的 `sing` 回应附加 `songSuggestion` 元数据。**不包含/不发送任何音频文件、伴奏或受版权保护的商业歌词；普通 TTS 不被当作唱歌。**

> **V2.5 更新（2026-12-27，[规则缺口修复切片](v2.5-phase4-rule-adaptation-gaps.md)）**：没有真实可播放音频时，Tutor V2 规则核心不再进入 `sing` 活动；歌曲请求改为诚实的 `action:'encourage'` / `strategyId:'chat-song-unavailable'` 说明，不承诺播放。注入歌曲库时仍可在该 chat 歌曲请求上附加只读 `songSuggestion`（`audioPlayback:false`/无歌词/无音频）作授权元数据说明；元数据不是播放能力。下文为原 Phase 5 切片记录；凡与更新冲突处以更新及测试为准。

## 授权库（本轮实际内容）

- `content/songLibraryV2.json` 为工程内原创歌词授权台账，schema/policy 固定为 `yaya-songs-v1` / `yaya-song-license-v1`。仅包含两条**项目自编原创英文短歌词**（`song:hello-little-hands` greeting、`song:goodnight-little-window` bedtime，23–36 月龄），每条引用同一条 `license:yaya-original-2026-001`（`project-owned-original`，权利人 `Yaya Little Talks project`，来源指向本文件的授权记录）。
- 本轮**没有**录音、伴奏、旋律文件或外部音频 URL；每条 `audioAsset:null`，授权 `clearedForAudioPlayback:false`。因此无论列表还是 Tutor 建议都报告 `audioPlaybackAvailable:false` / `audioPlayback:false`，不能假装可播放，也不假设普通 TTS 能唱出旋律。来源/权利记录只是项目内部工程登记与来源追溯，**不是法律审查或权属证明**；不收录商业歌曲、在世人歌手声音模仿或未核验的公有领域版本。
- 仅 `status:"approved"`、对应授权存在、`audioAsset` 为 null 的条目会进入列表；`draft/blocked` 不返回。列表是只读元数据（含原创歌词、授权记录和署名信息），供后续带授权的展示/音频接入使用。

## 校验与默认关闭

- `shared/songLibraryV2.ts#validateSongLibraryV2` 严格字段白名单：校验 library/policy 版本、授权 ID/类型/权利人/来源引用/审核日期/备注、`clearedForAudioPlayback` 必须为 false、歌曲 ID 唯一、标题/歌词长度与禁止控制字符/markup、语言/主题/月龄范围、授权引用存在、**`audioAsset` 必须为 null**。未知媒体字段、缺失/占位来源、宣称音频已授权、重复 ID、不安全歌词等 fail-closed。
- `server/songLibraryService.mjs`：默认关闭时不读取/返回歌曲；开启时按需加载并校验目录，损坏/校验失败返回 503 `song_library_unavailable` 且不回显条目；`suggestionFor` 失败返回 null，不编造歌曲。
- `server/index.mjs` 只在 `YAYA_SONGS_V2_ENABLED` 开启时注册 `GET /api/songs`（沿用现有 `/api` 同源/可选 `APP_PASSPHRASE`/60 分钟独立限流），并在启动配置读取同一开关；`shared/featureFlags.mjs` 增 `songs: YAYA_SONGS_V2_ENABLED`（`v2Features.songs` 只读可见）。没有新增 npm 依赖或模型调用。

## Tutor V2 的 `sing` 集成

- 仅当 `tutorV2Service` 同时注入已开启的 `songLibrary` 时，`createTutorV2Service.turn` 在调用规则核心前由其按 `ageMonths` 与输入中的歌曲/晚安触发词取**一条已授权元数据建议**；自 V2.5 规则门控起，`runTutorV2Turn` 仅在 chat 歌曲请求（`SING_CUE` 且不是拒学）时附加 `response.songSuggestion`，**不再输出 `action:'sing'`**。
- `songSuggestion` 只含 `id/title/language/theme/license{id,type,rightsHolder,sourceRef}/audioPlayback:false/lyricsIncluded:false/providerCalls:0/notMastery:true`；不含歌词正文、音频地址/播放动作。附加元数据不改变同一请求在歌曲库关闭时的核心 `responseText/action/difficulty/evidenceProposal/decision/state/why`（核心文案是诚实的“暂不能放歌”提示，不读取完整歌词）；不检索教材、不调用模型、不写 LearningEvidence/Mastery。
- 无歌曲开关/服务/未命中适龄已批准条目或非 chat 歌曲请求时，不附加元数据。后续 [歌曲授权元数据面板](v2-song-ui.md) 已在 Tutor V2 面板只读展示 `songSuggestion` 的标题/授权/边界；仍无音频播放、跟唱/打分或家长授权编辑界面。

## 测试与边界

- `tests/songLibraryV2.test.mjs` **5/5**：提交目录合法、全为原创元数据且无音频授权；缺失授权、音频资产、授权声称可播放、未知授权类型、重复 ID、年龄倒置、歌词 markup/过多行、额外媒体字段、占位来源均拒绝；默认关闭 503/null；批准过滤/年龄选择/晚安主题/只读 HTTP；损坏目录 fail-closed；Tutor 歌曲请求不再进入 `sing`，开启歌曲库只附只读元数据且核心字段逐项不变、无歌词/音频泄漏。
- 未验证/未做：真实商业/公有领域素材法务核验、真实录音/伴奏、音频版权到期/撤回、用户上传/编辑歌曲、TTS 演唱质量、跟唱评分、播放延迟/缓存、多语言/年龄外的歌曲；只读元数据 UI 已由 [歌曲授权元数据面板](v2-song-ui.md) 补齐，仍不能据此宣称“合法歌曲库全部/演唱功能 Phase 5 完成”。
