import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createMemoryHandlers, createMemoryService } from '../server/memoryService.mjs';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import {
  extractTutorMemoryCandidates,
  validateMemoryCandidateSubmitRequest,
  validateMemoryPatchRequest,
  validateMemoryRecallRequest,
} from '../shared/memoryV2.ts';
import { validateTutorV2Request } from '../shared/tutorV2.ts';

function setup(t, envOverrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'yaya-memory-v2-'));
  const dbPath = join(root, 'memory.sqlite3');
  const clock = { current: Date.parse('2026-12-25T03:00:00.000Z') };
  const now = () => new Date(clock.current);
  const services = [];
  const envFor = (overrides = {}) => (name) => ({
    YAYA_MEMORY_V2_ENABLED: '1',
    YAYA_MEMORY_DB_PATH: dbPath,
    ...envOverrides,
    ...overrides,
  }[name]);
  const open = (overrides = {}) => {
    const service = createMemoryService(envFor(overrides), { cwd: root, now });
    services.push(service);
    return service;
  };
  t.after(() => {
    for (const service of services) service.close?.();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    dbPath,
    envFor,
    open,
    now,
    advance(ms = 1000) { clock.current += ms; },
  };
}

function profileCandidate(overrides = {}) {
  return {
    type: 'profile',
    content: '喜欢短时学习，每次约 10 分钟。',
    structuredData: { minutes: 10, format: 'picture' },
    confidence: 0.8,
    importance: 0.8,
    sourceEvidenceIds: ['evt-profile-1'],
    ...overrides,
  };
}

function submit(service, candidates, options = {}) {
  const {
    learnerId = 'local-learner',
    sessionId = 'session-a',
    sourceSessionId,
  } = options;
  return service.submitCandidates({
    learnerId,
    sessionId,
    ...(sourceSessionId ? { sourceSessionId } : {}),
    candidates: Array.isArray(candidates) ? candidates : [candidates],
  });
}

function confirm(service, id, extra = {}, learnerId = 'local-learner') {
  return service.update({ id, learnerId, status: 'confirmed', ...extra });
}

function addConfirmed(service, candidate, options = {}) {
  const submitted = submit(service, candidate, options);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal(submitted.body.counts.created, 1);
  const id = submitted.body.outcomes[0].memoryId;
  const confirmed = confirm(service, id, {}, options.learnerId);
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return id;
}

test('Memory V2 is disabled by default, does not create its database, and all methods fail closed', () => {
  const harness = setup(test);
  const service = harness.open({ YAYA_MEMORY_V2_ENABLED: '0' });
  assert.equal(existsSync(harness.dbPath), false);
  for (const result of [
    service.summary({ learnerId: 'local-learner' }),
    service.list({ learnerId: 'local-learner' }),
    service.recall({ learnerId: 'local-learner', query: 'apple' }),
    submit(service, profileCandidate()),
    service.setSettings({ learnerId: 'local-learner', disabledTypes: ['profile'] }),
  ]) {
    assert.equal(result.status, 503);
    assert.equal(result.body.error.code, 'memory_disabled');
  }
  assert.equal(existsSync(harness.dbPath), false);
});

