import {
  flattenCourseActivities,
  type CourseActivityRef,
  type CourseAgeRange,
  type CoursePackage,
} from './coursePackage.ts';
import { POINT_GAME_POOL } from './pointGame.ts';
import { conceptsForActivityRef } from './teachingOrchestrator.ts';

export const CONCEPT_GRAPH_VERSION = 'yaya-concept-graph-v1' as const;
export const CONCEPT_SCHEMA_VERSION = 1 as const;
export const CONCEPT_RELATION_SCHEMA_VERSION = 1 as const;

export type ConceptKind = 'word' | 'sentence' | 'reading';
export type ConceptRelationType = 'prerequisite' | 'related' | 'part_of' | 'contrasts_with';
export type ConceptRelationStrength = 'required' | 'recommended';

/**
 * 与 Agent sourceRefs 同形：可反查课程包/活动/绘本页/教材 chunk。
 * 当前 Phase B-1 的来源全部是课程包（documentId=course:<id>@<revision>）；
 * Phase C 的教材文档/页码/chunk 可沿用同一形状。
 */
export interface ConceptSourceRef {
  documentId: string;
  chunkId: string;
  page?: number;
  quoteHash: string;
}

export interface Concept {
  conceptId: string;
  kind: ConceptKind;
  title: string;
  labels: { en?: string; zh?: string };
  /** 旧数据可能用到的非规范别名（如裸 optionId / sentenceId / bookSlug:pageIndex）。不重写历史存储。 */
  legacyIds: string[];
  sourceRefs: ConceptSourceRef[];
  version: typeof CONCEPT_SCHEMA_VERSION;
}

/** fromConceptId 是先备/前置，toConceptId 是依赖方（prerequisite 边方向：from → to）。 */
export interface ConceptRelation {
  relationId: string;
  fromConceptId: string;
  toConceptId: string;
  type: ConceptRelationType;
  strength: ConceptRelationStrength;
  rationale: string;
  provenance: 'curriculum_derived' | 'authored';
  sourceRefs: ConceptSourceRef[];
  version: typeof CONCEPT_RELATION_SCHEMA_VERSION;
}

export interface LearningGoal {
  goalId: string;
  title: string;
  conceptIds: string[];
  activityKeys: string[];
  ageMonths: CourseAgeRange;
  sourceRefs: ConceptSourceRef[];
  version: 1;
}

export interface ConceptGraph {
  version: typeof CONCEPT_GRAPH_VERSION;
  courseId: string;
  courseRevision: number;
  concepts: Concept[];
  relations: ConceptRelation[];
  goals: LearningGoal[];
}

export interface ConceptGraphValidation {
  ok: boolean;
  errors: string[];
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, '0')}`;
}

function containsEnglishTerm(text: string, term: string): boolean {
  const normalized = term.trim();
  if (!normalized) return false;
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z])${escaped}([^a-z]|$)`, 'i').test(text);
}

function sourceKey(source: ConceptSourceRef): string {
  return `${source.documentId}|${source.chunkId}|${source.page ?? ''}|${source.quoteHash}`;
}

function uniqueSources(sources: readonly ConceptSourceRef[]): ConceptSourceRef[] {
  const seen = new Set<string>();
  const result: ConceptSourceRef[] = [];
  for (const source of sources) {
    const key = sourceKey(source);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(source);
  }
  return result;
}

function conceptKind(conceptId: string): ConceptKind {
  if (conceptId.startsWith('word:')) return 'word';
  if (conceptId.startsWith('sentence:')) return 'sentence';
  return 'reading';
}

interface ConceptDraft {
  conceptId: string;
  title: string;
  labels: { en?: string; zh?: string };
  legacyIds: Set<string>;
  sourceRefs: ConceptSourceRef[];
  kind: ConceptKind;
}

interface RelationDraft {
  fromConceptId: string;
  toConceptId: string;
  type: ConceptRelationType;
  strength: ConceptRelationStrength;
  rationale: string;
  sourceRefs: ConceptSourceRef[];
  provenance: 'curriculum_derived' | 'authored';
}

