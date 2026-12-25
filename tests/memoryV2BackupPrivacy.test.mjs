import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createMemoryHandlers, createMemoryService } from '../server/memoryService.mjs';
import {
  MEMORY_V2_BACKUP_FORMAT,
  MEMORY_V2_BACKUP_FORMAT_VERSION,
  MEMORY_V2_MAX_BACKUP_BYTES,
} from '../shared/memoryV2.ts';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'yaya-memory-backup-'));
  let sequence = 0;
  const clock = { current: Date.parse('2026-12-25T05:00:00.000Z') };
  const services = [];
  const now = () => new Date(clock.current);
  const open = (overrides = {}) => {
    sequence += 1;
    const dbPath = join(root, `memory-${sequence}.sqlite3`);
    const service = createMemoryService((name) => ({
      YAYA_MEMORY_V2_ENABLED: '1',
      YAYA_MEMORY_DB_PATH: dbPath,
      ...overrides,
    }[name]), { cwd: root, now });
    services.push(service);
    return { service, dbPath };
  };
  t.after(() => {
    for (const service of services) service.close?.();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, open, now, advance(ms = 1000) { clock.current += ms; } };
}

function submit(service, learnerId, candidate) {
  return service.submitCandidates({
    learnerId,
    candidates: [{
      confidence: 0.85,
      importance: 0.6,
      structuredData: { notMastery: true, synthetic: true },
      ...candidate,
    }],
  });
}

function addConfirmed(service, learnerId, candidate) {
  const created = submit(service, learnerId, candidate);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.counts.created, 1, JSON.stringify(created.body));
  const id = created.body.outcomes[0].memoryId;
  const confirmed = service.update({ learnerId, id, status: 'confirmed' });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return id;
}

function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return 'null';
}

function sealBackup(backup) {
  backup.counts = {
    memories: backup.data.memories.length,
    versions: backup.data.versions.length,
    links: backup.data.links.length,
    accessEvents: backup.data.accessEvents.length,
  };
  backup.integrity = {
    algorithm: 'sha256',
    digest: createHash('sha256').update(canonicalJson(backup.data), 'utf8').digest('hex'),
  };
  return backup;
}

function scanRawFiles(dbPath, needle) {
  const base = dbPath.replace(/\.sqlite3$/, '');
  const candidates = [`${base}.sqlite3`, `${base}.sqlite3-wal`, `${base}.sqlite3-shm`];
  const present = candidates.filter((path) => existsSync(path) && readFileSync(path).includes(Buffer.from(needle, 'utf8')));
  return present;
}

test('memory export and import are disabled by default and never create the database', () => {
  const harness = setup(test);
  const { service, dbPath } = harness.open({ YAYA_MEMORY_V2_ENABLED: '0' });
  const enabled = harness.open();
  const emptyBackup = enabled.service.exportBackup({ learnerId: 'local-learner' }).body;
  const exported = service.exportBackup({ learnerId: 'local-learner' });
  assert.equal(exported.status, 503);
  assert.equal(exported.body.error.code, 'memory_disabled');
  const imported = service.importBackup({ learnerId: 'local-learner', mode: 'replace', backup: emptyBackup });
  assert.equal(imported.status, 503);
  assert.equal(imported.body.error.code, 'memory_disabled');
  assert.equal(existsSync(dbPath), false);
});

