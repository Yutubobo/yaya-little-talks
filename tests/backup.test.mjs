import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_VERSION,
  BACKUP_IMPORT_MAX_BYTES,
  createBackup,
  exportAll,
  importAll,
  isBackupImportTooLarge,
} from '../src/lib/backup.ts';
import { saveSessions } from '../src/lib/sessions.ts';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { COURSE_LIBRARY_STORAGE_KEY, createCoursePackageTemplate, emptyCourseLibrary, installCoursePackage } from '../src/lib/coursePackage.ts';
import { CLASSROOM_STORAGE_KEY, completeClassroomActivity, createClassroomProgress, emptyClassroomStore, setClassroomProgress } from '../src/lib/classroom.ts';
import { EVIDENCE_STORAGE_KEY, MAX_TOTAL_EVIDENCE_EVENTS, appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { SAFETY_STORAGE_KEY, appendSafetyEvent, emptySafetyLog } from '../src/lib/safety.ts';
import { TEACHING_DECISION_STORAGE_KEY, appendTeachingDecision, decideNextTeachingAction, emptyTeachingDecisionLog, recordTeachingDecisionOutcome } from '../src/lib/teachingOrchestrator.ts';
import { buildLessonPlan } from '../src/lib/lessonPlan.ts';
import { LESSON_PLAN_HISTORY_STORAGE_KEY, appendLessonPlanRecord, emptyLessonPlanHistory, lessonPlanRefForActivity } from '../src/lib/lessonPlanHistory.ts';
import { LESSON_PLAN_RUN_STORAGE_KEY, applyLessonPlanOutcome, emptyLessonPlanRunStore, startLessonPlanStep } from '../src/lib/lessonPlanRun.ts';
import { SESSION_REPLAN_USAGE_STORAGE_KEY, emptyReplanUsageStore, recordReplanUsage } from '../src/lib/sessionReplanUsage.ts';
import { PARENT_GOAL_STORAGE_KEY } from '../src/lib/learningGoal.ts';
import { jsonDepthWithinLimit } from '../src/lib/jsonDepth.ts';

const KEYS = [
  'yaya-settings-v1',
  'yaya-learning-v1',
  'yaya-daily-plan-v1',
  'yaya-curriculum-v1',
  'yaya-sessions-v1',
];
const NOW = new Date('2026-11-21T08:30:00.000Z');

function memoryStorage() {
  const values = new Map();
  let writes = 0;
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      writes += 1;
      values.set(key, String(value));
    },
    removeItem: (key) => { values.delete(key); },
    snapshot: () => Object.fromEntries(values),
    get writes() { return writes; },
  };
}

const settings = {
  voice: 'Momo',
  speed: 'slow',
  sessionMinutes: 8,
  ageBand: '3-4',
  birthDate: '2024-10-01',
  weeklyThemes: ['绘本'],
  voiceOnlyMode: true,
  persona: {
    schemaVersion: 1,
    id: 'yaya-bilingual-teacher',
    version: 1,
    name: '芽芽',
    opening: 'Hello，我们一起玩吧。',
    guidance: '温和示范，不催促。',
    knowledgeVersion: 1,
    tags: [{ id: 'bilingual', label: '中英双语', version: 1 }],
  },
};

const learningProfile = {
  version: 1,
  cards: [{
    id: 'apple',
    english: 'apple',
    chinese: '苹果',
    phonetic: '/ˈæp.əl/',
    example: 'An apple is red.',
    exampleChinese: '苹果是红色的。',
    aliases: ['apple', '苹果'],
    category: '食物',
    facts: [],
    prompts: [],
    seenCount: 2,
    practiceCount: 0,
    successCount: 0,
    exposureCount: 3,
    lastSeenAt: '2026-11-21T08:00:00.000Z',
    source: 'builtin',
  }],
  currentCardId: 'apple',
  recentCardIds: ['apple'],
  sessionCount: 2,
  lastLearningAt: '2026-11-21T08:00:00.000Z',
};

