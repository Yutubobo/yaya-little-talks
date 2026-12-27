import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUTOR_V2_ASR_CONFIDENCE_THRESHOLD,
  TUTOR_V2_MASTERY_ADVANCE_MIN,
  runTutorV2Turn,
  validateTutorV2Request,
} from '../shared/tutorV2.ts';
import { applyTutorEvidenceProposal } from '../src/lib/tutorV2Client.ts';
import { applyTutorV2MainlineEvidence } from '../src/lib/tutorEvidenceClosure.ts';
import { emptyEvidenceLedger } from '../src/lib/evidence.ts';

const NOW = new Date('2026-12-27T00:00:00.000Z');
const LEARNER_ID = 'rule-gap-learner';
const SESSION_ID = 'rule-gap-session';

const APPLE = { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } };
const BANANA = { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } };
const ORANGE = { conceptId: 'word:orange', title: 'Orange', kind: 'word', labels: { en: 'orange', zh: '橙子' } };

function request(text, options = {}) {
  const {
    type = 'text',
    confidence,
    concepts = [APPLE, BANANA, ORANGE],
    context = {},
    sessionId = SESSION_ID,
    turnId = 'rule-gap-turn-1',
  } = options;
  return {
    learnerId: LEARNER_ID,
    sessionId,
    turnId,
    input: { type, text, ...(confidence !== undefined ? { confidence } : {}) },
    mode: 'interactive',
    context: { concepts, ageMonths: 36, ...context },
  };
}

async function run(rawRequest, options = {}) {
  const checked = validateTutorV2Request(rawRequest);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  const retrieve = options.retrieve ?? (async () => ({ status: 200, body: { results: [] } }));
  return runTutorV2Turn({
    request: checked.value,
    previous: options.previous ?? null,
    retrieve,
    knowledgeEnabled: options.knowledgeEnabled ?? false,
    now: NOW,
    ...options.turnOptions,
  });
}

function closure(turn) {
  return applyTutorV2MainlineEvidence({
    enabled: true,
    ledger: emptyEvidenceLedger(),
    turn,
    sessionId: turn.state.sessionId,
    learnerId: turn.state.learnerId,
  });
}

test('words get explicit parts, pronunciation help gets slow text, and confidence is bounded', async () => {
  const banana = await run(request('教我 banana'));
  assert.equal(banana.response.action, 'demonstrate');
  assert.match(banana.response.responseText, /break it into parts: ba · na · na/i);
  assert.equal(banana.state.pending.expectedEvidenceType, 'repeat');

  const apple = await run(request('我认识 apple，但不会读'));
  assert.equal(apple.response.action, 'demonstrate');
  assert.match(apple.response.responseText, /slowly, part by part: ap · ple/i);
  assert.match(apple.response.rationale, /慢速/);

  const valid = validateTutorV2Request(request('apple', { type: 'voice_transcript', confidence: 0.2 }));
  assert.equal(valid.ok, true);
  assert.equal(valid.value.input.confidence, 0.2);
  const noConfidence = validateTutorV2Request(request('apple', { type: 'voice_transcript' }));
  assert.equal(noConfidence.ok, true);
  assert.equal('confidence' in noConfidence.value.input, false);
  for (const confidence of [-0.01, 1.01, '0.2', Number.NaN, Number.POSITIVE_INFINITY]) {
    const invalid = validateTutorV2Request(request('apple', { type: 'voice_transcript', confidence }));
    assert.equal(invalid.ok, false, `confidence ${String(confidence)} must be rejected`);
    assert.ok(invalid.errors.includes('input.confidence_invalid'));
  }
});