test('per-learner export round-trips full state and replace-restore is isolated and transactional', () => {
  const harness = setup(test);
  const alpha = 'learner-alpha';
  const beta = 'learner-beta';
  const { service, dbPath } = harness.open();

  const older = addConfirmed(service, alpha, {
    type: 'profile',
    content: 'alpha 喜欢短时学习。',
    topicKey: 'profile:duration',
    sourceEvidenceIds: ['evt-alpha-profile-1'],
  });
  const winnerCandidate = submit(service, alpha, {
    type: 'profile',
    content: 'alpha 喜欢长时间学习。',
    topicKey: 'profile:duration',
    sourceEvidenceIds: ['evt-alpha-profile-2'],
  });
  const newer = winnerCandidate.body.outcomes[0].memoryId;
  const resolved = service.update({ learnerId: alpha, id: newer, status: 'confirmed', resolveConflict: true });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  const semantic = addConfirmed(service, alpha, {
    type: 'semantic',
    content: 'alpha 认识 apple。',
    structuredData: { conceptId: 'word:apple', notMastery: true },
    sourceEvidenceIds: ['evt-alpha-apple-1', 'evt-alpha-apple-2'],
  });
  const candidate = submit(service, alpha, {
    type: 'episodic',
    content: 'alpha 待确认的一次学习事件。',
  }).body.outcomes[0].memoryId;
  const procedural = addConfirmed(service, alpha, {
    type: 'procedural',
    content: 'alpha 的教学策略候选已完成家长确认。',
    sourceEvidenceIds: ['evt-alpha-strategy-1'],
  });
  const betaId = addConfirmed(service, beta, {
    type: 'profile',
    content: 'beta 私有偏好不应出现在 alpha 的导出中。',
    sourceEvidenceIds: ['evt-beta-private'],
  });
  assert.equal(service.setSettings({ learnerId: alpha, disabledTypes: ['procedural'] }).status, 200);
  const recalledAlpha = service.recall({ learnerId: alpha, query: 'apple', sessionId: 'session-alpha' });
  assert.equal(recalledAlpha.status, 200);
  assert.equal(recalledAlpha.body.items[0].id, semantic);
  assert.equal(service.recall({ learnerId: beta, query: 'beta 私有偏好', sessionId: 'session-beta' }).body.count, 1);
  harness.advance();

  const exported = service.exportBackup({ learnerId: alpha });
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const backup = exported.body;
  assert.equal(backup.format, MEMORY_V2_BACKUP_FORMAT);
  assert.equal(backup.formatVersion, MEMORY_V2_BACKUP_FORMAT_VERSION);
  assert.equal(backup.data.learnerId, alpha);
  assert.match(backup.integrity.digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(backup.data.settings.disabledTypes, ['procedural']);
  assert.equal(backup.data.memories.length, 5);
  assert.equal(backup.data.memories.some((item) => item.status === 'candidate' && item.id === candidate), true);
  assert.equal(backup.data.memories.some((item) => item.status === 'superseded' && item.id === older), true);
  assert.equal(backup.data.memories.some((item) => item.status === 'confirmed' && item.id === procedural), true);
  assert.ok(backup.data.versions.length > backup.data.memories.length);
  assert.equal(backup.data.links.some((link) => link.memoryId === newer && link.refType === 'memory' && link.refId === older), true);
  assert.equal(backup.data.accessEvents.length >= 1, true);
  assert.equal(backup.data.accessEvents.every((event) => /^[a-f0-9]{64}$/.test(event.queryDigest)), true);
  assert.equal(JSON.stringify(backup).includes('beta 私有偏好'), false);
  assert.equal(JSON.stringify(backup).includes(dbPath), false);
  assert.equal(JSON.stringify(backup).includes(harness.root), false);

  const originalSummary = service.summary({ learnerId: alpha }).body;
  const originalDetail = service.get({ learnerId: alpha, id: newer }).body;
  const originalOlder = service.get({ learnerId: alpha, id: older }).body;

  const restore = harness.open();
  addConfirmed(restore.service, alpha, { type: 'semantic', content: 'restore 中将会被替换的旧记忆。' });
  addConfirmed(restore.service, beta, { type: 'profile', content: 'restore 中另一位学习者的记忆应当保留。' });
  const imported = restore.service.importBackup({ learnerId: alpha, mode: 'replace', backup });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.imported, true);
  assert.equal(imported.body.mode, 'replace');
  assert.equal(imported.body.privacyCompaction.vacuumed, true);
  assert.deepEqual(imported.body.counts, {
    memories: backup.data.memories.length,
    versions: backup.data.versions.length,
    links: backup.data.links.length,
    accessEvents: backup.data.accessEvents.length,
    settingsRestored: true,
  });
  const restoredSummary = restore.service.summary({ learnerId: alpha }).body;
  assert.equal(restoredSummary.total, originalSummary.total);
  assert.equal(restoredSummary.active, originalSummary.active);
  assert.equal(restoredSummary.candidates, originalSummary.candidates);
  assert.equal(restoredSummary.confirmed, originalSummary.confirmed);
  assert.equal(restoredSummary.superseded, originalSummary.superseded);
  assert.deepEqual(restoredSummary.disabledTypes, ['procedural']);
  assert.deepEqual(restore.service.get({ learnerId: alpha, id: newer }).body, originalDetail);
  assert.deepEqual(restore.service.get({ learnerId: alpha, id: older }).body, originalOlder);
  const restoredCandidate = restore.service.get({ learnerId: alpha, id: candidate }).body;
  assert.equal(restoredCandidate.item.status, 'candidate');
  const rawRestored = new DatabaseSync(restore.dbPath, { readOnly: true });
  try {
    assert.equal(Number(rawRestored.prepare('SELECT COUNT(*) AS count FROM memory_access_events WHERE learner_id = ?').get(alpha).count), backup.data.accessEvents.length);
    assert.equal(Number(rawRestored.prepare('SELECT COUNT(*) AS count FROM learner_memories WHERE learner_id = ?').get(beta).count), 1);
    assert.equal(Number(rawRestored.prepare('SELECT COUNT(*) AS count FROM learner_memories WHERE learner_id = ? AND content = ?').get(alpha, 'restore 中将会被替换的旧记忆。').count), 0);
  } finally {
    rawRestored.close();
  }
  assert.deepEqual(scanRawFiles(restore.dbPath, 'restore 中将会被替换的旧记忆。'), []);
  assert.equal(restore.service.recall({ learnerId: alpha, query: 'apple' }).body.items[0].id, semantic);
  assert.equal(restore.service.recall({ learnerId: alpha, query: '待确认' }).body.reason, 'no_match');
  assert.equal(restore.service.recall({ learnerId: alpha, query: '长时间学习' }).body.items[0].id, newer);
  assert.equal(restore.service.recall({ learnerId: alpha, query: '短时学习' }).body.items.some((item) => item.id === older), false);
  assert.equal(restore.service.recall({ learnerId: alpha, query: '教学策略候选' }).body.reason, 'no_match');
  assert.equal(restore.service.recall({ learnerId: beta, query: '另一位学习者' }).body.count, 1);
  assert.equal(restore.service.recall({ learnerId: beta, query: 'beta 私有偏好' }).body.reason, 'no_match');
  assert.equal(restore.service.recall({ learnerId: alpha, query: 'apple', sessionId: 'session-new' }).body.items[0].id, semantic);
  assert.ok(service.get({ learnerId: beta, id: betaId }).status === 200);
});

