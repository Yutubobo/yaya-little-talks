import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities, emptyCourseLibrary } from '../src/lib/coursePackage.ts';
import {
  CLASSROOM_STORAGE_KEY,
  applyEvidenceToProgress,
  classroomSummary,
  completeClassroomActivity,
  createClassroomProgress,
  emptyClassroomStore,
  focusClassroomForAge,
  findActivityForMode,
  getClassroomProgress,
  guidedActivityForBook,
  guidedLessonFromActivity,
  loadClassroomStore,
  migrateClassroomStore,
  reopenClassroomActivity,
  saveClassroomStore,
  setClassroomProgress,
} from '../src/lib/classroom.ts';
import { appendEvidence, emptyEvidenceLedger } from '../src/lib/evidence.ts';

const pkg = createBuiltinCoursePackage();
const refs = flattenCourseActivities(pkg);
const liveRef = refs.find((ref) => ref.activity.type === 'live_dialogue');
const wordsRef = refs.find((ref) => ref.activity.type === 'guided_words');
const readingRef = refs.find((ref) => ref.activity.type === 'guided_reading');
let at = Date.parse('2026-12-20T04:00:00.000Z');
function event(draft) {
  at += 1000;
  return appendEvidence(emptyEvidenceLedger(), { ...draft, activityKey: draft.activityKey || liveRef.key }, new Date(at)).event;
}

test('同一份课堂进度能定位当前实时、导学与绘本活动', () => {
  const progress = createClassroomProgress(pkg);
  assert.equal(progress.activeKey, liveRef.key);
  assert.equal(findActivityForMode(pkg, progress, 'live_dialogue').key, liveRef.key);
  assert.equal(findActivityForMode(pkg, progress, 'guided_words').key, wordsRef.key, '同一课内的听词点图可被直接找到');
  const reading = guidedActivityForBook(pkg, progress, 'baby-babble');
  assert.equal(reading.activity.type, 'guided_reading');
  assert.equal(reading.activity.prompts[0].bookSlug, 'baby-babble');
  const lesson = guidedLessonFromActivity(wordsRef);
  assert.equal(lesson.unitId, wordsRef.key);
  assert.deepEqual(lesson.targets.map((target) => target.id), ['milk', 'water', 'mouth']);
});

