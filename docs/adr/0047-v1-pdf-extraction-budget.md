# ADR 0047：PDF 提取资源预算（30s 提取预算 / 每页 2 万文本项 / 总字符早停）

- 状态：Accepted（本机 PDF 文本导入的资源/复杂度缓解；**仍不是完整解压炸弹防护**）
- 日期：2026-12-24 早上
- 基线：`c93206c`（用户确认有声音/识物反馈记录；代码 `48bc1a8` run 102）
- 相关：`src/lib/pdfTextImport.ts`、`tests/pdfTextImport.test.mjs`、`tests/pdfImport.spec.ts`

## 背景

V1.0 已知限制中“PDF 压缩炸弹/CPU 防护”仍未处理：现有仅 8MB、80 页、128k 字符（提取后）与 `/Encrypt` 检查；PDF.js 解析/解压仍在浏览器主线程（自带 worker），极端 PDF 可能在提取阶段消耗过多 CPU/内存或让页面长期等待。完全不执行 PDF 解压/解析会失去可搜索文本 PDF 导入能力；本轮先补可验证的资源预算，防止“提取后才发现过长/无上限积累”。

## 决策

- 新增常量与纯函数：
  - `PDF_IMPORT_MAX_DURATION_MS = 30_000`；`pdfDurationLimitExceeded(elapsed, max)`（NaN/Infinity fail-closed）。
  - `PDF_IMPORT_MAX_ITEMS_PER_PAGE = 20_000`；`pdfPageItemLimitExceeded(count, max)`。
  - `pdfCharLimitExceeded(total, max)`（默认 `MAX_TEXTBOOK_IMPORT_CHARS`）。
  - `ExtractPdfOptions` 增加 `maxChars` / `maxItemsPerPage` / `maxDurationMs`（测试/未来配置可覆盖，默认见上）与 `loadDocument`（仅测试/受控嵌入注入 pdf.js 兼容假文档；默认走真实 pdfjs-dist + worker）。
- `extractPdfTextbook`：
  - 从开始提取计时；`getDocument().promise`、`pdf.getPage`、`page.getTextContent` 都用 `Promise.race` 套剩余时间预算；超时 → reject `PDF_TIMEOUT` → 统一 `fail('PDF 提取超时（超过 30000 毫秒）…')` 并尝试 `destroy`。页循环结束、拼装/chunk 构建前**再检查一次总耗时**，避免最后一页处理后超时仍成功返回；`pdfjs-dist`/worker 动态 import、`destroy` 与 chunk 构建本身不保证严格 30s 截止（`destroy` 是尽力清理）。
  - 每页在映射文本行前检查 `content.items.length > 20000` → `fail`（不把海量文本项继续 join/分组）。
  - 每页提取后累加总字符，>128k 立即 `fail`（不再等全部页提取完才检查）；保留原有最终字符上限检查与失败文案（可用覆盖值）。
  - 原有页数/大小/加密/魔数/错误映射与“不上传 PDF 原件”边界不变；超时/超限返回 `status:'rejected'`，不写导入 job。
- 测试：`pdfTextImport.test` **+2**：① 常量与三组边界/NaN/Infinity fail-closed；② 注入假文档走**真实提取路径**——正常 2 页输出与原结果、字符早停不读后续页、每页 items 超限不 join、`getTextContent` 悬挂 25ms 触发超时不 hang 且 `destroy`、`loadDocument` 悬挂触发超时；均 fail 且不创建 job。Node **513 pass**；`pdfImport.spec` 的 2 个真实样例 PDF 浏览器流程仍通过（正常提取/导入不受影响）；build **763.40KB**（`index-Ci_bmHG5.js` 763,399B）。全量 UI 149 为上一轮/CI 将跑。
- 文档：known/blockers 从“PDF 主线程解析无压缩炸弹防护”细化为“已加提取资源预算；**仍非完整解压炸弹/恶意文件防护**（PDF.js 解压仍在浏览器 worker、未做恶意文件红队/服务端隔离）”。

## 边界（不夸大）

- 这**不是完整 PDF 压缩炸弹防护**：PDF.js 在解析/解压阶段仍可能消耗资源，30s 预算在 `getDocument().promise` 阶段超时后只能拒绝返回并尝试 destroy，不能保证立即回收 worker 内全部内存；深层对象/大图/字体炸弹未做专门检测。
- 30s 是**本机体验预算**，覆盖 getDocument/getPage/getTextContent 与循环后检查，不是严格整段 HTTP/解析截止，也不是服务端资源配额；无服务端上传/隔离 Worker/队列；无恶意文件红队/病毒扫描。
- `maxItemsPerPage=20000` 是启发式阈值；正常教材页远低于；极端密集文本会直接拒绝，可能误伤；可调但未暴露 UI/环境变量。
- 真实设备 PDF 导入体验、超大 PDF 卡顿、主线程/worker 资源实测未做；真实设备/HTTPS/平台限流/法务仍未验收；V1.0 仍未通过正式发布门禁。
- 不改课程包/备份 64 层 JSON 防护、8MB/80 页既有上限；无接口/存储迁移。

- 独立复核：verifier35 指出只测阈值未覆盖实际提取、30s 未覆盖循环后/清理、计数残留；已加 `loadDocument` 假文档真实路径测试、循环后总耗时检查、ADR 边界澄清与全当前文案同步；终核“可提交（无阻断）”。代码 `d07eac9`/`732a536` / CI run 106/107 success（全量 149）；文档 `053d093`。

## 回滚

删除新增常量/helper/预算包装与测试、恢复原提取循环即可；无存储/接口迁移。
