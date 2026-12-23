import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { buildConceptGraph, conceptById, prerequisitesOf } from '../src/lib/conceptGraph.ts';
import {
  AGENT_PROMPT_VERSIONS,
  RULE_TEMPLATE_MODEL_VERSION,
  buildAgentRun,
  validateAgentRun,
} from '../src/lib/agentContracts.ts';
import {
  KNOWLEDGE_ANALYSIS_SCHEMA_VERSION,
  VOICE_SCRIPT_SCHEMA_VERSION,
  buildKnowledgeAnalysis,
  buildVoiceScripts,
  runKnowledgeAgents,
  sourceRefKey,
  validateKnowledgeAnalysis,
  validateVoiceScripts,
} from '../src/lib/knowledgeAgents.ts';

const course = createBuiltinCoursePackage();
const graph = buildConceptGraph(course);
const NOW_MS = Date.parse('2026-12-21T14:00:00.000Z');

test('Knowledge Analyst 规则模板：从概念图与课程来源生成可校验分析，不改图/课程、不写掌握', () => {
  const benchmark = JSON.stringify({ graph, course });
  const wordResult = runKnowledgeAgents(graph, { conceptId: 'word:milk', course, nowMs: NOW_MS });
  assert.ok(wordResult.analysis);
  const analysis = wordResult.analysis;
  assert.equal(analysis.conceptId, 'word:milk');
  assert.equal(analysis.analysisId, 'analysis:word:milk:v1');
  assert.equal(analysis.schemaVersion, KNOWLEDGE_ANALYSIS_SCHEMA_VERSION);
  assert.deepEqual(analysis.prerequisites, []);
  assert.ok(analysis.plainExplanation.includes('milk'));
  assert.ok(analysis.keyPoints.length >= 3);
  assert.ok(analysis.examples.length >= 1);
  assert.ok(analysis.examples.some((item) => item.example.includes('More milk')));
  assert.ok(analysis.commonConfusions.some((item) => item.confusion.includes('water')));
  assert.ok(analysis.commonConfusions.some((item) => item.explanation === undefined && item.correction.includes('Agent 不能写学习状态')));
  assert.match(analysis.ageAdaptation, /23–24 个月/);
  assert.equal(analysis.modelVersion, RULE_TEMPLATE_MODEL_VERSION);
  assert.equal(analysis.promptVersion, AGENT_PROMPT_VERSIONS.knowledge_analyst);
  assert.ok(analysis.confidence > 0 && analysis.confidence <= 0.85);
  assert.deepEqual(validateKnowledgeAnalysis(analysis, graph), { ok: true, errors: [] });

  // 别名与确定性：milk 解析到 word:milk；同一 nowMs 的分析/脚本/AgentRun 完全一致。
  const again = runKnowledgeAgents(graph, { conceptId: 'milk', course, nowMs: NOW_MS });
  assert.deepEqual({ ...again, taskResults: undefined }, { ...wordResult, taskResults: undefined });
  // C：统一 AgentResult 带 wall-clock startedAt/finishedAt/durationMs，不属于确定性输出；
  // 其余（role/taskId/status/mode/output/attempts/fallback/validation/evidenceIds/sourceRefKeys）必须一致。
  const deterministicResult = (item) => {
    const { startedAt, finishedAt, durationMs, ...rest } = item;
    assert.ok(!Number.isNaN(Date.parse(startedAt)));
    assert.ok(!Number.isNaN(Date.parse(finishedAt)));
    assert.ok(durationMs >= 0);
    return rest;
  };
  assert.equal(again.taskResults.length, wordResult.taskResults.length);
  assert.deepEqual(again.taskResults.map(deterministicResult), wordResult.taskResults.map(deterministicResult));
  // 只读：函数不修改输入图/课程，也不产生任何持久化对象。
  assert.equal(JSON.stringify({ graph, course }), benchmark, '分析过程不得改写概念图/课程');

  // 有先修的概念：sentence / reading 的 prerequisites 是概念图中的直接先修。
  const sentence = buildKnowledgeAnalysis(graph, { conceptId: 'sentence:meal-more-milk', course });
  assert.ok(sentence);
  assert.deepEqual(sentence.prerequisites, ['word:milk']);
  assert.ok(sentence.examples.some((item) => item.context === '句中的目标词' && item.example === 'milk'));
  const reading = buildKnowledgeAnalysis(graph, { conceptId: 'reading:bathtub-safari:2', course });
  assert.ok(reading);
  assert.deepEqual(reading.prerequisites, ['reading:bathtub-safari:1', 'word:water']);
  assert.ok(reading.keyPoints.some((item) => item.explanation.includes('直接先备')));
  assert.ok(reading.sourceRefs.some((source) => source.page === 3));
  assert.deepEqual(validateKnowledgeAnalysis(reading, graph), { ok: true, errors: [] });
});