test('tampered, mismatched, oversized and structurally invalid backups fail closed without touching existing data', () => {
  const harness = setup(test);
  const alpha = 'learner-alpha';
  const { service } = harness.open();
  const existingId = addConfirmed(service, alpha, {
    type: 'semantic',
    content: '原始安全记忆必须保持不变。',
    sourceEvidenceIds: ['evt-original-safe'],
  });
  const exported = service.exportBackup({ learnerId: alpha });
  assert.equal(exported.status, 200);
  const original = exported.body;
  const before = service.get({ learnerId: alpha, id: existingId }).body;
  const beforeSummary = service.summary({ learnerId: alpha }).body;

  const scenarios = [
    {
      name: 'tampered content keeps old checksum',
      mutate: (backup) => { backup.data.memories[0].content = '篡改后的内容。'; backup.data.memories[0].normalizedContent = '篡改后的内容。'; },
      detail: 'backup_checksum_mismatch',
    },
    {
      name: 'wrong learner',
      mutate: (backup) => { backup.data.learnerId = 'other-learner'; sealBackup(backup); },
      detail: 'learner_mismatch',
    },
    {
      name: 'unsupported format version',
      mutate: (backup) => { backup.formatVersion = 99; },
      detail: 'formatVersion_unsupported',
    },
    {
      name: 'unsupported schema version',
      mutate: (backup) => { backup.schemaVersion = '99'; },
      detail: 'schemaVersion_unsupported',
    },
    {
      name: 'unsupported policy version',
      mutate: (backup) => { backup.policyVersion = 'different-policy'; },
      detail: 'policyVersion_unsupported',
    },
    {
      name: 'non-replace mode',
      mutate: () => {},
      requestMode: 'merge',
      detail: 'mode_must_be_replace',
    },
    {
      name: 'unknown record field',
      mutate: (backup) => { backup.data.memories[0].transcript = 'raw child speech'; sealBackup(backup); },
      detail: 'field_not_allowed',
    },
    {
      name: 'transcript-shaped structured field',
      mutate: (backup) => { backup.data.memories[0].structuredData = { transcript: 'raw child speech' }; sealBackup(backup); },
      detail: 'structuredData_invalid',
    },
    {
      name: 'missing version history',
      mutate: (backup) => { backup.data.versions = backup.data.versions.filter((item) => item.memoryId !== backup.data.memories[0].id); sealBackup(backup); },
      detail: 'memory_version_history_missing',
    },
    {
      name: 'bad memory cross-reference in link',
      mutate: (backup) => {
        backup.data.links.push({ memoryId: backup.data.memories[0].id, refType: 'memory', refId: 'mem_00000000-0000-4000-8000-000000000000', createdAt: backup.exportedAt });
        sealBackup(backup);
      },
      detail: 'refId_invalid',
    },
    {
      name: 'duplicate memory id',
      mutate: (backup) => {
        backup.data.memories.push(structuredClone(backup.data.memories[0]));
        sealBackup(backup);
      },
      detail: 'id_duplicate',
    },
  ];

  for (const scenario of scenarios) {
    const bad = structuredClone(original);
    scenario.mutate(bad);
    const result = service.importBackup({ learnerId: alpha, mode: scenario.requestMode || 'replace', backup: bad });
    assert.equal(result.status, 400, `${scenario.name}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.error.code, 'backup_invalid', scenario.name);
    assert.ok(result.body.error.details.some((item) => item.includes(scenario.detail)), `${scenario.name}: ${JSON.stringify(result.body.error.details)}`);
    assert.equal(JSON.stringify(result.body).includes('原始安全记忆'), false);
    assert.deepEqual(service.get({ learnerId: alpha, id: existingId }).body, before, `${scenario.name} must not change data`);
    assert.deepEqual(service.summary({ learnerId: alpha }).body, beforeSummary, `${scenario.name} must not change counts`);
  }

  const oversized = service.importBackup({
    learnerId: alpha,
    mode: 'replace',
    backup: { junk: 'x'.repeat(MEMORY_V2_MAX_BACKUP_BYTES + 10) },
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.error.code, 'backup_too_large');
  assert.deepEqual(service.get({ learnerId: alpha, id: existingId }).body, before);

  const wrongRequestLearner = service.importBackup({ learnerId: 'learner-other', mode: 'replace', backup: original });
  assert.equal(wrongRequestLearner.status, 400);
  assert.equal(wrongRequestLearner.body.error.code, 'backup_invalid');
  assert.ok(wrongRequestLearner.body.error.details.includes('learner_mismatch'));
  assert.equal(service.summary({ learnerId: alpha }).body.total, 1);
});

test('privacy deletion uses secure_delete, truncates WAL, vacuums learner clears, and removes content from live files', () => {
  const harness = setup(test);
  const alpha = 'learner-alpha';
  const beta = 'learner-beta';
  const { service, dbPath } = harness.open();
  const individualMarker = '独角兽蓝莓飞船_ZEBRAQUARTZ_7f31a9';
  const clearMarker = '北极熊胡萝卜星星_FALCONAMBER_82c4d0';
  const betaMarker = '企鹅竹笋彩虹_OTTERCORAL_19aa3f';

  const individualId = addConfirmed(service, alpha, { type: 'profile', content: individualMarker });
  const clearId = addConfirmed(service, alpha, {
    type: 'episodic',
    content: clearMarker,
    sourceEvidenceIds: ['evt-clear-marker'],
  });
  service.setSettings({ learnerId: alpha, disabledTypes: [] });
  const recallBefore = service.recall({ learnerId: alpha, query: '独角兽蓝莓飞船 ZEBRAQUARTZ', sessionId: 'privacy-session' });
  assert.equal(recallBefore.body.count, 1);
  assert.equal(recallBefore.body.items[0].id, individualId);
  const betaId = addConfirmed(service, beta, { type: 'profile', content: betaMarker });
  assert.ok(scanRawFiles(dbPath, individualMarker).length > 0, 'fixture text should exist in DB or WAL before deletion');

  const removed = service.remove({ learnerId: alpha, id: individualId });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.deleted, true);
  assert.equal(removed.body.privacyCompaction.secureDelete, true);
  assert.equal(removed.body.privacyCompaction.walCheckpointBefore, 'truncated');
  assert.equal(removed.body.privacyCompaction.vacuumed, false);
  assert.equal(removed.body.privacyCompaction.walCheckpointAfter, 'not_run');
  assert.deepEqual(scanRawFiles(dbPath, individualMarker), []);
  assert.deepEqual(scanRawFiles(dbPath, clearMarker).length > 0, true, 'other memory remains untouched');
  assert.equal(service.get({ learnerId: alpha, id: clearId }).status, 200);

  // Make another access event and edit the row so versions and events both contain the marker.
  const recallClear = service.recall({ learnerId: alpha, query: '北极熊胡萝卜星星 FALCONAMBER', sessionId: 'privacy-session' });
  assert.equal(recallClear.body.count, 1);
  assert.equal(recallClear.body.items[0].id, clearId);
  harness.advance();
  assert.equal(service.update({ learnerId: alpha, id: clearId, importance: 0.9 }).status, 200);
  assert.ok(scanRawFiles(dbPath, clearMarker).length > 0);

  const cleared = service.clearLearner({ learnerId: alpha });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.cleared, true);
  assert.equal(cleared.body.deletedMemories, 1);
  assert.equal(cleared.body.privacyCompaction.secureDelete, true);
  assert.equal(cleared.body.privacyCompaction.walCheckpointBefore, 'truncated');
  assert.equal(cleared.body.privacyCompaction.vacuumed, true);
  assert.equal(cleared.body.privacyCompaction.walCheckpointAfter, 'truncated');
  assert.deepEqual(scanRawFiles(dbPath, clearMarker), []);
  assert.ok(scanRawFiles(dbPath, betaMarker).length > 0, 'another learner is unaffected by clear and vacuum');
  assert.equal(service.summary({ learnerId: alpha }).body.total, 0);
  assert.equal(service.get({ learnerId: beta, id: betaId }).body.item.content, betaMarker);
  const recallBeta = service.recall({ learnerId: beta, query: '企鹅竹笋彩虹 OTTERCORAL' });
  assert.equal(recallBeta.body.count, 1);
  assert.equal(recallBeta.body.items[0].id, betaId);

  service.close();
  assert.deepEqual(scanRawFiles(dbPath, individualMarker), []);
  assert.deepEqual(scanRawFiles(dbPath, clearMarker), []);
  assert.ok(scanRawFiles(dbPath, betaMarker).length > 0);
});

test('Memory REST handlers serve export and import with the same fail-closed contract', async (t) => {
  const harness = setup(test);
  const { service } = harness.open();
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  const handlers = createMemoryHandlers(service);
  app.get('/api/memory/export', handlers.exportBackup);
  app.post('/api/memory/import', handlers.importBackup);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  const learnerId = 'learner-http-backup';
  const id = addConfirmed(service, learnerId, { type: 'semantic', content: 'HTTP 备份恢复测试记忆。' });
  assert.equal(service.recall({ learnerId, query: 'HTTP 备份恢复' }).body.items[0].id, id);

  const exportedResponse = await fetch(`${base}/api/memory/export?learnerId=${learnerId}`);
  assert.equal(exportedResponse.status, 200);
  const backup = await exportedResponse.json();
  assert.equal(backup.format, MEMORY_V2_BACKUP_FORMAT);
  assert.equal(backup.data.memories[0].id, id);
  assert.equal(service.remove({ learnerId, id }).status, 200);

  const importedResponse = await fetch(`${base}/api/memory/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ learnerId, mode: 'replace', backup }),
  });
  assert.equal(importedResponse.status, 200);
  const imported = await importedResponse.json();
  assert.equal(imported.imported, true);
  assert.equal(service.get({ learnerId, id }).status, 200);
  assert.equal(service.recall({ learnerId, query: 'HTTP 备份恢复' }).body.items[0].id, id);

  const invalidResponse = await fetch(`${base}/api/memory/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ learnerId, mode: 'replace', backup: { format: 'bad' } }),
  });
  assert.equal(invalidResponse.status, 400);
  const invalid = await invalidResponse.json();
  assert.equal(invalid.error.code, 'backup_invalid');
  assert.equal(service.get({ learnerId, id }).status, 200);
});
