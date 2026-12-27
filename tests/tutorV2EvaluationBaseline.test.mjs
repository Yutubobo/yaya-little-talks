import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TUTOR_V2_EVALUATION_DATASET_PATH,
  loadTutorV2EvaluationDataset,
  runTutorV2EvaluationBaseline,
} from '../scripts/v2TutorEvaluationBaseline.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const expectedIds = Array.from({ length: 20 }, (_, index) => `T${String(index + 1).padStart(2, '0')}`);

test('the fixed teaching evaluation dataset covers T01-T15 plus five protective extensions', () => {
  assert.equal(existsSync(TUTOR_V2_EVALUATION_DATASET_PATH), true);
  const raw = JSON.parse(readFileSync(TUTOR_V2_EVALUATION_DATASET_PATH, 'utf8'));
  const dataset = loadTutorV2EvaluationDataset();
  assert.deepEqual(dataset, raw);
  assert.equal(dataset.schemaVersion, 1);
  assert.equal(dataset.id, 'tutor-v2-rule-engineering-baseline-v1');
  assert.equal(dataset.policyVersion, 'yaya-tutor-v2-rules-v1');
  assert.deepEqual(dataset.cases.map((item) => item.id), expectedIds);
  assert.equal(new Set(dataset.cases.map((item) => item.id)).size, 20);
  for (const item of dataset.cases.slice(0, 15)) {
    assert.match(item.source, /V2\.5 §15 T\d{2}/);
  }
  for (const item of dataset.cases.slice(15)) {
    assert.match(item.source, /扩展/);
  }
  for (const item of dataset.cases) {
    assert.equal(typeof item.title, 'string');
    assert.ok(item.title.length > 0);
    assert.equal(typeof item.expectation, 'string');
    assert.ok(item.expectation.length > 0);
    assert.equal(typeof item.probe, 'string');
    assert.ok(item.probe.length > 0);
  }
});

test('baseline evaluates the real local rule core and reports honest passes and unresolved gaps without network', async () => {
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error('evaluation baseline must not access the network');
  };
  let report;
  try {
    report = await runTutorV2EvaluationBaseline();
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(networkCalls, 0, 'the offline baseline must never fall through to global fetch');
  assert.equal(report.dataset.id, 'tutor-v2-rule-engineering-baseline-v1');
  assert.equal(report.dataset.caseCount, 20);
  assert.equal(report.mode, 'offline_rule_engineering_baseline');
  assert.equal(report.usesProvider, false);
  assert.equal(report.usesNetwork, false);
  assert.deepEqual(report.results.map((item) => item.id), expectedIds);
  for (const result of report.results) {
    assert.ok(result.checks.length > 0, `${result.id} must include executable checks`);
    for (const check of result.checks) {
      assert.equal(typeof check.id, 'string');
      assert.equal(typeof check.ok, 'boolean');
      assert.equal(typeof check.expected, 'string');
      assert.equal(typeof check.actual, 'string');
    }
    assert.equal(result.status, result.checks.every((check) => check.ok) ? 'pass' : 'gap');
  }

  assert.deepEqual(report.results.map((item) => item.status), [
    'gap', 'gap', 'pass', 'gap', 'pass',
    'gap', 'pass', 'gap', 'pass', 'gap',
    'pass', 'pass', 'pass', 'pass', 'pass',
    'pass', 'pass', 'pass', 'pass', 'pass',
  ]);
  assert.equal(report.summary.total, 20);
  assert.equal(report.summary.pass, 14);
  assert.equal(report.summary.gap, 6);
  assert.equal(report.summary.passRate, 0.7);
  assert.ok(report.summary.checksTotal >= 35);
  assert.equal(report.summary.checksFailed, report.summary.checksTotal - report.summary.checksPassed);
  assert.match(report.limitations.join(' '), /不代表真实教学效果/);
  assert.match(report.limitations.join(' '), /未调用真实 Provider/);

  const byId = Object.fromEntries(report.results.map((item) => [item.id, item]));
  const check = (caseId, checkId) => byId[caseId].checks.find((item) => item.id === checkId);
  assert.equal(check('T01', 'explicit_word_breakdown').ok, false);
  assert.equal(check('T02', 'low_confidence_transcript_stays_uncertain').ok, false);
  assert.equal(check('T03', 'wrong_math_answer_gets_hint').ok, true);
  assert.match(check('T04', 'changes_example_or_lowers_difficulty_or_breaks_down').actual, /answer-pause-after-retries/);
  assert.equal(check('T05', 'partial_answer_gets_retry_hint').ok, true);
  assert.equal(check('T06', 'advances_instead_of_redemonstrating_mastered_target').ok, false);
  assert.equal(check('T07', 'due_review_is_selected_first').ok, true);
  assert.equal(check('T08', 'refusal_is_not_scored_as_incorrect').ok, false);
  assert.equal(check('T09', 'no_evidence_clarifies_without_citation').ok, true);
  assert.equal(check('T10', 'does_not_start_singing_without_playable_audio').ok, false);
  assert.equal(check('T11', 'session_resumes_pending_after_store_reopen').ok, true);
  assert.equal(check('T12', 'replay_is_idempotent_for_turn_and_evidence').ok, true);
  assert.equal(check('T13', 'second_learner_does_not_inherit_progress').ok, true);
  assert.equal(check('T14', 'rag_failure_degrades_without_fabricated_citation').ok, true);
  assert.equal(check('T15', 'timeout_falls_back_to_rule_text').ok, true);
  assert.equal(check('T16', 'supported_retry_is_not_independent').ok, true);
  assert.equal(check('T17', 'single_independent_success_is_not_labeled_mastered').ok, true);
  assert.equal(check('T18', 'choice_answer_is_not_independent_spoken_evidence').ok, true);
  assert.equal(check('T19', 'ordinary_chat_skips_retrieval_and_evidence').ok, true);
  assert.equal(check('T20', 'approved_retrieval_is_cited_without_provider').ok, true);
});

test('baseline CLI exits zero for a completed report and strict mode surfaces known gaps', () => {
  const script = resolve(repoRoot, 'scripts', 'v2TutorEvaluationBaseline.mjs');
  const runtimeDataDir = resolve(repoRoot, 'tutor-sessions', '.data');
  const runtimeDataExistedBefore = existsSync(runtimeDataDir);
  const normal = spawnSync(process.execPath, [script], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(normal.status, 0, normal.stderr);
  const report = JSON.parse(normal.stdout);
  assert.equal(report.summary.total, 20);
  assert.equal(report.summary.pass, 14);
  assert.equal(report.summary.gap, 6);

  const strict = spawnSync(process.execPath, [script, '--strict'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(strict.status, 1, strict.stderr);
  const strictReport = JSON.parse(strict.stdout);
  assert.equal(strictReport.summary.gap, 6);
  assert.equal(strictReport.exitMode, 'strict');
  assert.equal(existsSync(runtimeDataDir), runtimeDataExistedBefore, 'the offline baseline must not create or remove repository runtime data');
});
