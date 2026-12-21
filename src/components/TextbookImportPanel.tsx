import { useMemo, useRef, useState } from 'react';
import { FileText, Upload } from 'lucide-react';
import type { CoursePackage } from '../lib/coursePackage';
import {
  DEFAULT_TEXTBOOK_IMPORT_METADATA,
  MAX_TEXTBOOK_IMPORT_CHARS,
  TEXTBOOK_IMPORT_EXTENSIONS,
  TEXTBOOK_IMPORT_SAMPLE,
  parseTextbookImport,
  type TextbookImportMetadata,
} from '../lib/textbookImport';
import {
  PDF_IMPORT_MAX_BYTES,
  extractPdfTextbook,
  type PdfImportJob,
} from '../lib/pdfTextImport';

const MAX_FILE_BYTES = 512 * 1024;

interface TextbookImportPanelProps {
  onImportTextbook: (packageValue: CoursePackage) => boolean;
}

export function TextbookImportPanel({ onImportTextbook }: TextbookImportPanelProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [meta, setMeta] = useState<TextbookImportMetadata>({ ...DEFAULT_TEXTBOOK_IMPORT_METADATA });
  const [text, setText] = useState('');
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [fileLabel, setFileLabel] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [pdfJob, setPdfJob] = useState<PdfImportJob | null>(null);
  const [pdfEdited, setPdfEdited] = useState(false);
  const [pdfReading, setPdfReading] = useState(false);

  const result = useMemo(() => (text.trim()
    ? parseTextbookImport({ ...meta, rightsConfirmed }, text)
    : null), [meta, rightsConfirmed, text]);
  const firstErrors = result?.errors.slice(0, 6) || [];

  const updateMeta = <Key extends keyof TextbookImportMetadata>(key: Key, value: TextbookImportMetadata[Key]) => {
    setMeta((current) => ({ ...current, [key]: value }));
    setMessage(null);
  };

  const readFile = async (file: File) => {
    setMessage(null);
    setRightsConfirmed(false);
    const lowerName = file.name.toLowerCase();
    const isPdf = lowerName.endsWith('.pdf');
    const isText = TEXTBOOK_IMPORT_EXTENSIONS.some((extension) => lowerName.endsWith(extension));
    if (!isPdf && !isText) {
      setFileLabel('');
      setMessage({ tone: 'error', text: '只支持 .txt/.md/.markdown 纯文本或 .pdf 文本 PDF；EPUB、DOCX、扫描图片 OCR 暂不支持。' });
      return;
    }
    if (isPdf) {
      if (file.size > PDF_IMPORT_MAX_BYTES) {
        setFileLabel('');
        setPdfJob(null);
        setMessage({ tone: 'error', text: `PDF 文件不能超过 ${Math.round(PDF_IMPORT_MAX_BYTES / 1024 / 1024)} MB。` });
        return;
      }
      setPdfReading(true);
      setFileLabel('');
      try {
        const extraction = await extractPdfTextbook({
          fileName: file.name,
          mimeType: file.type,
          bytes: await file.arrayBuffer(),
        });
        setPdfJob(extraction.job);
        setPdfEdited(false);
        if (extraction.job.status !== 'extracted') {
          setText('');
          setMessage({ tone: 'error', text: extraction.errors[0] || 'PDF 没有可导入的文本。' });
          return;
        }
        setText(extraction.text);
        setFileLabel(`${file.name} · ${Math.max(1, Math.round(file.size / 1024))} KB · PDF ${extraction.job.pageCount} 页`);
        setMeta((current) => current.title === DEFAULT_TEXTBOOK_IMPORT_METADATA.title
          ? { ...current, title: file.name.replace(/\.pdf$/i, '').slice(0, 100) || current.title }
          : current);
        setMessage(extraction.job.warnings.length
          ? { tone: 'ok', text: `PDF 提取完成：${extraction.job.pageCount} 页、${extraction.job.chunks.length} 个页级来源块；有 ${extraction.job.warnings.length} 条提示，请在预览前查看。` }
          : { tone: 'ok', text: `PDF 提取完成：${extraction.job.pageCount} 页、${extraction.job.chunks.length} 个页级来源块；尚未上传或保存原件，请继续预览与授权确认。` });
      } catch {
        setPdfJob(null);
        setMessage({ tone: 'error', text: 'PDF 提取失败；文件可能损坏或浏览器不支持 PDF 解析。' });
      } finally {
        setPdfReading(false);
      }
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setFileLabel('');
      setMessage({ tone: 'error', text: '文本文件不能超过 512 KB。' });
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      setPdfJob(null);
      setPdfEdited(false);
      setText(decoded);
      setFileLabel(`${file.name} · ${Math.max(1, Math.round(file.size / 1024))} KB`);
      setMeta((current) => current.title === DEFAULT_TEXTBOOK_IMPORT_METADATA.title
        ? { ...current, title: file.name.replace(/\.(txt|md|markdown)$/i, '').slice(0, 100) || current.title }
        : current);
    } catch {
      setFileLabel('');
      setMessage({ tone: 'error', text: '文件不是有效的 UTF-8 文本，请另存为 UTF-8 后重试。' });
    }
  };

  const importPackage = () => {
    if (!result?.package) return;
    const imported = result.package;
    if (!onImportTextbook(imported)) {
      setMessage({ tone: 'error', text: '导入未完成：可能是课程 ID 或版本号已存在，请调整标题、ID 或把版本号加 1。' });
      return;
    }
    setMessage({ tone: 'ok', text: `已导入《${imported.title}》r${imported.revision} 并切换为当前教材；版本号已自动加 1，修改后可再次导入。` });
    setMeta((current) => ({ ...current, revision: Math.min(100_000, current.revision + 1) }));
    setText('');
    setFileLabel('');
    setPdfJob(null);
    setPdfEdited(false);
    setRightsConfirmed(false);
  };

  return (
    <details className="textbook-import-panel">
      <summary><FileText size={15} />从 TXT / Markdown 导入教材（MVP，含 PDF 文本）</summary>
      <div className="textbook-import-body">
        <p className="book-picker-credit">只解析受控标题和列表；PDF 只支持可搜索的文本 PDF（本机 pdfjs-dist 提取逐页文本），不支持扫描图片 OCR 或缺少 Unicode 映射的字体；正文只作为教材数据，不执行脚本、不上传到云端。支持实时对话与听词点图；小节标题支持 听一听/实时对话/听词点图 及英文别名 Listen/Live Dialogue/Point/Listen and Point。请确认你拥有文本的使用或改编权。</p>
        <div className="textbook-import-actions">
          <button type="button" className="preview-button" onClick={() => { setText(TEXTBOOK_IMPORT_SAMPLE); setMeta((current) => ({ ...current, title: DEFAULT_TEXTBOOK_IMPORT_METADATA.title })); setFileLabel(''); setMessage(null); setPdfJob(null); setPdfEdited(false); }}>填入示例文本</button>
          <button type="button" className="preview-button" onClick={() => fileRef.current?.click()} disabled={pdfReading}><Upload size={14} />{pdfReading ? '正在提取 PDF…' : '读取 TXT / Markdown / PDF 文件'}</button>
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf"
            hidden
            aria-label="选择 TXT、Markdown 或 PDF 教材文件"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void readFile(file);
            }}
          />
        </div>
        {fileLabel && <p className="textbook-import-file">已读取：{fileLabel}</p>}
        {pdfJob && (
          <section className="pdf-import-summary" aria-label="PDF 提取来源">
            <p><strong>PDF 提取任务</strong>：{pdfJob.fileName} · {pdfJob.pageCount} 页 · {pdfJob.textChars} 字符 · {pdfJob.chunks.length} 个页级来源块 · 状态 {pdfJob.status}</p>
            <p className="pdf-import-hash">内容指纹 <code>{pdfJob.contentHash}</code> · 仅本次导入内存，未上传、未保存 PDF 原件</p>
            {pdfJob.errors.length > 0 && <ul className="textbook-import-errors" role="alert">{pdfJob.errors.map((error) => <li key={error}>{error}</li>)}</ul>}
            {pdfJob.warnings.length > 0 && <ul className="textbook-import-warnings">{pdfJob.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
            {pdfEdited && <p className="pdf-import-hash">已手动修改提取文本：下面的页码/chunk 定位仍对应原始 PDF 提取，修改后请以人工审核为准。</p>}
            <details className="pdf-import-sources">
              <summary>查看页级来源（{pdfJob.chunks.length} 个 chunk）</summary>
              <ol>
                {pdfJob.chunks.map((chunk) => (
                  <li key={chunk.chunkId} data-chunk-hash={chunk.textHash}><code>{chunk.chunkId}</code> · 第 {chunk.page} 页 · 行 {chunk.lineStart}–{chunk.lineEnd} · 字符 {chunk.charStart}–{chunk.charEnd}（0 起始、不含末尾）· <code>{chunk.textHash}</code></li>
                ))}
              </ol>
              <ul>
                {pdfJob.pages.map((page) => (
                  <li key={page.pageNumber} data-page-hash={page.textHash}>第 {page.pageNumber} 页 · {page.charCount} 字符 · <code>{page.textHash}</code>{page.hasText ? ` · ${page.preview}` : ' · 无文本（跳过）'}</li>
                ))}
              </ul>
            </details>
          </section>
        )}
        <details className="textbook-import-help">
          <summary>查看文本格式</summary>
          <pre>{TEXTBOOK_IMPORT_SAMPLE}</pre>
          <p>使用 <code># 单元</code>、<code>## 课</code>、<code>### 听一听</code>（或“实时对话”）、<code>### 听词点图</code>；列表每行用 <code>|</code> 分隔。也可直接点“填入示例文本”修改。</p>
        </details>
        <div className="textbook-import-grid">
          <label>教材名称<input type="text" value={meta.title} maxLength={100} onChange={(event) => updateMeta('title', event.target.value)} /></label>
          <label>课程 ID<input type="text" value={meta.id} maxLength={48} onChange={(event) => updateMeta('id', event.target.value)} /></label>
          <label>版本号<input type="number" min={1} max={100000} value={meta.revision} onChange={(event) => updateMeta('revision', Number(event.target.value) || 1)} /></label>
          <label>权利人<input type="text" value={meta.holder} maxLength={120} onChange={(event) => updateMeta('holder', event.target.value)} /></label>
          <label>最小月龄<input type="number" min={23} max={36} value={meta.ageMonths.minMonths} onChange={(event) => updateMeta('ageMonths', { ...meta.ageMonths, minMonths: Number(event.target.value) || 23 })} /></label>
          <label>最大月龄<input type="number" min={23} max={36} value={meta.ageMonths.maxMonths} onChange={(event) => updateMeta('ageMonths', { ...meta.ageMonths, maxMonths: Number(event.target.value) || 36 })} /></label>
          <label className="textbook-import-wide">署名与授权说明<input type="text" value={meta.attribution} maxLength={260} onChange={(event) => updateMeta('attribution', event.target.value)} /></label>
          <label className="textbook-import-wide">来源链接（可选，仅 HTTPS）<input type="url" value={meta.sourceUrl || ''} maxLength={500} placeholder="https://example.com/source" onChange={(event) => updateMeta('sourceUrl', event.target.value)} /></label>
          <label className="textbook-import-wide textbook-import-text">教材正文（最多 {MAX_TEXTBOOK_IMPORT_CHARS} 字符）
            <textarea value={text} rows={12} spellCheck={false} placeholder={'# 我的单元\n## 第一课\n### 听一听\n- Good morning. | 早上好。'} onChange={(event) => { setText(event.target.value); if (pdfJob) setPdfEdited(true); setMessage(null); }} />
          </label>
        </div>
        <label className="textbook-import-consent">
          <input type="checkbox" checked={rightsConfirmed} onChange={(event) => { setRightsConfirmed(event.target.checked); setMessage(null); }} />
          <span>我确认拥有这份文本的使用或改编权，并同意仅在本机保存，不上传到公共教材库。</span>
        </label>
        {firstErrors.length > 0 && (
          <ul className="textbook-import-errors" role="alert">
            {firstErrors.map((error) => <li key={error}>{error}</li>)}
            {result && result.errors.length > firstErrors.length && <li>还有 {result.errors.length - firstErrors.length} 个问题，请先修正上面的内容。</li>}
          </ul>
        )}
        {result?.preview && result.package && (
          <section className="textbook-import-preview" aria-label="教材解析预览">
            <p><strong>解析预览</strong>：{result.stats.units} 个单元 · {result.stats.lessons} 课 · {result.stats.activities} 个活动 · {result.stats.sentences} 句 · {result.stats.wordTargets} 个目标词</p>
            {result.preview.units.map((unit, unitIndex) => (
              <section key={`${unit.title}-${unitIndex}`}>
                <strong>{unit.title}</strong>
                {unit.lessons.map((lesson, lessonIndex) => (
                  <div key={`${lesson.title}-${lessonIndex}`}>
                    <span>{lesson.title}</span>
                    {lesson.activities.map((activity, activityIndex) => (
                      <small key={`${activity.title}-${activityIndex}`}>{activity.type === 'guided_words' ? '听词点图' : '实时对话'} · {activity.title}（{activity.itemCount} 项）</small>
                    ))}
                  </div>
                ))}
              </section>
            ))}
            {result.warnings.length > 0 && <ul className="textbook-import-warnings">{result.warnings.slice(0, 4).map((warning) => <li key={warning}>{warning}</li>)}</ul>}
          </section>
        )}
        {message && <p className={`textbook-import-message ${message.tone}`} role="status">{message.text}</p>}
        <button type="button" className="primary-small-button" disabled={!result?.package} onClick={importPackage}><FileText size={15} />确认并导入为课程包</button>
      </div>
    </details>
  );
}
