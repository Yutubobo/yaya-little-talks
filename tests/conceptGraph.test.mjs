import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import {
  CONCEPT_GRAPH_VERSION,
  buildConceptGraph,
  conceptById,
  conceptTopologicalOrder,
  conceptsForGoal,
  directPrerequisiteIds,
  goalsForConcept,
  normalizeConceptIds,
  prerequisitesOf,
  resolveConceptId,
  validateConceptGraph,
} from '../src/lib/conceptGraph.ts';

const pkg = createBuiltinCoursePackage();
const graph = buildConceptGraph(pkg);
const refs = flattenCourseActivities(pkg);

test('概念图：确定性、规模、类型、来源与先修无环；每条关系都带课程来源且标明推荐性质', () => {
  const again = buildConceptGraph(createBuiltinCoursePackage());
  assert.deepEqual(again, graph, '同课程包多次构建必须完全一致');
  assert.equal(graph.version, CONCEPT_GRAPH_VERSION);
  assert.equal(graph.courseId, pkg.id);
  assert.equal(graph.courseRevision, pkg.revision);
  assert.equal(graph.concepts.length, 77);
  assert.equal(graph.relations.length, 44);
  assert.equal(graph.goals.length, 12);
  assert.deepEqual(
    graph.concepts.reduce((counts, concept) => ({ ...counts, [concept.kind]: (counts[concept.kind] || 0) + 1 }), {}),
    { reading: 11, sentence: 48, word: 18 },
  );
  assert.deepEqual(
    graph.relations.reduce((counts, relation) => ({ ...counts, [relation.type]: (counts[relation.type] || 0) + 1 }), {}),
    { prerequisite: 23, related: 21 },
  );

  const validation = validateConceptGraph(graph);
  assert.deepEqual(validation, { ok: true, errors: [] });
  assert.ok(conceptTopologicalOrder(graph));
  assert.equal(conceptTopologicalOrder(graph)?.length, graph.concepts.length);

  const activityKeys = new Set(refs.map((ref) => ref.key));
  const documentId = `course:${pkg.id}@${pkg.revision}`;
  for (const concept of graph.concepts) {
    assert.ok(concept.title.length > 0);
    assert.ok(concept.sourceRefs.length > 0, concept.conceptId);
    for (const source of concept.sourceRefs) {
      assert.equal(source.documentId, documentId);
      assert.match(source.quoteHash, /^fnv1a-[0-9a-f]{8}$/);
      assert.ok(activityKeys.has(source.chunkId) || [...activityKeys].some((key) => source.chunkId.startsWith(`${key}:prompt-`)), source.chunkId);
    }
  }
  for (const relation of graph.relations) {
    assert.equal(relation.provenance, 'curriculum_derived');
    assert.ok(relation.rationale.length > 8);
    assert.match(relation.rationale, /非研究验证/);
    assert.ok(relation.sourceRefs.length > 0);
    assert.ok(conceptById(graph, relation.fromConceptId));
    assert.ok(conceptById(graph, relation.toConceptId));
    assert.notEqual(relation.fromConceptId, relation.toConceptId);
    assert.match(relation.rationale, /课程|共读|句子|主题/);
  }
  // 每条关系都有来源，且先修边方向明确（from 是先备，to 是依赖方）。
  const milkToSentence = graph.relations.find((relation) => relation.type === 'prerequisite'
    && relation.fromConceptId === 'word:milk' && relation.toConceptId === 'sentence:meal-more-milk');
  assert.ok(milkToSentence);
  assert.match(milkToSentence.rationale, /非研究验证/);
  assert.ok(milkToSentence.sourceRefs.some((source) => source.chunkId === 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words'));
});

test('先修关系：词汇→句子、词汇→共读页、同书页序与同主题词汇关联；遍历与拓扑序一致', () => {
  assert.deepEqual(directPrerequisiteIds(graph, 'sentence:meal-more-milk'), ['word:milk']);
  assert.deepEqual(prerequisitesOf(graph, 'sentence:meal-more-milk'), ['word:milk']);
  assert.deepEqual(directPrerequisiteIds(graph, 'reading:bathtub-safari:2'), ['reading:bathtub-safari:1', 'word:water']);

  // 多跳传递：第 4 页的直接先修只有第 2 页；传递后还包含第 1 页与 water。
  assert.deepEqual(directPrerequisiteIds(graph, 'reading:bathtub-safari:4'), ['reading:bathtub-safari:2']);
  const multiHop = prerequisitesOf(graph, 'reading:bathtub-safari:4');
  assert.ok(multiHop.includes('reading:bathtub-safari:2'));
  assert.ok(multiHop.includes('reading:bathtub-safari:1'));
  assert.ok(multiHop.includes('word:water'));
  assert.deepEqual(prerequisitesOf(graph, 'reading:bathtub-safari:4', { transitive: false }), ['reading:bathtub-safari:2']);

  // 词→共读页先修只来自题干/正确选项：内置包只剩 water→Bathtub Safari 第 3 页这一条。
  const wordToReading = graph.relations.filter((relation) => relation.type === 'prerequisite'
    && relation.fromConceptId.startsWith('word:') && relation.toConceptId.startsWith('reading:'));
  assert.deepEqual(wordToReading.map((relation) => `${relation.fromConceptId}->${relation.toConceptId}`), ['word:water->reading:bathtub-safari:2']);
  assert.equal(graph.relations.some((relation) => relation.type === 'prerequisite' && relation.fromConceptId === 'word:milk'
    && relation.toConceptId.startsWith('reading:')), false, 'milk 只在干扰项出现，不能成为共读页先修');
  assert.equal(graph.relations.some((relation) => relation.type === 'prerequisite' && relation.fromConceptId === 'word:duck'
    && relation.toConceptId.startsWith('reading:')), false, 'duck 只在干扰项出现，不能成为共读页先修');

  const readingPrereqs = prerequisitesOf(graph, 'reading:bathtub-safari:2');
  assert.ok(readingPrereqs.includes('word:water'));
  assert.ok(readingPrereqs.includes('reading:bathtub-safari:1'));
  const order = conceptTopologicalOrder(graph);
  assert.ok(order);
  for (const prereq of readingPrereqs) {
    assert.ok(order.indexOf(prereq) < order.indexOf('reading:bathtub-safari:2'), `${prereq} 应在依赖前`);
  }
  // 传递先修也应排在依赖前。
  const sentenceOrder = prerequisitesOf(graph, 'sentence:meal-more-milk');
  for (const prereq of sentenceOrder) assert.ok(order.indexOf(prereq) < order.indexOf('sentence:meal-more-milk'));

  // 同主题词汇建立 related 边，但不是 prerequisite（不得把关联误当先后）。
  const related = graph.relations.find((relation) => relation.fromConceptId === 'word:milk'
    && relation.toConceptId === 'word:water' && relation.type === 'related');
  assert.ok(related);
  assert.match(related.rationale, /同一主题单元/);
  assert.equal(graph.relations.some((relation) => relation.type === 'prerequisite'
    && ((relation.fromConceptId === 'word:milk' && relation.toConceptId === 'word:water')
      || (relation.fromConceptId === 'word:water' && relation.toConceptId === 'word:milk'))), false);

  // 无先修的概念（如没有词汇交集的首个共读页）返回空数组，不编造。
  assert.deepEqual(prerequisitesOf(graph, 'reading:babys-first-family-photo:1'), []);
});

test('legacy 概念 ID 解析/迁移：旧裸 ID 可解析、去重、不改规范 ID；未知不猜', () => {
  assert.equal(resolveConceptId(graph, 'word:milk'), 'word:milk');
  assert.equal(resolveConceptId(graph, 'milk'), 'word:milk');
  assert.equal(resolveConceptId(graph, 'WORD:MILK'), 'word:milk');
  assert.equal(resolveConceptId(graph, 'meal-more-milk'), 'sentence:meal-more-milk');
  assert.equal(resolveConceptId(graph, 'baby-babble:0'), 'reading:baby-babble:0');
  assert.equal(resolveConceptId(graph, 'not-a-concept'), null);
  assert.equal(resolveConceptId(graph, '   '), null);

  const normalized = normalizeConceptIds(graph, ['milk', 'word:milk', 'WORD:MILK', 'meal-more-milk', 'ghost']);
  assert.deepEqual(normalized.conceptIds, ['word:milk', 'sentence:meal-more-milk']);
  assert.deepEqual(normalized.unresolved, ['ghost']);
  assert.equal(normalized.changed, true);
  const canonical = normalizeConceptIds(graph, ['word:milk', 'sentence:meal-more-milk']);
  assert.equal(canonical.changed, false);
  assert.deepEqual(canonical.unresolved, []);
});

test('学习目标映射：12 个单元书目标覆盖全部概念；目标与概念可互查', () => {
  const goalConcepts = new Set(graph.goals.flatMap((goal) => goal.conceptIds));
  assert.equal(goalConcepts.size, graph.concepts.length, '不应有概念不在任何学习目标中');
  for (const concept of graph.concepts) {
    assert.ok(goalsForConcept(graph, concept.conceptId).length >= 1, concept.conceptId);
  }
  assert.deepEqual(conceptsForGoal(graph, 'goal:unit-23-meals').slice(0, 1), ['sentence:meal-all-done']);
  assert.equal(conceptsForGoal(graph, 'goal:unit-23-meals').length, 9);
  assert.equal(conceptsForGoal(graph, 'goal:book-baby-babble').length, 3);
  assert.ok(conceptsForGoal(graph, 'goal:unit-23-meals').includes('word:milk'));
  assert.ok(conceptsForGoal(graph, 'goal:unit-23-meals').includes('sentence:meal-more-milk'));
  assert.deepEqual(conceptsForGoal(graph, 'goal:missing'), []);

  const mealGoal = graph.goals.find((goal) => goal.goalId === 'goal:unit-23-meals');
  assert.ok(mealGoal);
  assert.equal(mealGoal.title, '吃饭与喝水');
  assert.equal(mealGoal.activityKeys.length, 2);
  assert.ok(mealGoal.sourceRefs.length > 0);
  assert.deepEqual(mealGoal.ageMonths, { minMonths: 23, maxMonths: 24 });
  // 每个目标的来源都必须属于本单元自己的活动；共享词不得把别的单元 chunk 错带进来。
  for (const goal of graph.goals) {
    const belongs = (chunkId) => goal.activityKeys.some((key) => chunkId === key || chunkId.startsWith(`${key}:`));
    assert.ok(goal.sourceRefs.every((source) => belongs(source.chunkId)), `${goal.goalId} 含别的单元来源`);
    assert.ok(goal.activityKeys.every((key) => goal.sourceRefs.some((source) => source.chunkId === key || source.chunkId.startsWith(`${key}:`))),
      `${goal.goalId} 缺本单元活动来源`);
  }
  for (const goalId of ['goal:unit-25-bath', 'goal:unit-27-books', 'goal:unit-30-tidying', 'goal:unit-30-helping']) {
    const goal = graph.goals.find((item) => item.goalId === goalId);
    assert.ok(goal);
    assert.ok(goal.sourceRefs.some((source) => source.chunkId.includes('-words')), `${goalId} 缺本单元听词点图来源`);
    assert.ok(goal.sourceRefs.every((source) => source.chunkId.startsWith(`${goalId.replace('goal:', '')}::`)), `${goalId} 来源跨单元`);
  }
  assert.deepEqual(goalsForConcept(graph, 'reading:bathtub-safari:2').map((goal) => goal.goalId), ['goal:book-bathtub-safari']);
});

test('校验器：拒绝缺来源、未知端点、自连、重复 ID、目标引用未知、先修环；坏图不被静默当成先修链', () => {
  const clone = () => structuredClone(graph);
  const expectError = (mutate, pattern) => {
    const graphCopy = clone();
    mutate(graphCopy);
    const result = validateConceptGraph(graphCopy);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => pattern.test(error)), result.errors.join(' | '));
  };

  expectError((copy) => { copy.concepts[0].sourceRefs = []; }, /sourceRefs 不能为空/);
  expectError((copy) => { copy.concepts[0].sourceRefs[0].quoteHash = ''; }, /quoteHash 为空/);
  expectError((copy) => { copy.concepts[0].kind = 'skill'; }, /kind 不支持/);
  expectError((copy) => { copy.concepts[0].kind = copy.concepts[0].kind === 'word' ? 'sentence' : 'word'; }, /kind 与 conceptId 前缀不一致/);
  expectError((copy) => { copy.concepts.push({ ...copy.concepts[0] }); }, /概念 ID 重复/);
  expectError((copy) => { copy.relations[0].toConceptId = 'word:ghost'; }, /toConceptId 不存在/);
  expectError((copy) => {
    const milkSentence = copy.relations.find((relation) => relation.fromConceptId === 'word:milk'
      && relation.toConceptId === 'sentence:meal-more-milk' && relation.type === 'prerequisite');
    assert.ok(milkSentence);
    copy.relations.push({ ...milkSentence, relationId: 'rel:prerequisite:word:milk->sentence:meal-more-milk:dup' });
  }, /先修边重复/);
  expectError((copy) => { copy.relations[0].toConceptId = copy.relations[0].fromConceptId; }, /不能自连/);
  expectError((copy) => { copy.relations[0].type = 'causes'; }, /type 不支持/);
  expectError((copy) => { copy.relations.push({ ...copy.relations[0] }); }, /关系 ID 重复/);
  expectError((copy) => { copy.goals[0].conceptIds = ['word:ghost']; }, /conceptIds 为空或引用未知概念/);
  expectError((copy) => { copy.goals[0].sourceRefs = []; }, /sourceRefs 不能为空/);
  expectError((copy) => { copy.goals[0].activityKeys = []; }, /activityKeys 为空或格式错误/);
  expectError((copy) => { copy.goals[0].ageMonths = { minMonths: 30, maxMonths: 20 }; }, /ageMonths 格式错误/);
  expectError((copy) => { copy.goals = copy.goals.filter((goal) => !goal.conceptIds.includes(copy.concepts[0].conceptId)); }, /不在任何学习目标中/);
  expectError((copy) => {
    // 已在 milk→sentence 先修边之上反向加 sentence→milk，形成环。
    copy.relations.push({
      ...copy.relations[0],
      relationId: 'rel:prerequisite:sentence:meal-more-milk->word:milk',
      fromConceptId: 'sentence:meal-more-milk',
      toConceptId: 'word:milk',
      type: 'prerequisite', rationale: '测试环',
      sourceRefs: copy.relations[0].sourceRefs,
    });
  }, /存在环/);
  assert.equal(validateConceptGraph(null).ok, false);
  assert.equal(validateConceptGraph({}).ok, false);
  assert.deepEqual(validateConceptGraph(graph), { ok: true, errors: [] });
});

