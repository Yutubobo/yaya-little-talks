import type { CoursePackage } from './coursePackage.ts';
import {
  conceptById,
  goalsForConcept,
  prerequisitesOf,
  resolveConceptId,
  type ConceptGraph,
  type ConceptKind,
  type ConceptSourceRef,
} from './conceptGraph.ts';
import {
  AGENT_PROMPT_VERSIONS,
  AGENT_RUN_SCHEMA_VERSION,
  RULE_TEMPLATE_MODEL_VERSION,
  buildAgentRun,
  type AgentRun,
} from './agentContracts.ts';
import { flattenCourseActivities } from './coursePackage.ts';
import {
  createAgentTask,
  executeRuleAgentTaskSync,
  type AgentResult,
} from './agentRuntime.ts';

export const KNOWLEDGE_ANALYSIS_SCHEMA_VERSION = 1 as const;
export const VOICE_SCRIPT_SCHEMA_VERSION = 1 as const;
export const VOICE_SCRIPT_MAX_SEGMENTS = 6;

export interface KnowledgeAnalysis {
  analysisId: string;
  schemaVersion: typeof KNOWLEDGE_ANALYSIS_SCHEMA_VERSION;
  conceptId: string;
  title: string;
  plainExplanation: string;
  /** 直接先修概念（概念图 prerequisite from 端）；不是认知科学验证的必经顺序。 */
  prerequisites: string[];
  keyPoints: Array<{ point: string; explanation: string }>;
  examples: Array<{ context: string; example: string }>;
  commonConfusions: Array<{ confusion: string; correction: string }>;
  ageAdaptation: string;
  sourceRefs: ConceptSourceRef[];
  confidence: number;
  modelVersion: string;
  promptVersion: string;
}

export interface VoiceScript {
  id: string;
  analysisId: string;
  segmentIndex: number;
  title: string;
  text: string;
  language: 'zh-CN' | 'en-US' | 'mixed';
  estimatedSeconds: number;
  pauseAfterMs: number;
  sourceRefs: string[];
  schemaVersion: typeof VOICE_SCRIPT_SCHEMA_VERSION;
}

export interface KnowledgeAgentInput {
  conceptId: string;
  course?: CoursePackage;
  nowMs?: number;
}

export interface KnowledgeAgentResult {
  analysis: KnowledgeAnalysis | null;
  voiceScripts: VoiceScript[];
  agentRuns: AgentRun[];
  /** 统一 AgentTask/AgentResult 运行时结果（规则模板，无模型；与旧 AgentRun 并存）。 */
  taskResults?: AgentResult[];
  error?: string;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, '0')}`;
}

export function sourceRefKey(source: ConceptSourceRef): string {
  return `${source.documentId}#${source.chunkId}#${source.page ?? ''}#${source.quoteHash}`;
}

