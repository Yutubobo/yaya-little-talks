import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalDisk, recordingKey, snapshotKey } from '../functions/storage.mjs';
import { assertSeparateDisk, copyIncremental } from '../scripts/backup.mjs';

test('incremental backup copies changes, skips identical content and writes a manifest', async (context) => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'yaya-backup-source-'));
  const destinationRoot = await mkdtemp(join(tmpdir(), 'yaya-backup-destination-'));
  context.after(async () => {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destinationRoot, { recursive: true, force: true });
  });
  const source = new LocalDisk(sourceRoot);
  const destination = new LocalDisk(destinationRoot);
  const clip = recordingKey('2026-12-19', 'session', 'clip.webm');
  await source.put(clip, 'first');
  await source.put(snapshotKey('2026-12-19'), '{"sessions":1}');
  const first = await copyIncremental(source, destination, new Date('2026-12-19T01:00:00.000Z'));
  assert.equal(first.manifest.copied, 2);
  assert.equal(first.manifest.skipped, 0);
  assert.equal((await destination.get(clip)).toString(), 'first');
  assert.deepEqual(JSON.parse((await destination.get(first.manifestKey)).toString()).files.map((file) => file.key), [clip, 'snapshots/2026-12-19.json']);

  await source.put(clip, 'second');
  const second = await copyIncremental(source, destination, new Date('2026-12-20T01:00:00.000Z'));
  assert.equal(second.manifest.copied, 1);
  assert.equal(second.manifest.skipped, 1);
  assert.equal((await destination.get(clip)).toString(), 'second');
  assert.equal(second.manifest.files.find((file) => file.key === clip)?.status, 'copied');
  assert.equal(second.manifest.files.find((file) => file.key.startsWith('snapshots/'))?.status, 'unchanged');
  assert.equal(JSON.stringify(second.manifest).includes(sourceRoot), false);
});

test('backup refuses the same disk or a destination nested inside data', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'yaya-backup-same-disk-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = new LocalDisk(join(root, 'data'));
  const otherDirectory = new LocalDisk(join(root, 'backup'));
  await assert.rejects(assertSeparateDisk(source, otherDirectory), /另一块磁盘/);
  await assert.rejects(assertSeparateDisk(source, new LocalDisk(join(root, 'data', 'backup'))), /不能位于数据目录内/);
});
