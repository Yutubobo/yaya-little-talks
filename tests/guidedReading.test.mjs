import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { flattenCourseActivities } from '../src/lib/coursePackage.ts';
import { loadBookManifest } from '../src/lib/books.ts';
import {
  answerGuidedReading,
  buildGuidedReadingScript,
  createGuidedReadingState,
  readingFeedback,
  summarizeGuidedReading,
} from '../src/lib/guidedReading.ts';

const pkg = createBuiltinCoursePackage();
const books = loadBookManifest().books;
const readingRef = flattenCourseActivities(pkg).find((ref) => ref.activity.id === 'read-baby-babble-pages');
const script = buildGuidedReadingScript(readingRef, books);

test('内置绘本脚本映射到真实授权页和合法选项', () => {
  assert.ok(script);
  assert.equal(script.tasks.length, 3);
  for (const task of script.tasks) {
    assert.equal(task.book.slug, task.prompt.bookSlug);
    assert.equal(task.book.pages[task.prompt.pageIndex], task.page);
    assert.ok(task.prompt.choices.length >= 2);
    assert.ok(task.prompt.choices.some((choice) => choice.id === task.prompt.correctChoiceId));
    assert.equal(buildGuidedReadingScript({ ...readingRef, activity: { ...readingRef.activity, prompts: [{ ...readingRef.activity.prompts[0], bookSlug: 'missing' }] } }, books), null);
  }
});

test('共读回合：先命中记独立；点错重试；两次点错揭示后翻页', () => {
  let state = createGuidedReadingState(script);
  let answer = answerGuidedReading(state, 'peas', script);
  assert.equal(answer.outcome, 'hit');
  assert.equal(answer.independent, true);
  assert.equal(answer.revealed, false);
  assert.match(answer.feedback, /^Yes! Peas\. More peas!$/);
  assert.equal(answer.nextIndex, 1);
  state = answer.state;
  assert.equal(answerGuidedReading(state, 'not-a-choice', script), null);

  answer = answerGuidedReading(state, 'dog', script);
  assert.equal(answer.outcome, 'miss');
  assert.equal(answer.revealed, false);
  assert.match(answer.feedback, /^Look! Dog\. Find the teddy bear!$/);
  assert.equal(answer.nextIndex, 1, '第一次点错留在本页');
  state = answer.state;
  answer = answerGuidedReading(state, 'teddy', script);
  assert.equal(answer.outcome, 'hit');
  assert.equal(answer.independent, false);
  assert.equal(answer.supported, true);
  assert.equal(answer.nextIndex, 2);
  state = answer.state;

  answer = answerGuidedReading(state, 'milk', script);
  state = answer.state;
  answer = answerGuidedReading(state, 'apple', script);
  assert.equal(answer.outcome, 'miss');
  assert.equal(answer.revealed, true);
  assert.match(answer.feedback, /^Here! Bath\. Time to wash\.$/);
  assert.equal(answer.state.phase, 'finished');
  assert.deepEqual(answer.summary, {
    unitId: readingRef.key,
    targetCount: 3,
    independentCount: 1,
    supportedCount: 2,
    totalAttempts: 5,
    finished: true,
  });
  assert.deepEqual(summarizeGuidedReading(answer.state, script), answer.summary);
});

test('共读提示不带批评词，也不修改旧状态', () => {
  const task = script.tasks[0];
  const state = createGuidedReadingState(script);
  const snapshot = structuredClone(state);
  const miss = answerGuidedReading(state, 'milk', script);
  assert.equal(miss.feedback, readingFeedback(task, 'milk', 'miss', false));
  assert.doesNotMatch(miss.feedback, /\bwrong\b|\bno\b|不对|错了/i);
  assert.deepEqual(state, snapshot);
});
