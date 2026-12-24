import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createObsidianService } from '../server/obsidianProxy.mjs';

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'yaya-obsidian-proxy-'));
}

function makeEnv(root, overrides = {}) {
  return (name) => ({
    YAYA_OBSIDIAN_V2_ENABLED: '1',
    YAYA_OBSIDIAN_VAULT_PATH: join(root, 'Vault'),
    YAYA_OBSIDIAN_INCLUDE_DIRS: '01-Curriculum,02-Concepts',
    YAYA_OBSIDIAN_DB_PATH: join(root, 'obsidian.sqlite3'),
    YAYA_OBSIDIAN_PYTHON: process.platform === 'win32' ? 'python.exe' : 'python',
    YAYA_OBSIDIAN_INDEX_TIMEOUT_MS: '2000',
    ...overrides,
  }[name]);
}

function createStatusDb(path, vaultPath) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE index_generations (
      generation_id TEXT PRIMARY KEY, created_at TEXT NOT NULL,
      source_count INTEGER NOT NULL, chunk_count INTEGER NOT NULL
    );
    CREATE TABLE sources (source_id TEXT PRIMARY KEY, kind TEXT NOT NULL);
    CREATE TABLE chunks (id INTEGER PRIMARY KEY, generation_id TEXT NOT NULL, source_id TEXT NOT NULL);
    CREATE TABLE obsidian_vaults (
      vault_id TEXT PRIMARY KEY, vault_path TEXT NOT NULL, include_dirs TEXT NOT NULL,
      exclude_dirs TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      last_sync_at TEXT, last_status TEXT NOT NULL, last_error TEXT
    );
    CREATE TABLE obsidian_notes (
      vault_id TEXT NOT NULL, relative_path TEXT NOT NULL, source_id TEXT NOT NULL,
      file_hash TEXT NOT NULL, text_hash TEXT NOT NULL, mtime_ns INTEGER, size INTEGER,
      title TEXT NOT NULL, tags_json TEXT NOT NULL, links_json TEXT NOT NULL,
      status TEXT NOT NULL, indexed_at TEXT NOT NULL, PRIMARY KEY (vault_id, relative_path)
    );
  `);
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('schema_version', '3');
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('active_generation_id', 'gen-obs');
  db.prepare('INSERT INTO index_generations VALUES (?, ?, ?, ?)').run('gen-obs', '2026-12-24T01:02:03.000Z', 2, 4);
  db.prepare('INSERT INTO sources VALUES (?, ?)').run('obsidian:one', 'obsidian');
  db.prepare('INSERT INTO sources VALUES (?, ?)').run('pdf:one', 'pdf');
  db.prepare('INSERT INTO chunks VALUES (?, ?, ?)').run(1, 'gen-obs', 'obsidian:one');
  db.prepare('INSERT INTO chunks VALUES (?, ?, ?)').run(2, 'gen-obs', 'obsidian:one');
  db.prepare('INSERT INTO chunks VALUES (?, ?, ?)').run(3, 'gen-obs', 'pdf:one');
  db.prepare('INSERT INTO chunks VALUES (?, ?, ?)').run(4, 'gen-obs', 'pdf:one');
  db.prepare(`INSERT INTO obsidian_vaults VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('vault-demo', vaultPath, '["01-Curriculum","02-Concepts"]', '["99-Archive"]',
      '2026-12-24T01:00:00.000Z', '2026-12-24T01:02:03.000Z', '2026-12-24T01:02:03.000Z', 'ready', null);
  for (const [index, path] of ['01-Curriculum/apple.md', '01-Curriculum/banana.md'].entries()) {
    db.prepare('INSERT INTO obsidian_notes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('vault-demo', path, `obsidian:${index}`, 'sha256:a', 'sha256:b', 1, 2,
        index ? 'Banana' : 'Apple', '[]', '[]', 'active', '2026-12-24T01:02:03.000Z');
  }
  db.close();
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.killed = true; };
  return child;
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition was not met in time');
}