const dailyPlan = {
  version: 1,
  plans: [{
    date: '2026-11-21',
    scenario: '早餐',
    sentences: [{ id: 'meal-more-milk', en: 'More milk.', zh: '再来点牛奶。', isNew: true, usedCount: 2 }],
    coreWords: [{ en: 'milk', zh: '牛奶' }],
    themes: ['吃饭'],
  }],
};

const curriculum = {
  version: 1,
  birthDate: '2024-10-01',
  currentUnitId: 'unit-23-meals',
  records: [{
    sentenceId: 'meal-more-milk',
    en: 'More milk.',
    zh: '再来点牛奶。',
    exposureCount: 2,
    firstHeardAt: '2026-11-20T08:00:00.000Z',
    lastHeardAt: '2026-11-21T08:00:00.000Z',
    childRespondedCount: 1,
    heardDates: ['2026-11-20', '2026-11-21'],
  }],
  reviewSentenceIds: ['meal-more-milk'],
  completedUnitIds: [],
  totalExposureCount: 2,
  milestones: {
    firstUtteranceAt: '2026-11-21T08:01:00.000Z',
    firstTwoWordUtteranceAt: null,
    hundredExposuresAt: null,
    firstUnitCompletedAt: null,
  },
  lastSelectedSentenceId: 'meal-more-milk',
};

const sessions = [
  { startedAt: '2026-11-20T08:00:00.000Z', durationMs: 240_000, turns: 4, childUtterances: 1 },
  { startedAt: '2026-11-21T08:00:00.000Z', durationMs: 300_000, turns: 6, childUtterances: 2 },
];

function populatedStorage() {
  const storage = memoryStorage();
  storage.setItem(KEYS[0], JSON.stringify(settings));
  storage.setItem(KEYS[1], JSON.stringify(learningProfile));
  storage.setItem(KEYS[2], JSON.stringify(dailyPlan));
  storage.setItem(KEYS[3], JSON.stringify(curriculum));
  saveSessions(sessions, storage);
  return storage;
}

function parsedFiveKeys(storage) {
  return Object.fromEntries(KEYS.map((key) => [key, JSON.parse(storage.getItem(key))]));
}

test('export then import restores all five storage keys exactly without a DOM', () => {
  assert.equal(typeof document, 'undefined');
  const source = populatedStorage();
  const backup = createBackup(source, NOW);
  assert.equal(backup.version, BACKUP_VERSION);
  assert.equal(backup.exportedAt, NOW.toISOString());
  assert.ok(Array.isArray(backup.sessions));
  assert.deepEqual(backup.sessions, sessions);
  assert.equal(backup.sessions.version, undefined);

  const json = exportAll(source, NOW);
  assert.deepEqual(JSON.parse(json), backup);
  const target = populatedStorage();
  target.setItem('unrelated-key', 'keep me');
  importAll(json, target);
  assert.deepEqual(parsedFiveKeys(target), parsedFiveKeys(source));
  for (const key of KEYS) assert.equal(target.getItem(key), source.getItem(key), key);
  assert.equal(target.getItem('unrelated-key'), 'keep me');
});

test('empty or unavailable local storage exports fixed defaults that can be imported', () => {
  const backup = createBackup(null, NOW);
  assert.deepEqual(backup, {
    version: 1,
    exportedAt: NOW.toISOString(),
    settings: null,
    learningProfile: {
      version: 1,
      cards: [],
      currentCardId: null,
      recentCardIds: [],
      sessionCount: 0,
      lastLearningAt: null,
    },
    dailyPlan: { version: 1, plans: [] },
    curriculum: {
      version: 1,
      birthDate: null,
      currentUnitId: 'unit-23-meals',
      records: [],
      reviewSentenceIds: [],
      completedUnitIds: [],
      totalExposureCount: 0,
      milestones: {
        firstUtteranceAt: null,
        firstTwoWordUtteranceAt: null,
        hundredExposuresAt: null,
        firstUnitCompletedAt: null,
      },
      lastSelectedSentenceId: null,
    },
    sessions: [],
  });
  const target = memoryStorage();
  assert.doesNotThrow(() => importAll(backup, target));
  assert.deepEqual(createBackup(target, NOW), backup);
  assert.doesNotThrow(() => exportAll(null, NOW));
});

