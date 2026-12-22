# ADR 0009：Phase C-1——可搜索文本 PDF 本机导入 MVP

- 状态：Accepted（本机浏览器内提取 + 现有审核/发布流程；C-2 已补活动级 sourceRefs/本机来源记录/备份，见 ADR 0010；未接 ImportJob API/服务端私有存储/OCR/检索索引）
- 日期：2026-12-21
- 基线：`34640b4`
- 依据：v2.0 架构方案 Phase C 任务 1–7 的首个切片、第 7 章教材导入目标（先做可搜索文本 PDF，再 OCR）

## 背景

此前只有受控 TXT/Markdown 文本导入（`textbookImport.ts`）；Phase C 要求优先支持可搜索文本 PDF，保留页码/章节/来源并走家长审核发布。服务端上传、私有对象存储、ImportJob API 和全文索引尚未搭建；本轮没有云账号/上传基础设施，因此先交付**本机浏览器内文本 PDF 提取 + 页级来源 + 原审核/版本化发布流程**，不夸大为服务端流水线。

## 决策

1. **依赖与运行位置**：新增 `pdfjs-dist@5.4.624`（Apache-2.0；通过 npm 依赖管理，不复制其源码进仓库）；`src/lib/pdfTextImport.ts` 动态 `import('pdfjs-dist')` 与 PDF worker URL，主 bundle 不静态包含 PDF.js；构建产出动态 `pdf` chunk（约 397KB）与 `pdf.worker.min`（约 1.08MB）。PDF 解析在本机浏览器执行，不上传、不发送模型。
2. **文件检查**：仅 `.pdf`；大小 ≤8MB；magic 必须在头部 1024 字节内含 `%PDF-`；页数 ≤80；提取文本 ≤128,000 字符；空文件/非 PDF/过页/过长/带 `/Encrypt` 标记（含空用户密码权限加密）/需要打开密码（PasswordException）/无法恢复的损坏/无可提取文本均拒绝并给出明确错误。**注意**：PDF.js 能自动恢复的轻微 xref 损坏可能仍能提取，需家长审核，不能声称所有损坏都被拒绝。空文本页（扫描/图片/字体无 Unicode 映射）给出 warning（不编造文本）；整份无可提取文本则拒绝，提示当前不支持 OCR/自定义 CMap。
3. **逐页文本重建**：`linesFromPdfTextItems` 纯函数按 `transform[5]` y 坐标自顶向下聚行（tolerance 2.5），同 y 内按 x 排序，合并空白；页间插空行。多栏/复杂排版可能顺序不完美，需家长审核，不能声称版式忠实。
4. **页级来源与 hash**：`PdfImportJob`（内存返回）含 jobId、fileName、fileSize、mimeType、`contentHash`（SHA-256，无 SubtleCrypto 时退回 FNV-1a 并标注）、pageCount、pages（页码/预览前 180 字/charCount/textHash/hasText）、`chunks`（每页一个 `pdf:<hash>:p<n>`，含 lineStart/lineEnd/charStart/charEnd/textHash）、textChars、lineCount、状态/createdAt/warnings/errors。**页间分隔空行不归属任何页（`pageByLine=0`、不并入 chunk）**；`charStart/charEnd` 是 0-based 半开区间；页级 `textHash` 与对应 chunk 的行/字符切片 hash 一致（浏览器用例断言）。**不保存 PDF 原件与完整 page 文本到 job/存储**；提取文本仅在本次面板内存。
5. **审核/发布不改原则**：提取文本进入原 `parseTextbookImport`（受控标题/列表、权限、月龄、课程验证）；家长可读/改/确认权利、预览、导入 rN 并自动递增版本。新增 `### Listen`、`### Live Dialogue`、`### Point`、`### Listen and Point` 作为 ASCII/PDF 友好小节别名，TXT/Markdown 旧格式不变。UI 展示 PDF 任务、内容指纹、页级 chunk 与每页预览；手动编辑提取文本后提示来源按原始行号生成、编辑后可能不对应，以人工审核为准。
6. **诚实范围**：C-1 当时 ImportJob 仅 React 内存状态；C-2（ADR 0010）已补活动级 sourceRefs 与本机导入来源记录/备份，但**仍无**服务端 ImportJob API/上传/私有存储/队列、删除原件、全文检索/向量索引、章节结构自动推断；没有 OCR/EPUB/DOCX。页级来源可见且 C-2 可绑定到活动；原文只在本机内存。
7. **安全**：PDF 作为不可信数据；不执行 PDF 内 JS（`isEvalSupported:false`）、不加载字体（`disableFontFace:true`/`useSystemFonts:false`）；提取文本仍经原解析器的 HTML/控制字符/受控结构检查；错误信息不回显原文或敏感配置。

