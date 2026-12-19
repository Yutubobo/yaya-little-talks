import test from 'node:test';
import assert from 'node:assert/strict';
import { Rating, State } from 'ts-fsrs';
import {
  CURRICULUM_STORAGE_KEY,
  DEFAULT_AGE_MONTHS,
  MAX_DAILY_SENTENCES,
  MAX_NEW_SENTENCES_PER_DAY,
  STAGES,
  UNITS,
  advanceUnitIfComplete,
  calculateAgeMonths,
  createCurriculumState,
  emptyCurriculumState,
  exposureGrade,
  isUnitComplete,
  loadCurriculumState,
  migrateCurriculumState,
  recordChildUtterance,
  recordSentenceExposure,
  saveCurriculumState,
  selectDailySentences,
  stageForAge,
  syncStageForAge,
  unitsForStage,
} from '../src/lib/curriculum.ts';

function memoryStorage(initialValue = null) {
  const values = new Map(initialValue === null ? [] : [[CURRICULUM_STORAGE_KEY, initialValue]]);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

function sentenceRecord(definition, overrides = {}) {
  return {
    sentenceId: definition.id,
    en: definition.en,
    zh: definition.zh,
    exposureCount: 0,
    firstHeardAt: null,
    lastHeardAt: null,
    childRespondedCount: 0,
    heardDates: [],
    due: null,
    stability: 0,
    difficulty: 0,
    elapsed_days: 0,
    scheduled_days: 0,
    reps: 0,
    state: State.New,
    last_review: null,
    ...overrides,
  };
}

function completedState(unitId, now = '2026-12-10T08:00:00.000Z') {
  const unit = UNITS.find((candidate) => candidate.id === unitId);
  assert.ok(unit);
  return {
    ...emptyCurriculumState(),
    currentUnitId: unit.id,
    records: unit.targetSentences.map((sentence) => sentenceRecord(sentence, {
      exposureCount: 6,
      firstHeardAt: '2026-11-01T08:00:00.000Z',
      lastHeardAt: now,
      heardDates: [now.slice(0, 10)],
      due: now,
      stability: 6,
      difficulty: 5,
      scheduled_days: 6,
      reps: 3,
      state: State.Review,
      last_review: now,
    })),
    totalExposureCount: unit.targetSentences.length * 6,
  };
}

test('curriculum stages cover exact age bands and every stage has two short units', () => {
  assert.deepEqual(STAGES.map((stage) => [stage.fromMonths, stage.toMonths]), [
    [23, 25], [25, 27], [27, 30], [30, 36],
  ]);
  for (const stage of STAGES) {
    const units = unitsForStage(stage.id);
    assert.ok(units.length >= 2);
    for (const unit of units) {
      assert.equal(unit.stageId, stage.id);
      assert.ok(unit.durationWeeks >= 2 && unit.durationWeeks <= 4);
      assert.ok(unit.targetSentences.length >= 6);
      assert.ok(unit.sourceBooks.length > 0);
    }
  }
});

test('age calculation uses 23 months without a birthday and counts only complete months', () => {
  assert.equal(DEFAULT_AGE_MONTHS, 23);
  assert.equal(calculateAgeMonths(undefined, '2026-12-14'), 23);
  assert.equal(calculateAgeMonths(null, '2026-12-14'), 23);
  assert.equal(calculateAgeMonths('', '2026-12-14'), 23);
  assert.equal(calculateAgeMonths('not-a-date', '2026-12-14'), 23);
  assert.equal(calculateAgeMonths('2024-11-15', '2026-11-14'), 23);
  assert.equal(calculateAgeMonths('2024-11-15', '2026-11-15'), 24);
  assert.equal(calculateAgeMonths('2024-01-31', '2026-12-30'), 35 - 1);
  assert.equal(calculateAgeMonths('2024-01-31', '2026-12-31'), 35);
  assert.equal(calculateAgeMonths('2027-01-01', '2026-12-14'), 0);
});

test('age boundaries select stages and stage synchronization changes units immutably', () => {
  assert.equal(stageForAge(22).id, 'stage-23-25');
  assert.equal(stageForAge(23).id, 'stage-23-25');
  assert.equal(stageForAge(24.999).id, 'stage-23-25');
  assert.equal(stageForAge(25).id, 'stage-25-27');
  assert.equal(stageForAge(27).id, 'stage-27-30');
  assert.equal(stageForAge(30).id, 'stage-30-36');
  assert.equal(stageForAge(36).id, 'stage-30-36');

  const initial = createCurriculumState(null, '2026-12-14');
  const snapshot = structuredClone(initial);
  const switched = syncStageForAge(initial, 25);
  assert.equal(switched.currentUnitId, unitsForStage('stage-25-27')[0].id);
  assert.deepEqual(initial, snapshot);
  assert.strictEqual(syncStageForAge(switched, 26), switched);
});

test('daily selection introduces at most five current-unit sentences and never repeats the previous sentence', () => {
  const state = emptyCurriculumState();
  const snapshot = structuredClone(state);
  const selected = selectDailySentences(state, '2026-12-01T08:00:00.000Z');
  assert.equal(selected.length, MAX_NEW_SENTENCES_PER_DAY);
  assert.equal(selected.filter((sentence) => sentence.isNew).length, 5);
  assert.ok(selected.every((sentence) => sentence.unitId === UNITS[0].id));
  assert.equal(new Set(selected.map((sentence) => sentence.sentenceId)).size, selected.length);

  const next = selectDailySentences(state, '2026-12-01T08:05:00.000Z', selected[0].sentenceId);
  assert.equal(next.length, selected.length);
  assert.notEqual(next[0].sentenceId, selected[0].sentenceId);
  assert.equal(new Set(next.map((sentence) => sentence.sentenceId)).size, next.length);
  assert.deepEqual([...next].sort((a, b) => a.sentenceId.localeCompare(b.sentenceId)), [...selected].sort((a, b) => a.sentenceId.localeCompare(b.sentenceId)));
  assert.deepEqual(state, snapshot);
});

test('every complete playback schedules the next due date and only ever grades Good or Easy', () => {
  const firstId = UNITS[0].targetSentences[0].id;
  assert.equal(exposureGrade(), Rating.Good);
  assert.equal(exposureGrade({ childResponded: true }), Rating.Good);
  assert.equal(exposureGrade({ participationSignal: true }), Rating.Good);
  assert.equal(exposureGrade({ childResponded: true, participationSignal: true }), Rating.Easy);

  const first = recordSentenceExposure(emptyCurriculumState(), firstId, '2026-12-01T08:00:00.000Z');
  const record = first.records[0];
  assert.equal(record.exposureCount, 1);
  assert.equal(record.state, State.Review);
  assert.equal(record.reps, 1);
  assert.equal(record.elapsed_days, 0);
  assert.equal(record.last_review, '2026-12-01T08:00:00.000Z');
  assert.ok(record.due > '2026-12-01T08:00:00.000Z');
  assert.ok(record.stability > 0 && record.difficulty > 0);

  const second = recordSentenceExposure(first, firstId, '2026-12-05T08:00:00.000Z');
  assert.equal(second.records[0].reps, 2);
  assert.equal(second.records[0].elapsed_days, 4);
  assert.equal(second.records[0].state, State.Review);
  assert.ok(second.records[0].due > record.due);
  assert.deepEqual(first.records[0], record);

  const withSignal = recordSentenceExposure(emptyCurriculumState(), firstId, '2026-12-01T08:00:00.000Z', {
    childResponded: true,
    participationSignal: true,
  });
  assert.equal(withSignal.records[0].childRespondedCount, 1);
  assert.ok(withSignal.records[0].due > record.due);
  assert.notEqual(withSignal.records[0].state, State.Relearning);

  const muted = recordSentenceExposure(emptyCurriculumState(), firstId, '2026-12-01T08:00:00.000Z', { childResponded: false });
  assert.deepEqual(muted.records[0], record);
});

test('due reviews follow FSRS due dates and the low-frequency pool keeps non-due sentences in rotation', () => {
  const unit = UNITS[0];
  const previousUnit = UNITS[1];
  const state = {
    ...emptyCurriculumState(),
    records: [
      sentenceRecord(unit.targetSentences[0], {
        exposureCount: 2, state: State.Review, reps: 2, stability: 2, difficulty: 5, scheduled_days: 2,
        lastHeardAt: '2026-12-12T08:00:00.000Z', last_review: '2026-12-12T08:00:00.000Z', due: '2026-12-14T08:00:00.000Z',
      }),
      sentenceRecord(unit.targetSentences[1], {
        exposureCount: 1, state: State.Learning, reps: 1, stability: 1, difficulty: 5, scheduled_days: 0,
        lastHeardAt: '2026-12-13T08:00:00.000Z', last_review: '2026-12-13T08:00:00.000Z', due: '2026-12-13T08:00:00.000Z',
      }),
      sentenceRecord(unit.targetSentences[2], {
        exposureCount: 1, state: State.Review, reps: 1, stability: 2, difficulty: 5, scheduled_days: 7,
        lastHeardAt: '2026-12-13T08:00:00.000Z', last_review: '2026-12-13T08:00:00.000Z', due: '2026-12-20T08:00:00.000Z',
      }),
      sentenceRecord(unit.targetSentences[3], {
        exposureCount: 3, state: State.Review, reps: 3, stability: 5, difficulty: 5, scheduled_days: 5,
        lastHeardAt: '2026-12-13T08:00:00.000Z', last_review: '2026-12-13T08:00:00.000Z', due: '2026-12-18T08:00:00.000Z',
      }),
      sentenceRecord(unit.targetSentences[4], {
        exposureCount: 8, state: State.Review, reps: 8, stability: 20, difficulty: 5, scheduled_days: 25,
        lastHeardAt: '2026-12-05T08:00:00.000Z', last_review: '2026-12-05T08:00:00.000Z', due: '2026-12-30T08:00:00.000Z',
      }),
      sentenceRecord(unit.targetSentences[5]),
      sentenceRecord(previousUnit.targetSentences[0], {
        exposureCount: 4, state: State.Review, reps: 4, stability: 6, difficulty: 5, scheduled_days: 3,
        lastHeardAt: '2026-12-09T08:00:00.000Z', last_review: '2026-12-09T08:00:00.000Z', due: '2026-12-12T08:00:00.000Z',
      }),
    ],
  };
  const snapshot = structuredClone(state);
  const selected = selectDailySentences(state, '2026-12-14T08:00:00.000Z');
  assert.deepEqual(selected.map((sentence) => sentence.sentenceId), [
    unit.targetSentences[5].id,
    previousUnit.targetSentences[0].id,
    unit.targetSentences[1].id,
    unit.targetSentences[0].id,
    unit.targetSentences[4].id,
  ]);
  assert.deepEqual(selected.map((sentence) => sentence.isNew), [true, false, false, false, false]);
  assert.equal(selected[1].unitId, previousUnit.id);
  assert.ok(!selected.some((sentence) => sentence.sentenceId === unit.targetSentences[2].id), 'not due yet');
  assert.ok(!selected.some((sentence) => sentence.sentenceId === unit.targetSentences[3].id), 'not due and heard yesterday');
  assert.ok(selected.length <= MAX_DAILY_SENTENCES);

  const withoutPrevious = selectDailySentences(state, '2026-12-14T08:00:00.000Z', unit.targetSentences[5].id);
  assert.equal(withoutPrevious.length, selected.length);
  assert.notEqual(withoutPrevious[0].sentenceId, unit.targetSentences[5].id);
  assert.deepEqual(state, snapshot);
});

test('seven simulated days mix new and review cards while updates remain immutable', () => {
  const initial = emptyCurriculumState();
  const initialSnapshot = structuredClone(initial);
  let state = initial;
  const days = [];
  let previousSentenceId = null;

  for (let day = 0; day < 7; day += 1) {
    const now = new Date(Date.UTC(2026, 11, day + 1, 8)).toISOString();
    const beforeSelection = structuredClone(state);
    const card = selectDailySentences(state, now, previousSentenceId);
    assert.ok(card.filter((sentence) => sentence.isNew).length <= MAX_NEW_SENTENCES_PER_DAY);
    assert.ok(card.length <= MAX_DAILY_SENTENCES);
    assert.equal(new Set(card.map((sentence) => sentence.sentenceId)).size, card.length);
    if (card.length && previousSentenceId) assert.notEqual(card[0].sentenceId, previousSentenceId);
    assert.deepEqual(state, beforeSelection);
    days.push({
      newCount: card.filter((sentence) => sentence.isNew).length,
      reviewCount: card.filter((sentence) => !sentence.isNew).length,
    });
    for (const sentence of card) {
      const previousState = state;
      const beforeExposure = structuredClone(state);
      state = recordSentenceExposure(state, sentence.sentenceId, now);
      assert.notStrictEqual(state, previousState);
      assert.deepEqual(previousState, beforeExposure);
    }
    previousSentenceId = card.at(-1)?.sentenceId || previousSentenceId;
  }

  assert.deepEqual(days[0], { newCount: 5, reviewCount: 0 });
  assert.ok(days.slice(1).some((day) => day.reviewCount > 0));
  assert.ok(days.every((day) => day.newCount + day.reviewCount <= MAX_DAILY_SENTENCES));
  assert.ok(state.records.every((record) => record.exposureCount > 0));
  assert.ok(state.records.every((record) => record.firstHeardAt && record.lastHeardAt && record.heardDates.length > 0));
  assert.ok(state.records.every((record) => record.due && record.last_review && record.reps === record.exposureCount));
  assert.ok(state.records.every((record) => record.state === State.Review || record.state === State.Learning));
  assert.deepEqual(initial, initialSnapshot);
});

test('unit completion needs every core sentence in FSRS review state with three reps, then carries a deterministic 30 percent', () => {
  const unit = UNITS[0];
  const base = completedState(unit.id);
  const learning = {
    ...base,
    records: base.records.map((record, index) => index === 0 ? { ...record, state: State.Learning } : record),
  };
  assert.equal(isUnitComplete(learning), false);
  const lowReps = {
    ...base,
    records: base.records.map((record, index) => index === 0 ? { ...record, reps: 2 } : record),
  };
  assert.equal(isUnitComplete(lowReps), false);
  assert.equal(isUnitComplete({ ...base, records: base.records.slice(1) }), false);
  assert.equal(isUnitComplete(base), true);
  assert.strictEqual(advanceUnitIfComplete(learning, '2026-12-10T08:00:00.000Z'), learning);

  const ready = {
    ...base,
    records: base.records.map((record, index) => index < 2 ? {
      ...record,
      lastHeardAt: '2026-12-06T08:00:00.000Z',
      heardDates: ['2026-12-06'],
      last_review: '2026-12-06T08:00:00.000Z',
      due: '2026-12-06T08:00:00.000Z',
    } : record),
  };
  const snapshot = structuredClone(ready);
  const advanced = advanceUnitIfComplete(ready, '2026-12-10T08:00:00.000Z');
  assert.equal(advanced.currentUnitId, UNITS[1].id);
  assert.deepEqual(advanced.completedUnitIds, [unit.id]);
  assert.deepEqual(advanced.reviewSentenceIds, unit.targetSentences.slice(0, 2).map((sentence) => sentence.id));
  assert.equal(advanced.milestones.firstUnitCompletedAt, '2026-12-10T08:00:00.000Z');
  assert.deepEqual(ready, snapshot);

  const nextCard = selectDailySentences(advanced, '2026-12-10T09:00:00.000Z', null);
  assert.equal(nextCard.filter((sentence) => sentence.isNew).length, 5);
  assert.ok(nextCard.length <= MAX_DAILY_SENTENCES);
  assert.ok(advanced.reviewSentenceIds.every((id) => nextCard.some((sentence) => sentence.sentenceId === id && !sentence.isNew)));
});

test('finishing the last unit of a stage stays in review until the child enters the next stage', () => {
  const finalUnit = unitsForStage('stage-23-25').at(-1);
  const state = completedState(finalUnit.id);
  const advanced = advanceUnitIfComplete(state, '2026-12-10T08:00:00.000Z');
  assert.equal(advanced.currentUnitId, finalUnit.id);
  assert.ok(advanced.completedUnitIds.includes(finalUnit.id));
  assert.equal(advanced.milestones.firstUnitCompletedAt, '2026-12-10T08:00:00.000Z');
  assert.deepEqual(advanceUnitIfComplete(advanced, '2026-12-11T08:00:00.000Z'), advanced);

  const nextStageUnits = unitsForStage('stage-25-27');
  const switched = syncStageForAge({
    ...advanced,
    reviewSentenceIds: [finalUnit.targetSentences[0].id],
  }, 25);
  assert.equal(switched.currentUnitId, nextStageUnits[0].id);
  assert.deepEqual(switched.reviewSentenceIds, [finalUnit.targetSentences[0].id]);
  assert.ok(switched.completedUnitIds.includes(finalUnit.id));
  const skippedCompleted = syncStageForAge({
    ...switched,
    completedUnitIds: [...switched.completedUnitIds, nextStageUnits[0].id],
  }, 26);
  assert.equal(skippedCompleted.currentUnitId, nextStageUnits[1].id);

  const unfinished = {
    ...state,
    records: state.records.map((record, index) => index === 0 ? { ...record, reps: 2 } : record),
  };
  assert.strictEqual(advanceUnitIfComplete(unfinished, '2026-12-10T08:00:00.000Z'), unfinished);
});

test('four milestones record facts only, including English or Chinese two-part utterances', () => {
  const firstId = UNITS[0].targetSentences[0].id;
  const initial = emptyCurriculumState();
  const first = recordChildUtterance(initial, 'milk', '2026-12-01T08:00:00.000Z', firstId);
  assert.equal(first.milestones.firstUtteranceAt, '2026-12-01T08:00:00.000Z');
  assert.equal(first.milestones.firstTwoWordUtteranceAt, null);
  assert.equal(first.records[0].childRespondedCount, 1);
  assert.equal(first.records[0].exposureCount, 0);

  const second = recordChildUtterance(first, 'more milk', '2026-12-02T08:00:00.000Z', firstId);
  assert.equal(second.milestones.firstUtteranceAt, first.milestones.firstUtteranceAt);
  assert.equal(second.milestones.firstTwoWordUtteranceAt, '2026-12-02T08:00:00.000Z');
  assert.equal(second.records[0].childRespondedCount, 2);
  const chinese = recordChildUtterance(emptyCurriculumState(), '宝宝', '2026-12-03T08:00:00.000Z');
  assert.equal(chinese.milestones.firstTwoWordUtteranceAt, '2026-12-03T08:00:00.000Z');
  assert.strictEqual(recordChildUtterance(second, '   ', '2026-12-03T08:00:00.000Z'), second);

  let exposures = initial;
  for (let count = 1; count <= 99; count += 1) {
    exposures = recordSentenceExposure(exposures, firstId, '2026-12-01T08:00:00.000Z');
  }
  assert.equal(exposures.totalExposureCount, 99);
  assert.equal(exposures.milestones.hundredExposuresAt, null);
  const hundred = recordSentenceExposure(exposures, firstId, '2026-12-02T08:00:00.000Z');
  assert.equal(hundred.totalExposureCount, 100);
  assert.equal(hundred.milestones.hundredExposuresAt, '2026-12-02T08:00:00.000Z');
  assert.equal(hundred.records[0].firstHeardAt, '2026-12-01T08:00:00.000Z');
  assert.equal(initial.totalExposureCount, 0);

  const completed = advanceUnitIfComplete(completedState(UNITS[0].id, '2026-12-04T08:00:00.000Z'), '2026-12-04T08:00:00.000Z');
  assert.equal(completed.milestones.firstUnitCompletedAt, '2026-12-04T08:00:00.000Z');
  assert.deepEqual(Object.keys(completed.milestones).sort(), [
    'firstTwoWordUtteranceAt',
    'firstUnitCompletedAt',
    'firstUtteranceAt',
    'hundredExposuresAt',
  ]);
});

test('legacy records migrate by exposure count and repeated migration changes nothing', () => {
  const unit = UNITS[0];
  const legacy = {
    currentUnitId: unit.id,
    records: [
      { sentenceId: unit.targetSentences[0].id, exposureCount: 0 },
      { sentenceId: unit.targetSentences[1].id, exposureCount: 5, lastHeardAt: '2026-12-01T08:00:00.000Z' },
      { sentenceId: unit.targetSentences[2].id, exposureCount: 6, lastHeardAt: '2026-12-01T08:00:00.000Z' },
      { sentenceId: unit.targetSentences[3].id, exposureCount: 9, lastHeardAt: '2026-12-01T08:00:00.000Z' },
    ],
  };
  const migrated = migrateCurriculumState(legacy);
  assert.deepEqual(migrated.records.map((record) => [record.state, record.reps]), [
    [State.New, 0],
    [State.Learning, 5],
    [State.Review, 6],
    [State.Review, 9],
  ]);
  assert.equal(migrated.records[0].due, null);
  assert.equal(migrated.records[0].last_review, null);
  assert.equal(migrated.records[1].due, '2026-12-01T08:00:00.000Z');
  assert.equal(migrated.records[2].due, '2026-12-07T08:00:00.000Z');
  assert.deepEqual(migrateCurriculumState(migrated), migrated);
  assert.deepEqual(migrateCurriculumState(JSON.stringify(migrated)), migrated);

  const reviewed = recordSentenceExposure(migrated, unit.targetSentences[2].id, '2026-12-08T08:00:00.000Z');
  assert.equal(reviewed.records[2].state, State.Review);
  assert.equal(reviewed.records[2].reps, 7);
  assert.equal(reviewed.records[2].elapsed_days, 7);
  assert.ok(reviewed.records[2].due > '2026-12-08T08:00:00.000Z');
  assert.deepEqual(migrateCurriculumState(reviewed), reviewed);
  assert.deepEqual(migrated.records[2].due, '2026-12-07T08:00:00.000Z');
});

test('legacy storage is migrated, cleaned, round-tripped, and safe without browser storage', () => {
  const firstSentence = UNITS[0].targetSentences[0];
  const legacy = {
    currentUnitId: UNITS[1].id,
    records: [
      { sentenceId: firstSentence.id, exposureCount: 2, lastHeardAt: '2026-12-01T08:00:00.000Z' },
      { id: 'legacy-custom', en: 'Hello.', zh: '你好。' },
      null,
    ],
    reviewPool: [{ sentenceId: firstSentence.id }, 'missing-sentence'],
    completedUnitIds: [UNITS[0].id, UNITS[0].id, 'missing-unit'],
    milestones: { firstChildUtteranceAt: '2026-12-01T09:00:00.000Z' },
  };
  const storage = memoryStorage(JSON.stringify(legacy));
  const loaded = loadCurriculumState(storage);
  assert.equal(loaded.version, 1);
  assert.equal(loaded.currentUnitId, UNITS[1].id);
  assert.equal(loaded.records.length, 2);
  assert.deepEqual(loaded.records[0], {
    sentenceId: firstSentence.id,
    en: firstSentence.en,
    zh: firstSentence.zh,
    exposureCount: 2,
    firstHeardAt: '2026-12-01T08:00:00.000Z',
    lastHeardAt: '2026-12-01T08:00:00.000Z',
    childRespondedCount: 0,
    heardDates: ['2026-12-01'],
    due: '2026-12-01T08:00:00.000Z',
    stability: 2,
    difficulty: 5,
    elapsed_days: 0,
    scheduled_days: 0,
    reps: 2,
    state: State.Learning,
    last_review: '2026-12-01T08:00:00.000Z',
  });
  assert.equal(loaded.records[1].exposureCount, 0);
  assert.equal(loaded.records[1].firstHeardAt, null);
  assert.equal(loaded.records[1].state, State.New);
  assert.equal(loaded.records[1].due, null);
  assert.equal(loaded.totalExposureCount, 2);
  assert.deepEqual(loaded.reviewSentenceIds, [firstSentence.id]);
  assert.deepEqual(loaded.completedUnitIds, [UNITS[0].id]);
  assert.equal(loaded.milestones.firstUtteranceAt, '2026-12-01T09:00:00.000Z');
  assert.equal(loaded.milestones.firstUnitCompletedAt, null);

  assert.equal(saveCurriculumState(loaded, storage), true);
  assert.deepEqual(loadCurriculumState(storage), loaded);
  assert.deepEqual(migrateCurriculumState(loadCurriculumState(storage)), loaded);
  assert.equal(JSON.parse(storage.getItem(CURRICULUM_STORAGE_KEY)).version, 1);

  const stageOnly = migrateCurriculumState({ stageId: 'stage-27-30', records: {} });
  assert.equal(stageOnly.currentUnitId, unitsForStage('stage-27-30')[0].id);
  assert.doesNotThrow(() => migrateCurriculumState('{broken'));
  assert.doesNotThrow(() => migrateCurriculumState([null, 42]));
  storage.setItem(CURRICULUM_STORAGE_KEY, '{broken');
  assert.deepEqual(loadCurriculumState(storage), emptyCurriculumState());
  assert.deepEqual(loadCurriculumState(null), emptyCurriculumState());
  assert.equal(saveCurriculumState(loaded, null), false);
  assert.deepEqual(loadCurriculumState(), emptyCurriculumState());
  assert.equal(saveCurriculumState(loaded), false);

  const throwingStorage = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('full'); },
  };
  assert.deepEqual(loadCurriculumState(throwingStorage), emptyCurriculumState());
  assert.equal(saveCurriculumState(loaded, throwingStorage), false);
});
