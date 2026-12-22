# ADR 0027：V1.0 B1b 数据管理、跳过一致性与保存/恢复语义

- 状态：Accepted（V1.0 收尾阶段 B1b）
- 日期：2026-12-23
- 基线：`87f2383`（V1.0 B1a）；相关阻塞：`docs/release/v1.0-blockers.md` P1-3 / P1-4 / P1-5
- 范围：最小侵入修数据管理/一致性；不改教学状态机、不引入多设备/云依赖。

## 背景

V1.0 阶段 A 审计 P1：
- P1-3 “清空学习记忆”只删物品卡；无全量删除；提示夸大。
- P1-4 最后一句 exposure 自动把 classroom 标 completed 并推进，随后家长跳过→outcome interrupted 但 classroom 已推进。
- P1-5 保存失败静默；旧备份只合并存在键；导入时先写后停且未关闭导学/绘本/点图 UI。
- 独立复核 verifier34 发现的阻断：live 进行中清空学习记录后，`realtime.active` 变 false 的 effect 会调用 `finishSessionRecord()`，用 `sessionStartedAtRef` 把刚结束的 session 写回已清空的存储，导致 `sessions` 残留且清空按钮重新可用。已在本轮修掉并补回归。
- 独立复核 verifier34 又发现：① `participationSignal=true` 时最后一句 pending 曝光在跳过 4s 后仍回写 → classroom completed/推进；② 全清后 pagehide 把缓存性能记录写回 `yaya-performance-v1`；③ 清空/导入后 `sessionSignals` 未重置，旧“家长已跳过/暂停/网络失败”建议仍显示。均已在本轮修掉并补回归。

## 决策

### 1. 数据管理：清空学习记录 vs 清除全部本机数据

- 新增 `src/lib/localData.ts`：
  - `LEARNING_RECORD_STORAGE_KEYS`（learning/evidence/classroom/curriculum/guidedLegacy/sessions/dailyPlan/decisions/planHistory/planRuns/replanUsage/safety）；
  - `clearLearningRecordStorage(storage)` 只删这些；
  - `clearAllAppStorage(storage)` 删所有 `yaya-*`（含设置、课程、导入来源、授权、口令、persona/performance/archive flag/cursor 等），保留无关键；
  - `deleteArchiveOutboxDatabase()` 删除 V2 outbox IndexedDB（best-effort）。
- `App.clearLearning`：
  - 确认文案列出清空范围与保留项；
  - 结束当前活动/停止实时/停语音；删除学习键并把 12 个相关 App state/ref 重置为空（新 curriculum、空 evidence/classroom/safety/decisions/planHistory/planRuns/replanUsage、dailyPlan=null、sessions=[]），关闭导学/绘本/点图/repeat 状态；保留设置、课程库、导入来源、家长授权与访问口令。
  - **stop 回写防护**：清空前 `discardParticipationWindow()` 清掉待结算参与定时器，并清零 `sessionStartedAtRef/sessionTurnsRef/sessionChildUtterancesRef/sessionAgeMonthsRef`，使 stop 后 effect 的 `finishSessionRecord()` 不再把旧会话写回；`importBackup`/`clearAllData` 同样处理。
  - 清空后 App 会把“空默认值”写回部分学习键；这是预期空状态，不是旧数据。
- `App.clearAllData`：
  - 强确认后结束活动/停止实时、删除所有 `yaya-*` 键，删除 outbox IDB，reload 前再清一次（防 stop effect 回写），然后 `window.location.reload()`；
  - reload 后应用会重建默认设置/空记录；旧个人设置、授权、口令、导入课程与旧学习记录消失；
  - 不清 HTTP 缓存/已下载的备份文件，也不删除备份导出文件。
- 设置页：
  - “清空学习记忆”按 `hasLearningData` 禁用（不再只看物品卡数量）；说明具体范围；
  - 新增“清除全部本机数据”按钮与说明；
  - 备份说明更新：包含设置/物品卡/证据/课堂/决策计划/会话/安全/课程与来源；不含口令/授权/原始媒体/完整对话；明文 JSON 含出生日期/来源。
- `hasLearningData`：由物品卡、证据、课堂 store、curriculum 记录、sessions、决策、计划历史、runs、replanUsage、安全事件、dailyPlan 综合判断。
  - 复核实测仅 legacy `yaya-guided-lessons-v1` 非空时按钮会误禁用；已把该 legacy 键也纳入 `hasLearningData`（只读 localStorage 检查）。

### 2. 全播完后跳过：撤回本次自动完成