## 当前边界

- 不是隔离 Worker 服务：PDF.js 自己的 worker 在浏览器后台解析，但编排/校验在主线程；没有服务端隔离 Worker、任务重试/死信/限流/大小配额服务。
- 无服务端 ImportJob API、私有对象存储、上传或删除原件接口；C-1 时 job/提取文本仅内存；C-2 已把导入元数据/定位保存到本机来源记录与备份，但**不保存 PDF 原件、完整文本或页面预览**；编辑中的提取文本刷新仍丢失。
- C-1 当时未保存活动→页码映射；C-2（ADR 0010）已把活动绑定到**页级 chunk**，但仍未保存章节/段落级精确位置；chunk 是页级、行范围是提取文本行号（不是 PDF 页面段落坐标）；多栏/表格/页眉页脚未过滤，可能产生噪音。
- 仓库测试仅覆盖自造 ASCII/Helvetica 样例；未配置自定义 `cMapUrl`：无 ToUnicode 的预定义 CMap 中文 PDF 可能提取为空，提示会说明“可能是扫描页，或字体缺少 Unicode 映射”，不能误判为一定是扫描件；合成 Identity-H+ToUnicode 中文 PDF 仅做外部探针，未纳入仓库回归。扫描 OCR、EPUB/DOCX 未验证；带 `/Encrypt` 或需密码的 PDF 被拒。
- 家长仍必须确认权利；本工具不能确认授权归属。上传文件从不离开浏览器。

## 回滚

移除 `pdfjs-dist` 依赖、`pdfTextImport.ts`、TextbookImportPanel 的 PDF 分支与新增别名即可恢复原 TXT/Markdown 流程；C-1 本身不新增存储键/备份字段/路由/服务端配置，无数据迁移。C-2 新增的 `yaya-textbook-import-jobs-v1`、`Backup.textbookImportJobs` 与活动 `sourceRefs` 见 ADR 0010，回滚 C-2 时需一并处理（旧包/旧备份仍兼容）。

## 验证

- `tests/pdfTextImport.test.mjs` 3 项：行重建（y/x/坏坐标）；前置校验（扩展/空/伪造/过大/hash/summary）；Listen/Point 别名进入受控解析且 fixture 是合法 PDF。
- 浏览器 `pdfImport.spec.ts` 2 项：真实生成 PDF → 提取 2 页/chunks/页码行范围/内容指纹 → 审核预览 1 单元 2 课 2 活动 → 导入 PDF 早晨课 r1；空白扫描 PDF 与伪造 PDF 被拒、不会导入。
- Node 427、Playwright 97、build 主 JS 698KB（+ 动态 PDF chunk 397KB / worker 1.08MB）。独立复核发现并修：加密口径过度概括（现 `/Encrypt` 全拒绝 + 文档收窄）、页间空行归属不一致（空行不归页，page/chunk hash 一致、char 半开区间）、ASCII 别名未在 UI/报错提示、`SECTION_TYPES` 原型链绕过（改 `Object.hasOwn`）、换文件未清权利确认（现重置）、无 Unicode 映射字体误诊措辞；并补 chunk/page hash、char 边界、加密标记、原型链测试。复核无阻断；53 项对抗探针（JS/URI/GoToR/网络外联/大小/页数/字符上限/加密/损坏/HTML）未发现安全阻断。