test('月龄进入下一阶段时课堂位置与三种模式都只选择适龄活动，不修改其他月龄的进度', () => {
  const initial = createClassroomProgress(pkg);
  const focused = focusClassroomForAge(initial, pkg, 25);
  assert.equal(focused.activeKey, 'unit-25-bath::unit-25-bath-lesson-1::unit-25-bath-live');
  assert.equal(findActivityForMode(pkg, focused, 'guided_words', 25).unitId, 'unit-25-bath');
  assert.equal(findActivityForMode(pkg, focused, 'live_dialogue', 31).unitId, 'unit-30-tidying');
  const summary = classroomSummary(pkg, focused, 25);
  assert.equal(summary.activeRef.unitId, 'unit-25-bath');
  assert.equal(summary.nextRef.unitId, 'unit-25-bath');
  assert.equal(initial.activeKey, 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-live');
});

test('实时句卡全部听过只完成实时活动并推进到同课导学，不等同掌握', () => {
  let progress = createClassroomProgress(pkg);
  const sentences = liveRef.activity.sentences;
  for (const [index, sentence] of sentences.entries()) {
    progress = applyEvidenceToProgress(progress, pkg, event({ kind: 'exposure', context: 'live', targetId: sentence.id }));
    if (index < sentences.length - 1) assert.equal(progress.activities[liveRef.key].status, 'in_progress');
  }
  assert.equal(progress.activities[liveRef.key].status, 'completed');
  assert.equal(progress.activities[liveRef.key].completedAt !== null, true);
  assert.equal(progress.activeKey, wordsRef.key);
  const summary = classroomSummary(pkg, progress);
  assert.equal(summary.completedActivities, 1);
  assert.equal(summary.totalActivities, refs.length);
  assert.equal(summary.allExperienced, false);
  assert.equal(summary.nextRef.key, wordsRef.key);
});

test('各类证据只累加到所属活动；完成非当前绘本不抢占当前指针', () => {
  let progress = createClassroomProgress(pkg);
  progress = applyEvidenceToProgress(progress, pkg, event({ kind: 'vocalization', context: 'live' }));
  progress = applyEvidenceToProgress(progress, pkg, event({ kind: 'speech_target', context: 'live', targetId: 'meal-more-milk', match: 'partial_target' }));
  progress = applyEvidenceToProgress(progress, pkg, event({ kind: 'selection', context: 'guided_words', activityKey: wordsRef.key, targetId: 'milk', outcome: 'hit', independent: true, supported: false, revealed: false }));
  const live = progress.activities[liveRef.key];
  assert.equal(live.vocalizations, 1);
  assert.equal(live.speechAttempts, 1);
  assert.equal(live.speechPartialHits, 1);
  assert.equal(live.selections, 0);
  assert.equal(progress.activities[wordsRef.key].selections, 1);
  const completed = completeClassroomActivity(progress, pkg, readingRef.key, new Date(at += 1000));
  assert.equal(completed.activities[readingRef.key].status, 'completed');
  assert.equal(completed.activeKey, liveRef.key);
  assert.equal(applyEvidenceToProgress(progress, pkg, event({ kind: 'exposure', context: 'guide', activityKey: 'not-in-course' })), progress);
});

test('课堂进度能跨教材保存，重新加载后恢复，并清理损坏活动', () => {
  const storage = { values: new Map(), getItem(key) { return this.values.get(key) ?? null; }, setItem(key, value) { this.values.set(key, value); } };
  let progress = createClassroomProgress(pkg);
  progress = applyEvidenceToProgress(progress, pkg, event({ kind: 'exposure', context: 'live', targetId: liveRef.activity.sentences[0].id }));
  const store = setClassroomProgress(emptyClassroomStore(), progress);
  assert.equal(saveClassroomStore(store, storage), true);
  assert.deepEqual(loadClassroomStore(storage), store);
  assert.deepEqual(getClassroomProgress(store, pkg), progress);
  assert.equal(getClassroomProgress(emptyClassroomStore(), pkg).activeKey, liveRef.key);
  const migrated = migrateClassroomStore(JSON.stringify({
    version: 1,
    progresses: [{ packageId: pkg.id, packageRevision: 1, activeKey: 'missing', activities: { bad: { exposures: -1 } } }],
  }));
  const restored = getClassroomProgress(migrated, pkg);
  assert.equal(restored.activeKey, liveRef.key);
  assert.deepEqual(restored.activities, {});
  assert.equal(saveClassroomStore(store, null), false);
  assert.deepEqual(migrateClassroomStore('{broken'), emptyClassroomStore());
  assert.equal(loadClassroomStore({ getItem() { throw new Error('blocked'); } }).progresses.length, 0);
});

test('V1.0 B1b 跳过可撤回本次自动完成：reopen 回到 in_progress/activeKey，保留 exposures 与句子覆盖', () => {
  let progress = createClassroomProgress(pkg);
  const sentences = liveRef.activity.sentences;
  for (const sentence of sentences) {
    progress = applyEvidenceToProgress(progress, pkg, event({ kind: 'exposure', context: 'live', targetId: sentence.id }));
  }
  assert.equal(progress.activities[liveRef.key].status, 'completed');
  assert.notEqual(progress.activeKey, liveRef.key);
  const beforeExposures = progress.activities[liveRef.key].exposures;
  const beforeHeard = [...progress.activities[liveRef.key].liveSentenceIds];
  const reopened = reopenClassroomActivity(progress, pkg, liveRef.key);
  assert.equal(reopened.activities[liveRef.key].status, 'in_progress');
  assert.equal(reopened.activities[liveRef.key].completedAt, null);
  assert.equal(reopened.activeKey, liveRef.key);
  assert.equal(reopened.activities[liveRef.key].exposures, beforeExposures);
  assert.deepEqual(reopened.activities[liveRef.key].liveSentenceIds, beforeHeard);
  assert.equal(reopenClassroomActivity(reopened, pkg, liveRef.key), reopened, '非 completed 状态不做变更');
  assert.equal(reopenClassroomActivity(progress, pkg, 'missing-key'), progress);
  // 后续新的 exposure 仍可重新完成（事实未丢）。
  const again = applyEvidenceToProgress(reopened, pkg, event({ kind: 'exposure', context: 'live', targetId: sentences[0].id }));
  assert.equal(again.activities[liveRef.key].status, 'completed');
});