test('four memory types stay separate from mastery, require confirmation for recall, and persist across sessions', () => {
  const harness = setup(test);
  const service = harness.open();
  const candidates = [
    profileCandidate({ topicKey: 'profile:session_pref' }),
    {
      type: 'episodic',
      content: '上次练习 apple 时需要提示，后来提示后正确。',
      structuredData: { conceptId: 'word:apple', notMastery: true },
      sourceEvidenceIds: ['evt-episode-1'],
      confidence: 0.82,
      importance: 0.45,
    },
    {
      type: 'semantic',
      content: '家长确认：知道 apple 是苹果，听音辨词仍需练习。',
      structuredData: { conceptId: 'word:apple', notMastery: true },
      sourceEvidenceIds: ['evt-semantic-1'],
      confidence: 0.85,
      importance: 0.6,
    },
    {
      type: 'procedural',
      content: '教 apple 时先图片示范，再跟读比较有效。',
      structuredData: { conceptId: 'word:apple', strategy: 'picture_then_repeat', notMastery: true },
      sourceEvidenceIds: ['evt-procedural-1'],
      confidence: 0.72,
      importance: 0.65,
    },
  ];
  const submitted = submit(service, candidates);
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.counts.created, 4);
  assert.deepEqual(submitted.body.outcomes.map((item) => item.type), ['profile', 'episodic', 'semantic', 'procedural']);
  const ids = submitted.body.outcomes.map((item) => item.memoryId);
  assert.equal(new Set(ids).size, 4);

  // Candidates are traceable but are never injected into recall before an explicit confirmation.
  assert.equal(service.recall({ learnerId: 'local-learner', query: 'apple', limit: 5 }).body.reason, 'no_match');
  assert.equal(service.recall({ learnerId: 'local-learner', query: '短时学习' }).body.reason, 'no_match');
  const summaryBefore = service.summary({ learnerId: 'local-learner' });
  assert.equal(summaryBefore.body.candidates, 4);
  assert.equal(summaryBefore.body.confirmed, 0);
  assert.deepEqual(summaryBefore.body.byType, { profile: 1, episodic: 1, semantic: 1, procedural: 1 });
  assert.deepEqual(summaryBefore.body.confirmedByType, { profile: 0, episodic: 0, semantic: 0, procedural: 0 });
  const listed = service.list({ learnerId: 'local-learner', status: 'active' });
  assert.equal(listed.body.items.length, 4);

  for (const id of ids) {
    const confirmed = confirm(service, id);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(confirmed.body.item.status, 'confirmed');
    assert.equal(confirmed.body.item.sourceSessionId, 'session-a');
    assert.equal(confirmed.body.versions.length, 2);
    assert.deepEqual(confirmed.body.links.filter((link) => link.refType === 'evidence').map((link) => link.refId).length, 1);
    assert.equal(confirmed.body.links.some((link) => link.refType === 'session' && link.refId === 'session-a'), true);
  }

  const apple = service.recall({ learnerId: 'local-learner', query: 'apple', limit: 5 });
  assert.equal(apple.status, 200);
  assert.equal(apple.body.reason, 'ok');
  assert.equal(apple.body.count, 3);
  assert.equal(apple.body.items.some((item) => item.type === 'profile'), false);
  assert.equal(apple.body.items.every((item) => item.status === 'confirmed'), true);
  assert.equal(apple.body.items.every((item) => item.score > 0 && item.matchedBy.includes('lexical')), true);
  assert.equal(apple.body.providerCalls, 0);
  assert.ok(apple.body.estimatedPromptTokens > 0);
  const short = service.recall({ learnerId: 'local-learner', query: '短时学习', limit: 5 });
  assert.equal(short.body.reason, 'ok');
  assert.deepEqual(short.body.items.map((item) => item.type), ['profile']);
  assert.equal(short.body.items[0].id, ids[0]);
  assert.equal(short.body.items[0].structuredData.minutes, 10);
  assert.equal('masteryEstimate' in short.body.items[0], false);
  assert.equal(service.recall({ learnerId: 'local-learner', query: '量子力学' }).body.reason, 'no_match');

  const detail = service.get({ learnerId: 'local-learner', id: ids[1] });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.item.type, 'episodic');
  assert.match(detail.body.item.sourceSessionId, /^session-a$/);
  assert.deepEqual(detail.body.item.sourceEvidenceIds, ['evt-episode-1']);
  assert.equal(detail.body.versions[0].status, 'candidate');
  assert.equal(detail.body.versions[0].changeReason, 'created');
  assert.equal(detail.body.versions[1].status, 'confirmed');
  assert.equal(detail.body.versions[1].changeReason, 'confirmed');
  assert.equal(JSON.stringify(detail.body).includes('masteryEstimate'), false);

  service.close();
  harness.advance(84_000);
  const reopened = harness.open();
  const acrossSessions = reopened.recall({
    learnerId: 'local-learner',
    sessionId: 'session-new-process-or-restart',
    query: '短时学习',
  });
  assert.equal(acrossSessions.body.reason, 'ok');
  assert.equal(acrossSessions.body.items[0].id, ids[0]);
  assert.notEqual(acrossSessions.body.items[0].lastAccessedAt, undefined);
  assert.equal(reopened.summary({ learnerId: 'local-learner' }).body.confirmed, 4);
});

