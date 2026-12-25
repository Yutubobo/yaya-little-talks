// Isolated engineering comparison: Yaya self-built SQLite memory vs real Mem0 OSS.
// Opt-in only. This file is never imported by server/, shared/, src/ or production builds.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

if (process.env.YAYA_MEM0_ISOLATED_POC !== '1') {
  console.error('Refusing to run: set YAYA_MEM0_ISOLATED_POC=1 explicitly for this isolated POC.');
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const experimentRoot = resolve(here);
const dataRoot = join(experimentRoot, '.data');
const productionMemoryRoot = resolve(repoRoot, 'memory', '.data');
const datasetPath = join(experimentRoot, 'dataset.json');
const dataset = JSON.parse(readFileSync(datasetPath, 'utf8'));
const { createMemoryService } = await import('../../../server/memoryService.mjs');

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function fingerprintDirectory(directory) {
  if (!existsSync(directory)) return { exists: false, files: [] };
  const files = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else {
        files.push({
          name: relative(directory, full).replaceAll('\\', '/'),
          bytes: info.size,
          sha256: createHash('sha256').update(readFileSync(full)).digest('hex'),
        });
      }
    }
  };
  walk(directory);
  return { exists: true, files: files.sort((a, b) => a.name.localeCompare(b.name)) };
}

function scanProductionWiring() {
  const roots = ['server', 'shared', 'src', 'functions', '.github'].map((part) => join(repoRoot, part));
  roots.push(join(repoRoot, 'package.json'), join(repoRoot, 'vite.config.ts'));
  const hits = [];
  const extensions = new Set(['.mjs', '.js', '.ts', '.tsx', '.json', '.yml', '.yaml']);
  const walk = (path) => {
    if (!existsSync(path)) return;
    const info = statSync(path);
    if (info.isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
      return;
    }
    if (!extensions.has(path.slice(path.lastIndexOf('.')))) return;
    const text = readFileSync(path, 'utf8');
    if (/mem0(?:ai|_oss|[-_ ]oss)?/i.test(text)) {
      hits.push(relative(repoRoot, path).replaceAll('\\', '/'));
    }
  };
  for (const root of roots) walk(root);
  return { scannedRoots: ['server', 'shared', 'src', 'functions', '.github', 'package.json', 'vite.config.ts'], hits };
}

const beforeProduction = fingerprintDirectory(productionMemoryRoot);
mkdirSync(dataRoot, { recursive: true });
const runDirectory = mkdtempSync(join(dataRoot, 'run-'));
const mem0Directory = join(runDirectory, 'mem0');
const mem0Home = join(mem0Directory, 'mem0-home');
const selfDirectory = join(runDirectory, 'self');
const tempDirectory = join(runDirectory, 'tmp');
mkdirSync(mem0Home, { recursive: true });
mkdirSync(selfDirectory, { recursive: true });
mkdirSync(tempDirectory, { recursive: true });

assert(isInside(dataRoot, runDirectory), 'run directory must be under experiment data');
assert(!isInside(productionMemoryRoot, runDirectory), 'run directory must not be under production memory/.data');
assert(isInside(runDirectory, join(mem0Directory, 'qdrant')), 'Mem0 qdrant path must stay in run directory');
assert(isInside(runDirectory, join(mem0Directory, 'history.sqlite3')), 'Mem0 history DB must stay in run directory');

const pythonPath = join(repoRoot, '.venv-mem0-poc', 'Scripts', 'python.exe');
assert(existsSync(pythonPath), 'isolated .venv-mem0-poc is required');
const mem0ResultPath = join(mem0Directory, 'result.json');
const python = spawnSync(
  pythonPath,
  [
    join(experimentRoot, 'mem0_runner.py'),
    '--data-dir', mem0Directory,
    '--dataset', datasetPath,
    '--output', mem0ResultPath,
  ],
  {
    cwd: experimentRoot,
    env: {
      ...process.env,
      YAYA_MEM0_ISOLATED_POC: '1',
      MEM0_TELEMETRY: 'false',
      MEM0_DIR: mem0Home,
      HOME: mem0Home,
      USERPROFILE: mem0Home,
      TMP: tempDirectory,
      TEMP: tempDirectory,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    },
    encoding: 'utf8',
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
  },
);
if (python.error) throw python.error;
if (python.status !== 0) {
  console.error(python.stdout);
  console.error(python.stderr);
  throw new Error(`Mem0 runner failed with exit ${python.status}`);
}
const mem0 = JSON.parse(readFileSync(mem0ResultPath, 'utf8'));