function inputHash(value: unknown): string {
  return fnv1a(JSON.stringify(value));
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function contextTitles(concept: { sourceRefs: readonly ConceptSourceRef[] }, course?: CoursePackage): string[] {
  if (!course) return [];
  const titles = new Map<string, string>();
  for (const ref of flattenCourseActivities(course)) {
    titles.set(ref.key, ref.activity.title);
    if (ref.activity.type === 'guided_reading') {
      ref.activity.prompts.forEach((prompt, index) => {
        titles.set(`${ref.key}:prompt-${index + 1}`, `${ref.unitTitle} · 第 ${prompt.pageIndex + 1} 页`);
      });
    }
  }
  return uniqueStrings(concept.sourceRefs.map((source) => titles.get(source.chunkId) || '').filter(Boolean));
}

function kindLabel(kind: ConceptKind): string {
  return kind === 'word' ? '词汇' : kind === 'sentence' ? '句子' : '共读页';
}

function evidenceNote(kind: ConceptKind): string {
  if (kind === 'word') return '独立点选命中（independent=true，未 supported/revealed）才记理解证据；提示后命中只记部分，曝光/参与不算。';
  if (kind === 'sentence') return '实时句卡完整播放才记 exposure；可追溯的口语表达事件（speech_target）只是表达线索，不能直接宣布掌握。';
  return '共读点选命中且 independent=true 才记 comprehension；走完共读任务或提示后命中都不等于全部独立理解，更不等于掌握。';
}

/**
 * Knowledge Analyst 的确定性规则模板（无模型调用、无写入）：
 * 所有内容只从概念图/课程来源派生；confidence 表示来源/结构完整度，不是儿童掌握概率。
 */
export function buildKnowledgeAnalysis(
  graph: ConceptGraph,
  input: { conceptId: string; course?: CoursePackage },
): KnowledgeAnalysis | null {
  const conceptId = resolveConceptId(graph, input.conceptId);
  if (!conceptId) return null;
  const concept = conceptById(graph, conceptId);
  if (!concept) return null;
  const goals = goalsForConcept(graph, conceptId);
  const goal = goals[0] || null;
  const contexts = contextTitles(concept, input.course);
  const directPrereqIds = prerequisitesOf(graph, conceptId, { transitive: false });
  const directPrereqs = directPrereqIds.map((id) => conceptById(graph, id)).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const related = graph.relations
    .filter((relation) => relation.type === 'related' && (relation.fromConceptId === conceptId || relation.toConceptId === conceptId))
    .map((relation) => conceptById(graph, relation.fromConceptId === conceptId ? relation.toConceptId : relation.fromConceptId))
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .filter((item, index, list) => list.findIndex((other) => other.conceptId === item.conceptId) === index);
  const contextText = contexts.length ? `「${contexts.join('」「')}」` : '相关课程活动';
  const zh = concept.labels.zh ? `（${concept.labels.zh}）` : '';

  let plainExplanation: string;
  if (concept.kind === 'word') {
    plainExplanation = `「${concept.title}」是课程中的目标词${zh}；在${contextText}里通过看图、听音和独立指认来认识。`;
  } else if (concept.kind === 'sentence') {
    plainExplanation = `「${concept.title}」是课程中的目标句${zh}；出现在${contextText}的真实课堂语境里。`;
  } else {
    plainExplanation = `「${concept.title}」的共读提问是「${concept.labels.en || concept.title}」${zh}；在${contextText}里用图文线索找答案。`;
  }

  const examples: KnowledgeAnalysis['examples'] = [];
  if (concept.kind === 'word') {
    // 优先给真实的听词点图示范句（课程来源）；没有句卡命中的词也至少有一个可理解的课程例子。
    if (input.course) {
      const optionId = conceptId.slice('word:'.length);
      const target = flattenCourseActivities(input.course)
        .flatMap((ref) => (ref.activity.type === 'guided_words' ? ref.activity.targets : []))
        .find((item) => item.optionId === optionId);
      if (target) {
        examples.push({
          context: '听词点图示范',
          example: `${target.modelEn}${target.modelZh ? `（${target.modelZh}）` : ''}`,
        });
      }
    }
    const dependents = graph.relations
      .filter((relation) => relation.type === 'prerequisite' && relation.fromConceptId === conceptId)
      .map((relation) => conceptById(graph, relation.toConceptId))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    for (const dependent of dependents) {
      if (dependent.kind === 'sentence') examples.push({ context: '同主题句卡', example: dependent.title });
      else if (dependent.kind === 'reading') examples.push({ context: '共读提问', example: dependent.labels.en || dependent.title });
      if (examples.length >= 3) break;
    }
  } else if (concept.kind === 'sentence') {
    examples.push({ context: '课程句卡', example: concept.title });
    for (const prereq of directPrereqs.filter((item) => item.kind === 'word')) {
      examples.push({ context: '句中的目标词', example: prereq.title });
    }
  } else {
    examples.push({ context: '共读提问', example: concept.labels.en || concept.title });
    for (const prereq of directPrereqs.filter((item) => item.kind === 'word')) {
      examples.push({ context: '共读里的目标词', example: prereq.title });
    }
  }
  if (examples.length === 0) examples.push({ context: `${kindLabel(concept.kind)}概念`, example: concept.title });

  const prerequisitesText = directPrereqs.length
    ? `直接先备：${directPrereqs.map((item) => `「${item.title}」`).join('、')}；这是课程文本派生的推荐先备关系（非研究验证），不满足也不阻止进入本活动。`
    : '本条没有直接先备要求；可从当前活动直接接触。';
  const keyPoints: KnowledgeAnalysis['keyPoints'] = [
    { point: '这是什么', explanation: plainExplanation },
    { point: '课程里在哪里出现', explanation: `${contexts.length ? contexts.join('、') : `${concept.sourceRefs.length} 条课程来源`}；共 ${concept.sourceRefs.length} 条可追溯来源。` },
    { point: '先备关系', explanation: prerequisitesText },
    { point: '证据怎么记', explanation: evidenceNote(concept.kind) },
  ];

  const commonConfusions: KnowledgeAnalysis['commonConfusions'] = related.slice(0, 2).map((other) => ({
    confusion: `「${concept.title}」和「${other.title}」属于同一主题的不同概念，容易混在一起记。`,
    correction: '它们是不同知识点；请分别用对应图片、句卡或共读页确认，不能用一次表现互相替代证据。',
  }));
  commonConfusions.push({
    confusion: '把提示后命中、走完活动或听过一次当作掌握。',
    correction: '这些只算本次表现、活动完成或曝光；掌握由规则按多场景、跨天的独立理解证据判定，Agent 不能写学习状态。',
  });

  const age = goal?.ageMonths;
  const ageAdaptation = `${age ? `目标年龄 ${age.minMonths}–${age.maxMonths} 个月` : '按当前月龄'}：一次只呈现一个目标，先听/看再让孩子独立指认；提示后命中要再试一次；孩子抗拒时立即停下，不连续追问。`;
  const confidence = Math.min(0.85, Number((
    0.55
    + Math.min(concept.sourceRefs.length, 4) * 0.05
    + (directPrereqIds.length > 0 ? 0.1 : 0)
    + (input.course ? 0.05 : 0)
  ).toFixed(2)));

  return {
    analysisId: `analysis:${conceptId}:v${KNOWLEDGE_ANALYSIS_SCHEMA_VERSION}`,
    schemaVersion: KNOWLEDGE_ANALYSIS_SCHEMA_VERSION,
    conceptId,
    title: concept.title,
    plainExplanation,
    prerequisites: directPrereqIds,
    keyPoints,
    examples: examples.slice(0, 3),
    commonConfusions: commonConfusions.slice(0, 3),
    ageAdaptation,
    sourceRefs: concept.sourceRefs.map((source) => ({ ...source })),
    confidence,
    modelVersion: RULE_TEMPLATE_MODEL_VERSION,
    promptVersion: AGENT_PROMPT_VERSIONS.knowledge_analyst,
  };
}

export function estimateSpeechSeconds(text: string): number {
  const compact = text.replace(/\s+/g, '');
  const cjk = (compact.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = compact.length - cjk;
  return Math.max(2, Math.ceil(cjk / 4.5 + latin / 12));
}

function speechLanguage(text: string): VoiceScript['language'] {
  const hasCjk = /[\u4e00-\u9fff]/.test(text);
  const hasLatin = /[A-Za-z]{2,}/.test(text);
  return hasCjk ? (hasLatin ? 'mixed' : 'zh-CN') : 'en-US';
}

/** Voice Script Agent 的确定性分段模板：只负责把已给分析转成短段，不改知识结论/来源。 */
export function buildVoiceScripts(analysis: KnowledgeAnalysis): VoiceScript[] {
  const sourceRefs = uniqueStrings(analysis.sourceRefs.map(sourceRefKey));
  const segments: Array<{ title: string; text: string; pauseAfterMs: number }> = [];
  segments.push({
    title: '认识这个知识点',
    text: `我们来认识「${analysis.title}」。${analysis.plainExplanation}`,
    pauseAfterMs: 700,
  });
  for (const point of analysis.keyPoints.slice(0, 2)) {
    segments.push({ title: point.point, text: `${point.point}：${point.explanation}`, pauseAfterMs: 700 });
  }
  if (analysis.examples[0]) {
    segments.push({
      title: '举个例子',
      text: `${analysis.examples[0].context}：${analysis.examples[0].example}。`,
      pauseAfterMs: 650,
    });
  }
  if (analysis.commonConfusions[0]) {
    segments.push({
      title: '容易混淆的地方',
      text: `${analysis.commonConfusions[0].confusion}${analysis.commonConfusions[0].correction}`,
      pauseAfterMs: 750,
    });
  }
  segments.push({
    title: '怎么记才有效',
    text: `${analysis.ageAdaptation} 听过只代表听过，理解要在独立练习里取得证据；本段不是掌握证明。`,
    pauseAfterMs: 500,
  });

  return segments.slice(0, VOICE_SCRIPT_MAX_SEGMENTS).map((segment, segmentIndex) => ({
    id: `voice:${analysis.analysisId}:${segmentIndex}`,
    analysisId: analysis.analysisId,
    segmentIndex,
    title: segment.title,
    text: segment.text,
    language: speechLanguage(segment.text),
    estimatedSeconds: estimateSpeechSeconds(segment.text),
    pauseAfterMs: segment.pauseAfterMs,
    sourceRefs,
    schemaVersion: VOICE_SCRIPT_SCHEMA_VERSION,
  }));
}

/** 只跑当前需要的两个只读 Agent（Knowledge Analyst → Voice Script）；不写学习状态/证据/存储。 */
export function runKnowledgeAgents(graph: ConceptGraph, input: KnowledgeAgentInput): KnowledgeAgentResult {
  const nowMs = typeof input?.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.concepts) || !input || typeof input !== 'object') {
    const invalidRun = buildAgentRun({
      agent: 'knowledge_analyst',
      conceptId: null,
      status: 'error',
      schemaVersion: KNOWLEDGE_ANALYSIS_SCHEMA_VERSION,
      inputHash: inputHash({ invalid: 'input' }),
      sourceRefKeys: [],
      confidence: null,
      nowMs,
      error: 'invalid_input',
    });
    return { analysis: null, voiceScripts: [], agentRuns: [invalidRun], error: 'invalid_input' };
  }
  const conceptId = resolveConceptId(graph, input.conceptId);
  const analysis = conceptId ? buildKnowledgeAnalysis(graph, { conceptId, ...(input.course ? { course: input.course } : {}) }) : null;
  if (!analysis || !conceptId) {
    const knowledgeRun = buildAgentRun({
      agent: 'knowledge_analyst',
      conceptId: conceptId || null,
      status: 'error',
      schemaVersion: KNOWLEDGE_ANALYSIS_SCHEMA_VERSION,
      inputHash: inputHash({ conceptId: input.conceptId, graphVersion: graph.version, promptVersion: AGENT_PROMPT_VERSIONS.knowledge_analyst }),
      sourceRefKeys: [],
      confidence: null,
      nowMs,
      error: 'concept_not_found',
    });
    return { analysis: null, voiceScripts: [], agentRuns: [knowledgeRun], error: 'concept_not_found' };
  }

  const sourceRefKeys = uniqueStrings(analysis.sourceRefs.map(sourceRefKey));
  const analysisCheck = validateKnowledgeAnalysis(analysis, graph);
  const voiceScripts = buildVoiceScripts(analysis);
  const scriptsCheck = validateVoiceScripts(voiceScripts, analysis);
  if (!analysisCheck.ok || !scriptsCheck.ok) {
    const invalidRun = buildAgentRun({
      agent: 'knowledge_analyst',
      conceptId,
      status: 'error',
      schemaVersion: KNOWLEDGE_ANALYSIS_SCHEMA_VERSION,
      inputHash: inputHash({
        promptVersion: AGENT_PROMPT_VERSIONS.knowledge_analyst,
        conceptId,
        sourceRefKeys,
        invalid: 'agent_output',
      }),
      sourceRefKeys,
      confidence: null,
      nowMs,
      error: 'invalid_agent_output',
    });
    return { analysis: null, voiceScripts: [], agentRuns: [invalidRun], error: 'invalid_agent_output' };
  }
  const knowledgeRun = buildAgentRun({
    agent: 'knowledge_analyst',
    conceptId,
    status: 'ok',
    schemaVersion: KNOWLEDGE_ANALYSIS_SCHEMA_VERSION,
    inputHash: inputHash({
      promptVersion: AGENT_PROMPT_VERSIONS.knowledge_analyst,
      schemaVersion: KNOWLEDGE_ANALYSIS_SCHEMA_VERSION,
      graphVersion: graph.version,
      courseId: graph.courseId,
      courseRevision: graph.courseRevision,
      conceptId,
      sourceRefKeys,
    }),
    sourceRefKeys,
    confidence: analysis.confidence,
    nowMs,
    durationMs: 0,
  });
  const voiceRun = buildAgentRun({
    agent: 'voice_script',
    conceptId,
    status: 'ok',
    schemaVersion: VOICE_SCRIPT_SCHEMA_VERSION,
    inputHash: inputHash({
      promptVersion: AGENT_PROMPT_VERSIONS.voice_script,
      schemaVersion: VOICE_SCRIPT_SCHEMA_VERSION,
      analysisId: analysis.analysisId,
      sourceRefKeys,
      segmentCount: voiceScripts.length,
    }),
    sourceRefKeys,
    confidence: null,
    nowMs,
    durationMs: 0,
  });
  // C：两个可独立调用的规则模块统一走 agentRuntime 的任务协议（校验/预算/回退/内存诊断日志）；
  // AgentRun 保留给既有 UI/测试，不改其 durationMs=0 约定（规则模板无模型调用耗时）。
  const knowledgeTask = createAgentTask({
    role: 'knowledge_analyst',
    action: 'analyze_concept',
    inputHash: knowledgeRun.inputHash,
    inputSummary: `concept:${conceptId} · graph:${graph.version}`,
    sourceRefKeys,
    budgetMs: 100,
    maxAttempts: 1,
    allowModel: false,
    nowMs,
  });
  const knowledgeTaskResult = executeRuleAgentTaskSync({
    task: knowledgeTask,
    input: null,
    // 把真实规则生成放进 runtime 的计时/预算窗口，而不是只测“返回预计算对象”的包装耗时。
    execute: () => buildKnowledgeAnalysis(graph, { conceptId, ...(input.course ? { course: input.course } : {}) }),
    validate: (output) => validateKnowledgeAnalysis(output, graph),
    validatorName: 'validateKnowledgeAnalysis',
  });
  const voiceTask = createAgentTask({
    role: 'voice_script',
    action: 'generate_voice_script',
    inputHash: voiceRun.inputHash,
    inputSummary: `analysis:${analysis.analysisId} · ${voiceScripts.length} segments`,
    sourceRefKeys,
    budgetMs: 100,
    maxAttempts: 1,
    allowModel: false,
    nowMs,
  });
  const voiceTaskResult = executeRuleAgentTaskSync({
    task: voiceTask,
    input: null,
    execute: () => buildVoiceScripts(analysis),
    validate: (output) => validateVoiceScripts(output, analysis),
    validatorName: 'validateVoiceScripts',
  });
  return { analysis, voiceScripts, agentRuns: [knowledgeRun, voiceRun], taskResults: [knowledgeTaskResult, voiceTaskResult] };
}