- `classroom.ts` 新增 `reopenClassroomActivity(progress, pkg, key)`：仅当该活动当前为 completed 时改为 `in_progress`、`completedAt=null`、`activeKey=key`，**保留 exposures/liveSentenceIds 等事实**；后续新 evidence 仍可再次完成。
- `activeDecisionRef` 新增 `activityCompletedAtStart`：在 `recordTeachingDecision` 时读取 classroom 状态保存。
- `skipLiveLesson`：若当前是 live、且该活动**本次开始时未完成**、现在已 completed → `reopenClassroomActivity` 并 `commitClassroom`；若开始时已完成（历史完成），不降级。
- **参与窗口**：`skipLiveLesson` 开头 `discardParticipationWindow()`（跳过不把 4s 待结算曝光当证据）；`pauseLiveLesson` 先 `flushParticipationWindow()`（结束保留已听事实，再结算 outcome）。
- outcome 仍由既有 realtime.active effect 结算为 interrupted + `PARENT_SKIP_SUMMARY`；因 classroom 被撤回，`classroomSummary`/下一步不会显示已完成或推进。
- 不改“正常播完自动完成”的既有规则（`classroom.test` 保留）。

### 3. 保存失败可见 + 备份替换语义 + 导入收尾

- **保存失败**：App 新增 `storageWarning` 状态与顶部 `role=alert aria-label="本机存储提醒"` 横幅；所有主要持久化 effect（设置、学习档案、curriculum、课程库、课堂、证据、安全、决策、计划历史、runs、replanUsage）检查 `save*` 布尔并调用 `reportStorageFailure(area)`；只显示一次（首次原因保留），可“知道了”关闭。提示用户存储可能已满/被禁用、记录可能未保存、尽快导出备份。
  - 仍不覆盖所有次要写入（如 persona 版本、性能遥测、sessions 内部写入等）；不是全局存储抽象。
- **备份替换语义**：`importAll` 将备份未包含的 10 个可选受管键（guidedLegacy/courseLibrary/classroom/evidence/safety/teachingDecisions/lessonPlanHistory/lessonPlanRuns/replanUsage/textbookImportJobs；B3 再加 `parentGoal`，共 11 个）纳入同一事务：
  - 先写存在的键，再移除“备份没有但本机有”的受管键；成功后才返回；
  - 写入或移除失败时按逆序恢复原值（含此前被删的键）；无 `removeItem` 的环境回退写空字符串；无关键不动；口令/授权/persona/performance 不在备份也不动。
- **导入收尾**：`importBackup` 在 `importAll` 前先 `settleActiveDecision('interrupted')`、停 realtime/语音、关导学/绘本/点图/replan/重说状态；成功后再重载状态；保留设置对话框打开以显示结果；toast 改为“备份已恢复：设置、课程与学习记录按备份替换；备份中未包含的可选记录已清除，口令与家长授权保留。” 确认文案同步说明“替换 + 结束当前活动”。
- 复核发现 toast/存储横幅在 `<dialog>` 外会被 `showModal()` top layer 遮挡；设置页新增内联提示：传入 `notice`（`role=status`）与 `storageWarning`（`role=alert aria-label="设置页存储提醒"`）在 dialog 内显示；导入成功同时重置聊天消息为欢迎语（不把旧对话留在恢复后的界面）。复核进一步指出设置页在底部触发时内联提示仍在视口外：`clearLearning`/`importBackup` 成功后 `revealSettingsNotice()`（rAF 后 `.settings-sheet.scrollTo({top:0})`）；`storageWarning` 在设置页出现时由 effect 滚回顶部；`v1DataSafety` 用 `toBeInViewport()` 断言。
- **旧会话/参与/信号清理**：`clearLearning`/`clearAllData`/`importBackup` 前丢弃 `participationRef` 定时器并清零 session refs（阻断1）；成功后 `setSessionSignals(noSessionSignals())` + `parentSkipRef.current=false`，避免旧跳过/暂停/网络失败建议残留（阻断4）。
- **性能遥测**：`performance.flushPerformanceRecords` 空缓存不写 `[]`；`clearAllData` 调 `clearPerformanceRecords()` 两次（首清前、reload 前），防止 pagehide 写回旧 `yaya-performance-v1`（阻断3）。

## 测试

- `tests/localData.test.mjs`（2）：只清学习键保留设置/课程/导入来源/授权/口令/无关键；全清只删 `yaya-*`、保留无关键。
- `tests/classroom.test.mjs` 新增：reopen 回 in_progress/activeKey，保留 exposures/liveSentenceIds，后续 evidence 可再完成。
- `tests/backup.test.mjs` 新增：备份缺失 evidence/safety 时旧值被清除、无关键保留、createBackup 不再含旧证据。
- `tests/backup.test.mjs` 另新增：target 先有 `yaya-guided-lessons-v1`（可选键移除顺序在 EVIDENCE 之前，先被删）→ 删除 EVIDENCE 抛错 → 已写必需键、GUIDED 被删键、原 EVIDENCE/SAFETY 全部恢复（verifier34 建议）。
- `tests/v1DataSafety.spec.ts`（6）：
  1. 清空学习记忆：物品卡/evidence/classroom 变空、`hasLearningData` 禁用按钮、设置/课程库/家长授权保留；
  2. 清除全部本机数据：先取消不删；确认后旧设置/授权/口令/archive flag/cursor/旧学习记录消失并回默认空状态，无关键保留（init script 只种一次防 reload 回填）；
  3. 保存失败（`yaya-evidence-v1` setItem 抛 QuotaExceededError）显示“本机存储提醒/本机存储写入失败/学习证据/浏览器存储可能已满或被禁用”；
  4. 导学进行中导出并导入备份：导入后导学 UI 消失，回到开始入口。
  5. 实时课进行中已曝光 1 句后清空学习记录：等 stop effect 落盘后 sessions/evidence/classroom 均为 0、按钮保持 disabled（verifier34 阻断回归）。
  6. 已缓存性能遥测 → 清空全部 → reload 后 `yaya-performance-v1=null`（pagehide 不写回）；另：skip 后导入干净备份 → 不再显示旧“家长已跳过当前活动”。
  - 设置页内联提示：清空/导入成功后在 dialog 内 `role=status` 显示结果（不再只依赖被遮挡的 `.toast`）。
