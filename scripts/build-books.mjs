// 构建时校验 content/books/manifest.json：只把合规的页写进 src/lib/books.generated.json，并报警被剔除的书和页。
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = join(root, 'content/books/manifest.json');
const generatedPath = join(root, 'src/lib/books.generated.json');

// books.ts 会静态导入生成文件，所以要先保证文件存在再动态导入校验函数。
if (!existsSync(generatedPath)) writeFileSync(generatedPath, '{\n  "books": []\n}\n');
const { validateBookManifest, MAX_BOOK_IMAGE_BYTES } = await import('../src/lib/books.ts');

let raw = { books: [] };
if (existsSync(sourcePath)) {
  raw = JSON.parse(readFileSync(sourcePath, 'utf8'));
} else {
  console.warn('绘本清单：没有找到 content/books/manifest.json，绘本模式将没有可用的书。');
}

const result = validateBookManifest(raw, {
  imageExists: (image) => {
    const file = join(root, 'public', image);
    if (!existsSync(file)) return false;
    const { size } = statSync(file);
    if (size > MAX_BOOK_IMAGE_BYTES) {
      console.warn(`绘本清单：图片 ${image} 有 ${size} 字节，超过 ${MAX_BOOK_IMAGE_BYTES} 字节上限。`);
      return false;
    }
    return true;
  },
});

for (const warning of result.warnings) console.warn(`绘本清单：${warning}`);
writeFileSync(generatedPath, `${JSON.stringify({ books: result.books }, null, 2)}\n`);
const pageCount = result.books.reduce((total, book) => total + book.pages.length, 0);
console.log(`绘本清单：${result.books.length} 本书、${pageCount} 页可用。`);
