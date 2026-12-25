# ADR 0057：Phase 5 歌曲能力先建立默认关闭的原创歌词授权台账，不把 TTS 当唱歌

- 状态：接受
- 日期：2026-12-25
- 范围：V2 Phase 5 切片 B / 歌曲授权

## 背景

唱歌同时涉及歌词/旋律/录音的授权、音频资产、播放与演唱能力；当前没有可商用录音、音频生成/演唱 Provider 或法律核验结果。若用普通 TTS 朗读未授权歌词或假装可播放，会造成版权与能力误报。先做可测试的授权台账、校验和只读元数据接入，才能为后续合法歌曲展示/播放设边界。

## 决定

1. 新增独立默认关闭 `YAYA_SONGS_V2_ENABLED`（`v2Features.songs`）。仅开启时注册只读 `GET /api/songs`；仅在 Tutor V2 同时开启并注入已开启的 `songLibrary` 时，为既有 `sing` 回合附加可选 `songSuggestion`。
2. `content/songLibraryV2.json` 只收录项目自编原创短歌词及明确授权记录，schema `yaya-songs-v1`/policy `yaya-song-license-v1`。本轮无录音/伴奏，所有 `audioAsset:null` 且 `clearedForAudioPlayback:false`；不包含商业歌曲、未核验公有领域版本或在世歌手模仿。来源/授权是工程台账，不是法律审查。
3. `validateSongLibraryV2` 严格验证字段、授权引用、原创/审核元数据、歌词安全/长度、年龄与状态；不支持 `audioAsset` 非空，避免元数据误授权音频。未批准/授权缺失/损坏目录 fail-closed。
4. `songSuggestion` 仅携带元数据与来源授权，不含歌词正文/音频 URL/播放，不改变既有模板、action、difficulty、证据提案、decision、state 或模型调用；不写 Mastery，不把普通 TTS 当作唱歌。

## 后果

- 好处：可审计、可测试的合法歌曲台账与授权边界先行；默认关闭、零额外模型调用，无未授权歌词/录音进入回复或资产；未来可在明确音频授权/播放 Provider 后以新版本扩展。
- 代价：当前只能展示/附加元数据，不能真正播放或演唱；没有音频/UI/跟唱评分/家长授权编辑/法律验收，不是 Phase 5 歌曲功能完成。工程原创声明的实际权属仍由项目方最终确认，不能被视为法务证明。