test('damaged JSON, wrong versions, and missing fields never change existing storage', () => {
  const valid = createBackup(populatedStorage(), NOW);
  const wrongBackupVersion = structuredClone(valid);
  wrongBackupVersion.version = 2;
  const wrongCurriculumVersion = structuredClone(valid);
  wrongCurriculumVersion.curriculum.version = 2;
  const missingSettings = structuredClone(valid);
  delete missingSettings.settings;
  const missingCurriculumField = structuredClone(valid);
  delete missingCurriculumField.curriculum.records;
  const missingSessionField = structuredClone(valid);
  delete missingSessionField.sessions[0].turns;
  const cases = [
    ['{broken json', /JSON 损坏/],
    [wrongBackupVersion, /版本不符/],
    [wrongCurriculumVersion, /版本不符/],
    [missingSettings, /缺少必需字段 settings/],
    [missingCurriculumField, /缺少必需字段 curriculum.records/],
    [missingSessionField, /sessions\[0\].*缺少字段|sessions\[0\].*字段类型错误/],
  ];

  for (const [input, message] of cases) {
    const target = populatedStorage();
    const before = target.snapshot();
    const writes = target.writes;
    assert.throws(() => importAll(input, target), message);
    assert.deepEqual(target.snapshot(), before);
    assert.equal(target.writes, writes);
  }
});

test('every invalid field type is rejected before any storage write', () => {
  const valid = createBackup(populatedStorage(), NOW);
  const mutations = [
    (backup) => { backup.exportedAt = 'not-a-date'; },
    (backup) => { backup.settings = 'settings'; },
    (backup) => { backup.settings.sessionMinutes = '8'; },
    (backup) => { backup.settings.voiceOnlyMode = 'yes'; },
    (backup) => { backup.learningProfile.cards = {}; },
    (backup) => { backup.dailyPlan.plans = 'plans'; },
    (backup) => { backup.curriculum = []; },
    (backup) => { backup.curriculum.reviewSentenceIds = 'meal-more-milk'; },
    (backup) => { backup.curriculum.milestones = null; },
    (backup) => { backup.sessions = { version: 1, sessions: [] }; },
    (backup) => { backup.sessions[0].durationMs = -1; },
    (backup) => { backup.sessions[0].childUtterances = 1.5; },
  ];

  for (const mutate of mutations) {
    const input = structuredClone(valid);
    mutate(input);
    const target = populatedStorage();
    const before = target.snapshot();
    const writes = target.writes;
    assert.throws(() => importAll(JSON.stringify(input), target), /类型错误|ISO|损坏/);
    assert.deepEqual(target.snapshot(), before);
    assert.equal(target.writes, writes);
  }
});

test('guided lesson progress is exported, validated, and restored when present', () => {
  const GUIDED_KEY = 'yaya-guided-lessons-v1';
  const progress = {
    version: 1,
    completedUnitIds: ['unit-23-meals'],
    sessionCount: 2,
    lastPlayedAt: '2026-11-21T08:00:00.000Z',
    lastSummary: {
      unitId: 'unit-23-play',
      targetCount: 3,
      independentCount: 3,
      supportedCount: 0,
      totalAttempts: 4,
      finished: true,
    },
  };
  const source = populatedStorage();
  source.setItem(GUIDED_KEY, JSON.stringify(progress));
  const backup = createBackup(source, NOW);
  assert.deepEqual(backup.guidedLessons, progress);

  const target = populatedStorage();
  importAll(JSON.stringify(backup), target);
  assert.deepEqual(JSON.parse(target.getItem(GUIDED_KEY)), progress);
  assert.deepEqual(createBackup(target, NOW).guidedLessons, progress);

  const oldTarget = populatedStorage();
  const oldBackup = createBackup(oldTarget, NOW);
  assert.equal('guidedLessons' in oldBackup, false);
  importAll(oldBackup, oldTarget);
  assert.equal(oldTarget.getItem(GUIDED_KEY), null);

  const invalidCases = [
    (value) => { value.version = 2; },
    (value) => { value.completedUnitIds = 'unit-23-meals'; },
    (value) => { value.sessionCount = -1; },
    (value) => { value.lastPlayedAt = 'not-a-date'; },
    (value) => { value.lastSummary.independentCount = '3'; },
    (value) => { value.lastSummary.finished = 'yes'; },
  ];
  for (const mutate of invalidCases) {
    const input = structuredClone(backup);
    mutate(input.guidedLessons);
    const destination = populatedStorage();
    destination.setItem(GUIDED_KEY, JSON.stringify(progress));
    const before = destination.snapshot();
    const writes = destination.writes;
    assert.throws(() => importAll(input, destination), /类型错误|版本不符|有效|整数/);
    assert.deepEqual(destination.snapshot(), before);
    assert.equal(destination.writes, writes);
  }
});