const selfDbPath = join(selfDirectory, 'memory.sqlite3');
const selfEnv = (name) => ({
  YAYA_MEMORY_V2_ENABLED: '1',
  YAYA_MEMORY_DB_PATH: selfDbPath,
}[name]);

function expectOk(result, label) {
  assert(result.status === 200, `${label}: HTTP/service status ${result.status}: ${JSON.stringify(result.body)}`);
  return result.body;
}

const selfService = createMemoryService(selfEnv, { cwd: selfDirectory });
const contentToKey = new Map();
const selfProviderCalls = [];
const timings = [];

for (const item of dataset.memories) {
  const submitted = expectOk(selfService.submitCandidates({
    learnerId: dataset.learnerId,
    candidates: [{
      type: item.type,
      content: item.content,
      confidence: 0.85,
      importance: 0.6,
      structuredData: { key: item.key, synthetic: true, notMastery: true },
    }],
  }), `submit ${item.key}`);
  assert(submitted.counts.created === 1, `submit ${item.key} created once`);
  expectOk(selfService.update({
    learnerId: dataset.learnerId,
    id: submitted.outcomes[0].memoryId,
    status: 'confirmed',
  }), `confirm ${item.key}`);
  contentToKey.set(item.content, item.key);
}

function selfRecall(query, learnerId = dataset.learnerId) {
  const started = performance.now();
  const body = expectOk(selfService.recall({ learnerId, query, limit: 3, maxChars: 1200 }), `recall ${query}`);
  timings.push(performance.now() - started);
  selfProviderCalls.push(body.providerCalls);
  return {
    keys: body.items.map((item) => contentToKey.get(item.content) || 'unknown'),
    count: body.count,
    reason: body.reason,
  };
}

const selfQueries = dataset.queries.map((testCase) => {
  const observed = selfRecall(testCase.query);
  return {
    id: testCase.id,
    expected: testCase.expected,
    returned: observed.keys,
    hitAt3: observed.keys.includes(testCase.expected),
  };
});
const selfNegatives = dataset.negativeQueries.map((testCase) => {
  const observed = selfRecall(testCase.query);
  return { id: testCase.id, returned: observed.keys, injected: observed.count > 0 };
});

const otherContent = dataset.otherLearnerMemory.content;
{
  const submitted = expectOk(selfService.submitCandidates({
    learnerId: dataset.otherLearnerId,
    candidates: [{
      type: dataset.otherLearnerMemory.type,
      content: otherContent,
      confidence: 0.85,
      importance: 0.6,
      structuredData: { key: dataset.otherLearnerMemory.key, synthetic: true, notMastery: true },
    }],
  }), 'submit other learner');
  expectOk(selfService.update({
    learnerId: dataset.otherLearnerId,
    id: submitted.outcomes[0].memoryId,
    status: 'confirmed',
  }), 'confirm other learner');
  contentToKey.set(otherContent, dataset.otherLearnerMemory.key);
}
const selfCrossAlpha = selfRecall(dataset.otherLearnerQuery);
const selfOtherOwn = selfRecall(dataset.otherLearnerQuery, dataset.otherLearnerId);

const tempSubmitted = expectOk(selfService.submitCandidates({
  learnerId: dataset.learnerId,
  candidates: [{
    type: 'profile',
    content: dataset.temporaryMemory,
    confidence: 0.85,
    importance: 0.6,
    structuredData: { key: 'temporary', synthetic: true, notMastery: true },
  }],
}), 'submit temporary');
const tempId = tempSubmitted.outcomes[0].memoryId;
expectOk(selfService.update({ learnerId: dataset.learnerId, id: tempId, status: 'confirmed' }), 'confirm temporary');
contentToKey.set(dataset.temporaryMemory, 'temporary');
const selfBeforeDelete = selfRecall(dataset.temporaryQuery);
expectOk(selfService.remove({ learnerId: dataset.learnerId, id: tempId }), 'delete temporary');
const selfAfterDelete = selfRecall(dataset.temporaryQuery);
const selfPendingTimings = timings.splice(0);

