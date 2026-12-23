# ADR 0039：本机导入大小上限——课程包 2MB / 备份 16MB

- 状态：Accepted（课程包 JSON 与全量备份导入加文件大小前置上限；PDF 既有 8MB/80 页上限不变）
- 日期：2026-12-23
- 基线：`cdd38ec`（ADR 0038 CI run 86 success）
- 相关：ADR 0038、`v1.0-known-limitations.md`、`docs/audit/requirements-gap.md`（E 安全/隐私）

## 背景

V1.0 已知限制里明确记着“课程包 JSON 无大小上限/PDF 无压缩炸弹防护”。PDF 文本导入已有 `PDF_IMPORT_MAX_BYTES=8MB` 与 `PDF_IMPORT_MAX_PAGES=80`；课程包 JSON 在全量读入 `file.text()` + `JSON.parse` 前没有大小检查，备份导入也无大小检查。单设备本地应用虽无远端攻击面，但选错/超大文件可能卡死页面，属于发布前可低风险关闭的输入边界。

## 决策

- `src/lib/coursePackage.ts`：新增 `COURSE_PACKAGE_IMPORT_MAX_BYTES = 2 * 1024 * 1024`；`parseCoursePackage(json)` 在 `JSON.parse` 前检查 `json.length > 上限`，返回统一 validation `errors:['课程包文件过大：最多 2 MB。']`（不抛异常、不改变校验语义）。
- `src/lib/backup.ts`：新增 `BACKUP_IMPORT_MAX_BYTES = 16 * 1024 * 1024` 与 `isBackupImportTooLarge(fileSize)`（`!Number.isFinite || > 上限`；`Infinity`/`NaN` 等非有限值不是有效 `File.size`，按超限 fail-closed，不放行）。
- `src/App.tsx`：
  - `importCourseFile`：`file.size > 2MB` 时在 `file.text()`/JSON.parse 前 toast `导入失败：课程包文件过大，最多 2 MB。` 并返回；当前课程/学习状态不变。
  - `importBackup`：`isBackupImportTooLarge(file.size)` 时在确认框/读文件/停止课堂之前 toast `导入失败：备份文件过大，最多 16 MB。` 并返回；不弹 confirm、不改 localStorage。
- 其余导入（PDF 8MB/80 页）与既有大小/数量/许可/结构校验不变；无存储键、无接口、无服务端变化。

## 测试

- `tests/coursePackage.test.mjs`（既有 parse 测试内断言）：`'x'.repeat(2MB+1)` → `/文件过大/`。
- `tests/coursePackage.spec.ts`（既有导入流程测试内断言）：上传 2MB+1 文件 → toast `导入失败`/`课程包文件过大`，当前教材仍 `yaya-starter-23-36`；随后坏许可/好包流程照旧。
- `tests/backup.test.mjs` 新增 1 项：常量 16MB；边界值不拒，`+1` 拒；`Infinity`/`NaN` 按超限 fail-closed（Node **503**，+1）。
- 定向：`coursePackage.spec` pass；全量 Playwright **147 pass**（5.3m）；build **760.12KB**（`index-C5ydspi4.js` 760,116B）；Node **503**。
- 独立复核：verifier35 首轮阻断旧“无大小上限/无效备份必先结束活动”口径、非有限值语义、parse 未接 App 路径与计数；已修（`isBackupImportTooLarge` 非有限值 fail-closed；文档限定 UI file.size vs 库级 json.length 且 App 未调用；构建 hash 更新）。终核“可提交（无阻断）”；代码 `e35e7fb`，CI [run 87](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51341088777) success（全量 147 pass）。

## 边界（不夸大）

- 这是**本机文件大小/体验边界**，不是上传安全/病毒扫描/内容审核：`File.size` 在浏览器 devtools 可被绕过，真正权威的课程结构/许可/备份字段校验仍照旧；无服务端上传端点可依赖。
- 课程 `parseCoursePackage` 用 JS `string.length`（UTF-16 码元）近似上限，UI 用 `File.size` 字节；二者对多字节字符略有差异，均只作粗上限。2MB 内仍可能有深层嵌套 JSON 触发引擎递归/耗时，未做深度上限/Abort；备份 16MB 也仅 helper 单测，未加“超大备份 UI 上传”E2E。
- 未解决 PDF 压缩炸弹/复杂流 CPU 防护（仅既有 8MB/80 页/加密标记检查）；未做压缩包/zip 导入；未做跨设备大文件/对象存储上传；不改变真实设备/真实模型/HTTPS/法务验收状态。
- **V1.0 仍是未通过发布门禁的 RC**。

## 回滚

删除两个常量/helper/parse 前置检查、App 两处文件大小 guard、对应断言与新 Node 测试、ADR 0039 与文档计数；无存储/接口/数据迁移。