test('low-confidence ASR becomes uncertain, keeps pending, and never writes a wrong or right evidence event', async () => {
  const taught = await run(request('教我 apple', { turnId: 'asr-1' }));
  const low = await run(request('apple', {
    type: 'voice_transcript', confidence: 0.2, turnId: 'asr-2',
  }), { previous: taught.state });
  assert.equal(low.response.intent, 'answer');
  assert.equal(low.response.action, 'ask');
  assert.equal(low.response.decision.strategyId, 'answer-asr-uncertain-confirm');
  assert.equal(low.response.evidenceProposal.outcome, 'uncertain');
  assert.equal(low.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(low.response.evidenceProposal.independent, false);
  assert.equal(low.response.evidenceProposal.supported, false);
  assert.equal(low.response.evidenceProposal.confidence, 0.2);
  assert.equal(low.state.pending.conceptId, 'word:apple');
  assert.equal(low.state.pending.attempts, 0, 'uncertain ASR must not count as an attempt');
  assert.equal(low.response.decision.token.providerCalls, 0);
  assert.match(low.response.responseText, /didn't hear that clearly/i);
  assert.equal(JSON.stringify(low.state).includes('confidence'), false);

  const notWritten = closure(low.response);
  assert.equal(notWritten.applied, false);
  assert.equal(notWritten.reason, 'uncertain_not_recorded');
  assert.equal(notWritten.ledger.events.length, 0);
  const direct = applyTutorEvidenceProposal(emptyEvidenceLedger(), low.response.evidenceProposal);
  assert.equal(direct.applied, false);
  assert.equal(direct.reason, 'uncertain_not_recorded');
  assert.equal(direct.ledger.events.length, 0);

  const stateAfterUncertain = await run(request('apple', { turnId: 'asr-3' }), { previous: low.state });
  assert.equal(stateAfterUncertain.response.evidenceProposal.outcome, 'correct');
  assert.equal(stateAfterUncertain.response.evidenceProposal.independent, true, 'uncertain turn did not consume independence');

  const high = await run(request('apple', {
    type: 'voice_transcript', confidence: 0.9, turnId: 'asr-4',
  }), { previous: taught.state });
  assert.equal(high.response.evidenceProposal.outcome, 'correct');
  assert.equal(high.response.evidenceProposal.independent, true);

  const textWithConfidence = await run(request('apple', {
    type: 'text', confidence: 0.1, turnId: 'asr-5',
  }), { previous: taught.state });
  assert.equal(textWithConfidence.response.evidenceProposal.outcome, 'correct', 'only voice transcripts are ASR-confident inputs');
  assert.equal(TUTOR_V2_ASR_CONFIDENCE_THRESHOLD, 0.5);

  const advised = await run(request('apple', {
    type: 'voice_transcript', confidence: 0.2, turnId: 'asr-6',
  }), { previous: taught.state, turnOptions: { strategyV2: true } });
  assert.equal(advised.response.strategyV2.errorType, 'uncertain_transcript');
  assert.equal(advised.response.strategyV2.nextStrategy, 'confirm_repeat');
  assert.equal(advised.response.action, 'ask');
});

test('refusal to continue clears pending without any evidence proposal; a no-answer cue still evaluates normally', async () => {
  const taught = await run(request('教我 apple', { turnId: 'refuse-1' }));
  const refused = await run(request('我不想学了', { turnId: 'refuse-2' }), { previous: taught.state });
  assert.equal(refused.response.intent, 'chat');
  assert.equal(refused.response.action, 'encourage');
  assert.equal(refused.response.decision.strategyId, 'chat-refusal-pause');
  assert.equal(refused.response.evidenceProposal, undefined);
  assert.equal(refused.state.pending, null);
  assert.equal(refused.state.phase, 'complete');
  assert.match(refused.response.responseText, /pause|break/i);
  assert.equal(/Listen:|try a smaller step/i.test(refused.response.responseText), false);
  assert.equal(refused.response.decision.retrieval.requested, false);
  assert.equal(refused.response.decision.token.providerCalls, 0);

  const englishRefusal = await run(request("I don't want to learn anymore", { turnId: 'refuse-3' }), { previous: taught.state });
  assert.equal(englishRefusal.response.decision.strategyId, 'chat-refusal-pause');
  assert.equal(englishRefusal.response.evidenceProposal, undefined);
  assert.equal(englishRefusal.state.pending, null);

  const noAnswer = await run(request('我不知道', { turnId: 'refuse-4' }), { previous: taught.state });
  assert.equal(noAnswer.response.intent, 'answer');
  assert.equal(noAnswer.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(noAnswer.state.pending.attempts, 1);
});

test('a second unsuccessful answer scaffolds word parts, keeps pending, and accepts the smaller part as supported', async () => {
  const taught = await run(request('教我 apple', { turnId: 'retry-1' }));
  const firstWrong = await run(request('banana', { turnId: 'retry-2' }), { previous: taught.state });
  assert.equal(firstWrong.response.action, 'hint');
  assert.equal(firstWrong.response.decision.strategyId, 'answer-incorrect-hint');
  assert.equal(firstWrong.state.pending.attempts, 1);

  const secondWrong = await run(request('orange', { turnId: 'retry-3' }), { previous: firstWrong.state });
  assert.equal(secondWrong.response.action, 'hint');
  assert.equal(secondWrong.response.decision.strategyId, 'answer-scaffold-after-retries');
  assert.equal(secondWrong.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(secondWrong.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(secondWrong.response.evidenceProposal.independent, false);
  assert.equal(secondWrong.state.pending.conceptId, 'word:apple');
  assert.equal(secondWrong.state.pending.attempts, 2);
  assert.equal(secondWrong.state.pending.acceptedTerms.includes('ap'), true);
  assert.equal(secondWrong.state.phase, 'teach');
  assert.equal(secondWrong.response.nextStep, 'ask');
  assert.equal(secondWrong.response.difficulty, 'easy');
  assert.match(secondWrong.response.responseText, /Break "Apple" into parts: ap · ple/);
  assert.match(secondWrong.response.responseText, /first part: "ap"/);

  const part = await run(request('ap', { turnId: 'retry-4' }), { previous: secondWrong.state });
  assert.equal(part.response.intent, 'answer');
  assert.equal(part.response.evidenceProposal.outcome, 'correct');
  assert.equal(part.response.evidenceProposal.countsAsCorrectEvidence, true);
  assert.equal(part.response.evidenceProposal.supported, true);
  assert.equal(part.response.evidenceProposal.independent, false);
  assert.equal(part.state.pending, null);
});

test('strongly mastered targets advance to the next concept instead of redemonstrating; borderline states keep scaffolding', async () => {
  const future = new Date(NOW.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString();
  const baseContext = {
    knowledgeStates: [
      { conceptId: 'word:apple', status: 'likely_mastered', masteryEstimate: 0.9, evidenceCount: 10, nextReviewAt: future },
      { conceptId: 'word:banana', status: 'unknown', masteryEstimate: 0, evidenceCount: 0 },
    ],
  };
  const advanced = await run(request('教我 apple', {
    turnId: 'mastery-1', concepts: [APPLE, BANANA], context: baseContext,
  }));
  assert.equal(advanced.response.difficulty, 'challenge');
  assert.equal(advanced.response.action, 'ask');
  assert.equal(advanced.response.decision.strategyId, 'teach-mastered-advance');
  assert.deepEqual(advanced.response.targetConceptIds, ['word:banana']);
  assert.equal(advanced.state.pending.conceptId, 'word:banana');
  assert.equal(advanced.response.evidenceProposal.kind, 'exposure');
  assert.equal(advanced.response.evidenceProposal.conceptId, 'word:banana');
  assert.equal(advanced.response.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(advanced.response.decision.retrieval.requested, false);
  assert.match(advanced.response.responseText, /already know "Apple" well/i);
  assert.match(advanced.response.responseText, /next word: "Banana"/i);
  assert.equal(TUTOR_V2_MASTERY_ADVANCE_MIN, 0.85);

  const onlyMastered = await run(request('教我 apple', {
    turnId: 'mastery-2',
    concepts: [APPLE],
    context: {
      knowledgeStates: [
        { conceptId: 'word:apple', status: 'likely_mastered', masteryEstimate: 0.9, evidenceCount: 10, nextReviewAt: future },
      ],
    },
  }));
  assert.equal(onlyMastered.response.action, 'clarify');
  assert.equal(onlyMastered.response.decision.strategyId, 'teach-mastered-no-next');
  assert.deepEqual(onlyMastered.response.targetConceptIds, []);
  assert.equal(onlyMastered.state.pending, null);
  assert.equal(onlyMastered.response.evidenceProposal, undefined);

  const borderline = await run(request('教我 apple', {
    turnId: 'mastery-3',
    context: {
      knowledgeStates: [
        { conceptId: 'word:apple', status: 'likely_mastered', masteryEstimate: 0.82, evidenceCount: 4, nextReviewAt: future },
        { conceptId: 'word:banana', status: 'unknown', masteryEstimate: 0, evidenceCount: 0 },
      ],
    },
  }));
  assert.equal(borderline.response.action, 'demonstrate');
  assert.deepEqual(borderline.response.targetConceptIds, ['word:apple']);
  assert.equal(borderline.response.decision.strategyId, 'teach-graph-word');
});

test('song requests without playable audio never enter sing; approved metadata stays informational only', async () => {
  const without = await run(request('Sing a song', { turnId: 'song-1' }));
  assert.equal(without.response.action, 'encourage');
  assert.equal(without.response.decision.strategyId, 'chat-song-unavailable');
  assert.equal(without.response.songSuggestion, undefined);
  assert.equal(JSON.stringify(without.response).includes('audioAsset'), false);
  assert.match(without.response.responseText, /can't play a song yet/i);
  assert.match(without.response.responseText, /rhythm|rhyme/i);
  assert.equal(without.response.decision.retrieval.requested, false);
  assert.equal(without.response.decision.token.providerCalls, 0);

  const metadata = {
    id: 'song:test-metadata',
    title: 'Test metadata only',
    audioPlayback: false,
    lyricsIncluded: false,
    providerCalls: 0,
    notMastery: true,
  };
  const withMetadata = await run(request('Sing a song', { turnId: 'song-2' }), { turnOptions: { songSuggestion: metadata } });
  assert.equal(withMetadata.response.action, 'encourage');
  assert.deepEqual(withMetadata.response.songSuggestion, metadata);
  assert.equal(JSON.stringify(withMetadata.response.decision), JSON.stringify(without.response.decision));

  const story = await run(request('Tell me a story', { turnId: 'story-1' }));
  assert.equal(story.response.action, 'story');
  assert.equal(story.response.decision.strategyId, 'chat-story-template');
});