test('导入课程包变体：反序 pageIndex 仍按页序建边且无环；干扰项/共享词不破坏目标来源归属', () => {
  const custom = structuredClone(createBuiltinCoursePackage());
  const eggUnit = custom.units.find((unit) => unit.id === 'book-egg');
  assert.ok(eggUnit);
  const eggReading = eggUnit.lessons[0].activities.find((activity) => activity.type === 'guided_reading');
  assert.ok(eggReading);
  eggReading.prompts.reverse();
  const built = buildConceptGraph(custom);
  assert.deepEqual(validateConceptGraph(built), { ok: true, errors: [] });
  assert.ok(built.relations.some((relation) => relation.type === 'prerequisite'
    && relation.fromConceptId === 'reading:egg:0' && relation.toConceptId === 'reading:egg:5'));
  assert.equal(built.relations.some((relation) => relation.type === 'prerequisite'
    && relation.fromConceptId === 'reading:egg:5' && relation.toConceptId === 'reading:egg:0'), false);
  assert.ok(conceptTopologicalOrder(built));
  for (const goal of built.goals) {
    assert.ok(goal.sourceRefs.every((source) => goal.activityKeys.some((key) => source.chunkId === key || source.chunkId.startsWith(`${key}:`))));
  }

  // 在已存在的 milk→sentence 先修边之上加反向边造环：validate 必须拒绝、拓扑序返回 null。
  const cyclic = structuredClone(graph);
  cyclic.relations.push({
    ...cyclic.relations[0],
    relationId: 'rel:prerequisite:sentence:meal-more-milk->word:milk',
    fromConceptId: 'sentence:meal-more-milk',
    toConceptId: 'word:milk',
    type: 'prerequisite',
    rationale: '测试环',
  });
  assert.equal(conceptTopologicalOrder(cyclic), null);
  assert.equal(validateConceptGraph(cyclic).ok, false);
});