test('candidate dedupe avoids repeated-evidence inflation; new provenance merges; conflict resolution preserves versions and never revives superseded memory', () => {
  const harness = setup(test);
  const service = harness.open();
  const original = submit(service, profileCandidate({
    topicKey: 'profile:session_duration',
    sourceEvidenceIds: ['evt-1'],
  }), { sessionId: 'session-a' });
  const originalId = original.body.outcomes[0].memoryId;
  assert.equal(original.body.outcomes[0].outcome, 'created');
  assert.equal(confirm(service, originalId).status, 200);
  const before = service.get({ learnerId: 'local-learner', id: originalId }).body.item;

  const repeated = submit(service, profileCandidate({
    topicKey: 'profile:session_duration',
    sourceEvidenceIds: ['evt-1'],
  }), { sessionId: 'session-a' });
  assert.equal(repeated.body.outcomes[0].outcome, 'duplicate');
  const afterDuplicate = service.get({ learnerId: 'local-learner', id: originalId }).body;
  assert.equal(afterDuplicate.item.confidence, before.confidence);
  assert.equal(afterDuplicate.item.version, before.version);
  assert.equal(afterDuplicate.versions.length, before.version);

  harness.advance(60_000);
  const corroborated = submit(service, profileCandidate({
    topicKey: 'profile:session_duration',
    sourceEvidenceIds: ['evt-2'],
    confidence: 0.9,
  }), { sessionId: 'session-b' });
  assert.equal(corroborated.body.outcomes[0].outcome, 'merged');
  const merged = service.get({ learnerId: 'local-learner', id: originalId }).body;
  assert.ok(merged.item.confidence > before.confidence);
  assert.deepEqual(merged.item.sourceEvidenceIds, ['evt-1', 'evt-2']);
  assert.equal(merged.item.version, before.version + 1);
  assert.equal(merged.item.sourceSessionId, 'session-a');
  assert.equal(merged.links.filter((link) => link.refType === 'session').length, 2);
  assert.equal(merged.versions.at(-1).changeReason, 'corroborated');

  const conflicting = submit(service, profileCandidate({
    content: '喜欢长时间学习，每次约 25 分钟。',
    topicKey: 'profile:session_duration',
    sourceEvidenceIds: ['evt-3'],
    confidence: 0.86,
  }), { sessionId: 'session-c' });
  assert.equal(conflicting.body.outcomes[0].outcome, 'conflict');
  assert.deepEqual(conflicting.body.outcomes[0].conflictWith, [originalId]);
  const challengerId = conflicting.body.outcomes[0].memoryId;
  assert.equal(
    service.recall({ learnerId: 'local-learner', query: '长时间学习' }).body.items.some((item) => item.id === challengerId),
    false,
    'a conflicting candidate is not recalled before confirmation',
  );

  const unresolved = confirm(service, challengerId);
  assert.equal(unresolved.status, 409);
  assert.equal(unresolved.body.error.code, 'memory_conflict');
  assert.deepEqual(unresolved.body.error.details, [originalId]);
  const unresolvedCandidate = service.update({
    learnerId: 'local-learner',
    id: challengerId,
    resolveConflict: true,
  });
  assert.equal(unresolvedCandidate.status, 400);
  assert.equal(unresolvedCandidate.body.error.code, 'resolve_requires_confirmation');

  harness.advance(60_000);
  const resolved = confirm(service, challengerId, { resolveConflict: true });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  assert.equal(resolved.body.item.status, 'confirmed');
  assert.equal(resolved.body.item.version, 2);
  assert.equal(resolved.body.links.some((link) => link.refType === 'memory' && link.refId === originalId), true);
  const oldDetail = service.get({ learnerId: 'local-learner', id: originalId }).body;
  assert.equal(oldDetail.item.status, 'superseded');
  assert.deepEqual(oldDetail.supersededBy, [challengerId]);
  assert.equal(oldDetail.versions.length, 4);
  assert.equal(oldDetail.versions.at(-1).status, 'superseded');
  assert.equal(oldDetail.versions.at(-1).changeReason, 'superseded_by_conflict_resolution');
  assert.equal(oldDetail.links.some((link) => link.refType === 'session' && link.refId === 'session-b'), true);
  assert.equal(service.update({ learnerId: 'local-learner', id: originalId, content: '另一个短时偏好' }).status, 409);
  assert.equal(service.update({ learnerId: 'local-learner', id: originalId, content: '另一个短时偏好' }).body.error.code, 'memory_superseded');

  const latest = service.recall({ learnerId: 'local-learner', query: '长时间学习' });
  assert.equal(latest.body.reason, 'ok');
  assert.equal(latest.body.items[0].id, challengerId);
  assert.equal(latest.body.items.some((item) => item.id === originalId), false);

  // Deleting the winner must not silently reactivate the superseded preference.
  const removed = service.remove({ learnerId: 'local-learner', id: challengerId });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.deleted, true);
  assert.equal(service.recall({ learnerId: 'local-learner', query: '长时间学习' }).body.reason, 'no_match');
  const oldAfterDelete = service.recall({ learnerId: 'local-learner', query: '短时学习' });
  assert.equal(oldAfterDelete.body.items.some((item) => item.id === originalId), false);
  assert.equal(service.get({ learnerId: 'local-learner', id: challengerId }).status, 404);
});