selfService.close();
const reopenedSelf = createMemoryService(selfEnv, { cwd: selfDirectory });
const persistedSelf = expectOk(reopenedSelf.summary({ learnerId: dataset.learnerId }), 'summary reopened');
reopenedSelf.close();
const selfPersistenceExpected = dataset.memories.length; // temporary memory was deleted before close
assert(persistedSelf.confirmed === selfPersistenceExpected, 'self-built SQLite persisted confirmed memories across reopen');

// Reopen a fresh handle because close() clears the service's DB handle, not its methods.
const desktopService = createMemoryService(selfEnv, { cwd: selfDirectory });
const alphaSummaryBeforeClear = expectOk(desktopService.summary({ learnerId: dataset.learnerId }), 'alpha summary');
const betaSummaryBeforeClear = expectOk(desktopService.summary({ learnerId: dataset.otherLearnerId }), 'beta summary');
expectOk(desktopService.clearLearner({ learnerId: dataset.learnerId }), 'clear alpha');
const alphaSummaryAfterClear = expectOk(desktopService.summary({ learnerId: dataset.learnerId }), 'alpha after clear');
const betaSummaryAfterClear = expectOk(desktopService.summary({ learnerId: dataset.otherLearnerId }), 'beta after clear');
desktopService.close();

function summaryMetrics(queries, negatives) {
  const positives = queries.length;
  const hits = queries.filter((item) => item.hitAt3).length;
  const injected = negatives.filter((item) => item.injected).length;
  return {
    positiveHitsAt3: hits,
    positiveQueries: positives,
    positiveRecallAt3: Number((hits / positives).toFixed(4)),
    negativeQueries: negatives.length,
    negativeInjected: injected,
    negativeMissRate: Number((1 - injected / negatives.length).toFixed(4)),
  };
}

function latencyStats(values) {
  if (!values.length) return { meanMs: null, p95Ms: null };
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  return {
    meanMs: Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(3)),
    p95Ms: Number(percentile(0.95).toFixed(3)),
    samples: values.length,
  };
}

const selfResult = {
  engine: {
    name: 'self-built Node SQLite Memory Service',
    schemaVersion: 1,
    embedder: 'deterministic lexical/structured scorer',
    providerCalls: [...new Set(selfProviderCalls)].join(','),
  },
  retrieval: {
    queries: selfQueries,
    negatives: selfNegatives,
    metrics: summaryMetrics(selfQueries, selfNegatives),
    latency: latencyStats(selfPendingTimings),
  },
  learnerIsolation: {
    alphaSearchReturnedOtherLearner: selfCrossAlpha.keys,
    otherLearnerOwnSearchContainsExpected: selfOtherOwn.keys.includes(dataset.otherLearnerMemory.key),
    alphaAfterDeleteAll: alphaSummaryAfterClear.total,
    otherLearnerAfterAlphaDeleteAll: betaSummaryAfterClear.total,
    alphaBeforeClear: alphaSummaryBeforeClear.confirmed,
    otherLearnerBeforeClear: betaSummaryBeforeClear.confirmed,
  },
  deletion: {
    singleDeleteFoundBefore: selfBeforeDelete.keys.includes('temporary'),
    singleDeleteReturnedAfter: selfAfterDelete.keys,
    singleDeleteStillRecalled: selfAfterDelete.keys.includes('temporary'),
    alphaAfterClearTotal: alphaSummaryAfterClear.total,
    otherLearnerStillHasMemory: betaSummaryAfterClear.confirmed > 0,
  },
  persistence: {
    entriesBeforeClose: alphaSummaryBeforeClear.total,
    entriesAfterReopen: persistedSelf.total,
    reopenMatched: persistedSelf.total === selfPersistenceExpected,
  },
};

