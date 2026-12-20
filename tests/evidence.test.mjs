import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVIDENCE_STORAGE_KEY,
  appendEvidence,
  classifySpeechAgainstTarget,
  emptyEvidenceLedger,
  evidenceSummary,
  loadEvidenceLedger,
  migrateLegacyExposures,
  migrateEvidenceLedger,
  saveEvidenceLedger,
} from '../src/lib/evidence.ts';

const NOW = new Date('2026-12-20T04:00:00.000Z');

test('语音转写只做保守目标词重合分级，不判断发音对错', () => {
  const target = { en: 'More milk.', zh: '再来点牛奶。' };
  assert.equal(classifySpeechAgainstTarget('more milk', target), 'target_phrase_heard');
  assert.equal(classifySpeechAgainstTarget('More milk please!', target), 'target_phrase_heard');
  assert.equal(classifySpeechAgainstTarget('milk', target), 'partial_target');
  assert.equal(classifySpeechAgainstTarget('牛奶', target), 'partial_target');
  assert.equal(classifySpeechAgainstTarget('再来点牛奶', target), 'target_phrase_heard');
  assert.equal(classifySpeechAgainstTarget('dog', target), 'other_speech');
  assert.equal(classifySpeechAgainstTarget('', target), 'other_speech');
  assert.equal(classifySpeechAgainstTarget('I like apples', { en: 'I see a dog.', zh: '我看见一只狗。' }), 'other_speech');
  assert.equal(classifySpeechAgainstTarget('see dog', { en: 'I see a dog.', zh: '我看见一只狗。' }), 'target_phrase_heard');
});

test('四类证据分账保存且不写入原始转写', () => {
  let ledger = emptyEvidenceLedger();
  const drafts = [
    { kind: 'exposure', context: 'live', activityKey: 'u::l::a', targetId: 'meal-more-milk' },
    { kind: 'vocalization', context: 'live', activityKey: 'u::l::a' },
    { kind: 'selection', context: 'guided_words', activityKey: 'u::l::w', targetId: 'milk', outcome: 'hit', independent: true, supported: false, revealed: false },
    { kind: 'selection', context: 'guided_words', activityKey: 'u::l::w', targetId: 'water', outcome: 'hit', independent: false, supported: true, revealed: false },
    { kind: 'selection', context: 'guided_words', activityKey: 'u::l::w', targetId: 'water', outcome: 'miss', independent: false, supported: false, revealed: true },
    { kind: 'speech_target', context: 'live', activityKey: 'u::l::a', targetId: 'meal-more-milk', match: 'partial_target', transcript: '牛奶 secret raw transcript' },
  ];
  for (let index = 0; index < drafts.length; index += 1) {
    const result = appendEvidence(ledger, drafts[index], new Date(NOW.getTime() + index * 1000));
    assert.ok(result);
    ledger = result.ledger;
  }
  assert.equal(new Set(ledger.events.map((event) => event.id)).size, ledger.events.length);
  assert.deepEqual(evidenceSummary(ledger), {
    exposures: 1,
    vocalizations: 1,
    selections: 3,
    selectionHits: 2,
    independentSelectionHits: 1,
    supportedSelectionHits: 1,
    revealedSelections: 1,
    speechSamples: 1,
    targetSpeechHits: 0,
    partialSpeechHits: 1,
    otherSpeechSamples: 0,
  });
  assert.equal(JSON.stringify(ledger).includes('secret raw transcript'), false);
  const exposure = ledger.events.find((event) => event.kind === 'exposure');
  assert.equal(exposure.activityKey, 'u::l::a');
  assert.equal(exposure.targetId, 'meal-more-milk');
});

test('证据账本可持久化、去损坏项，并限制事件上限', () => {
  const storage = { values: new Map(), getItem(key) { return this.values.get(key) ?? null; }, setItem(key, value) { this.values.set(key, value); } };
  let ledger = emptyEvidenceLedger();
  assert.equal(appendEvidence(ledger, { kind: 'exposure', context: 'live' }, new Date('invalid')), null);
  for (let index = 0; index < 4; index += 1) {
    ledger = appendEvidence(ledger, { kind: 'exposure', context: 'free_reading', targetId: `page-${index}` }, new Date(NOW.getTime() + index)).ledger;
  }
  assert.equal(saveEvidenceLedger(ledger, storage), true);
  assert.deepEqual(loadEvidenceLedger(storage), ledger);
  const migrated = migrateEvidenceLedger(JSON.stringify({
    version: 1,
    nextSeq: 10,
    events: [
      { id: 'bad', at: 'bad', kind: 'exposure', context: 'live' },
      { id: 'ok', at: NOW.toISOString(), kind: 'selection', context: 'live', outcome: 'hit', independent: true },
    ],
  }));
  assert.equal(migrated.events.length, 1);
  assert.equal(migrated.events[0].id, 'ok');
  assert.equal(migrated.events[0].supported, false);
  assert.equal(loadEvidenceLedger(null).events.length, 0);
  assert.equal(loadEvidenceLedger({ getItem() { throw new Error('blocked'); } }).events.length, 0);
  assert.equal(saveEvidenceLedger(ledger, null), false);
});

test('旧课程曝光只幂等迁移为 exposure，不伪造理解证据，且保留历史时间', () => {
  const initial = emptyEvidenceLedger();
  const records = [
    { sentenceId: 'meal-more-milk', exposureCount: 8, lastHeardAt: '2026-12-01T08:00:00.000Z' },
    { sentenceId: 'meal-more-water', exposureCount: 0, lastHeardAt: '2026-12-01T08:00:00.000Z' },
  ];
  const first = migrateLegacyExposures(initial, records, NOW);
  assert.equal(first.added, 1);
  assert.equal(first.ledger.events.length, 1);
  assert.equal(first.ledger.events[0].kind, 'exposure');
  assert.equal(first.ledger.events[0].context, 'live');
  assert.equal(first.ledger.events[0].targetId, 'meal-more-milk');
  assert.equal(first.ledger.events[0].at, '2026-12-01T08:00:00.000Z');
  assert.equal(first.ledger.events[0].id, 'legacy-exposure:meal-more-milk');
  const second = migrateLegacyExposures(first.ledger, records, NOW);
  assert.equal(second.added, 0);
  assert.equal(second.ledger, first.ledger);
  assert.equal(initial.events.length, 0);
  assert.equal(migrateLegacyExposures(initial, records, new Date('invalid')).added, 0);
});