test('course library, unified classroom progress, and evidence ledger round-trip together', () => {
  const source = populatedStorage();
  const library = installCoursePackage(emptyCourseLibrary(), createCoursePackageTemplate()).library;
  source.setItem(COURSE_LIBRARY_STORAGE_KEY, JSON.stringify(library));
  const pkg = createBuiltinCoursePackage();
  const key = 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words';
  const progress = completeClassroomActivity(createClassroomProgress(pkg), pkg, key, NOW);
  const classroom = setClassroomProgress(emptyClassroomStore(), progress);
  source.setItem(CLASSROOM_STORAGE_KEY, JSON.stringify(classroom));
  const appended = appendEvidence(emptyEvidenceLedger(), {
    kind: 'selection', context: 'guided_words', activityKey: key, targetId: 'milk', outcome: 'hit', independent: true, supported: false, revealed: false,
  }, NOW);
  source.setItem(EVIDENCE_STORAGE_KEY, JSON.stringify(appended.ledger));
  const safety = appendSafetyEvent(emptySafetyLog(), {
    kind: 'possible_cry_like', severity: 'pause', source: 'local_audio', durationMs: 2400, peakDbfs: -15,
  }, NOW).log;
  source.setItem(SAFETY_STORAGE_KEY, JSON.stringify(safety));
  const decision = decideNextTeachingAction({ course: pkg, progress: createClassroomProgress(pkg), knowledgeStates: [], ageMonths: 23 });
  const plan = buildLessonPlan({
    course: pkg, progress: createClassroomProgress(pkg), knowledgeStates: [], ageMonths: 23, nowMs: NOW.getTime(), sessionMinutes: 8,
  });
  const planRef = lessonPlanRefForActivity(plan, decision.activityKey);
  assert.ok(planRef, '规则决策应能绑定到计划中的同活动步骤');
  const appendedDecision = appendTeachingDecision(emptyTeachingDecisionLog(), decision, NOW, undefined, planRef);
  assert.ok(appendedDecision);
  const startedRun = startLessonPlanStep(emptyLessonPlanRunStore(), plan, planRef.stepId, NOW, { decisionId: appendedDecision.entry.id });
  assert.ok(startedRun);
  const evidenceIds = appended.ledger.events.map((event) => event.id);
  const outcomeResult = recordTeachingDecisionOutcome(appendedDecision.log, appendedDecision.entry.id, {
    status: 'interrupted', resultSummary: '备份用例提前结束', evidenceIds, evidenceCountDelta: evidenceIds.length,
  }, new Date(NOW.getTime() + 1000));
  assert.ok(outcomeResult);
  const decisions = outcomeResult.log;
  const appliedRun = applyLessonPlanOutcome(startedRun.store, appendedDecision.entry.id, outcomeResult.entry.outcome, new Date(NOW.getTime() + 2000));
  assert.ok(appliedRun);
  const planRuns = appliedRun.store;
  const planHistory = appendLessonPlanRecord(emptyLessonPlanHistory(), plan, NOW, { decisionId: appendedDecision.entry.id }).history;
  const replanUsage = recordReplanUsage(emptyReplanUsageStore(), {
    strategyId: 'show_visual_example', activityKey: key, decisionId: appendedDecision.entry.id,
  }, new Date(NOW.getTime() + 3000));
  assert.ok(replanUsage);
  source.setItem(TEACHING_DECISION_STORAGE_KEY, JSON.stringify(decisions));
  source.setItem(LESSON_PLAN_HISTORY_STORAGE_KEY, JSON.stringify(planHistory));
  source.setItem(LESSON_PLAN_RUN_STORAGE_KEY, JSON.stringify(planRuns));
  source.setItem(SESSION_REPLAN_USAGE_STORAGE_KEY, JSON.stringify(replanUsage.store));

  const backup = createBackup(source, NOW);
  assert.deepEqual(backup.courseLibrary, library);
  assert.deepEqual(backup.classroom, classroom);
  assert.deepEqual(backup.evidence, appended.ledger);
  assert.deepEqual(backup.safety, safety);
  assert.deepEqual(backup.teachingDecisions, decisions);
  assert.deepEqual(backup.lessonPlanHistory, planHistory);
  assert.deepEqual(backup.lessonPlanRuns, planRuns);
  assert.deepEqual(backup.replanUsage, replanUsage.store);

  const target = populatedStorage();
  importAll(JSON.stringify(backup), target);
  assert.deepEqual(JSON.parse(target.getItem(COURSE_LIBRARY_STORAGE_KEY)), library);
  assert.deepEqual(JSON.parse(target.getItem(CLASSROOM_STORAGE_KEY)), classroom);
  assert.deepEqual(JSON.parse(target.getItem(EVIDENCE_STORAGE_KEY)), appended.ledger);
  assert.deepEqual(JSON.parse(target.getItem(SAFETY_STORAGE_KEY)), safety);
  assert.deepEqual(JSON.parse(target.getItem(TEACHING_DECISION_STORAGE_KEY)), decisions);
  assert.deepEqual(JSON.parse(target.getItem(LESSON_PLAN_HISTORY_STORAGE_KEY)), planHistory);
  assert.deepEqual(JSON.parse(target.getItem(LESSON_PLAN_RUN_STORAGE_KEY)), planRuns);
  assert.deepEqual(JSON.parse(target.getItem(SESSION_REPLAN_USAGE_STORAGE_KEY)), replanUsage.store);
  assert.deepEqual(createBackup(target, NOW), backup);

  const bad = structuredClone(backup);
  bad.classroom.progresses[0].activities = [];
  const untouched = populatedStorage();
  const before = untouched.snapshot();
  assert.throws(() => importAll(bad, untouched), /classroom\.progresses\[0\]\.activities/);
  assert.deepEqual(untouched.snapshot(), before);

  const badHistory = structuredClone(backup);
  badHistory.lessonPlanHistory.plans[0].plan.status = 'bogus';
  const historyTarget = populatedStorage();
  const historyBefore = historyTarget.snapshot();
  assert.throws(() => importAll(badHistory, historyTarget), /lessonPlanHistory\.plans\[0\]/);
  assert.deepEqual(historyTarget.snapshot(), historyBefore);

  const badRuns = structuredClone(backup);
  badRuns.lessonPlanRuns.runs[0].steps = [];
  const runsTarget = populatedStorage();
  const runsBefore = runsTarget.snapshot();
  assert.throws(() => importAll(badRuns, runsTarget), /lessonPlanRuns\.runs\[0\]/);
  assert.deepEqual(runsTarget.snapshot(), runsBefore);

  const badUsage = structuredClone(backup);
  badUsage.replanUsage.entries[0].strategyId = 'shorten_sentence';
  const usageTarget = populatedStorage();
  const usageBefore = usageTarget.snapshot();
  assert.throws(() => importAll(badUsage, usageTarget), /replanUsage\.entries/);
  assert.deepEqual(usageTarget.snapshot(), usageBefore);
});

