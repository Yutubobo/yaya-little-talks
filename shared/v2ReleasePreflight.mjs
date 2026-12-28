// Phase 6 release-readiness evidence checks. This is a local preflight, not a
// remote CI result, deployment approval, or real-device acceptance.

const ENV_NAME_PATTERN = /^YAYA_[A-Z0-9_]+_ENABLED$/;
const REQUIRED_SCRIPTS = ['test', 'build', 'test:ui', 'rollback:drill'];
const REQUIRED_CI_LINES = [
  ['npm_ci', /(?:^|\n)\s*- run:\s*npm ci\s*(?:\n|$)/],
  ['npm_test', /(?:^|\n)\s*- run:\s*npm test\s*(?:\n|$)/],
  ['npm_build', /(?:^|\n)\s*- run:\s*npm run build\s*(?:\n|$)/],
  ['playwright', /(?:^|\n)\s*- run:\s*npm run test:ui\s*(?:\n|$)/],
  ['node_24', /node-version:\s*['"]?24['"]?\s*(?:\n|$)/],
];
const REQUIRED_ROLLBACK_MARKERS = [
  'YAYA_MEMORY_V2_ENABLED',
  'YAYA_MEMORY_SEMANTIC_V2_ENABLED',
  'YAYA_TUTOR_V2_ENABLED',
  'YAYA_TUTOR_GENERATIVE_V2_ENABLED',
  'YAYA_TUTOR_EVALUATOR_V2_ENABLED',
  'YAYA_TUTOR_SESSION_V2_ENABLED',
  'YAYA_TUTOR_SESSION_BINDING_V2_ENABLED',
  'YAYA_TUTOR_MAINLINE_V2_ENABLED',
  'YAYA_TUTOR_EVIDENCE_V2_ENABLED',
  'YAYA_ACTIVITY_V2_ENABLED',
  'YAYA_NARRATIVE_V2_ENABLED',
  'YAYA_PARENT_REPORT_V2_ENABLED',
  'YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED',
  'YAYA_ADMIN_OBSERVABILITY_V2_ENABLED',
  'YAYA_OBSERVABILITY_STORE_V2_ENABLED',
  'YAYA_REALTIME_USAGE_V2_ENABLED',
  'YAYA_REALTIME_USAGE_REPORTING_V2_ENABLED',
  'YAYA_TUTOR_STRATEGY_V2_ENABLED',
  'YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED',
  'YAYA_SONGS_V2_ENABLED',
  'V1 `/api/talk`',
];

/**
 * Pure checks over collected evidence. Keeping this independent of fs makes
 * the gate deterministic and easy to unit test without a real GitHub run.
 */
export function evaluateV2ReleasePreflight(evidence) {
  const checks = [];
  const add = (id, ok, detail = '') => checks.push({ id, ok: ok === true, detail });
  const flags = Array.isArray(evidence?.flags) ? evidence.flags : [];
  add('feature_flags_present', flags.length >= 5, `count=${flags.length}`);
  for (const flag of flags) {
    add(`flag_${flag.feature}_default_off`, flag.defaultOff === true, flag.env || '');
    add(`flag_${flag.feature}_env_name`, ENV_NAME_PATTERN.test(String(flag.env || '')), flag.env || '');
  }
  const scripts = evidence?.packageScripts || {};
  for (const script of REQUIRED_SCRIPTS) add(`script_${script}`, typeof scripts[script] === 'string' && scripts[script].length > 0);
  const ciWorkflow = String(evidence?.ciWorkflow || '');
  for (const [name, pattern] of REQUIRED_CI_LINES) add(`ci_${name}`, pattern.test(ciWorkflow));
  add('package_lock_present', evidence?.hasPackageLock === true);
  const docs = evidence?.docs || {};
  for (const [id, ok] of Object.entries(docs)) add(`doc_${id}`, ok === true);
  const rollback = String(evidence?.rollbackRunbook || '');
  for (const marker of REQUIRED_ROLLBACK_MARKERS) add(`rollback_mentions_${marker.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`, rollback.includes(marker));
  add('rollback_default_off_restart', /关闭|unset|设为\s*0|set .*0/i.test(rollback) && /重启|restart/i.test(rollback));
  return {
    ok: checks.every((check) => check.ok),
    checks,
    failed: checks.filter((check) => !check.ok).map((check) => check.id),
    limitations: [
      '本地预检不证明 GitHub 远端 CI 已运行/通过，也不代表发布获批或真实用户验收。',
      '没有调用真实 Provider、GPU、真实移动设备或生产部署。',
      '默认关闭是回滚基础；禁用 flag 不删除本机记忆/证据数据。',
    ],
  };
}

export { REQUIRED_ROLLBACK_MARKERS, REQUIRED_CI_LINES, ENV_NAME_PATTERN };