test('edit, expiry, hard delete, per-type disable switch, and clear learner isolate data with complete provenance cleanup', () => {
  const harness = setup(test);
  const service = harness.open();
  const learnerA = 'learner-a';
  const learnerB = 'learner-b';
  const profileId = addConfirmed(service, profileCandidate({
    content: '偏好图片短时学习。',
    topicKey: 'profile:format',
    expiresAt: '2026-12-26T03:00:00.000Z',
  }), { learnerId: learnerA });
  const episodicId = addConfirmed(service, {
    type: 'episodic',
    content: 'apple 学习会话中出现过提示后正确。',
    structuredData: { conceptId: 'word:apple', notMastery: true },
    sourceEvidenceIds: ['evt-a-episodic'],
    confidence: 0.82,
    importance: 0.45,
  }, { learnerId: learnerA });
  const otherId = addConfirmed(service, {
    type: 'profile',
    content: '学习者 B 喜欢儿歌。',
    structuredData: { format: 'song' },
    sourceEvidenceIds: ['evt-b-1'],
    confidence: 0.8,
    importance: 0.6,
  }, { learnerId: learnerB });

  const edited = service.update({
    learnerId: learnerA,
    id: profileId,
    content: '家长修改：偏好图片教学，每次约 8 分钟。',
    importance: 0.9,
    structuredData: { minutes: 8, format: 'picture_clue', tags: ['图片', '短时'] },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.item.content, '家长修改：偏好图片教学，每次约 8 分钟。');
  assert.equal(edited.body.item.confidence, 0.8);
  assert.equal(edited.body.item.importance, 0.9);
  assert.equal(edited.body.item.structuredData.minutes, 8);
  assert.equal(edited.body.item.sourceEvidenceIds[0], 'evt-profile-1');
  assert.equal(edited.body.item.version, 3);
  assert.equal(edited.body.versions.at(-1).changeReason, 'edited');
  assert.equal(service.update({ learnerId: 'learner-other', id: profileId, content: '越权修改' }).status, 404);
  assert.equal(service.get({ learnerId: 'learner-other', id: profileId }).status, 404);
  assert.equal(service.remove({ learnerId: 'learner-other', id: profileId }).status, 404);

  assert.equal(service.recall({ learnerId: learnerA, query: '图片教学' }).body.count, 1);
  harness.advance(2 * 24 * 60 * 60 * 1000);
  assert.equal(service.recall({ learnerId: learnerA, query: '图片教学' }).body.reason, 'no_match');
  assert.equal(service.recall({ learnerId: learnerA, query: 'apple' }).body.reason, 'ok');
  const episodicBeforeDelete = service.get({ learnerId: learnerA, id: episodicId }).body;
  assert.ok(episodicBeforeDelete.versions.length >= 2);
  assert.ok(episodicBeforeDelete.links.length >= 2);

  const deleted = service.remove({ learnerId: learnerA, id: episodicId });
  assert.equal(deleted.status, 200);
  assert.equal(service.recall({ learnerId: learnerA, query: 'apple' }).body.reason, 'no_match');
  assert.equal(service.get({ learnerId: learnerA, id: episodicId }).status, 404);
  const rawDb = new DatabaseSync(harness.dbPath, { readOnly: true });
  try {
    for (const table of ['memory_versions', 'memory_links', 'memory_access_events']) {
      const column = table === 'memory_versions' || table === 'memory_links' ? 'memory_id' : 'memory_id';
      const row = rawDb.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = ?`).get(episodicId);
      assert.equal(Number(row.count), 0, `${table} must cascade on explicit delete`);
    }
    assert.equal(Number(rawDb.prepare('SELECT COUNT(*) AS count FROM learner_memories WHERE id = ?').get(episodicId).count), 0);
  } finally {
    rawDb.close();
  }

  const disabled = service.setSettings({ learnerId: learnerA, disabledTypes: ['profile'] });
  assert.equal(disabled.status, 200);
  assert.deepEqual(disabled.body.disabledTypes, ['profile']);
  assert.equal(service.recall({ learnerId: learnerA, query: '图片教学' }).body.reason, 'no_match');
  assert.deepEqual(service.recall({ learnerId: learnerA, query: '图片教学' }).body.disabledTypes, ['profile']);
  assert.equal(service.summary({ learnerId: learnerA }).body.disabledTypes[0], 'profile');
  const listWhileDisabled = service.list({ learnerId: learnerA, type: 'profile', status: 'all' });
  assert.equal(listWhileDisabled.body.items.some((item) => item.id === profileId), true, 'management still sees disabled memories');
  const skipped = submit(service, {
    type: 'profile',
    content: '关闭类型时不应写入。',
    confidence: 0.8,
    importance: 0.5,
  }, { learnerId: learnerA });
  assert.equal(skipped.status, 200);
  assert.equal(skipped.body.outcomes[0].outcome, 'type_disabled');
  assert.equal(skipped.body.counts.type_disabled, 1);
  assert.equal(skipped.body.outcomes[0].memoryId, undefined);
  assert.equal(service.list({ learnerId: learnerA, type: 'profile', status: 'all' }).body.items.some((item) => item.content === '关闭类型时不应写入。'), false);

  service.setSettings({ learnerId: learnerA, disabledTypes: ['profile', 'episodic', 'semantic', 'procedural'] });
  const allDisabled = service.recall({ learnerId: learnerA, query: '任何' });
  assert.equal(allDisabled.status, 200);
  assert.equal(allDisabled.body.reason, 'all_types_disabled');
  assert.equal(allDisabled.body.count, 0);
  service.setSettings({ learnerId: learnerA, disabledTypes: [] });
  addConfirmed(service, {
    type: 'semantic',
    content: 'apple 是水果。',
    confidence: 0.8,
    importance: 0.5,
  }, { learnerId: learnerA });
  assert.equal(service.recall({ learnerId: learnerA, query: 'apple' }).body.reason, 'ok');

  const cleared = service.clearLearner({ learnerId: learnerA });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.cleared, true);
  assert.equal(cleared.body.deletedMemories, 2);
  assert.equal(cleared.body.resetSettings, true);
  assert.equal(service.summary({ learnerId: learnerA }).body.total, 0);
  assert.equal(service.recall({ learnerId: learnerA, query: '图片教学' }).body.reason, 'no_match');
  assert.equal(service.list({ learnerId: learnerA, status: 'all' }).body.count, 0);
  assert.equal(service.recall({ learnerId: learnerB, query: '儿歌' }).body.items[0].id, otherId);
  assert.equal(service.summary({ learnerId: learnerB }).body.confirmed, 1);
  const check = new DatabaseSync(harness.dbPath, { readOnly: true });
  try {
    for (const table of ['learner_memories', 'learner_memory_settings']) {
      assert.equal(Number(check.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE learner_id = ?`).get(learnerA).count), 0);
    }
    assert.equal(Number(check.prepare('SELECT COUNT(*) AS count FROM memory_access_events WHERE learner_id = ?').get(learnerA).count), 0);
  } finally {
    check.close();
  }
});