test('导入时任一存储写入失败都会回滚所有已写键，包括删除新建键', () => {
  const backup = createBackup(populatedStorage(), NOW);
  const failing = (failAt) => {
    const base = memoryStorage();
    let writes = 0;
    return {
      getItem: (key) => base.getItem(key),
      setItem(key, value) {
        writes += 1;
        if (writes === failAt) throw new Error('disk full');
        base.setItem(key, value);
      },
      removeItem(key) {
        base.removeItem(key);
      },
      snapshot: () => base.snapshot(),
    };
  };

  const existing = populatedStorage();
  const target = memoryStorage();
  for (const key of KEYS) target.setItem(key, existing.getItem(key));
  target.setItem('unrelated-key', 'keep me');
  const before = target.snapshot();
  const writesFailAtThree = {
    getItem: (key) => target.getItem(key),
    setItem(key, value) {
      if (key === KEYS[2]) throw new Error('disk full');
      target.setItem(key, value);
    },
    removeItem(key) { target.removeItem(key); },
  };
  assert.throws(() => importAll(backup, writesFailAtThree), /已回滚到导入前状态/);
  assert.deepEqual(target.snapshot(), before);

  const emptyTarget = failing(2);
  assert.throws(() => importAll(backup, emptyTarget), /已回滚到导入前状态/);
  assert.deepEqual(emptyTarget.snapshot(), {});
});

