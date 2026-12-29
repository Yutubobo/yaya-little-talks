import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { V2_FEATURE_FLAGS } from '../shared/featureFlags.mjs';
import { evaluateV2ReleasePreflight } from '../shared/v2ReleasePreflight.mjs';
import { collectV2ReleaseEvidence, runV2ReleasePreflight } from '../scripts/v2ReleasePreflight.mjs';

test('release preflight passes on the repository evidence and records its non-claims', () => {
  const evidence = collectV2ReleaseEvidence();
  assert.equal(evidence.flags.length, Object.keys(V2_FEATURE_FLAGS).length);
  assert.equal(evidence.flags.every((flag) => flag.defaultOff), true);
  assert.equal(evidence.packageScripts.test, 'node --test tests/*.test.mjs');
  assert.equal(evidence.packageScripts.build, 'tsc --noEmit && vite build');
  assert.equal(evidence.packageScripts['test:ui'], 'playwright test');
  assert.equal(evidence.packageScripts['rollback:drill'], 'node scripts/v2RollbackDrill.mjs');
  assert.equal(evidence.hasPackageLock, true);
  assert.equal(evidence.ciWorkflow.includes('npm ci'), true);
  assert.equal(evidence.ciWorkflow.includes('npm test'), true);
  assert.equal(evidence.ciWorkflow.includes('npm run build'), true);
  assert.equal(evidence.ciWorkflow.includes('npm run test:ui'), true);

  const result = runV2ReleasePreflight();
  assert.equal(result.ok, true, JSON.stringify(result.failed));
  assert.equal(result.checks.some((check) => check.id.startsWith('flag_') && !check.ok), false);
  assert.equal(result.checks.some((check) => check.id.startsWith('ci_') && !check.ok), false);
  assert.equal(result.checks.some((check) => check.id.startsWith('rollback_') && !check.ok), false);
  assert.equal(result.limitations.some((line) => line.includes('不证明 GitHub 远端 CI')), true);
  assert.equal(JSON.stringify(result).includes('providerUsage'), false);
});