test('validation enforces bounded structured inputs, rejects raw-transcript-shaped fields, and remembers only a query digest in access events', () => {
  const harness = setup(test);
  const service = harness.open();
  for (const [input, field] of [
    [{ ...profileCandidate(), confidence: 1.2 }, 'confidence'],
    [{ ...profileCandidate(), type: 'secret_profile' }, 'type'],
    [{ ...profileCandidate(), content: '   ' }, 'content'],
    [{ ...profileCandidate(), structuredData: { transcript: 'raw child utterance' } }, 'structuredData'],
    [{ ...profileCandidate(), structuredData: { minutes: 10, message: '不要保存' } }, 'structuredData'],
    [{ ...profileCandidate(), structuredData: { text: 'x'.repeat(201) } }, 'structuredData'],
    [{ ...profileCandidate(), sourceEvidenceIds: ['not a valid id'] }, 'sourceEvidenceIds'],
    [{ ...profileCandidate(), sourceEvidenceIds: ['evt-1', 'evt-1'] }, null],
  ]) {
    const checked = validateMemoryCandidateSubmitRequest({
      learnerId: 'local-learner',
      candidates: [input],
    });
    if (field === null) {
      assert.equal(checked.ok, true, 'duplicate evidence IDs are deduplicated');
      assert.deepEqual(checked.value.candidates[0].sourceEvidenceIds, ['evt-1']);
    } else {
      assert.equal(checked.ok, false, `${field} should be rejected`);
      assert.ok(checked.errors.some((error) => error.includes(field)), checked.errors.join(','));
    }
  }
  assert.equal(validateMemoryCandidateSubmitRequest({
    learnerId: 'local-learner',
    candidates: Array.from({ length: 11 }, () => profileCandidate()),
  }).ok, false);
  assert.equal(validateMemoryCandidateSubmitRequest({ learnerId: 'local-learner', candidates: [] }).ok, false);
  assert.equal(validateMemoryRecallRequest({ learnerId: 'local-learner', query: 'apple', limit: 6 }).ok, false);
  assert.equal(validateMemoryRecallRequest({ learnerId: 'local-learner', query: 'apple', limit: 0 }).ok, false);
  assert.equal(validateMemoryRecallRequest({ learnerId: 'local-learner', query: 'x'.repeat(501) }).ok, false);
  assert.equal(validateMemoryRecallRequest({ learnerId: 'local-learner', query: 'apple', types: [] }).ok, false);
  assert.equal(validateMemoryRecallRequest({ learnerId: 'local-learner', query: 'apple', types: ['secret'] }).ok, false);
  assert.equal(validateMemoryPatchRequest({
    id: 'mem_12345678-1234-1234-1234-123456789012',
    learnerId: 'local-learner',
    unknownField: true,
  }).ok, false);
  assert.equal(service.recall({ learnerId: 'local-learner', query: '' }).status, 400);
  assert.equal(service.list({ learnerId: 'local-learner', limit: 101 }).status, 400);
  assert.equal(service.setSettings({ learnerId: 'local-learner', disabledTypes: ['profile', 'profile'] }).status, 400);
  assert.equal(service.clearLearner({}).status, 400);
  assert.equal(service.get({ learnerId: 'local-learner', id: 'not-a-memory-id' }).status, 400);

  const id = addConfirmed(service, profileCandidate({
    content: '喜欢 apple 短时学习。',
    structuredData: { minutes: 10 },
    sourceEvidenceIds: ['evt-1'],
  }));
  const marker = '私人暗号XYZ';
  const recalled = service.recall({
    learnerId: 'local-learner',
    sessionId: 'session-query',
    query: `apple ${marker}`,
  });
  assert.equal(recalled.status, 200);
  assert.equal(recalled.body.reason, 'ok');
  const rawDb = new DatabaseSync(harness.dbPath, { readOnly: true });
  try {
    const events = rawDb.prepare('SELECT * FROM memory_access_events').all();
    assert.equal(events.length, 1);
    assert.match(String(events[0].query_digest), /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(events).includes(marker), false);
    assert.equal(JSON.stringify(events).includes('apple'), false);
    const columns = rawDb.prepare('PRAGMA table_info(memory_access_events)').all().map((column) => String(column.name));
    assert.equal(columns.some((name) => /query|utterance|transcript/i.test(name) && name !== 'query_digest'), false);
  } finally {
    rawDb.close();
  }
  assert.equal(service.get({ learnerId: 'local-learner', id }).body.item.content, '喜欢 apple 短时学习。');
});