test('V1.0 B1a 备份校验支持分开上限后的 900 条证据并往返完整', () => {
  let ledger = emptyEvidenceLedger();
  for (let index = 0; index < 600; index += 1) {
    ledger = appendEvidence(ledger, {
      kind: 'selection', context: 'guided_words', activityKey: 'unit-a::lesson-a::words', targetId: 'milk',
      outcome: 'hit', independent: index % 2 === 0, supported: index % 2 !== 0, revealed: false,
    }, new Date(NOW.getTime() + index * 1000)).ledger;
  }
  for (let index = 0; index < 200; index += 1) {
    ledger = appendEvidence(ledger, {
      kind: 'exposure', context: 'live', activityKey: 'unit-a::lesson-a::live', targetId: 'meal-more-milk',
    }, new Date(NOW.getTime() + 600_000 + index * 1000)).ledger;
  }
  for (let index = 0; index < 100; index += 1) {
    ledger = appendEvidence(ledger, {
      kind: 'vocalization', context: 'live', activityKey: 'unit-a::lesson-a::live',
    }, new Date(NOW.getTime() + 900_000 + index * 1000)).ledger;
  }
  assert.equal(ledger.events.length, MAX_TOTAL_EVIDENCE_EVENTS);
  assert.equal(ledger.events.filter((event) => event.kind === 'selection').length, 600);
  assert.equal(ledger.events.filter((event) => event.kind === 'exposure').length, 200);
  assert.equal(ledger.events.filter((event) => event.kind === 'vocalization').length, 100);

  const source = memoryStorage();
  source.setItem(EVIDENCE_STORAGE_KEY, JSON.stringify(ledger));
  const json = exportAll(source, NOW);
  const target = memoryStorage();
  assert.doesNotThrow(() => importAll(json, target));
  const restored = JSON.parse(target.getItem(EVIDENCE_STORAGE_KEY));
  assert.equal(restored.events.length, 900);
  assert.equal(restored.events.filter((event) => event.kind === 'selection').length, 600);
  assert.equal(restored.events.filter((event) => event.kind === 'exposure').length, 200);
  assert.equal(restored.events.filter((event) => event.kind === 'vocalization').length, 100);
  assert.deepEqual(restored.events.map((event) => event.id), ledger.events.map((event) => event.id));
});

test('V1.0 B1b 导入采用替换语义：旧备份未包含的可选学习记录被清除，无关键保留', () => {
  const source = populatedStorage();
  const json = exportAll(source, NOW);
  const target = populatedStorage();
  target.setItem(EVIDENCE_STORAGE_KEY, JSON.stringify({ version: 1, nextSeq: 2, events: [{ id: 'old' }] }));
  target.setItem(SAFETY_STORAGE_KEY, JSON.stringify({ version: 1, nextSeq: 2, events: [{ id: 'old' }] }));
  target.setItem('unrelated-key', 'keep me');
  importAll(json, target);
  assert.equal(target.getItem(EVIDENCE_STORAGE_KEY), null, '备份没有 evidence → 旧 evidence 必须清除');
  assert.equal(target.getItem(SAFETY_STORAGE_KEY), null, '备份没有 safety → 旧 safety 必须清除');
  assert.equal(target.getItem('unrelated-key'), 'keep me');
  assert.equal(createBackup(target, NOW).evidence, undefined);
  assert.equal(createBackup(target, NOW).safety, undefined);
});