/**
 * 从当前课程包确定性派生概念图；不写存储、不调用模型、不改任何掌握状态。
 * 先修/关联是课程内容派生的推荐关系（curriculum_derived），不是研究验证的认知顺序。
 */
export function buildConceptGraph(course: CoursePackage): ConceptGraph {
  const refs = flattenCourseActivities(course);
  const documentId = `course:${course.id}@${course.revision}`;
  const wordPool = new Map(POINT_GAME_POOL.map((item) => [item.id, item]));
  const concepts = new Map<string, ConceptDraft>();
  const unitConcepts = new Map<string, Set<string>>();
  const unitRefs = new Map<string, CourseActivityRef[]>();
  const wordEnglish = new Map<string, string>();
  const sentenceOccurrences: Array<{ conceptId: string; sentenceEn: string; source: ConceptSourceRef }> = [];
  const readingOccurrences: Array<{ conceptId: string; text: string; source: ConceptSourceRef; ref: CourseActivityRef; promptIndex: number; pageIndex: number }> = [];
  const readingRefs: Array<{ conceptId: string; ref: CourseActivityRef; promptIndex: number; pageIndex: number }> = [];

  const ensure = (
    conceptId: string,
    title: string,
    labels: { en?: string; zh?: string },
    legacyId: string,
    source: ConceptSourceRef,
  ): ConceptDraft => {
    let draft = concepts.get(conceptId);
    if (!draft) {
      draft = {
        conceptId,
        kind: conceptKind(conceptId),
        title,
        labels,
        legacyIds: new Set(),
        sourceRefs: [],
      };
      concepts.set(conceptId, draft);
    }
    if (legacyId && legacyId !== conceptId) draft.legacyIds.add(legacyId);
    draft.sourceRefs.push(source);
    return draft;
  };

  for (const ref of refs) {
    const activityConcepts = conceptsForActivityRef(ref);
    if (activityConcepts.length === 0) continue;
    let unitSet = unitConcepts.get(ref.unitId);
    if (!unitSet) {
      unitSet = new Set();
      unitConcepts.set(ref.unitId, unitSet);
    }
    const refsInUnit = unitRefs.get(ref.unitId) || [];
    refsInUnit.push(ref);
    unitRefs.set(ref.unitId, refsInUnit);
    for (const conceptId of activityConcepts) unitSet.add(conceptId);

    if (ref.activity.type === 'guided_words') {
      for (const target of ref.activity.targets) {
        const conceptId = `word:${target.optionId}`;
        const pool = wordPool.get(target.optionId);
        const english = pool?.english || target.optionId;
        ensure(conceptId, english, { en: english }, target.optionId, {
          documentId,
          chunkId: ref.key,
          quoteHash: fnv1a(`${target.modelEn}|${target.modelZh}`),
        });
        wordEnglish.set(conceptId, english);
      }
    } else if (ref.activity.type === 'live_dialogue') {
      for (const sentence of ref.activity.sentences) {
        const conceptId = `sentence:${sentence.id}`;
        const source: ConceptSourceRef = {
          documentId,
          chunkId: ref.key,
          quoteHash: fnv1a(sentence.en),
        };
        ensure(conceptId, sentence.en, { en: sentence.en, zh: sentence.zh }, sentence.id, source);
        sentenceOccurrences.push({ conceptId, sentenceEn: sentence.en, source });
      }
    } else if (ref.activity.type === 'guided_reading') {
      ref.activity.prompts.forEach((prompt, promptIndex) => {
        const conceptId = `reading:${prompt.bookSlug}:${prompt.pageIndex}`;
        const page = prompt.pageIndex + 1;
        const source: ConceptSourceRef = {
          documentId,
          chunkId: `${ref.key}:prompt-${promptIndex + 1}`,
          page,
          quoteHash: fnv1a(prompt.promptEn),
        };
        ensure(
          conceptId,
          `${ref.unitTitle} · 第 ${page} 页`,
          { en: prompt.promptEn, zh: prompt.promptZh },
          `${prompt.bookSlug}:${prompt.pageIndex}`,
          source,
        );
        // 只把题干与正确选项当作“页面确实使用该词”的证据；干扰项不能制造先修关系。
        const correctChoice = prompt.choices.find((choice) => choice.id === prompt.correctChoiceId);
        const matchingText = [
          prompt.promptEn,
          prompt.promptZh,
          ...(correctChoice ? [correctChoice.labelEn, correctChoice.labelZh] : []),
        ].join(' | ');
        readingOccurrences.push({ conceptId, text: matchingText, source, ref, promptIndex, pageIndex: prompt.pageIndex });
        readingRefs.push({ conceptId, ref, promptIndex, pageIndex: prompt.pageIndex });
      });
    }
  }

  const relationDrafts = new Map<string, RelationDraft>();
  const addRelation = (draft: RelationDraft) => {
    if (draft.fromConceptId === draft.toConceptId) return;
    if (!concepts.has(draft.fromConceptId) || !concepts.has(draft.toConceptId)) return;
    const relationId = `rel:${draft.type}:${draft.fromConceptId}->${draft.toConceptId}`;
    const existing = relationDrafts.get(relationId);
    if (existing) {
      existing.sourceRefs = uniqueSources([...existing.sourceRefs, ...draft.sourceRefs]);
      return;
    }
    relationDrafts.set(relationId, { ...draft, sourceRefs: uniqueSources(draft.sourceRefs) });
  };
  const allSourcesFor = (conceptId: string): ConceptSourceRef[] => concepts.get(conceptId)?.sourceRefs || [];

  // 词汇 → 句子：句子文本包含目标词时，推荐先备词汇关系。
  for (const occurrence of sentenceOccurrences) {
    for (const [wordId, english] of wordEnglish) {
      if (!containsEnglishTerm(occurrence.sentenceEn, english)) continue;
      addRelation({
        fromConceptId: wordId,
        toConceptId: occurrence.conceptId,
        type: 'prerequisite',
        strength: 'recommended',
        rationale: `句子「${occurrence.sentenceEn}」包含目标词「${english}」；作为课程内容派生的先备词汇关系（非研究验证的学习顺序）。`,
        sourceRefs: [...allSourcesFor(wordId), occurrence.source],
        provenance: 'curriculum_derived',
      });
    }
  }

  // 词汇 → 共读页面：只按题干/正确选项（不按干扰项）匹配目标词。
  for (const occurrence of readingOccurrences) {
    for (const [wordId, english] of wordEnglish) {
      if (!containsEnglishTerm(occurrence.text, english)) continue;
      addRelation({
        fromConceptId: wordId,
        toConceptId: occurrence.conceptId,
        type: 'prerequisite',
        strength: 'recommended',
        rationale: `共读页面题干或正确选项包含目标词「${english}」；作为课程内容派生的先备词汇关系（非研究验证的学习顺序），干扰项不计。`,
        sourceRefs: [...allSourcesFor(wordId), occurrence.source],
        provenance: 'curriculum_derived',
      });
    }
  }

  // 同一本绘本的共读页按 pageIndex 升序；只有真实“前页 → 后页”才建立先修（反序不会倒置，同页不连）。
  for (const ref of refs) {
    if (ref.activity.type !== 'guided_reading') continue;
    const ordered = readingRefs
      .filter((item) => item.ref.key === ref.key)
      .sort((a, b) => a.pageIndex - b.pageIndex || a.promptIndex - b.promptIndex);
    for (let index = 0; index + 1 < ordered.length; index += 1) {
      const from = ordered[index];
      const to = ordered[index + 1];
      if (from.pageIndex >= to.pageIndex) continue;
      addRelation({
        fromConceptId: from.conceptId,
        toConceptId: to.conceptId,
        type: 'prerequisite',
        strength: 'recommended',
        rationale: `同一绘本共读页顺序：第 ${from.pageIndex + 1} 页 → 第 ${to.pageIndex + 1} 页（课程派生推荐，非研究验证）。`,
        sourceRefs: [...allSourcesFor(from.conceptId), ...allSourcesFor(to.conceptId)],
        provenance: 'curriculum_derived',
      });
    }
  }

  // 同一主题单元的词汇之间建立关联边（非先后）。
  for (const [, ids] of unitConcepts) {
    const wordIds = [...ids].filter((id) => concepts.get(id)?.kind === 'word').sort();
    for (let a = 0; a < wordIds.length; a += 1) {
      for (let b = a + 1; b < wordIds.length; b += 1) {
        addRelation({
          fromConceptId: wordIds[a],
          toConceptId: wordIds[b],
          type: 'related',
          strength: 'recommended',
          rationale: '同一主题单元的词汇关联；不表示先后或因果关系（课程派生，非研究验证）。',
          sourceRefs: [...allSourcesFor(wordIds[a]), ...allSourcesFor(wordIds[b])],
          provenance: 'curriculum_derived',
        });
      }
    }
  }

  // 去重并稳定排序；重复出现的同一关系只合并来源，不重复建边。
  const relations: ConceptRelation[] = [...relationDrafts.entries()].map(([relationId, draft]) => ({
      relationId,
      fromConceptId: draft.fromConceptId,
      toConceptId: draft.toConceptId,
      type: draft.type,
      strength: draft.strength,
      rationale: draft.rationale,
      provenance: draft.provenance,
      sourceRefs: draft.sourceRefs,
      version: CONCEPT_RELATION_SCHEMA_VERSION,
  })).sort((a, b) => a.relationId.localeCompare(b.relationId));

  const conceptList: Concept[] = [...concepts.values()]
    .map((draft) => ({
      conceptId: draft.conceptId,
      kind: draft.kind,
      title: draft.title,
      labels: draft.labels,
      legacyIds: [...draft.legacyIds].sort(),
      sourceRefs: uniqueSources(draft.sourceRefs),
      version: CONCEPT_SCHEMA_VERSION,
    }))
    .sort((a, b) => a.conceptId.localeCompare(b.conceptId));

  const goals: LearningGoal[] = course.units.map((unit): LearningGoal => {
    const conceptIds = [...(unitConcepts.get(unit.id) || [])].sort();
    const activityKeys = (unitRefs.get(unit.id) || []).map((ref) => ref.key);
    return {
      goalId: `goal:${unit.id}`,
      title: unit.title,
      conceptIds,
      activityKeys,
      ageMonths: unit.ageMonths ? { ...unit.ageMonths } : { ...course.ageMonths },
      // 只收集属于本单元活动的来源：共享词（book/water/ball/toy/door）不能把别的单元 chunk 带进来。
      sourceRefs: uniqueSources(conceptIds.flatMap((conceptId) => allSourcesFor(conceptId).filter((source) => (
        activityKeys.some((activityKey) => source.chunkId === activityKey || source.chunkId.startsWith(`${activityKey}:`))
      )))),
      version: 1 as const,
    };
  }).filter((goal) => goal.conceptIds.length > 0);

  return {
    version: CONCEPT_GRAPH_VERSION,
    courseId: course.id,
    courseRevision: course.revision,
    concepts: conceptList,
    relations,
    goals,
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateSourceRef(value: unknown, path: string, errors: string[]): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${path} 不是对象`);
    return;
  }
  const source = value as Record<string, unknown>;
  if (!isNonEmptyString(source.documentId)) errors.push(`${path}.documentId 为空`);
  if (!isNonEmptyString(source.chunkId)) errors.push(`${path}.chunkId 为空`);
  if (!isNonEmptyString(source.quoteHash)) errors.push(`${path}.quoteHash 为空`);
  if (source.page !== undefined && (!Number.isInteger(source.page) || (source.page as number) < 1)) {
    errors.push(`${path}.page 必须为正整数`);
  }
}

/** 校验概念图结构、来源非空、关系端点存在、先修无环、目标引用存在。坏图不会被当成可执行先修链。 */
export function validateConceptGraph(input: unknown): ConceptGraphValidation {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['概念图不是对象'] };
  const graph = input as Partial<ConceptGraph>;
  if (graph.version !== CONCEPT_GRAPH_VERSION) errors.push('概念图版本不匹配');
  if (!isNonEmptyString(graph.courseId)) errors.push('缺少 courseId');
  if (!Number.isInteger(graph.courseRevision)) errors.push('courseRevision 不为整数');
  if (!Array.isArray(graph.concepts)) errors.push('concepts 不是数组');
  if (!Array.isArray(graph.relations)) errors.push('relations 不是数组');
  if (!Array.isArray(graph.goals)) errors.push('goals 不是数组');
  if (errors.length) return { ok: false, errors };

  const conceptIds = new Set<string>();
  for (const [index, raw] of graph.concepts!.entries()) {
    const path = `concepts[${index}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`${path} 不是对象`);
      continue;
    }
    if (!isNonEmptyString(raw.conceptId)) errors.push(`${path}.conceptId 为空`);
    else if (conceptIds.has(raw.conceptId)) errors.push(`概念 ID 重复：${raw.conceptId}`);
    else conceptIds.add(raw.conceptId);
    if (!['word', 'sentence', 'reading'].includes(raw.kind)) errors.push(`${path}.kind 不支持`);
    else if (isNonEmptyString(raw.conceptId) && conceptKind(raw.conceptId) !== raw.kind) errors.push(`${path}.kind 与 conceptId 前缀不一致`);
    if (!isNonEmptyString(raw.title)) errors.push(`${path}.title 为空`);
    if (!Array.isArray(raw.legacyIds) || raw.legacyIds.some((id) => typeof id !== 'string')) errors.push(`${path}.legacyIds 格式错误`);
    if (!Array.isArray(raw.sourceRefs) || raw.sourceRefs.length === 0) errors.push(`${path}.sourceRefs 不能为空`);
    else raw.sourceRefs.forEach((source, sourceIndex) => validateSourceRef(source, `${path}.sourceRefs[${sourceIndex}]`, errors));
    if (raw.version !== CONCEPT_SCHEMA_VERSION) errors.push(`${path}.version 不正确`);
  }

  const relationIds = new Set<string>();
  const prerequisitePairs = new Set<string>();
  const prereqEdges = new Map<string, string[]>();
  for (const [index, raw] of graph.relations!.entries()) {
    const path = `relations[${index}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`${path} 不是对象`);
      continue;
    }
    if (!isNonEmptyString(raw.relationId)) errors.push(`${path}.relationId 为空`);
    else if (relationIds.has(raw.relationId)) errors.push(`关系 ID 重复：${raw.relationId}`);
    else relationIds.add(raw.relationId);
    if (!conceptIds.has(raw.fromConceptId)) errors.push(`${path}.fromConceptId 不存在`);
    if (!conceptIds.has(raw.toConceptId)) errors.push(`${path}.toConceptId 不存在`);
    if (raw.fromConceptId === raw.toConceptId) errors.push(`${path} 不能自连`);
    if (isNonEmptyString(raw.fromConceptId) && isNonEmptyString(raw.toConceptId)) {
      const pair = `${raw.fromConceptId}->${raw.toConceptId}`;
      if (raw.type === 'prerequisite') {
        if (prerequisitePairs.has(pair)) errors.push(`${path} 与已有先修边重复：${pair}`);
        else prerequisitePairs.add(pair);
      }
    }
    if (!['prerequisite', 'related', 'part_of', 'contrasts_with'].includes(raw.type)) errors.push(`${path}.type 不支持`);
    if (!['required', 'recommended'].includes(raw.strength)) errors.push(`${path}.strength 不支持`);
    if (!isNonEmptyString(raw.rationale)) errors.push(`${path}.rationale 为空`);
    if (!['curriculum_derived', 'authored'].includes(raw.provenance)) errors.push(`${path}.provenance 不支持`);
    if (!Array.isArray(raw.sourceRefs) || raw.sourceRefs.length === 0) errors.push(`${path}.sourceRefs 不能为空`);
    else raw.sourceRefs.forEach((source, sourceIndex) => validateSourceRef(source, `${path}.sourceRefs[${sourceIndex}]`, errors));
    if (raw.version !== CONCEPT_RELATION_SCHEMA_VERSION) errors.push(`${path}.version 不正确`);
    if (raw.type === 'prerequisite') {
      const list = prereqEdges.get(raw.fromConceptId) || [];
      list.push(raw.toConceptId);
      prereqEdges.set(raw.fromConceptId, list);
    }
  }

  const goalIds = new Set<string>();
  const goalCoveredConcepts = new Set<string>();
  for (const [index, raw] of graph.goals!.entries()) {
    const path = `goals[${index}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`${path} 不是对象`);
      continue;
    }
    if (!isNonEmptyString(raw.goalId)) errors.push(`${path}.goalId 为空`);
    else if (goalIds.has(raw.goalId)) errors.push(`目标 ID 重复：${raw.goalId}`);
    else goalIds.add(raw.goalId);
    if (!isNonEmptyString(raw.title)) errors.push(`${path}.title 为空`);
    if (!Array.isArray(raw.conceptIds) || raw.conceptIds.length === 0 || raw.conceptIds.some((id) => !conceptIds.has(id))) {
      errors.push(`${path}.conceptIds 为空或引用未知概念`);
    } else {
      for (const conceptId of raw.conceptIds) goalCoveredConcepts.add(conceptId);
    }
    if (!Array.isArray(raw.activityKeys) || raw.activityKeys.length === 0 || raw.activityKeys.some((key) => !isNonEmptyString(key))) errors.push(`${path}.activityKeys 为空或格式错误`);
    if (!raw.ageMonths || !Number.isInteger(raw.ageMonths.minMonths) || !Number.isInteger(raw.ageMonths.maxMonths)
      || raw.ageMonths.minMonths < 0 || raw.ageMonths.maxMonths > 120 || raw.ageMonths.minMonths > raw.ageMonths.maxMonths) {
      errors.push(`${path}.ageMonths 格式错误`);
    }
    if (!Array.isArray(raw.sourceRefs) || raw.sourceRefs.length === 0) errors.push(`${path}.sourceRefs 不能为空`);
    else raw.sourceRefs.forEach((source, sourceIndex) => validateSourceRef(source, `${path}.sourceRefs[${sourceIndex}]`, errors));
    if (raw.version !== 1) errors.push(`${path}.version 不正确`);
  }
  if (errors.length === 0) {
    for (const conceptId of conceptIds) {
      if (!goalCoveredConcepts.has(conceptId)) errors.push(`概念 ${conceptId} 不在任何学习目标中`);
    }
  }

  // Kahn 检测 prerequisite 有向环（懒删除入边）：先修链必须可拓扑排序。
  if (errors.length === 0) {
    const indegree = new Map<string, number>();
    for (const conceptId of conceptIds) indegree.set(conceptId, 0);
    for (const [, targets] of prereqEdges) {
      for (const target of targets) indegree.set(target, (indegree.get(target) || 0) + 1);
    }
    const queue = [...indegree.entries()].filter(([, degree]) => degree === 0).map(([id]) => id);
    let visited = 0;
    while (queue.length) {
      const id = queue.shift() as string;
      visited += 1;
      for (const target of prereqEdges.get(id) || []) {
        const next = (indegree.get(target) || 0) - 1;
        indegree.set(target, next);
        if (next === 0) queue.push(target);
      }
    }
    if (visited !== conceptIds.size) errors.push('prerequisite 关系存在环，无法形成先修顺序');
  }
  return { ok: errors.length === 0, errors };
}