test('Obsidian status/index stay disabled unless explicitly flagged', () => {
  const root = tempRoot();
  try {
    mkdirSync(join(root, 'Vault', '01-Curriculum'), { recursive: true });
    const service = createObsidianService(makeEnv(root, { YAYA_OBSIDIAN_V2_ENABLED: '0' }), { cwd: root });
    assert.equal(service.status().status, 503);
    assert.equal(service.status().body.error.code, 'obsidian_disabled');
    assert.equal(service.startIndex().status, 503);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Obsidian status reads existing POC tables without exposing local paths', () => {
  const root = tempRoot();
  try {
    const vault = join(root, 'Vault');
    mkdirSync(join(vault, '01-Curriculum'), { recursive: true });
    const dbPath = join(root, 'obsidian.sqlite3');
    createStatusDb(dbPath, vault);
    const service = createObsidianService(makeEnv(root), { cwd: root });
    const result = service.status();
    assert.equal(result.status, 200);
    assert.equal(result.body.configured, true);
    assert.equal(result.body.databaseReady, true);
    assert.equal(result.body.activeGeneration.obsidianChunkCount, 2);
    assert.equal(result.body.activeGeneration.obsidianSourceCount, 1);
    assert.equal(result.body.vaults[0].noteCount, 2);
    assert.equal(result.body.vaults[0].lastStatus, 'ready');
    assert.equal('vaultPath' in result.body.vaults[0], false);
    assert.equal(JSON.stringify(result.body).includes(root.replace(/\\/g, '\\\\')), false);
    assert.equal(JSON.stringify(result.body).includes(vault), false);

    const missingDb = createObsidianService(makeEnv(root, { YAYA_OBSIDIAN_DB_PATH: join(root, 'missing.sqlite3') }), { cwd: root });
    const missing = missingDb.status();
    assert.equal(missing.status, 200);
    assert.equal(missing.body.databaseReady, false);
    assert.equal(missing.body.databaseIssue, 'missing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Obsidian status validates whitelist config and index refuses unconfigured Vaults', () => {
  const root = tempRoot();
  try {
    mkdirSync(join(root, 'Vault', '01-Curriculum'), { recursive: true });
    for (const [overrides, issue] of [
      [{ YAYA_OBSIDIAN_VAULT_PATH: '' }, 'missing_vault'],
      [{ YAYA_OBSIDIAN_VAULT_PATH: join(root, 'Nope') }, 'vault_not_found'],
      [{ YAYA_OBSIDIAN_INCLUDE_DIRS: '../outside' }, 'invalid_include_dirs'],
      [{ YAYA_OBSIDIAN_INCLUDE_DIRS: '/absolute' }, 'invalid_include_dirs'],
      [{ YAYA_OBSIDIAN_EXCLUDE_DIRS: '.' }, 'invalid_exclude_dirs'],
    ]) {
      let spawned = 0;
      const service = createObsidianService(makeEnv(root, overrides), { cwd: root, spawn: () => { spawned += 1; } });
      const status = service.status();
      assert.equal(status.status, 200);
      assert.equal(status.body.configured, false);
      assert.equal(status.body.configIssue, issue);
      assert.equal(service.startIndex().status, 503);
      assert.equal(spawned, 0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('manual index uses the existing CLI without a shell, stays single-flight, and returns only a summary', async () => {
  const root = tempRoot();
  try {
    mkdirSync(join(root, 'Vault', '01-Curriculum'), { recursive: true });
    createStatusDb(join(root, 'obsidian.sqlite3'), join(root, 'Vault'));
    const calls = [];
    let child;
    const service = createObsidianService(makeEnv(root), {
      cwd: root,
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        child = fakeChild();
        return child;
      },
    });
    const started = service.startIndex();
    assert.equal(started.status, 202);
    assert.equal(started.body.started, true);
    assert.equal(started.body.job.state, 'running');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, process.platform === 'win32' ? 'python.exe' : 'python');
    assert.equal(calls[0].options.shell, false);
    assert.deepEqual(calls[0].args.slice(0, 9), [
      '-m', 'rag_poc', 'obsidian',
      '--db', join(root, 'obsidian.sqlite3'),
      '--vault', join(root, 'Vault'),
      '--device', 'auto',
    ]);
    assert.ok(calls[0].args.includes('01-Curriculum'));
    assert.ok(calls[0].args.includes('02-Concepts'));

    const blocked = service.startIndex();
    assert.equal(blocked.status, 202);
    assert.equal(blocked.body.started, false);
    assert.equal(calls.length, 1);

    child.stdout.emit('data', Buffer.from(JSON.stringify({
      vault_id: 'vault-demo',
      vault_path: join(root, 'Vault'),
      active_notes: 2, added: 1, updated: 0, unchanged: 1, removed: 0,
      chunk_count: 3, embedded_chunk_count: 1, reused_vector_count: 2,
      generation_id: 'gen-new', added_notes: ['01-Curriculum/apple.md'],
      updated_notes: [], removed_notes: [], skipped_notes: [{ path: '01-Curriculum/draft.md', reason: 'not_approved' }],
      scan_warnings: [],
    })));
    child.emit('close', 0);
    await waitFor(() => service.status().body.job.state === 'succeeded');
    const job = service.status().body.job;
    assert.equal(job.result.activeNotes, 2);
    assert.equal(job.result.added, 1);
    assert.equal(job.result.reusedVectorCount, 2);
    assert.equal(job.result.skippedCount, 1);
    assert.equal('vault_path' in job.result, false);
    assert.equal(JSON.stringify(job).includes(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('manual index failures are sanitized and do not echo child stderr or local paths', async () => {
  const root = tempRoot();
  try {
    mkdirSync(join(root, 'Vault', '01-Curriculum'), { recursive: true });
    let child;
    const service = createObsidianService(makeEnv(root), {
      cwd: root,
      spawn: () => (child = fakeChild()),
    });
    service.startIndex();
    child.stderr.emit('data', Buffer.from(`failed reading ${join(root, 'Vault')} with duplicate note id`));
    child.emit('close', 1);
    await waitFor(() => service.status().body.job.state === 'failed');
    const failed = service.status().body.job;
    assert.equal(failed.error.error.code, 'duplicate_note_id');
    assert.equal(JSON.stringify(failed).includes(root), false);

    const second = createObsidianService(makeEnv(root), {
      cwd: root,
      spawn: () => (child = fakeChild()),
      now: () => new Date('2026-12-24T01:00:00Z'),
    });
    second.startIndex();
    child.stderr.emit('data', Buffer.from('Traceback: model cache missing /secret/home'));
    child.emit('close', 2);
    await waitFor(() => second.status().body.job.state === 'failed');
    const modelFailed = second.status().body.job;
    assert.equal(modelFailed.error.error.code, 'model_unavailable');
    assert.equal(JSON.stringify(modelFailed).includes('/secret/home'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('manual index timeout kills the local child and fails closed', async () => {
  const root = tempRoot();
  try {
    mkdirSync(join(root, 'Vault', '01-Curriculum'), { recursive: true });
    let child;
    const service = createObsidianService(makeEnv(root, { YAYA_OBSIDIAN_INDEX_TIMEOUT_MS: '15' }), {
      cwd: root,
      spawn: () => (child = fakeChild()),
    });
    service.startIndex();
    await waitFor(() => service.status().body.job.state === 'failed');
    assert.equal(child.killed, true);
    assert.equal(service.status().body.job.error.error.code, 'index_timeout');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