test('AgentRun 与 Voice Script：只跑两个只读 Agent，版本/sourceRefs/置信度/分段完整', () => {
  const result = runKnowledgeAgents(graph, { conceptId: 'word:milk', course, nowMs: NOW_MS });
  assert.ok(result.analysis);
  assert.equal(result.agentRuns.length, 2);
  assert.deepEqual(result.agentRuns.map((run) => run.agent), ['knowledge_analyst', 'voice_script']);
  for (const run of result.agentRuns) {
    assert.equal(run.mode, 'rule-template');
    assert.equal(run.modelVersion, RULE_TEMPLATE_MODEL_VERSION);
    assert.equal(run.status, 'ok');
    assert.equal(run.conceptId, 'word:milk');
    assert.equal(run.startedAt, new Date(NOW_MS).toISOString());
    assert.equal(run.durationMs, 0, '规则模板无模型调用耗时');
    assert.ok(run.promptVersion.startsWith('yaya-'));
    assert.ok(run.inputHash.startsWith('fnv1a-'));
    assert.ok(run.sourceRefKeys.length > 0);
    assert.deepEqual(validateAgentRun(run), { ok: true, errors: [] });
  }
  assert.equal(result.agentRuns[0].promptVersion, AGENT_PROMPT_VERSIONS.knowledge_analyst);
  assert.equal(result.agentRuns[1].promptVersion, AGENT_PROMPT_VERSIONS.voice_script);
  assert.equal(result.agentRuns[0].schemaVersion, KNOWLEDGE_ANALYSIS_SCHEMA_VERSION);
  assert.equal(result.agentRuns[1].schemaVersion, VOICE_SCRIPT_SCHEMA_VERSION);
  assert.equal(result.agentRuns[0].confidence, result.analysis.confidence);
  assert.equal(result.agentRuns[1].confidence, null);

  const scripts = result.voiceScripts;
  assert.ok(scripts.length >= 3 && scripts.length <= 6);
  assert.deepEqual(validateVoiceScripts(scripts, result.analysis), { ok: true, errors: [] });
  scripts.forEach((script, index) => {
    assert.equal(script.segmentIndex, index);
    assert.equal(script.analysisId, result.analysis.analysisId);
    assert.equal(script.schemaVersion, VOICE_SCRIPT_SCHEMA_VERSION);
    assert.ok(script.id.includes(result.analysis.analysisId));
    assert.ok(script.text.length > 0);
    assert.ok(script.estimatedSeconds >= 2);
    assert.ok(script.pauseAfterMs >= 500);
    assert.ok(['zh-CN', 'mixed', 'en-US'].includes(script.language));
    assert.deepEqual(script.sourceRefs, result.analysis.sourceRefs.map(sourceRefKey));
  });
  assert.ok(scripts.some((script) => script.title === '容易混淆的地方'));
  assert.ok(scripts.some((script) => script.text.includes('听过只代表听过')));

  // 不存在的概念：返回 error run（不是 ok），不编造分析/语音。
  const missing = runKnowledgeAgents(graph, { conceptId: 'word:ghost', course, nowMs: NOW_MS });
  assert.equal(missing.analysis, null);
  assert.deepEqual(missing.voiceScripts, []);
  assert.equal(missing.error, 'concept_not_found');
  assert.equal(missing.agentRuns.length, 1);
  assert.equal(missing.agentRuns[0].status, 'error');
  assert.equal(missing.agentRuns[0].error, 'concept_not_found');
  assert.equal(missing.agentRuns[0].confidence, null);
  assert.equal(missing.agentRuns[0].sourceRefKeys.length, 0);
  assert.deepEqual(validateAgentRun(missing.agentRuns[0]), { ok: true, errors: [] });
});