test('release preflight fails closed for a missing CI step, default-on flag, missing docs and missing rollback', () => {
  const evidence = {
    flags: [
      { feature: 'tutor', env: 'YAYA_TUTOR_V2_ENABLED', defaultOff: true },
      { feature: 'memory', env: 'YAYA_MEMORY_V2_ENABLED', defaultOff: true },
      { feature: 'knowledge', env: 'YAYA_KNOWLEDGE_V2_ENABLED', defaultOff: true },
      { feature: 'strategy', env: 'YAYA_TUTOR_STRATEGY_V2_ENABLED', defaultOff: true },
      { feature: 'strategyExecution', env: 'YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED', defaultOff: true },
      { feature: 'activity', env: 'YAYA_ACTIVITY_V2_ENABLED', defaultOff: true },
      { feature: 'narrative', env: 'YAYA_NARRATIVE_V2_ENABLED', defaultOff: true },
      { feature: 'parentReport', env: 'YAYA_PARENT_REPORT_V2_ENABLED', defaultOff: true },
      { feature: 'readAloudFeedback', env: 'YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED', defaultOff: true },
      { feature: 'adminObservability', env: 'YAYA_ADMIN_OBSERVABILITY_V2_ENABLED', defaultOff: true },
      { feature: 'realtimeUsage', env: 'YAYA_REALTIME_USAGE_V2_ENABLED', defaultOff: true },
      { feature: 'songs', env: 'YAYA_SONGS_V2_ENABLED', defaultOff: true },
      { feature: 'obsidian', env: 'YAYA_OBSIDIAN_V2_ENABLED', defaultOff: false },
    ],
    packageScripts: { test: 'x', build: 'y', 'test:ui': 'z', 'rollback:drill': 'w' },
    ciWorkflow: '- run: npm ci\n- run: npm test\n- run: npm run build\n',
    hasPackageLock: false,
    docs: { required_one: false },
    rollbackRunbook: '关闭 flag 后重启。',
  };
  const result = evaluateV2ReleasePreflight(evidence);
  assert.equal(result.ok, false);
  assert.ok(result.failed.includes('flag_obsidian_default_off'));
  assert.ok(result.failed.includes('ci_playwright'));
  assert.ok(result.failed.includes('ci_node_24'));
  assert.ok(result.failed.includes('package_lock_present'));
  assert.ok(result.failed.includes('doc_required_one'));
  assert.ok(result.failed.some((id) => id.startsWith('rollback_mentions_')));

  const flags = Object.entries(V2_FEATURE_FLAGS).map(([feature, env]) => ({ feature, env, defaultOff: true }));
  const minimal = {
    ...evidence,
    flags,
    packageScripts: { test: 'a', build: 'b', 'test:ui': 'c', 'rollback:drill': 'd' },
    ciWorkflow: '- run: npm ci\n- run: npm test\n- run: npm run build\n- run: npm run test:ui\nnode-version: 24\n',
    hasPackageLock: true,
    docs: { required_one: true },
    rollbackRunbook: '关闭 YAYA_MEMORY_V2_ENABLED / YAYA_MEMORY_SEMANTIC_V2_ENABLED / YAYA_TUTOR_V2_ENABLED / YAYA_TUTOR_GENERATIVE_V2_ENABLED / YAYA_TUTOR_EVALUATOR_V2_ENABLED / YAYA_TUTOR_SESSION_V2_ENABLED / YAYA_TUTOR_SESSION_BINDING_V2_ENABLED / YAYA_TUTOR_MAINLINE_V2_ENABLED / YAYA_TUTOR_EVIDENCE_V2_ENABLED / YAYA_ACTIVITY_V2_ENABLED / YAYA_NARRATIVE_V2_ENABLED / YAYA_PARENT_REPORT_V2_ENABLED / YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED / YAYA_ADMIN_OBSERVABILITY_V2_ENABLED / YAYA_OBSERVABILITY_STORE_V2_ENABLED / YAYA_REALTIME_USAGE_V2_ENABLED / YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED / YAYA_TUTOR_STRATEGY_V2_ENABLED / YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED / YAYA_SONGS_V2_ENABLED 并重启；V1 `/api/talk` 保留。',
  };
  assert.equal(evaluateV2ReleasePreflight(minimal).ok, true);
});

