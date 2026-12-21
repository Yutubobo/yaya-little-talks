/**
 * 测试用最小文本 PDF 生成器（非生产代码）：
 * 每页 Helvetica 12pt 逐行 Tj，可被 pdfjs-dist 做真实文本提取；只支持 ASCII 行。
 * 用于 PDF 导入 MVP 的浏览器验收与 Node 纯函数测试。
 */
export function buildTextPdf(pages: string[][]): Buffer {
  const escapePdfString = (value: string) => String(value)
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
  const pageCount = pages.length;
  const fontObjectId = 3 + pageCount * 2;
  const objects: string[] = [];
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${pages.map((_, index) => `${3 + index * 2} 0 R`).join(' ')}] /Count ${pageCount} >>`);
  pages.forEach((lines, pageIndex) => {
    const pageObjectId = 3 + pageIndex * 2;
    const contentObjectId = pageObjectId + 1;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjectId} 0 R >> >> /Contents ${contentObjectId} 0 R >>`);
    const streamLines = ['BT', '/F1 12 Tf', '72 740 Td'];
    lines.forEach((line, lineIndex) => {
      const y = 740 - lineIndex * 20;
      streamLines.push(`1 0 0 1 72 ${y} Tm`);
      streamLines.push(`(${escapePdfString(line)}) Tj`);
    });
    streamLines.push('ET');
    const content = streamLines.join('\n');
    objects.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

  const chunks = ['%PDF-1.4\n'];
  const offsets: number[] = [];
  let cursor = Buffer.byteLength(chunks[0], 'latin1');
  objects.forEach((body, index) => {
    offsets.push(cursor);
    const chunk = `${index + 1} 0 obj\n${body}\nendobj\n`;
    chunks.push(chunk);
    cursor += Buffer.byteLength(chunk, 'latin1');
  });
  const xrefOffset = cursor;
  chunks.push([
    'xref',
    `0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n `),
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF',
    '',
  ].join('\n'));
  return Buffer.from(chunks.join(''), 'latin1');
}

export const PDF_TEXTBOOK_SAMPLE_PAGES = [
  [
    '# Morning Routine',
    '## Wake Up',
    '### Listen',
    '- Good morning. | Good morning.',
    '- Time to wake up. | Time to wake up.',
  ],
  [
    '## Breakfast',
    '### Point',
    '- milk | More milk. | More milk.',
    '- water | More water. | More water.',
    '- mouth | Open wide. | Open wide.',
  ],
];