test('验证器：拒绝缺来源、坏置信度、非直接先修、未知来源、坏分段/语言/序号与坏 AgentRun', () => {
  const analysis = buildKnowledgeAnalysis(graph, { conceptId: 'reading:bathtub-safari:2', course });
  assert.ok(analysis);
  const cloneAnalysis = () => structuredClone(analysis);
  const expectAnalysisError = (mutate, pattern) => {
    const copy = cloneAnalysis();
    mutate(copy);
    const result = validateKnowledgeAnalysis(copy, graph);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => pattern.test(error)), result.errors.join(' | '));
  };
  expectAnalysisError((copy) => { copy.sourceRefs = []; }, /sourceRefs 不能为空/);
  expectAnalysisError((copy) => { copy.confidence = 1.2; }, /confidence 越界/);
  expectAnalysisError((copy) => { copy.prerequisites = ['word:milk']; }, /非直接先修/);
  expectAnalysisError((copy) => { copy.sourceRefs = [{ ...copy.sourceRefs[0], quoteHash: 'fnv1a-deadbeef' }]; }, /不属于该概念/);
  expectAnalysisError((copy) => { copy.analysisId = 'analysis:wrong:v1'; }, /analysisId 与 conceptId 不匹配/);
  expectAnalysisError((copy) => { copy.modelVersion = 'gpt-5'; }, /modelVersion 不是当前支持的规则模板版本/);
  expectAnalysisError((copy) => { copy.promptVersion = 'other-prompt'; }, /promptVersion 与 Knowledge Analyst 不匹配/);
  expectAnalysisError((copy) => { copy.keyPoints = []; }, /keyPoints 为空/);
  assert.deepEqual(validateKnowledgeAnalysis(null), { ok: false, errors: ['KnowledgeAnalysis 不是对象'] });

  const scripts = buildVoiceScripts(analysis);
  const cloneScripts = () => structuredClone(scripts);
  const expectScriptError = (mutate, pattern) => {
    const copy = cloneScripts();
    mutate(copy);
    const result = validateVoiceScripts(copy, analysis);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => pattern.test(error)), result.errors.join(' | '));
  };
  expectScriptError((copy) => { copy[1].segmentIndex = 5; }, /segmentIndex/);
  expectScriptError((copy) => { copy[0].sourceRefs = ['evil#chunk##fnv1a-00000000']; }, /sourceRefs 缺失或含未知来源/);
  expectScriptError((copy) => { copy[0].language = 'fr-FR'; }, /language 不支持/);
  expectScriptError((copy) => { copy[1].id = copy[0].id; }, /id 重复/);
  expectScriptError((copy) => { copy[0].estimatedSeconds = 0; }, /estimatedSeconds/);
  expectScriptError((copy) => { copy.pop(); copy[1].segmentIndex = 1; copy[1].segmentIndex = 0; }, /segmentIndex/);
  assert.equal(validateVoiceScripts([], analysis).ok, false);
  assert.equal(validateVoiceScripts(null, analysis).ok, false);

  const goodRun = buildAgentRun({
    agent: 'knowledge_analyst', conceptId: 'word:milk', schemaVersion: 1, inputHash: 'fnv1a-12345678',
    sourceRefKeys: [], confidence: 0.7, nowMs: NOW_MS,
  });
  const badRun = { ...goodRun, confidence: 2, promptVersion: '', mode: 'mystery' };
  const validation = validateAgentRun(badRun);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((error) => error.includes('promptVersion') || error.includes('confidence')));
  assert.equal(validateAgentRun(null).ok, false);
  assert.equal(validateAgentRun({}).ok, false);

  assert.equal(runKnowledgeAgents(null, {}).error, 'invalid_input');
  assert.equal(runKnowledgeAgents(graph, null).error, 'invalid_input');
  assert.equal(runKnowledgeAgents(null, {}).agentRuns[0].status, 'error');
});
