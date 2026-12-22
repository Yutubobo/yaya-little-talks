# ADR 0010：Phase C-2——活动级 sourceRefs、本机 PDF 导入来源记录与备份

- 状态：Accepted（本机持久化切片；无服务端 ImportJob API/私有对象存储/上传/队列/全文检索）
- 日期：2026-12-22
- 基线：`79b3a58`
- 前置：ADR 0009（C-1 本机 PDF 提取）

## 背景

C-1 的 PDF 提取只在内存；导入后课程包中的活动不带来源，刷新即失去 PDF 定位。C-2 要补齐“来源可追溯到活动、导入记录可恢复并可删除”的本机闭环；真正的服务端 ImportJob/私有存储/检索仍需要外部账号与部署，不在本片伪装完成。

## 决策

1. **活动级 `sourceRefs`（`coursePackage.ts`）**：活动（live_dialogue / guided_words / guided_reading）新增**可选** `sourceRefs?: CourseSourceRef[]`：
   `{documentId, chunkId, page?, lineStart?, lineEnd?, charStart?, charEnd?, quoteHash}`。
   - `documentId` 为 `pdf:<sha256 内容指纹>`；`chunkId` 为 pdf 页级 chunk；`page` 1-based；`lineStart/lineEnd` 是提取文本 1-based 行范围；`charStart/charEnd` 是 0-based 半开区间；`quoteHash` 为 chunk 的 textHash。
   - 校验：最多 24 项（最长实时活动 12 句 + 标题页最多 13 页，留余量避免误拒）；同一 document/chunk/page/quoteHash 引用不可重复；字符串非空；page 1–10000；行范围有效；字符半开范围有效；不接受空数组/非对象。无字段的旧课程包保持有效；校验会保留合法来源。
   - 因 `shared/courseAuthority.mjs` 复用同一 `validateCoursePackage`，本机包进入实时服务端时也按同一规则校验。
2. **页级粒度、如实说明**：`parseTextbookImport(metadata,text,{source})` 将每个活动的标题行与条目行的 `linePages` 映射成页号，再关联该页 `pageChunks`。活动→页级 chunk；**不是活动精确段落区间**；同一页多个活动共享同一 chunk；页级来源引用的行/字符范围涵盖整块。没有映射（如手动编辑越界/无 chunk）时不伪造来源，省略字段。
3. **导入预览**：预览活动可带 `sourcePages`；家长面板展示“来源页 1、2”，导入后活动 `sourceRefs` 随课程包写入 `yaya-course-library-v1`、进入备份与实时信封。
4. **本机 PDF 导入来源记录（`textbookImportJobs.ts` / `yaya-textbook-import-jobs-v1`）**：
   - 仅在 PDF **成功导入**后记录；`recordId = jobId|courseId|rRevision`；同记录去重并置顶；最多 20 条，新导入优先。
   - 记录：fileName/fileSize/contentHash/pageCount/textChars/lineCount、pages（仅 pageNumber/charCount/textHash/hasText）、chunks（chunkId/page/lineStart/lineEnd/charStart/charEnd/textHash）、warnings、createdAt/importedAt、courseId/courseRevision/activityCount/sourceRefCount/textEdited。
   - **不保存** PDF 原件、完整提取文本、页面正文预览或用户原始编辑文本；C-1 的 180 字 `preview` 也不进入持久化记录/备份。只保存定位元数据与 hash。
   - `validateTextbookImportJobsStore` 严格校验版本/上限/唯一且与 `jobId|courseId|rRevision` 一致的 recordId/pages 与 pageCount 一致且页码连续/chunkId 唯一/chunk 属于页/数值区间/warnings 长度/日期/hash；损坏 store 读取回退为空，损坏备份整份拒绝。
5. **家长界面**：导入成功后显示“PDF 导入来源记录（本机）”；可按文件名/课程 ID/内容指纹局部筛选（不是全文检索）；可展开 chunk 定位；可删除记录（只删元数据，不删除已导入课程/来源字段）；刷新后从本机存储恢复。记录中 `textEdited` 明示导入前手工改过文本；来源按原始行号生成，编辑后可能不再对应，以人工审核为准。来源记录写入失败时（配额/本机存储不可用）会明确提示“来源记录未保存”，已导入课程不受影响。
6. **备份**：`Backup.textbookImportJobs` 为可选字段；`createBackup` 存在时导出，`validateBackup` 复用严格校验，`importAll` 事务写入并**写回校验器规范化后的 store**（剥离手改备份可能夹带的 preview/未知字段；失败回滚包含该键）。旧备份无此字段仍可导入；不删除当前记录（与其他可选字段一致）。导入成功后派发同页 `yaya-backup-restored` 事件，家长面板据此刷新本机来源记录列表（无需刷新页面）。
7. **不做/边界**：无服务端 ImportJob API、私有对象存储、上传/下载/删除原件、队列、限流、OCR/EPUB/DOCX；无全文检索、向量索引或 Tutor 按来源检索；无段落/字符级活动精确来源、无“同一页多活动自动切分”；无旧课程来源回填（C-2 前导入的课程没有 sourceRefs）；无删除已导入课程；无 PDF 原件保存；不能确认授权归属。筛选只是对本机记录元数据的包含匹配。
   - 校验只保证结构/范围（非空、区间、重复、上限）；**不校验 quoteHash 是否为 fnv1a 格式、documentId 是否含 `pdf:` 前缀，也不能验证原文/来源真实性**——来源是课程包自声明；服务端同样无法证明上传者拥有或确实使用了某个 PDF。

## 回滚

`sourceRefs` 与 `textbookImportJobs` 都是可选字段；回滚移除相关 UI/模块/备份字段即可。旧 backups 仍可导入，旧课程包无需迁移；已有本机记录在未被读取时不会影响旧流程。

## 验证

- `tests/textbookImportSource.test.mjs` 2 项：活动→page chunk、预览来源页、旧文本/无 chunk 不伪造；校验接收合法并拒绝坏 page/行/字符/空来源/非数组/重复/超 24 项；13 页最长实时活动端到端解析/校验均保留 13 条 sourceRefs；校验后保留 sourceRefs。
- `tests/textbookImportJobs.test.mjs` 3 项：元数据/不存正文预览、去重、上限 20、删除；坏 store（版本/页数/chunk/行字符/hash/重复/超限）拒绝；备份往返、坏记录拒绝、旧备份无字段兼容、恢复后派发刷新事件。
- 扩展 `tests/pdfImport.spec.ts`：预览“来源页 1/2”；导入课程库活动 sourceRefs 与 page/chunk hash/边界一致；来源记录含元数据且不含正文；刷新后记录仍在，筛选、删除记录不影响已导入课程/来源。
- Node 432、Playwright 97、build 主 JS 约 708KB。独立复核（`verifier12`）无阻断；发现并修：13 页最长活动（标题页+12 句各一页）曾因 sourceRefs 上限 12 被拒，后统一为 24，且发现 validator 仍 `slice(0,12)` 导致 13–24 条被静默丢弃——已改 `slice(0, MAX_COURSE_ACTIVITY_SOURCE_REFS)` 并补 13 页端到端断言；`importAll` 成功后派发 `yaya-backup-restored` 让同页来源记录即时刷新（无需 reload）；手动编辑可能使来源错位的提示/文档措辞统一；校验明确为结构/范围检查、不验证 quoteHash 格式或来源真实性；备份写回规范化 store（剥离未知 preview）、记录写入失败显式提示、recordId/page 连续/chunkId 唯一加固。复核另证：记录无 preview/正文、坏备份整份拒绝且回滚、sourceRefs 不进 prompt、360px 无溢出。
