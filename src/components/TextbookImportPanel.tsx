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
    if (!TEXTBOOK_IMPORT_EXTENSIONS.some((extension) => file.name.toLowerCase().endsWith(extension))) {
      setFileLabel('');
      setMessage({ tone: 'error', text: '只支持 .txt、.md 或 .markdown 纯文本文件；PDF、EPUB、DOCX、图片 OCR 暂不支持。' });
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
    setRightsConfirmed(false);
  };

  return (
    <details className="textbook-import-panel">
      <summary><FileText size={15} />从 TXT / Markdown 导入教材（MVP）</summary>
      <div className="textbook-import-body">
        <p className="book-picker-credit">只解析受控标题和列表，正文只作为教材数据，不执行脚本、不发送到模型或云端。支持实时对话与听词点图；不支持 PDF/OCR、任意图片或音频。请确认你拥有文本的使用或改编权。</p>
        <div className="textbook-import-actions">
          <button type="button" className="preview-button" onClick={() => { setText(TEXTBOOK_IMPORT_SAMPLE); setMeta((current) => ({ ...current, title: DEFAULT_TEXTBOOK_IMPORT_METADATA.title })); setFileLabel(''); setMessage(null); }}>填入示例文本</button>
          <button type="button" className="preview-button" onClick={() => fileRef.current?.click()}><Upload size={14} />读取 TXT / Markdown 文件</button>
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.md,.markdown,text/plain,text/markdown"
            hidden
            aria-label="选择 TXT 或 Markdown 教材文件"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void readFile(file);
            }}
          />
        </div>
        {fileLabel && <p className="textbook-import-file">已读取：{fileLabel}</p>}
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
            <textarea value={text} rows={12} spellCheck={false} placeholder={'# 我的单元\n## 第一课\n### 听一听\n- Good morning. | 早上好。'} onChange={(event) => { setText(event.target.value); setMessage(null); }} />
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
