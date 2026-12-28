// Server-side V2 feature flags. All flags are disabled unless explicitly set.
// The knowledge RAG path stays isolated from V1 guideProvider/rag/.

export const V2_FEATURE_FLAGS = Object.freeze({
  knowledge: 'YAYA_KNOWLEDGE_V2_ENABLED',
  tutor: 'YAYA_TUTOR_V2_ENABLED',
  tutorGenerative: 'YAYA_TUTOR_GENERATIVE_V2_ENABLED',
  tutorEvaluator: 'YAYA_TUTOR_EVALUATOR_V2_ENABLED',
  tutorSession: 'YAYA_TUTOR_SESSION_V2_ENABLED',
  tutorMainline: 'YAYA_TUTOR_MAINLINE_V2_ENABLED',
  tutorEvidence: 'YAYA_TUTOR_EVIDENCE_V2_ENABLED',
  tutorSessionBinding: 'YAYA_TUTOR_SESSION_BINDING_V2_ENABLED',
  memory: 'YAYA_MEMORY_V2_ENABLED',
  memorySemantic: 'YAYA_MEMORY_SEMANTIC_V2_ENABLED',
  obsidian: 'YAYA_OBSIDIAN_V2_ENABLED',
  activity: 'YAYA_ACTIVITY_V2_ENABLED',
  narrative: 'YAYA_NARRATIVE_V2_ENABLED',
  readAloudFeedback: 'YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED',
  parentReport: 'YAYA_PARENT_REPORT_V2_ENABLED',
  adminObservability: 'YAYA_ADMIN_OBSERVABILITY_V2_ENABLED',
  observabilityStore: 'YAYA_OBSERVABILITY_STORE_V2_ENABLED',
  realtimeUsage: 'YAYA_REALTIME_USAGE_V2_ENABLED',
  realtimeUsageReporting: 'YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED',
  strategy: 'YAYA_TUTOR_STRATEGY_V2_ENABLED',
  strategyExecution: 'YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED',
  songs: 'YAYA_SONGS_V2_ENABLED',
});

function environment(env) {
  if (env && typeof env === 'object') return env;
  return typeof process !== 'undefined' && process.env ? process.env : {};
}

export function isV2FeatureEnabled(feature, env) {
  const key = V2_FEATURE_FLAGS[feature];
  if (!key) throw new TypeError(`unknown_v2_feature:${String(feature)}`);
  const value = environment(env)[key];
  return typeof value === 'string' && ['1', 'true'].includes(value.trim().toLowerCase());
}

export function describeV2FeatureFlags(env) {
  const current = environment(env);
  return Object.fromEntries(
    Object.entries(V2_FEATURE_FLAGS).map(([feature, key]) => [
      feature,
      { env: key, enabled: isV2FeatureEnabled(feature, current) },
    ]),
  );
}
