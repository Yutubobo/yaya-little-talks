import test from 'node:test';
import assert from 'node:assert/strict';
import { PLANNER_CONTENT_RULES } from '../src/lib/ageProfile.ts';
import { ACK_ACTION_PHRASES } from '../src/lib/bookPatterns.ts';
import {
  MAX_DAILY_SENTENCES,
  MAX_NEW_SENTENCES_PER_DAY,
  UNITS,
  emptyCurriculumState,
  selectDailySentences,
} from '../src/lib/curriculum.ts';
import { getOrCreatePlan } from '../src/lib/dailyPlan.ts';
import { validatePlanInput } from '../shared/dialogue.mjs';

const ACK_ID = /-ack-/;
const ACTION_ID = /-action-/;
const ENGLISH_SEGMENT = /^[A-Za-z][A-Za-z'’ -]*[.!?]?$/;

function englishWordCount(value) {
  return (value.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) || []).length;
}

function cardCandidates(now) {
  return selectDailySentences(emptyCurriculumState(), now, null)
    .map((sentence) => ({ id: sentence.sentenceId, en: sentence.en, zh: sentence.zh, isNew: sentence.isNew }));
}

test('the planner rules ask for acknowledgement words and action words on every card', () => {
  assert.match(PLANNER_CONTENT_RULES, /承接词 3 至 5 句/);
  assert.match(PLANNER_CONTENT_RULES, /Yes\. \/ Okay\. \/ Good job\. \/ That's right\. \/ I see\./);
  assert.match(PLANNER_CONTENT_RULES, /动作与指物词 2 至 3 句/);
  assert.match(PLANNER_CONTENT_RULES, /Look! \/ Here! \/ Come here\. \/ Your turn\. \/ Let's go\./);
  assert.match(PLANNER_CONTENT_RULES, /每句目标为1至3个英文词，硬上限为5个英文词/);
  assert.match(PLANNER_CONTENT_RULES, /使用现在时，不问需要作答的 wh- 问句/);
  assert.match(PLANNER_CONTENT_RULES, /新句至多5句/);
});

test('every unit carries at least four acknowledgement words and three action words', () => {
  const ids = new Set();
  const english = new Set();
  for (const unit of UNITS) {
    const ack = unit.targetSentences.filter((sentence) => ACK_ID.test(sentence.id));
    const action = unit.targetSentences.filter((sentence) => ACTION_ID.test(sentence.id));
    assert.ok(ack.length >= 4, `${unit.id} 只有 ${ack.length} 句承接词`);
    assert.ok(action.length >= 3, `${unit.id} 只有 ${action.length} 句动作词`);

    for (const sentence of unit.targetSentences) {
      assert.equal(ids.has(sentence.id), false, sentence.id);
      assert.equal(english.has(sentence.en.toLowerCase()), false, sentence.en);
      ids.add(sentence.id);
      english.add(sentence.en.toLowerCase());
      assert.ok(englishWordCount(sentence.en) >= 1 && englishWordCount(sentence.en) <= 5, sentence.en);
      assert.ok(sentence.zh, sentence.id);
    }

    for (const sentence of [...ack, ...action]) {
      assert.match(sentence.en, ENGLISH_SEGMENT, sentence.en);
      assert.ok(englishWordCount(sentence.en) <= 3, sentence.en);
      assert.equal(sentence.en.includes('?'), false, sentence.en);
    }
  }
});

test('the daily candidate pool always offers acknowledgement and action words without breaking the five-new cap', () => {
  const candidates = cardCandidates('2026-12-18T08:00:00.000Z');
  const validated = validatePlanInput({
    ageMonths: 23,
    date: '2026-12-18',
    recentSentences: [],
    sentenceCandidates: candidates,
  });
  const pool = validated.sentenceCandidates;

  assert.ok(pool.length <= MAX_DAILY_SENTENCES);
  assert.equal(new Set(pool.map((candidate) => candidate.en.toLowerCase())).size, pool.length);
  assert.equal(new Set(pool.map((candidate) => candidate.id)).size, pool.length);
  assert.ok(pool.filter((candidate) => candidate.isNew).length <= MAX_NEW_SENTENCES_PER_DAY);
  for (const phrase of ACK_ACTION_PHRASES) {
    const candidate = pool.find((item) => item.en === phrase.en);
    assert.ok(candidate, phrase.en);
    assert.equal(candidate.zh, phrase.zh);
    assert.equal(candidate.isNew, false, '共享承接词和动作词不占新句名额');
  }
});

test('a daily card can be built from the acknowledgement words and still caps new sentences at five', async () => {
  const candidates = cardCandidates('2026-12-18T08:00:00.000Z');
  let requestBody;
  const plan = await getOrCreatePlan('2026-12-18', {
    storage: null,
    ageMonths: 23,
    sentenceCandidates: candidates,
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return Response.json({
        scenario: '早餐时间',
        sentences: [
          ...candidates.map((candidate) => ({ en: candidate.en, zh: candidate.zh, isNew: true })),
          { en: 'Yes.', zh: '对，是的。', isNew: true },
          { en: 'Look!', zh: '看！', isNew: true },
        ],
        coreWords: [],
      });
    },
  });

  assert.deepEqual(requestBody.sentenceCandidates, candidates);
  assert.ok(plan.sentences.some((sentence) => sentence.en === 'Yes.'));
  assert.ok(plan.sentences.some((sentence) => sentence.en === 'Look!'));
  assert.equal(plan.sentences.filter((sentence) => sentence.isNew).length, MAX_NEW_SENTENCES_PER_DAY);
  assert.ok(plan.sentences.length <= MAX_DAILY_SENTENCES);
});