test('rule extraction emits only traceable, explicitly non-mastery candidates from structured evidence proposals', () => {
  const proposal = {
    id: 'turn-1:word:apple:attempt',
    conceptId: 'word:apple',
    kind: 'attempt',
    outcome: 'correct',
    independent: false,
    supported: true,
    confidence: 0.55,
  };
  const extracted = extractTutorMemoryCandidates({ sessionId: 'session-a', evidenceProposal: proposal });
  assert.equal(extracted.length, 2);
  assert.deepEqual(extracted.map((item) => item.type), ['episodic', 'procedural']);
  for (const candidate of extracted) {
    assert.equal(candidate.structuredData.notMastery, true);
    assert.equal('masteryEstimate' in candidate.structuredData, false);
    assert.equal('mastery' in candidate.structuredData, false);
    assert.deepEqual(candidate.sourceEvidenceIds, [proposal.id]);
    assert.equal(candidate.sourceSessionId, 'session-a');
    assert.ok(validateMemoryCandidateSubmitRequest({
      learnerId: 'local-learner',
      candidates: [candidate],
    }).ok);
  }
  assert.match(extracted[1].content, /仅作候选/);
  const exposure = extractTutorMemoryCandidates({
    sessionId: 'session-a',
    evidenceProposal: { ...proposal, kind: 'exposure', outcome: 'exposed', supported: false, independent: false, confidence: 0.9 },
  });
  assert.deepEqual(exposure.map((item) => item.type), ['episodic']);
  assert.match(exposure[0].content, /接触/);
  assert.equal(extractTutorMemoryCandidates({ sessionId: 'session-a', evidenceProposal: { ...proposal, outcome: 'incorrect' } }).length, 1);
  assert.equal(extractTutorMemoryCandidates({ sessionId: 'session-a', evidenceProposal: { ...proposal, independent: true, supported: false } }).length, 1);
  assert.deepEqual(extractTutorMemoryCandidates({ sessionId: 'session-a' }), []);
  assert.equal(extractTutorMemoryCandidates({
    sessionId: 'session-a',
    evidenceProposal: { ...proposal, conceptId: '恶意\u0000概念' },
  }).length, 0);
});