const afterProduction = fingerprintDirectory(productionMemoryRoot);
assert(
  JSON.stringify(beforeProduction) === JSON.stringify(afterProduction),
  'production memory/.data fingerprint changed during isolated POC',
);
assert(mem0.engine.llmCalls === 0, 'Mem0 guard LLM must have zero calls');
assert(selfResult.engine.providerCalls === '0', 'self-built recall must report providerCalls=0');
assert(mem0.learnerIsolation.alphaSearchReturnedOtherLearner.length === 0, 'Mem0 learner isolation');
assert(selfCrossAlpha.keys.length === 0, 'self-built learner isolation');
assert(mem0.learnerIsolation.alphaAfterDeleteAll === 0, 'Mem0 learner delete_all');
assert(mem0.learnerIsolation.otherLearnerAfterAlphaDeleteAll === 1, 'Mem0 other learner survives delete_all');
assert(selfResult.learnerIsolation.alphaAfterDeleteAll === 0, 'self-built clear learner');
assert(selfResult.learnerIsolation.otherLearnerAfterAlphaDeleteAll === 1, 'self-built other learner survives clear');
assert(mem0.persistence.reopenMatched, 'Mem0 persistence reopen');
assert(selfResult.persistence.reopenMatched, 'self-built persistence reopen');
assert(!mem0.deletion.singleDeleteStillRecalled, 'Mem0 single delete removes the vector');
assert(!selfResult.deletion.singleDeleteStillRecalled, 'self-built single delete removes recall');
assert(mem0.engine.telemetry.includes('disabled'), 'Mem0 telemetry disabled');
const wiring = scanProductionWiring();
assert(wiring.hits.length === 0, `Mem0 POC must not be wired into production; hits: ${wiring.hits.join(', ')}`);

const summary = {
  generatedAt: new Date().toISOString(),
  kind: 'synthetic-isolated-engineering-comparison-not-learning-outcome',
  flag: 'YAYA_MEM0_ISOLATED_POC=1',
  productionWiring: wiring,
  isolation: {
    runDirectory: relative(repoRoot, runDirectory).replaceAll('\\', '/'),
    mem0DataUnderExperimentOnly: true,
    mem0DependencyEnvironment: '.venv-mem0-poc (gitignored, not used by Node app)',
    productionMemoryExistedBefore: beforeProduction.exists,
    productionMemoryExistedAfter: afterProduction.exists,
    productionMemoryFingerprintUnchanged: true,
    productionMemoryFilesHashed: beforeProduction.files.length,
  },
  selfBuilt: selfResult,
  mem0Oss: mem0,
  comparison: [
    {
      dimension: 'synthetic positive Recall@3',
      selfBuilt: selfResult.retrieval.metrics.positiveRecallAt3,
      mem0OssWithDeterministicLexicalEmbedder: mem0.retrieval.metrics.positiveRecallAt3,
    },
    {
      dimension: 'synthetic negative miss rate (higher is better)',
      selfBuilt: selfResult.retrieval.metrics.negativeMissRate,
      mem0OssWithDeterministicLexicalEmbedder: mem0.retrieval.metrics.negativeMissRate,
    },
    {
      dimension: 'additional memory rows after same-content add',
      selfBuilt: 'duplicate outcome; no additional row (existing tests)',
      mem0OssInferFalse: mem0.writeBehavior.duplicateAddCreatedAdditionalRow ? 'one additional vector row' : 'none',
    },
    {
      dimension: 'individual/learner deletion privacy',
      selfBuilt: 'hard-deletes current rows/versions/links/access events in one transaction (in-process WAL remains; media erasure pending)',
      mem0Oss: 'invalidates vectors; SQLite history still stores old_memory text after delete/delete_all',
    },
  ],
  interpretationBoundaries: [
    'Mem0 OSS was exercised with infer=False, its real local Qdrant vector store and SQLite history store, plus a harness-injected deterministic lexical embedder; no remote LLM or remote embedding calls were made.',
    'This is not Mem0 semantic retrieval quality, not LLM extraction quality, not production performance, and not real teaching evaluation.',
    'The self-built service uses its production lexical scorer; Mem0 uses a hashed lexical vector proxy so that both can run fully local with synthetic inputs. Different scoring methods make quality numbers only a smoke-level contrast.',
    'No production server route, package.json dependency, database, backup or LearningEvidence/Mastery was changed or read for content; production memory/.data was fingerprinted only to prove it stayed untouched.',
  ],
};

const resultsDirectory = join(experimentRoot, 'results');
mkdirSync(resultsDirectory, { recursive: true });
const resultsPath = join(resultsDirectory, 'mem0-oss-isolated-comparison.json');
writeFileSync(resultsPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({
  resultsPath: relative(repoRoot, resultsPath).replaceAll('\\', '/'),
  runDirectory: summary.isolation.runDirectory,
  selfBuilt: selfResult.retrieval.metrics,
  mem0Oss: mem0.retrieval.metrics,
  mem0LlmCalls: mem0.engine.llmCalls,
  mem0HistoryResidualAfterLearnerDeleteAll: mem0.deletion.deletedHistoryRowsStillContainingOldMemory,
  productionMemoryFingerprintUnchanged: true,
}, null, 2));
