import { randomBytes } from 'node:crypto';
import { open, mkdir, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export { recordingKey, snapshotKey } from './storageKeys.mjs';

const KEY_PATTERN = /^[A-Za-z0-9._/-]+$/;

function invalidKey() {
  throw new Error('存储键不合法。');
}

function insideRoot(root, target) {
  const rest = relative(root, target);
  return rest === '' || (!rest.startsWith(`..${sep}`) && rest !== '..' && !isAbsolute(rest));
}

function parseKey(key, allowEmpty = false) {
  if (typeof key !== 'string' || key.length > 512 || (!key && !allowEmpty) || (key && !KEY_PATTERN.test(key))) invalidKey();
  if (key && key.split('/').some((part) => !part || part === '.' || part === '..')) invalidKey();
  return key;
}

async function bytesOf(value) {
  if (typeof value === 'string') return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof Blob !== 'undefined' && value instanceof Blob) return Buffer.from(await value.arrayBuffer());
  throw new Error('存储内容格式不正确。');
}

// 接口保持简单，未来如需其他后端，可在同一契约下扩展；本任务不实现 OSS。
export class LocalDisk {
  constructor(rootDirectory) {
    this.root = resolve(rootDirectory || process.env.DATA_DIR || './data');
    this.realRoot = null;
    this.locks = new Map();
  }

  pathFor(key, allowEmpty = false) {
    const normalized = parseKey(key, allowEmpty);
    const target = resolve(this.root, normalized || '.');
    if (!insideRoot(this.root, target) || (!allowEmpty && target === this.root)) invalidKey();
    return target;
  }

  async prepareRoot() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    this.realRoot ??= await realpath(this.root);
    return this.realRoot;
  }

  async exclusive(key, operation) {
    const previous = this.locks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((done) => { release = done; });
    this.locks.set(key, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.locks.get(key) === current) this.locks.delete(key);
    }
  }

  async existingPath(key) {
    const root = await this.prepareRoot();
    const target = this.pathFor(key);
    const canonical = await realpath(target);
    if (!insideRoot(root, canonical)) invalidKey();
    return canonical;
  }

  async put(key, value) {
    return this.exclusive(key, () => this.putUnlocked(key, value));
  }

  async putUnlocked(key, value) {
    const root = await this.prepareRoot();
    const target = this.pathFor(key);
    const parent = dirname(target);
    let ancestor = parent;
    let canonicalAncestor;
    for (;;) {
      try {
        canonicalAncestor = await realpath(ancestor);
        break;
      } catch (error) {
        if (error?.code !== 'ENOENT' || dirname(ancestor) === ancestor) throw error;
        ancestor = dirname(ancestor);
      }
    }
    if (!insideRoot(root, canonicalAncestor)) invalidKey();
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const canonicalParent = await realpath(parent);
    if (!insideRoot(root, canonicalParent)) invalidKey();
    const body = await bytesOf(value);
    const temporary = resolve(canonicalParent, `.yaya-write-${process.pid}-${randomBytes(8).toString('hex')}.tmp`);
    let handle;
    try {
      handle = await open(temporary, 'wx', 0o600);
      await handle.writeFile(body);
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(temporary, target);
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async get(key) {
    return this.exclusive(key, () => this.getUnlocked(key));
  }

  async getUnlocked(key) {
    try {
      const target = await this.existingPath(key);
      const details = await stat(target);
      return details.isFile() ? await readFile(target) : null;
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async list(prefix = '') {
    const root = await this.prepareRoot();
    const target = this.pathFor(prefix, true);
    let canonical;
    try {
      canonical = await realpath(target);
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    if (!insideRoot(root, canonical)) invalidKey();
    const entries = [];
    const walk = async (directory, parentKey) => {
      const children = await readdir(directory, { withFileTypes: true });
      for (const child of children) {
        const absolute = resolve(directory, child.name);
        const key = parentKey ? `${parentKey}/${child.name}` : child.name;
        if (child.isSymbolicLink() || /^\.yaya-write-\d+-[a-f0-9]{16}\.tmp$/.test(child.name)) continue;
        if (child.isDirectory()) await walk(absolute, key);
        else if (child.isFile()) {
          const details = await stat(absolute);
          entries.push({ key, size: details.size, modifiedAt: details.mtime.toISOString() });
        }
      }
    };
    const details = await stat(canonical);
    if (details.isFile()) {
      const key = relative(this.root, canonical).split(sep).join('/');
      entries.push({ key, size: details.size, modifiedAt: details.mtime.toISOString() });
    } else if (details.isDirectory()) {
      await walk(canonical, prefix);
    }
    return entries.sort((a, b) => a.key.localeCompare(b.key));
  }

  async delete(key) {
    return this.exclusive(key, () => this.deleteUnlocked(key));
  }

  async deleteUnlocked(key) {
    try {
      const target = await this.existingPath(key);
      const details = await stat(target);
      if (!details.isFile()) return false;
      await rm(target);
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      throw error;
    }
  }

  async exists(key) {
    return this.exclusive(key, async () => {
      try {
        await this.existingPath(key);
        return true;
      } catch (error) {
        if (error?.code === 'ENOENT') return false;
        throw error;
      }
    });
  }

  async sizeOf(key = '') {
    const entries = await this.list(key);
    return entries.reduce((total, entry) => total + entry.size, 0);
  }
}