function tutorRequest(text, sessionId = 'session-a', context = {}) {
  return {
    learnerId: 'local-learner',
    sessionId,
    input: { type: 'text', text },
    context: {
      courseId: 'demo-course',
      concepts: [
        { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
        { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
      ],
      ...context,
    },
  };
}

test('Tutor V2 with its generative layer enabled recalls confirmed memory on teach/explain turns, writes candidate-only memories, and never stores the child utterance', async () => {
  const harness = setup(test);
  const memory = harness.open();
  const env = (name) => ({
    YAYA_MEMORY_V2_ENABLED: '1',
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_TUTOR_GENERATIVE_V2_ENABLED: '1',
  }[name]);
  const tutor = createTutorV2Service(env, { memoryService: memory, now: harness.now });

  const secretMarker = '火星暗号XYZ';
  const first = await tutor.turn(tutorRequest(`请教我 apple ${secretMarker}`));
  assert.equal(first.status, 200);
  assert.equal(first.body.shadow, true);
  assert.equal(first.body.evidenceProposal.kind, 'exposure');
  assert.equal(first.body.decision.token.providerCalls, 0);
  assert.equal(first.body.memoryV2.providerCalls, 0);
  assert.equal(first.body.memoryV2.shadowOnly, true);
  assert.equal(first.body.memoryV2.recall.reason, 'no_match');
  assert.equal(first.body.memoryV2.extraction.attempted, true);
  assert.equal(first.body.memoryV2.extraction.accepted, 1);
  assert.equal(first.body.memoryV2.extraction.memoryIds.length, 1);
  assert.deepEqual(first.body.state.memoryIds, []);

  const afterFirst = memory.list({ learnerId: 'local-learner', status: 'all' });
  assert.equal(afterFirst.body.count, 1);
  const episodic = afterFirst.body.items[0];
  assert.equal(episodic.type, 'episodic');
  assert.equal(episodic.status, 'candidate');
  assert.equal(episodic.sourceKind, 'tutor_v2_rule');
  assert.equal(episodic.structuredData.notMastery, true);
  assert.equal(episodic.structuredData.ruleId, 'tutor_v2_episode_v1');
  assert.equal('masteryEstimate' in episodic, false);
  assert.equal(JSON.stringify(afterFirst.body).includes(secretMarker), false);
  assert.equal(afterFirst.body.items.some((item) => item.sourceSessionId === 'session-a'), true);
  const episodicDetail = memory.get({ learnerId: 'local-learner', id: episodic.id }).body;
  assert.equal(episodicDetail.item.sourceEvidenceIds[0], first.body.evidenceProposal.id);
  assert.deepEqual(
    [...new Set(episodicDetail.links.map((link) => link.refType))].sort(),
    ['evidence', 'session', 'turn'],
  );
  assert.equal(JSON.stringify(episodicDetail).includes(secretMarker), false);

  // Candidates alone are never recalled: a new session asks about the same concept.
  const candidateOnly = await tutor.turn(tutorRequest('教我 apple', 'session-b'));
  assert.equal(candidateOnly.status, 200);
  assert.equal(candidateOnly.body.memoryV2.recall.reason, 'no_match');
  assert.equal(candidateOnly.body.memoryV2.extraction.accepted, 1);

  harness.advance(1000);
  const wrong = await tutor.turn(tutorRequest('banana', 'session-b'));
  assert.equal(wrong.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(wrong.body.memoryV2.extraction.accepted, 1);

  harness.advance(1000);
  const supported = await tutor.turn(tutorRequest('apple', 'session-b'));
  assert.equal(supported.status, 200);
  assert.equal(supported.body.evidenceProposal.supported, true);
  assert.equal(supported.body.evidenceProposal.independent, false);
  assert.equal(supported.body.memoryV2.extraction.accepted, 2);

  const candidatesNow = memory.list({ learnerId: 'local-learner', status: 'candidate' }).body.items;
  const procedural = candidatesNow.find((item) => item.type === 'procedural');
  assert.ok(procedural, 'supported retry should produce a procedural teaching-strategy candidate');
  assert.equal(procedural.structuredData.strategy, 'hint_then_retry');
  assert.match(procedural.content, /仅作候选/);
  assert.equal(procedural.status, 'candidate');
  assert.equal(JSON.stringify(procedural).includes(secretMarker), false);
  assert.equal(confirm(memory, procedural.id).status, 200);

  harness.advance(1000);
  const recalled = await tutor.turn(tutorRequest('apple 提示 重试', 'session-c'));
  assert.equal(recalled.status, 200);
  assert.equal(recalled.body.memoryV2.recall.requested, true);
  assert.equal(recalled.body.memoryV2.recall.used, true);
  assert.equal(recalled.body.memoryV2.recall.reason, 'ok');
  assert.equal(recalled.body.memoryV2.recall.resultCount, 1);
  assert.equal(recalled.body.memoryV2.recall.items[0].id, procedural.id);
  assert.ok(recalled.body.memoryV2.recall.estimatedPromptTokens > 0);
  assert.ok(recalled.body.memoryV2.recall.estimatedPromptTokens <= 150);
  assert.deepEqual(recalled.body.state.memoryIds, [procedural.id]);
  assert.equal(recalled.body.shadow, true);
  assert.equal(recalled.body.decision.token.providerCalls, 0);
  assert.equal(recalled.body.memoryV2.providerCalls, 0);

  const unrelated = await tutor.turn(tutorRequest('你好', 'session-d'));
  assert.equal(unrelated.status, 200);
  assert.equal(unrelated.body.intent, 'chat');
  assert.equal(unrelated.body.memoryV2.recall.requested, false);
  assert.equal(unrelated.body.memoryV2.recall.used, false);
  assert.equal(unrelated.body.memoryV2.recall.reason, 'not_needed_turn');
  assert.deepEqual(unrelated.body.memoryV2.recall.items, []);
  assert.deepEqual(unrelated.body.state.memoryIds, []);

  const beforeDisabled = memory.list({ learnerId: 'local-learner', status: 'all' }).body.count;
  const disabledForTurn = await tutor.turn(tutorRequest('教我 apple', 'session-e', { memory: { enabled: false } }));
  assert.equal(disabledForTurn.status, 200);
  assert.equal(disabledForTurn.body.memoryV2.recall.requested, false);
  assert.equal(disabledForTurn.body.memoryV2.recall.used, false);
  assert.equal(disabledForTurn.body.memoryV2.recall.reason, 'disabled_by_context');
  assert.equal(disabledForTurn.body.memoryV2.extraction.attempted, false);
  assert.equal(disabledForTurn.body.memoryV2.extraction.reason, 'disabled_by_context');
  assert.equal(memory.list({ learnerId: 'local-learner', status: 'all' }).body.count, beforeDisabled);
  assert.deepEqual(disabledForTurn.body.state.memoryIds, []);

  const noMemoryService = createTutorV2Service(env, { knowledgeService: null, now: harness.now });
  const withoutMemory = await noMemoryService.turn(tutorRequest('教我 apple', 'session-f'));
  assert.equal(withoutMemory.status, 200);
  assert.equal('memoryV2' in withoutMemory.body, false, 'Phase 3 response shape is unchanged when memory is off');

  const disabledMemory = createMemoryService(() => undefined, { cwd: harness.root, now: harness.now });
  const degraded = createTutorV2Service(env, { memoryService: disabledMemory, now: harness.now });
  const hello = await degraded.turn(tutorRequest('教我 apple', 'session-g'));
  assert.equal(hello.status, 200, 'memory failure must not fail the tutor turn');
  assert.equal(hello.body.memoryV2.recall.reason, 'memory_disabled');
  assert.equal(hello.body.memoryV2.extraction.reason, 'memory_disabled');
  assert.equal(hello.body.memoryV2.extraction.attempted, true);
  assert.equal(hello.body.shadow, true);
});

test('tutor V2 request validation bounds the optional memory context without changing existing requests', () => {
  const valid = validateTutorV2Request(tutorRequest('教我 apple', 'session-a', { memory: { enabled: true, limit: 5 } }));
  assert.equal(valid.ok, true);
  assert.equal(validateTutorV2Request(tutorRequest('教我 apple', 'session-a', { memory: { enabled: 'yes' } })).ok, false);
  assert.equal(validateTutorV2Request(tutorRequest('教我 apple', 'session-a', { memory: { limit: 0 } })).ok, false);
  assert.equal(validateTutorV2Request(tutorRequest('教我 apple', 'session-a', { memory: { limit: 6 } })).ok, false);
  assert.equal(validateTutorV2Request(tutorRequest('教我 apple', 'session-a', { memory: 'bad' })).ok, false);
});

test('Memory REST handlers expose the complete parent-management surface over HTTP without leaking validation internals', async (t) => {
  const harness = setup(test);
  const service = harness.open();
  const app = express();
  app.use(express.json({ limit: '32kb' }));
  const handlers = createMemoryHandlers(service);
  app.get('/api/memory/summary', handlers.summary);
  app.get('/api/memory/items', handlers.list);
  app.get('/api/memory/items/:id', handlers.get);
  app.post('/api/memory/candidates', handlers.submitCandidates);
  app.post('/api/memory/recall', handlers.recall);
  app.patch('/api/memory/items/:id', handlers.update);
  app.delete('/api/memory/items/:id', handlers.remove);
  app.delete('/api/memory/learners/:learnerId', handlers.clearLearner);
  app.put('/api/memory/learners/:learnerId/settings', handlers.setSettings);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  const json = (path, init = {}) => fetch(`${base}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });

  const submitted = await json('/api/memory/candidates', {
    method: 'POST',
    body: JSON.stringify({
      learnerId: 'local-learner',
      candidates: [{
        type: 'semantic',
        content: '家长确认：apple 是苹果。',
        confidence: 0.85,
        importance: 0.6,
        sourceEvidenceIds: ['evt-http-1'],
      }],
    }),
  });
  assert.equal(submitted.status, 200);
  const submittedBody = await submitted.json();
  const id = submittedBody.outcomes[0].memoryId;
  assert.equal(submittedBody.counts.created, 1);

  const summary = await json('/api/memory/summary?learnerId=local-learner');
  assert.equal(summary.status, 200);
  assert.equal((await summary.json()).candidates, 1);
  const list = await json('/api/memory/items?learnerId=local-learner&status=candidate&limit=10');
  assert.equal(list.status, 200);
  assert.equal((await list.json()).items[0].id, id);

  const confirmed = await json(`/api/memory/items/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ learnerId: 'local-learner', status: 'confirmed', importance: 0.9 }),
  });
  assert.equal(confirmed.status, 200);
  assert.equal((await confirmed.json()).item.status, 'confirmed');
  const detail = await json(`/api/memory/items/${id}?learnerId=local-learner`);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).links.some((link) => link.refType === 'evidence'), true);

  const recalled = await json('/api/memory/recall', {
    method: 'POST',
    body: JSON.stringify({ learnerId: 'local-learner', query: 'apple', limit: 2 }),
  });
  assert.equal(recalled.status, 200);
  assert.equal((await recalled.json()).items[0].id, id);
  const settings = await json('/api/memory/learners/local-learner/settings', {
    method: 'PUT',
    body: JSON.stringify({ disabledTypes: ['semantic'] }),
  });
  assert.equal(settings.status, 200);
  assert.deepEqual((await settings.json()).disabledTypes, ['semantic']);
  const closed = await json('/api/memory/recall', {
    method: 'POST',
    body: JSON.stringify({ learnerId: 'local-learner', query: 'apple' }),
  });
  assert.equal((await closed.json()).reason, 'no_match');

  assert.equal((await json('/api/memory/items?learnerId=local-learner&limit=101')).status, 400);
  assert.equal((await json('/api/memory/candidates', { method: 'POST', body: '{}' })).status, 400);
  const removed = await json(`/api/memory/items/${id}?learnerId=local-learner`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).deleted, true);
  const cleared = await json('/api/memory/learners/local-learner', { method: 'DELETE' });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).cleared, true);
  assert.equal((await json('/api/memory/summary?learnerId=local-learner').then((res) => res.json())).total, 0);
});