test('preflight collector reads a minimal temporary repo without network or mutation', () => {
  const root = mkdtempSync(join(tmpdir(), 'yaya-release-preflight-'));
  try {
    mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
    mkdirSync(join(root, 'docs', 'architecture'), { recursive: true });
    mkdirSync(join(root, 'docs', 'releases'), { recursive: true });
    mkdirSync(join(root, 'docs', 'adr'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      scripts: { test: 'a', build: 'b', 'test:ui': 'c', 'rollback:drill': 'd' },
    }));
    writeFileSync(join(root, 'package-lock.json'), '{}');
    writeFileSync(join(root, '.github', 'workflows', 'ci.yml'), '- run: npm ci\n- run: npm test\n- run: npm run build\n- run: npm run test:ui\nnode-version: 24\n');
    for (const relative of [
      'docs/architecture/v2-execution-status.md', 'docs/architecture/v2.5-baseline-audit.md',
      'docs/architecture/v2.5-phase1a-generative-tutor.md', 'docs/architecture/v2-memory-backup-privacy.md',
      'docs/architecture/v2.5-phase1b-session-persistence.md',
      'docs/architecture/v2.5-phase1c-tutor-mainline-pilot.md',
      'docs/architecture/v2.5-phase1d-tutor-evidence-closure.md',
      'docs/architecture/v2.5-phase1e-session-binding.md',
      'docs/architecture/v2.5-phase4-rule-evaluation-baseline.md',
      'docs/architecture/v2.5-phase4-rule-adaptation-gaps.md',
      'docs/architecture/v2.5-phase4-model-evaluator.md',
      'docs/architecture/v2.5-phase1-context-bundle.md',
      'docs/architecture/v2.5-phase4-evaluator-feedback-adaptation.md',
      'docs/architecture/v2.5-phase3-session-maintenance.md',
      'docs/architecture/v2.5-phase2-rag-concept-filter.md',
      'docs/architecture/v2.5-phase6-tutor-trace-lineage.md',
      'docs/architecture/v2.5-phase4-memory-semantic-recall.md',
      'docs/architecture/v2.5-phase4-control-intent-coverage.md',
      'docs/architecture/v2.5-phase4-retry-ceiling.md',
      'docs/architecture/v2.5-phase2d-same-tab-session-recovery.md',
      'docs/architecture/v2.5-phase4-prerequisite-aware-mastery-progression.md',
      'docs/architecture/v2.5-phase1-planner-gated-memory-recall.md',
      'docs/architecture/v2.5-phase2c-answer-evaluation-contract.md',
      'docs/architecture/v2.5-phase1-context-availability-budget.md',
      'docs/architecture/v2.5-phase2d-session-binding-lifecycle.md',
      'docs/architecture/v2.5-phase6-retrieval-provenance-trace.md',
      'docs/architecture/v2.5-phase4-memory-semantic-usage-accounting.md',
      'docs/architecture/v2.5-phase2g-generative-feedback-and-asking.md',
      'docs/architecture/v2.5-acceptance-readiness.md',
      'docs/architecture/v2-tutor-strategy.md', 'docs/architecture/v2-tutor-adaptive.md',
      'docs/architecture/v2-visual-activity.md',
      'docs/architecture/v2-visual-activity-art.md',
      'docs/architecture/v2-narrative-activity.md',
      'docs/architecture/v2-parent-report.md',
      'docs/architecture/v2-read-aloud-feedback.md',
      'docs/architecture/v2-provider-usage.md',
      'docs/architecture/v2-provider-usage-serverless.md',
      'docs/architecture/v2-vision-provider-usage.md',
      'docs/architecture/v2-tts-provider-usage.md',
      'docs/architecture/v2-voice-provider-usage.md',
      'docs/architecture/v2-server-latency.md',
      'docs/architecture/v2-rag-stage-latency.md',
      'docs/architecture/v2-admin-observability.md',
      'docs/architecture/v2-observability-persistence.md',
      'docs/architecture/v2-realtime-usage-local.md',
      'docs/architecture/v2-realtime-usage-server.md',
      'docs/architecture/v2-rollback-drill.md',
      'docs/architecture/v2-song-library.md', 'docs/releases/v2-release-rollback.md',
      'docs/architecture/v2-song-ui.md',
      'docs/adr/0053-mem0-oss-isolated-comparison.md',
      'docs/adr/0054-memory-backup-restore-and-privacy-compaction.md',
      'docs/adr/0055-phase5-advisory-tutor-strategy.md',
      'docs/adr/0056-phase6-provider-usage-accounting.md',
      'docs/adr/0057-song-library-license-ledger.md',
      'docs/adr/0058-phase6-release-preflight-and-rollback.md',
      'docs/adr/0059-phase5-tutor-strategy-execution.md',
      'docs/adr/0060-phase5-visual-choice-activity.md',
      'docs/adr/0061-phase5-story-roleplay-narrative.md',
      'docs/adr/0062-phase6-serverless-provider-usage.md',
      'docs/adr/0063-phase5-parent-report-and-readaloud-clues.md',
      'docs/adr/0064-phase6-local-server-latency-ledger.md',
      'docs/adr/0065-phase6-local-rollback-drill.md',
      'docs/adr/0066-phase5-song-license-metadata-ui.md',
      'docs/adr/0067-phase6-vision-provider-usage.md',
      'docs/adr/0068-phase6-tts-provider-usage.md',
      'docs/adr/0069-phase5-read-aloud-feedback.md',
      'docs/adr/0070-phase5-project-owned-activity-illustrations.md',
      'docs/adr/0071-phase6-admin-observability-panel.md',
      'docs/adr/0072-phase6-local-realtime-usage-capture.md',
      'docs/adr/0073-phase6-rag-stage-latency.md',
      'docs/adr/0074-phase6-local-observability-persistence.md',
      'docs/adr/0075-phase6-admin-voice-provider-usage.md',
      'docs/adr/0076-phase6-realtime-client-usage-aggregation.md',
      'docs/adr/0077-phase1a-tutor-generative-text-adapter.md',
      'docs/adr/0078-phase1b-durable-tutor-sessions-and-idempotency.md',
      'docs/adr/0079-phase1c-tutor-v2-text-mainline-pilot.md',
      'docs/adr/0080-phase1d-rule-evidence-closure.md',
      'docs/adr/0081-phase1e-tutor-session-binding.md',
      'docs/adr/0082-phase4-fixed-rule-engineering-evaluation-baseline.md',
      'docs/adr/0083-phase4-rule-adaptation-gap-remediation.md',
      'docs/adr/0084-phase4-rule-first-model-fallback-evaluator.md',
      'docs/adr/0085-phase1-bounded-context-bundle-and-memory-handoff.md',
      'docs/adr/0086-phase4-evaluator-feedback-action-adaptation.md',
      'docs/adr/0087-phase3-session-stale-processing-and-expiry-cleanup.md',
      'docs/adr/0088-phase2-rag-concept-filter-and-schema-v4.md',
      'docs/adr/0089-phase6-tutor-trace-lineage.md',
      'docs/adr/0090-phase4-memory-semantic-recall-with-rrf.md',
      'docs/adr/0091-phase4-control-intent-before-pending-answer.md',
      'docs/adr/0092-phase4-bounded-retry-ceiling-in-rule-core.md',
      'docs/adr/0093-phase2d-same-tab-tutor-session-recovery.md',
      'docs/adr/0094-phase4-prerequisite-aware-mastery-progression.md',
      'docs/adr/0095-phase1-planner-gated-memory-recall.md',
      'docs/adr/0096-phase2c-independent-answer-evaluation-contract.md',
      'docs/adr/0097-phase1-context-knowledge-unavailable-and-char-budget.md',
      'docs/adr/0098-phase2d-tutor-session-binding-rotate-and-revoke.md',
      'docs/adr/0099-phase6-real-retrieval-generation-latency-and-answer-verdict-in-trace.md',
      'docs/adr/0100-phase4-memory-semantic-provider-usage-accounting.md',
      'docs/adr/0101-phase2g-generative-feedback-and-ask-rewrite.md',
    ]) writeFileSync(join(root, relative), 'fixture');
    writeFileSync(join(root, 'docs/releases/v2-release-rollback.md'),
      '关闭 YAYA_MEMORY_V2_ENABLED YAYA_MEMORY_SEMANTIC_V2_ENABLED YAYA_TUTOR_V2_ENABLED YAYA_TUTOR_GENERATIVE_V2_ENABLED YAYA_TUTOR_EVALUATOR_V2_ENABLED YAYA_TUTOR_SESSION_V2_ENABLED YAYA_TUTOR_SESSION_BINDING_V2_ENABLED YAYA_TUTOR_MAINLINE_V2_ENABLED YAYA_TUTOR_EVIDENCE_V2_ENABLED YAYA_ACTIVITY_V2_ENABLED YAYA_NARRATIVE_V2_ENABLED YAYA_PARENT_REPORT_V2_ENABLED YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED YAYA_ADMIN_OBSERVABILITY_V2_ENABLED YAYA_OBSERVABILITY_STORE_V2_ENABLED YAYA_REALTIME_USAGE_V2_ENABLED YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED YAYA_TUTOR_STRATEGY_V2_ENABLED YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED YAYA_SONGS_V2_ENABLED 并重启；V1 `/api/talk` 保留。');
    const evidence = collectV2ReleaseEvidence(root);
    assert.equal(evidence.flags.every((flag) => flag.defaultOff), true);
    assert.equal(evidence.docs.architecture_v2_song_library_md, true);
    assert.equal(runV2ReleasePreflight(root).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