function conceptLookup(graph: ConceptGraph): { byId: Map<string, Concept>; aliases: Map<string, string> } {
  const byId = new Map(graph.concepts.map((concept) => [concept.conceptId, concept]));
  const counts = new Map<string, number>();
  for (const concept of graph.concepts) {
    for (const alias of [concept.conceptId, ...concept.legacyIds]) {
      const key = alias.trim().toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const aliases = new Map<string, string>();
  for (const concept of graph.concepts) {
    for (const alias of [concept.conceptId, ...concept.legacyIds]) {
      const key = alias.trim().toLowerCase();
      if (!key || counts.get(key) !== 1) continue;
      aliases.set(key, concept.conceptId);
    }
  }
  return { byId, aliases };
}

/** 旧数据 ID 解析：规范 ID 优先，其次唯一的 legacy 别名；歧义/未知返回 null（不猜）。 */
export function resolveConceptId(graph: ConceptGraph, raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  const { byId, aliases } = conceptLookup(graph);
  if (byId.has(value)) return value;
  return aliases.get(value.toLowerCase()) ?? null;
}

export function normalizeConceptIds(graph: ConceptGraph, rawIds: readonly string[]): {
  conceptIds: string[];
  unresolved: string[];
  changed: boolean;
} {
  const conceptIds: string[] = [];
  const unresolved: string[] = [];
  let changed = false;
  for (const raw of rawIds) {
    const resolved = resolveConceptId(graph, raw);
    if (!resolved) {
      unresolved.push(raw);
      continue;
    }
    if (resolved !== raw) changed = true;
    if (!conceptIds.includes(resolved)) conceptIds.push(resolved);
  }
  return { conceptIds, unresolved, changed };
}

function directPrerequisites(graph: ConceptGraph, conceptId: string): string[] {
  return graph.relations
    .filter((relation) => relation.type === 'prerequisite' && relation.toConceptId === conceptId)
    .map((relation) => relation.fromConceptId)
    .sort();
}

/**
 * 先修概念（去重、依赖优先的稳定顺序）。transitive=false 只返回直接先修。
 * 图有环时返回已访问部分并停止递归，不无限循环；调用方应先 validateConceptGraph。
 */
export function prerequisitesOf(
  graph: ConceptGraph,
  conceptId: string,
  options: { transitive?: boolean } = {},
): string[] {
  const transitive = options.transitive !== false;
  const visited = new Set<string>();
  const ordered: string[] = [];
  const visit = (id: string, isRoot: boolean): void => {
    for (const prereq of directPrerequisites(graph, id)) {
      if (!transitive && !isRoot) continue;
      if (visited.has(prereq)) continue;
      if (prereq === conceptId) continue;
      visited.add(prereq);
      if (transitive) visit(prereq, false);
      ordered.push(prereq);
    }
  };
  visit(conceptId, true);
  return ordered;
}

export function directPrerequisiteIds(graph: ConceptGraph, conceptId: string): string[] {
  return directPrerequisites(graph, conceptId);
}

/** 稳定拓扑序（依赖在前）；有环时返回 null，不静默给错误顺序。 */
export function conceptTopologicalOrder(graph: ConceptGraph): string[] | null {
  const ids = graph.concepts.map((concept) => concept.conceptId).sort();
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const relation of graph.relations) {
    if (relation.type !== 'prerequisite') continue;
    indegree.set(relation.toConceptId, (indegree.get(relation.toConceptId) || 0) + 1);
    const list = outgoing.get(relation.fromConceptId) || [];
    list.push(relation.toConceptId);
    outgoing.set(relation.fromConceptId, list);
  }
  for (const list of outgoing.values()) list.sort();
  const queue = ids.filter((id) => indegree.get(id) === 0);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift() as string;
    order.push(id);
    for (const target of outgoing.get(id) || []) {
      const next = (indegree.get(target) || 0) - 1;
      indegree.set(target, next);
      if (next === 0) {
        queue.push(target);
        queue.sort();
      }
    }
  }
  return order.length === ids.length ? order : null;
}

export function conceptsForGoal(graph: ConceptGraph, goalId: string): string[] {
  return graph.goals.find((goal) => goal.goalId === goalId)?.conceptIds ?? [];
}

export function goalsForConcept(graph: ConceptGraph, conceptId: string): LearningGoal[] {
  return graph.goals.filter((goal) => goal.conceptIds.includes(conceptId));
}

export function conceptById(graph: ConceptGraph, conceptId: string): Concept | null {
  return graph.concepts.find((concept) => concept.conceptId === conceptId) ?? null;
}