function validateSourceRef(value: unknown, path: string, errors: string[]): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${path} 不是对象`);
    return;
  }
  const source = value as Record<string, unknown>;
  if (typeof source.documentId !== 'string' || !source.documentId) errors.push(`${path}.documentId 为空`);
  if (typeof source.chunkId !== 'string' || !source.chunkId) errors.push(`${path}.chunkId 为空`);
  if (typeof source.quoteHash !== 'string' || !source.quoteHash) errors.push(`${path}.quoteHash 为空`);
  if (source.page !== undefined && (!Number.isInteger(source.page) || (source.page as number) < 1)) errors.push(`${path}.page 非法`);
}

export function validateKnowledgeAnalysis(input: unknown, graph?: ConceptGraph): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['KnowledgeAnalysis 不是对象'] };
  const analysis = input as Partial<KnowledgeAnalysis>;
  if (typeof analysis.analysisId !== 'string' || !analysis.analysisId) errors.push('缺少 analysisId');
  if (analysis.schemaVersion !== KNOWLEDGE_ANALYSIS_SCHEMA_VERSION) errors.push('schemaVersion 不正确');
  if (typeof analysis.conceptId !== 'string' || !analysis.conceptId) errors.push('缺少 conceptId');
  if (typeof analysis.title !== 'string' || !analysis.title) errors.push('缺少 title');
  if (typeof analysis.plainExplanation !== 'string' || analysis.plainExplanation.length < 8) errors.push('plainExplanation 不足');
  if (!Array.isArray(analysis.prerequisites) || analysis.prerequisites.some((id) => typeof id !== 'string')) errors.push('prerequisites 格式错误');
  if (!Array.isArray(analysis.keyPoints) || analysis.keyPoints.length === 0
    || analysis.keyPoints.some((item) => !item || typeof item.point !== 'string' || typeof item.explanation !== 'string')) errors.push('keyPoints 为空或格式错误');
  if (!Array.isArray(analysis.examples) || analysis.examples.length === 0
    || analysis.examples.some((item) => !item || typeof item.context !== 'string' || typeof item.example !== 'string')) errors.push('examples 为空或格式错误');
  if (!Array.isArray(analysis.commonConfusions)
    || analysis.commonConfusions.some((item) => !item || typeof item.confusion !== 'string' || typeof item.correction !== 'string')) errors.push('commonConfusions 格式错误');
  if (typeof analysis.ageAdaptation !== 'string' || !analysis.ageAdaptation) errors.push('缺少 ageAdaptation');
  if (!Array.isArray(analysis.sourceRefs) || analysis.sourceRefs.length === 0) errors.push('sourceRefs 不能为空');
  else analysis.sourceRefs.forEach((source, index) => validateSourceRef(source, `sourceRefs[${index}]`, errors));
  if (typeof analysis.confidence !== 'number' || !Number.isFinite(analysis.confidence) || analysis.confidence < 0 || analysis.confidence > 1) errors.push('confidence 越界');
  if (analysis.modelVersion !== RULE_TEMPLATE_MODEL_VERSION) errors.push('modelVersion 不是当前支持的规则模板版本');
  if (analysis.promptVersion !== AGENT_PROMPT_VERSIONS.knowledge_analyst) errors.push('promptVersion 与 Knowledge Analyst 不匹配');
  if (typeof analysis.analysisId === 'string' && typeof analysis.conceptId === 'string'
    && analysis.analysisId !== `analysis:${analysis.conceptId}:v${KNOWLEDGE_ANALYSIS_SCHEMA_VERSION}`) errors.push('analysisId 与 conceptId 不匹配');
  if (graph && typeof analysis.conceptId === 'string') {
    const concept = conceptById(graph, analysis.conceptId);
    if (!concept) errors.push('conceptId 不在概念图中');
    else {
      const allowed = new Set(concept.sourceRefs.map(sourceRefKey));
      for (const source of analysis.sourceRefs || []) {
        if (!allowed.has(sourceRefKey(source))) errors.push('sourceRefs 含不属于该概念的来源');
      }
      const direct = new Set(prerequisitesOf(graph, analysis.conceptId, { transitive: false }));
      for (const prerequisite of analysis.prerequisites || []) {
        if (!direct.has(prerequisite)) errors.push(`prerequisites 含非直接先修：${prerequisite}`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export function validateVoiceScripts(input: unknown, analysis?: KnowledgeAnalysis): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(input)) return { ok: false, errors: ['VoiceScripts 不是数组'] };
  if (input.length === 0) errors.push('VoiceScripts 为空');
  if (input.length > VOICE_SCRIPT_MAX_SEGMENTS) errors.push('VoiceScripts 超过最大分段数');
  const ids = new Set<string>();
  const knownSource = analysis ? new Set(analysis.sourceRefs.map(sourceRefKey)) : null;
  input.forEach((raw, index) => {
    const path = `voiceScripts[${index}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`${path} 不是对象`);
      return;
    }
    const script = raw as Partial<VoiceScript>;
    if (typeof script.id !== 'string' || !script.id) errors.push(`${path}.id 为空`);
    else if (ids.has(script.id)) errors.push(`${path}.id 重复`);
    else ids.add(script.id);
    if (script.segmentIndex !== index) errors.push(`${path}.segmentIndex 必须从 0 连续递增`);
    if (typeof script.analysisId !== 'string' || !script.analysisId) errors.push(`${path}.analysisId 为空`);
    if (analysis && script.analysisId !== analysis.analysisId) errors.push(`${path}.analysisId 不匹配`);
    if (typeof script.title !== 'string' || !script.title) errors.push(`${path}.title 为空`);
    if (typeof script.text !== 'string' || script.text.trim().length < 4) errors.push(`${path}.text 为空`);
    if (!script.language || !['zh-CN', 'en-US', 'mixed'].includes(script.language)) errors.push(`${path}.language 不支持`);
    if (typeof script.estimatedSeconds !== 'number' || !Number.isFinite(script.estimatedSeconds) || script.estimatedSeconds <= 0) errors.push(`${path}.estimatedSeconds 非法`);
    if (typeof script.pauseAfterMs !== 'number' || script.pauseAfterMs < 0) errors.push(`${path}.pauseAfterMs 非法`);
    if (!Array.isArray(script.sourceRefs) || script.sourceRefs.length === 0
      || script.sourceRefs.some((key) => typeof key !== 'string' || (knownSource !== null && !knownSource.has(key)))) errors.push(`${path}.sourceRefs 缺失或含未知来源`);
    if (script.schemaVersion !== VOICE_SCRIPT_SCHEMA_VERSION) errors.push(`${path}.schemaVersion 不正确`);
  });
  return { ok: errors.length === 0, errors };
}

export { AGENT_RUN_SCHEMA_VERSION };
