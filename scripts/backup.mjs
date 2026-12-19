import { stat } from 'node:fs/promises';
import { parse, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LocalDisk } from '../functions/storage.mjs';

function contains(parent, child) {
  const rest = relative(parent, child);
  return rest === '' || (!rest.startsWith(`..${sep}`) && rest !== '..' && !parse(rest).root);
}

export async function assertSeparateDisk(source, destination) {
  await source.prepareRoot();
  await destination.prepareRoot();
  const sourceRoot = resolve(source.root);
  const destinationRoot = resolve(destination.root);
  if (contains(sourceRoot, destinationRoot) || contains(destinationRoot, sourceRoot)) {
    throw new Error('备份目录不能位于数据目录内或包含数据目录。');
  }
  if (process.platform === 'win32') {
    if (parse(sourceRoot).root.toLowerCase() === parse(destinationRoot).root.toLowerCase()) {
      throw new Error('备份必须写入另一块磁盘或移动硬盘，请使用不同的盘符。');
    }
    return;
  }
  const [sourceStats, destinationStats] = await Promise.all([stat(sourceRoot), stat(destinationRoot)]);
  if (sourceStats.dev === destinationStats.dev) throw new Error('备份必须写入另一块磁盘或移动硬盘。');
}

export async function copyIncremental(source, destination, now = new Date()) {
  const sourceEntries = await source.list('');
  const files = [];
  let copied = 0;
  let skipped = 0;
  for (const entry of sourceEntries) {
    const body = await source.get(entry.key);
    if (!body) continue;
    const existing = await destination.get(entry.key);
    const unchanged = existing?.equals(body) === true;
    if (unchanged) skipped += 1;
    else {
      await destination.put(entry.key, body);
      copied += 1;
    }
    files.push({ key: entry.key, size: body.byteLength, modifiedAt: entry.modifiedAt, status: unchanged ? 'unchanged' : 'copied' });
  }
  const manifest = {
    createdAt: now.toISOString(),
    copied,
    skipped,
    totalBytes: files.reduce((total, file) => total + file.size, 0),
    files,
  };
  const manifestKey = `manifests/${now.toISOString().replace(/[:.]/g, '-')}-${process.pid}.json`;
  await destination.put(manifestKey, JSON.stringify(manifest, null, 2));
  return { manifestKey, manifest };
}

async function main() {
  const destinationArgument = process.argv[2]?.trim();
  if (!destinationArgument) throw new Error('请提供另一块磁盘上的备份目录作为第一个参数。');
  const source = new LocalDisk(process.env.DATA_DIR || './data');
  const destination = new LocalDisk(resolve(destinationArgument));
  await assertSeparateDisk(source, destination);
  const result = await copyIncremental(source, destination);
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`备份失败：${error instanceof Error ? error.message : '未知错误'}`);
    process.exitCode = 1;
  });
}