test('V1.0 B1b 替换语义回滚：删除缺失可选键失败时恢复已写键与原被删键', () => {
  const source = populatedStorage();
  const json = exportAll(source, NOW);
  const target = populatedStorage();
  target.setItem(EVIDENCE_STORAGE_KEY, JSON.stringify({ version: 1, nextSeq: 2, events: [{ id: 'old-evidence' }] }));
  target.setItem(SAFETY_STORAGE_KEY, JSON.stringify({ version: 1, nextSeq: 2, events: [{ id: 'old-safety' }] }));
  // GUIDED 在可选键移除顺序中排在 EVIDENCE 之前：先被成功删除，再在 EVIDENCE 删除时抛错，才能验证“被删键恢复”。
  target.setItem('yaya-guided-lessons-v1', JSON.stringify({ version: 1, legacy: true }));
  target.setItem('unrelated-key', 'keep me');
  const before = target.snapshot();
  const tricky = {
    getItem: (key) => target.getItem(key),
    setItem: (key, value) => target.setItem(key, value),
    removeItem: (key) => {
      if (key === EVIDENCE_STORAGE_KEY) throw new Error('remove failed');
      target.removeItem(key);
    },
  };
  assert.throws(() => importAll(json, tricky), /回滚/);
  assert.deepEqual(target.snapshot(), before, '已写键和被删除的可选键都必须恢复');
});

test('V1.0 B3 家长学习目标随备份往返；不含 parentGoal 的旧备份会清除旧目标', () => {
  const source = populatedStorage();
  source.setItem(PARENT_GOAL_STORAGE_KEY, JSON.stringify({ version: 1, goalId: 'goal:unit-23-play', selectedAt: NOW.toISOString() }));
  const backup = createBackup(source, NOW);
  assert.equal(backup.parentGoal?.goalId, 'goal:unit-23-play');
  const target = populatedStorage();
  importAll(JSON.stringify(backup), target);
  assert.deepEqual(JSON.parse(target.getItem(PARENT_GOAL_STORAGE_KEY)), backup.parentGoal);

  const old = createBackup(populatedStorage(), NOW);
  assert.equal('parentGoal' in old, false);
  importAll(JSON.stringify(old), target);
  assert.equal(target.getItem(PARENT_GOAL_STORAGE_KEY), null);

  const bad = structuredClone(backup);
  bad.parentGoal = { version: 1, goalId: '', selectedAt: 'bad' };
  const untouched = populatedStorage();
  const before = untouched.snapshot();
  assert.throws(() => importAll(bad, untouched), /parentGoal/);
  assert.deepEqual(untouched.snapshot(), before);
});

test('V1.0 备份导入大小上限：16MB 以上拒绝，非有限值 fail-closed 按超限', () => {
  assert.equal(BACKUP_IMPORT_MAX_BYTES, 16 * 1024 * 1024);
  assert.equal(isBackupImportTooLarge(BACKUP_IMPORT_MAX_BYTES), false);
  assert.equal(isBackupImportTooLarge(BACKUP_IMPORT_MAX_BYTES + 1), true);
  assert.equal(isBackupImportTooLarge(Number.POSITIVE_INFINITY), true);
  assert.equal(isBackupImportTooLarge(Number.NaN), true);
});

test('V1.0 备份导入在 JSON.parse/递归校验前拒绝超过 64 层的嵌套，且不改 storage', () => {
  const storage = memoryStorage();
  const before = storage.snapshot();
  const deeplyNested = `${'['.repeat(50000)}${']'.repeat(50000)}`;
  assert.throws(() => importAll(deeplyNested, storage), /嵌套过深/);
  assert.deepEqual(storage.snapshot(), before);
  assert.equal(jsonDepthWithinLimit(JSON.stringify({ note: '{'.repeat(500) })), true);
});
