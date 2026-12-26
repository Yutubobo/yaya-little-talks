import test from 'node:test';
import assert from 'node:assert/strict';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import {
  deriveReadAloudFeedbackV2,
  READ_ALOUD_FEEDBACK_V2_POLICY_VERSION,
} from '../shared/readAloudFeedbackV2.ts';

const NOW = new Date('2026-12-26T11:00:00.000Z');

function request(text, sessionId = 'read-aloud-session', inputType = 'text') {
  return {
    learnerId: 'learner-read-aloud',
    sessionId,
    input: { type: inputType, text },
    context: {
      concepts: [
        { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
        { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
      ],
      knowledgeStates: [],
      ageMonths: 30,
    },
  };
}

function serviceWith(env = {}) {
  return createTutorV2Service((name) => ({ YAYA_TUTOR_V2_ENABLED: '1', ...env }[name]), { now: () => NOW });
}

test('read-aloud feedback is deterministic text-match feedback only for voice repeat attempts', () => {
  const correct = deriveReadAloudFeedbackV2({ inputType: 'voice_transcript', evidenceType: 'repeat', outcome: 'correct' });
  assert.ok(correct);
  assert.equal(correct.policyVersion, READ_ALOUD_FEEDBACK_V2_POLICY_VERSION);
  assert.equal(correct.mode, 'text_match_only');
  assert.equal(correct.match, 'target_heard');
  assert.match(correct.label, /转写包含目标文字/);
  assert.match(correct.message, /不是发音\/音素\/声调评分/);
  assert.equal(correct.pronunciationScored, false);
  assert.equal(correct.audioStored, false);
  assert.equal(correct.transcriptEchoed, false);
  assert.equal(correct.providerCalls, 0);
  assert.equal(correct.notMastery, true);

  const partial = deriveReadAloudFeedbackV2({ inputType: 'voice_transcript', evidenceType: 'repeat', outcome: 'partial' });
  assert.equal(partial.match, 'partial_heard');
  assert.match(partial.message, /不应当作说错/);
  const incorrect = deriveReadAloudFeedbackV2({ inputType: 'voice_transcript', evidenceType: 'repeat', outcome: 'incorrect' });
  assert.equal(incorrect.match, 'not_matched');
  assert.match(incorrect.message, /不应当作说错或不会/);

  assert.equal(deriveReadAloudFeedbackV2({ inputType: 'text', evidenceType: 'repeat', outcome: 'correct' }), null);
  assert.equal(deriveReadAloudFeedbackV2({ inputType: 'activity_choice', evidenceType: 'repeat', outcome: 'correct' }), null);
  assert.equal(deriveReadAloudFeedbackV2({ inputType: 'voice_transcript', evidenceType: 'choice', outcome: 'correct' }), null);
  assert.equal(deriveReadAloudFeedbackV2({ inputType: 'voice_transcript', evidenceType: 'recall', outcome: 'correct' }), null);
  assert.equal(deriveReadAloudFeedbackV2({ inputType: 'voice_transcript', evidenceType: 'repeat', outcome: 'exposed' }), null);
  assert.deepEqual(
    correct,
    deriveReadAloudFeedbackV2({ inputType: 'voice_transcript', evidenceType: 'repeat', outcome: 'correct' }),
  );
});

test('read-aloud feedback flag is default off, needs Tutor V2, and leaves the core turn untouched', async () => {
  const off = serviceWith();
  const on = serviceWith({ YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED: '1' });
  const offTeach = await off.turn(request('教我 apple', 'parity'));
  const onTeach = await on.turn(request('教我 apple', 'parity'));
  assert.equal(offTeach.status, 200);
  assert.equal(onTeach.status, 200);
  assert.equal('readAloudV2' in offTeach.body, false);
  assert.equal('readAloudV2' in onTeach.body, false, 'teaching/exposure is not an answer attempt');
  assert.deepEqual(onTeach.body, offTeach.body);

  const offAnswer = await off.turn(request('apple', 'parity', 'voice_transcript'));
  const onAnswer = await on.turn(request('apple', 'parity', 'voice_transcript'));
  assert.equal(offAnswer.body.evidenceProposal.outcome, 'correct');
  assert.equal(onAnswer.body.evidenceProposal.outcome, 'correct');
  assert.equal('readAloudV2' in offAnswer.body, false);
  assert.equal('readAloudV2' in onAnswer.body, true);
  const { readAloudV2, ...onCore } = onAnswer.body;
  assert.deepEqual(onCore, offAnswer.body, 'only the optional feedback field may differ');
  assert.equal(readAloudV2.match, 'target_heard');
  assert.equal(readAloudV2.pronunciationScored, false);

  const disabled = await serviceWith({
    YAYA_TUTOR_V2_ENABLED: '0',
    YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED: '1',
  }).turn(request('教我 apple', 'disabled'));
  assert.equal(disabled.status, 503);
  assert.equal(disabled.body.error.code, 'tutor_disabled');
});

test('read-aloud feedback covers correct/incorrect voice attempts without raw transcript or audio fields and skips text/chat/recall', async () => {
  const service = serviceWith({ YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED: '1' });
  await service.turn(request('教我 apple', 'voice-correct'));
  const rawCorrect = 'apple';
  const correct = await service.turn(request(rawCorrect, 'voice-correct', 'voice_transcript'));
  assert.equal(correct.body.evidenceProposal.evidenceType, 'repeat');
  assert.equal(correct.body.evidenceProposal.outcome, 'correct');
  assert.equal(correct.body.readAloudV2.match, 'target_heard');
  assert.equal(JSON.stringify(correct.body.readAloudV2).includes(rawCorrect), false);
  for (const field of ['transcript', 'utterance', 'audio', 'rawText']) {
    assert.equal(field in correct.body.readAloudV2, false);
  }

  await service.turn(request('教我 apple', 'voice-incorrect'));
  const rawWrong = 'banana-raw-voice-utterance';
  const wrong = await service.turn(request(rawWrong, 'voice-incorrect', 'voice_transcript'));
  assert.equal(wrong.body.evidenceProposal.evidenceType, 'repeat');
  assert.equal(wrong.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(wrong.body.readAloudV2.match, 'not_matched');
  assert.equal(wrong.body.readAloudV2.pronunciationScored, false);
  assert.equal(JSON.stringify(wrong.body.readAloudV2).includes(rawWrong), false);
  assert.equal(JSON.stringify(wrong.body.state).includes(rawWrong), false);

  await service.turn(request('教我 apple', 'typed-answer'));
  const typed = await service.turn(request('apple', 'typed-answer', 'text'));
  assert.equal(typed.body.evidenceProposal.evidenceType, 'repeat');
  assert.equal('readAloudV2' in typed.body, false, 'text exercise is not voice read-aloud feedback');

  await service.turn(request('教我 apple', 'visual-answer'));
  const visual = await service.turn(request('Apple', 'visual-answer', 'activity_choice'));
  assert.equal('readAloudV2' in visual.body, false);

  const recall = await service.turn({ ...request('我想练一练', 'recall-answer'), mode: 'practice' });
  assert.equal(recall.body.state.pending.expectedEvidenceType, 'recall');
  const recallAnswer = await service.turn(request('apple', 'recall-answer', 'voice_transcript'));
  assert.equal(recallAnswer.body.evidenceProposal.evidenceType, 'recall');
  assert.equal('readAloudV2' in recallAnswer.body, false, 'recall is not repeat read-aloud');

  const chat = await service.turn(request('你好', 'chat-answer'));
  assert.equal('readAloudV2' in chat.body, false);
});