- `tests/v1SkipConsistency.spec.ts`（3）：① seed 已听 5/6 句 + curriculum 曝光；第 6 句曝光后 classroom completed 并推进 → 点跳过 → outcome interrupted、classroom in_progress/completedAt null/activeKey 回 live、exposures=6/liveSentenceIds=6；随后清空 → 旧“家长已跳过”建议消失。② `participationSignal=true` 末句 pending → 跳过 → 4.6s 后 evidence 数量不变、classroom in_progress/exposures=5/liveSentenceIds=5/activeKey live；③ 同设置下结束课堂 → flush 曝光（+1）、classroom completed（6/6），本次 outcome 仍按新增 1 句为 interrupted。
- 现有 `decisionOutcome.spec` 3 个跳过用例、`ui.spec` 清空物品卡、`curriculumBackup.spec` 备份往返均更新/回归通过。
- 回归：Node **475** pass；Playwright **112** pass（3.4m）；build 主 JS **719,044 B（719.04KB，index-foKgXehd.js）**。

## 边界/残余

- 清除是“删除 localStorage/IndexedDB 键 + reload”，不是安全擦除；浏览器磁盘缓存、已下载备份/截图/操作系统备份不在范围。全量清除后 App 会重建默认空数据；`yaya-*` 前缀约定外的数据不会删除。
- 清空学习记录保留设置、课程包、导入来源、授权/口令、persona 版本、性能遥测；若家长想全删用“清除全部本机数据”。
- 跳过撤回仅限“本次开始时未完成”的 live；若活动历史上已完成，跳过后仍保留 completed。已发生的 exposure 保留（不伪造没有听过）；课堂状态依赖既有 exposure 规则，后续新 exposure 仍可完成活动。
- 保存失败横幅覆盖主要 App 持久化 effect；未统一所有模块的二次写入；存储损坏/被浏览器清空仍可能丢数据，需备份。
- 跳过仅在本次开始时未完成且已自动 completed 时 reopen；参与窗口待结算曝光被丢弃（不算已听）；结束课堂会先 flush 待定曝光（classroom 可能 6/6 完成，而本次 outcome 仍按新增句数 interrupted——这是既有“本次新增曝光”口径）。性能遥测的 `yaya-performance-v1` 空记录不再落键；其他模块自带的 pagehide/定时器写回（如 outbox，V1.0 未启用）不在统一清除范围。
- **已知低位残余（未改）**：① `sessions`（appendSession 内部写入）、`dailyPlan`、家长授权 `saveParentConsent` 返回、persona 版本等次要写入未接入保存失败横幅；② `deleteArchiveOutboxDatabase` 的 blocked/error 仅 best-effort、不提示（V2 outbox 默认关闭）；③ 无效备份会先结束当前活动/关 UI 再校验失败（确认框已说明“并结束当前活动”）；④ `openGuidedLesson` 异步链无 generation guard（清空/导入与极短窗口竞态）；⑤ 清空/全量清除不是安全擦除，浏览器缓存/已下载备份/系统备份不在范围。
- 备份仍是明文 JSON；不含口令/授权；导入后家长授权保留（不会因备份而被授予），口令保留；导入不改无关键与 persona/performance。
- 真实设备/真实百炼/公网仍全部未验收；P1-6（AssessmentResult/LearningReport/家长目标）、B4、C、E、D/F 仍待。

## 回滚

- 删除 `localData.ts`、`v1DataSafety.spec.ts`、`v1SkipConsistency.spec.ts`、localData/classroom/backup 新增测试；恢复 `App.tsx`（clearLearning/clearAllData/storageWarning/importBackup/activeDecisionRef/skip）、`SettingsSheet.tsx`、`classroom.ts` reopen、`backup.ts` 替换语义与 `curriculumBackup.spec` toast。
- 备份替换语义的用户数据影响：旧版本备份导入不再残留旧可选键；回滚到旧合并语义前应评估恢复行为。
