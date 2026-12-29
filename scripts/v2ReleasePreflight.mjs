// Local Phase 6 release/rollback evidence preflight.
// Usage: node scripts/v2ReleasePreflight.mjs
// Exit 0 only when local static/evidence checks pass; does not deploy or mutate data.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { V2_FEATURE_FLAGS, isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { evaluateV2ReleasePreflight } from '../shared/v2ReleasePreflight.mjs';

const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REQUIRED_DOCS = [
  'docs/architecture/v2-execution-status.md',
  'docs/architecture/v2.5-baseline-audit.md',
  'docs/architecture/v2.5-phase1a-generative-tutor.md',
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
  'docs/architecture/v2-memory-backup-privacy.md',
  'docs/architecture/v2-tutor-strategy.md',
  'docs/architecture/v2-tutor-adaptive.md',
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
  'docs/architecture/v2-song-library.md',
  'docs/architecture/v2-song-ui.md',
  'docs/releases/v2-release-rollback.md',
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
];

export function collectV2ReleaseEvidence(repoRoot = DEFAULT_REPO_ROOT) {
  const root = resolve(repoRoot);
  const read = (relative) => {
    const path = join(root, relative);
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  };
  const packageJson = JSON.parse(read('package.json') || '{}');
  const docs = Object.fromEntries(REQUIRED_DOCS.map((relative) => [
    relative.replace(/^docs\//, '').replace(/[^a-z0-9]+/gi, '_'),
    existsSync(join(root, relative)),
  ]));
  const flags = Object.entries(V2_FEATURE_FLAGS).map(([feature, env]) => ({
    feature,
    env,
    defaultOff: isV2FeatureEnabled(feature, {}) === false
      && isV2FeatureEnabled(feature, { [env]: '0' }) === false
      && isV2FeatureEnabled(feature, { [env]: 'false' }) === false,
  }));
  return {
    flags,
    packageScripts: packageJson.scripts || {},
    ciWorkflow: read('.github/workflows/ci.yml'),
    hasPackageLock: existsSync(join(root, 'package-lock.json')),
    docs,
    rollbackRunbook: read('docs/releases/v2-release-rollback.md'),
  };
}

export function runV2ReleasePreflight(repoRoot = DEFAULT_REPO_ROOT) {
  return evaluateV2ReleasePreflight(collectV2ReleaseEvidence(repoRoot));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = runV2ReleasePreflight();
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
