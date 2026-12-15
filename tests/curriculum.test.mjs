import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRICULUM_STORAGE_KEY,
  DEFAULT_AGE_MONTHS,
  MAX_NEW_SENTENCES_PER_DAY,
  STAGES,
  UNITS,
  advanceUnitIfComplete,
  calculateAgeMonths,
  createCurriculumState,
  emptyCurriculumState,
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
    ...overrides,
  };
}

function completedState(unitId, now = '2026-12-10T08:00:00.000Z') {
  const unit = UNITS.find((candidate) => candidate.id === unitId);
  assert.ok(unit);
  const date = now.slice(0, 10);
  const previous = new Date(`${date}T00:00:00.000Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  const twoDaysBefore = new Date(previous);
  twoDaysBefore.setUTCDate(twoDaysBefore.getUTCDate() - 1);
  const heardDates = [twoDaysBefore, previous, new Date(`${date}T00:00:00.000Z`)]
    .map((value) => value.toISOString().slice(0, 10));
  return {
    ...emptyCurriculumState(),
    currentUnitId: unit.id,
    records: unit.targetSentences.map((sentence) => sentenceRecord(sentence, {
      exposureCount: 6,
      firstHeardAt: '2026-11-01T08:00:00.000Z',
      lastHeardAt: now,
      heardDates,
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

test('daily selection introduces at most five current-unit sentences and avoids the previous sentence', () => {
  const state = emptyCurriculumState();
  const snapshot = structuredClone(state);
  const selected = selectDailySentences(state, '2026-12-01T08:00:00.000Z');
  assert.equal(selected.length, MAX_NEW_SENTENCES_PER_DAY);
  assert.equal(selected.filter((sentence) => sentence.isNew).length, 5);
  assert.ok(selected.every((sentence) => sentence.unitId === UNITS[0].id));
  assert.equal(new Set(selected.map((sentence) => sentence.sentenceId)).size, selected.length);

  const next = selectDailySentences(state, '2026-12-01T08:05:00.000Z', selected[0].sentenceId);
  assert.ok(next.length > 0);
  assert.notEqual(next[0].sentenceId, selected[0].sentenceId);
  assert.ok(next.every((sentence) => sentence.sentenceId !== selected[0].sentenceId));
  assert.deepEqual(state, snapshot);
});

test('reviews use six-day history, exposure count, oldest hearing, and the low-frequency interval', () => {
  const unit = UNITS[0];
  const state = {
    ...emptyCurriculumState(),
    records: [
      sentenceRecord(unit.targetSentences[0], { exposureCount: 2, lastHeardAt: '2026-12-13T08:00:00.000Z' }),
      sentenceRecord(unit.targetSentences[1], { exposureCount: 1, lastHeardAt: '2026-12-13T08:00:00.000Z' }),
      sentenceRecord(unit.targetSentences[2], { exposureCount: 1, lastHeardAt: '2026-12-10T08:00:00.000Z' }),
      sentenceRecord(unit.targetSentences[3], { exposureCount: 6, lastHeardAt: '2026-12-12T08:00:00.000Z' }),
      sentenceRecord(unit.targetSentences[4], { exposureCount: 6, lastHeardAt: '2026-12-11T08:00:00.000Z' }),
      sentenceRecord(unit.targetSentences[5], { exposureCount: 1, lastHeardAt: '2026-12-07T08:00:00.000Z' }),
    ],
  };
  const selected = selectDailySentences(state, '2026-12-14T08:00:00.000Z');
  assert.deepEqual(selected.map((sentence) => sentence.sentenceId), [
    unit.targetSentences[2].id,
    unit.targetSentences[1].id,
    unit.targetSentences[0].id,
    unit.targetSentences[4].id,
  ]);
  assert.ok(selected.every((sentence) => !sentence.isNew));
  assert.ok(!selected.some((sentence) => sentence.sentenceId === unit.targetSentences[3].id), 'six exposures require a three-day gap');
  assert.ok(selected.some((sentence) => sentence.sentenceId === unit.targetSentences[4].id), 'exactly three days is eligible');
  assert.ok(!selected.some((sentence) => sentence.sentenceId === unit.targetSentences[5].id), 'older than six days is not a recent review');

  const withoutPrevious = selectDailySentences(state, '2026-12-14T08:00:00.000Z', unit.targetSentences[2].id);
  assert.equal(withoutPrevious[0].sentenceId, unit.targetSentences[1].id);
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
    const card = selectDailySentences(state, now);
    assert.ok(card.filter((sentence) => sentence.isNew).length <= 5);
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
  assert.ok(days[1].newCount > 0 && days[1].reviewCount > 0);
  assert.ok(days.slice(2).some((day) => day.reviewCount > 0));
  assert.ok(state.records.every((record) => record.exposureCount > 0));
  assert.ok(state.records.every((record) => record.firstHeardAt && record.lastHeardAt && record.heardDates.length > 0));
  assert.deepEqual(initial, initialSnapshot);
});

test('unit completion needs mean exposure and three active days, then carries a deterministic 30 percent', () => {
  const unit = UNITS[0];
  const base = completedState(unit.id);
  const missingDay = {
    ...base,
    records: base.records.map((record) => ({
      ...record,
      lastHeardAt: '2026-12-09T08:00:00.000Z',
      heardDates: ['2026-12-08', '2026-12-09'],
    })),
  };
  assert.equal(isUnitComplete(missingDay, '2026-12-10T08:00:00.000Z'), false);
  const withThirdDay = {
    ...missingDay,
    records: missingDay.records.map((record, index) => index === 0
      ? { ...record, heardDates: [...record.heardDates, '2026-12-10'] }
      : record),
  };
  assert.equal(isUnitComplete(withThirdDay, '2026-12-10T08:00:00.000Z'), true);
  const lowAverage = {
    ...withThirdDay,
    records: withThirdDay.records.map((record) => ({ ...record, exposureCount: 5 })),
  };
  assert.equal(isUnitComplete(lowAverage, '2026-12-10T08:00:00.000Z'), false);

  const ready = {
    ...base,
    records: base.records.map((record, index) => index < 2 ? {
      ...record,
      lastHeardAt: '2026-12-06T08:00:00.000Z',
      heardDates: ['2026-12-06'],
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
  assert.deepEqual(nextCard.filter((sentence) => !sentence.isNew).map((sentence) => sentence.sentenceId), advanced.reviewSentenceIds);
});

test('finishing the last unit of a stage advances to the next stage', () => {
  const finalUnit = unitsForStage('stage-23-25').at(-1);
  const state = completedState(finalUnit.id);
  const advanced = advanceUnitIfComplete(state, '2026-12-10T08:00:00.000Z');
  assert.equal(advanced.currentUnitId, unitsForStage('stage-25-27')[0].id);
  assert.ok(advanced.completedUnitIds.includes(finalUnit.id));
  assert.strictEqual(advanceUnitIfComplete(state, '2026-12-09T08:00:00.000Z'), state);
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
  });
  assert.equal(loaded.records[1].exposureCount, 0);
  assert.equal(loaded.records[1].firstHeardAt, null);
  assert.equal(loaded.totalExposureCount, 2);
  assert.deepEqual(loaded.reviewSentenceIds, [firstSentence.id]);
  assert.deepEqual(loaded.completedUnitIds, [UNITS[0].id]);
  assert.equal(loaded.milestones.firstUtteranceAt, '2026-12-01T09:00:00.000Z');
  assert.equal(loaded.milestones.firstUnitCompletedAt, null);

  assert.equal(saveCurriculumState(loaded, storage), true);
  assert.deepEqual(loadCurriculumState(storage), loaded);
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
