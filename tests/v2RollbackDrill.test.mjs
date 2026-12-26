import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runV2RollbackDrill } from '../scripts/v2RollbackDrill.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

test('local rollback drill turns all V2 flags off on restart, removes V2 routes, preserves temp data and restores memory', async () => {
  const realMemoryDb = join(repoRoot, 'memory', '.data', 'memory.sqlite3');
  const realMemoryExisted = existsSync(realMemoryDb);
  const realMemoryHash = realMemoryExisted ? sha256(realMemoryDb) : null;
  const realObservabilityDb = join(repoRoot, 'observability', '.data', 'observability.sqlite3');
  const realObservabilityExisted = existsSync(realObservabilityDb);
  const realObservabilityHash = realObservabilityExisted ? sha256(realObservabilityDb) : null;
  const realTutorSessionDb = join(repoRoot, 'tutor-sessions', '.data', 'tutor-sessions.sqlite3');
  const realTutorSessionExisted = existsSync(realTutorSessionDb);
  const realTutorSessionHash = realTutorSessionExisted ? sha256(realTutorSessionDb) : null;

  const result = await runV2RollbackDrill({ repoRoot, timeoutMs: 30_000 });
  assert.equal(result.ok, true, result.error || JSON.stringify(result.checks.filter((item) => !item.ok)));
  assert.equal(result.error, null);
  assert.equal(result.temporaryDataCleaned, true);
  assert.ok(result.checks.length >= 15);
  assert.equal(result.checks.every((item) => item.ok === true), true);
  const ids = new Set(result.checks.map((item) => item.id));
  for (const needed of [
    'v2_config_all_true_before_rollback',
    'memory_candidate_created_before_rollback',
    'memory_candidate_readable_before_rollback',
    'rollback_config_all_false_after_restart',
    'memory_route_absent_after_rollback',
    'tutor_route_absent_after_rollback',
    'songs_route_absent_after_rollback',
    'knowledge_route_absent_after_rollback',
    'realtime_usage_reporting_route_present_before_rollback',
    'realtime_usage_route_absent_after_rollback',
    'memory_db_unchanged_while_v2_disabled',
    'observability_db_unchanged_while_v2_disabled',
    'tutor_session_db_created_in_temp_before_rollback',
    'tutor_session_db_unchanged_while_v2_disabled',
    'v1_talk_route_still_registered_without_provider',
    'memory_data_survived_rollback_restart',
  ]) {
    assert.equal(ids.has(needed), true, `missing drill check ${needed}`);
  }
  assert.match(result.scope, /not production deployment/i);
  assert.match(result.scope, /not.*real provider/i);
  assert.ok(result.limitations.some((line) => line.includes('临时回环端口')));
  assert.ok(result.limitations.some((line) => line.includes('没有调用真实百炼/Realtime')));
  assert.ok(result.durationMs >= 0);

  assert.equal(existsSync(realMemoryDb), realMemoryExisted, 'drill must not create or delete repository memory data');
  if (realMemoryExisted) assert.equal(sha256(realMemoryDb), realMemoryHash, 'drill must not modify repository memory data');
  assert.equal(existsSync(realObservabilityDb), realObservabilityExisted, 'drill must not create or delete repository observability data');
  if (realObservabilityExisted) {
    assert.equal(sha256(realObservabilityDb), realObservabilityHash, 'drill must not modify repository observability data');
  }
  assert.equal(existsSync(realTutorSessionDb), realTutorSessionExisted, 'drill must not create or delete repository tutor session data');
  if (realTutorSessionExisted) {
    assert.equal(sha256(realTutorSessionDb), realTutorSessionHash, 'drill must not modify repository tutor session data');
  }
});
